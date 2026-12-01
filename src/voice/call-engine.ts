//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

import { type Clock, Timer } from '../common/clock';
import type { EventStream } from '../common/event-stream';
import { QualityMonitor, type QualityWarning, type QualitySample } from '../media';
import { MediaError, type MediaEvent, type MediaSession, type MediaStats, emptyMediaStats } from '../media';
import type { ToneSpec } from '../media';
import type { TonePlayer } from '../media';
import { SIPError } from '../sip';
import { ComponentLogger, type Logger } from '../sip/logger';
import type { SIPCallEvent, SIPEndReason } from '../sip';
import { SIPReason } from '../sip';
import type { Call } from './call';
import { type CallTonesConfig, defaultCallTones, ringbackSpec } from './call-tones';
import { VoiceError } from './error';
import { type NetworkPath, type NetworkPathMonitoring, isSignificantChange, preferredInterface } from './network-monitor';
import type { CallStatsSink } from './stats/stats-sink';
import type { CallDelegate, CallEndReason, CallQualityWarning, CallState, CallStats } from './types';
import * as Errors from './error-mapping';

/** What the engine needs of the SIP call session; `SIPCallSession` satisfies it. */
export interface SignalingSession {
  readonly callID: string;
  readonly events: EventStream<SIPCallEvent>;
  cancel(): Promise<void>;
  hangup(reason?: SIPReason): Promise<void>;
  reinvite(offer: string): Promise<string>;
}

export interface CallEngineConfiguration {
  /** Milliseconds between quality samples. */
  statsInterval: number;
  /** One deadline over a whole reconnect: offer, re-INVITE (including waiting for signalling to come back) and ICE. */
  reconnectTimeout: number;
  iceDisconnectGrace: number;
  /** After 200 OK, how long ICE may stay unconnected before an ICE restart is attempted. */
  setupTimeout: number;
}

const defaultEngineConfiguration: CallEngineConfiguration = {
  statsInterval: 1000,
  reconnectTimeout: 20_000,
  iceDisconnectGrace: 5000,
  setupTimeout: 20_000,
};

/** Automatic microphone recoveries per call; a device that keeps dying is handed to the app after that. */
const MAX_MIC_RECOVERIES = 3;
/** Pause before the last attempt to reopen the default microphone (the OS may still be switching devices). */
const MIC_RETRY_DELAY_MS = 1000;

interface Waiter {
  resolve: () => void;
  reject: (error: unknown) => void;
}

/** The state machine joining one SIP call and one media session: ringing, answer, hold, reconnect, tones, quality. */
export class CallEngine {
  readonly to: string;

  state: CallState = 'connecting';
  endReason: CallEndReason | undefined;
  isMuted = false;
  isOnHold = false;
  inputDeviceId: string | null;
  outputDeviceId: string | null;

  private holdRequested = false; // a hold re-INVITE is in flight
  private ended = false;
  private terminating = false; // we asked signalling to end the call; ignore further progress
  #call: Call | undefined;
  private endWaiters: Array<() => void> = [];

  // Serialised re-INVITE operations (hold, unhold, ICE restart)
  private operationInProgress = false;
  private operationWaiters: Array<() => void> = [];

  // Reconnect
  private reconnectInProgress = false;
  private reconnectDeadline: Timer | undefined;
  private pendingEndError: VoiceError | undefined;
  private iceWaiters: Waiter[] = [];
  private iceConnectedSinceRestart = false;
  private iceDisconnectTimer: Timer | undefined;
  private setupWatchdog: Timer | undefined;
  private lastPath: NetworkPath | undefined;

  // Microphone recovery
  private micRecovering = false;
  private micRecoveries = 0;

  // Tones
  private ringbackPlaying = false;
  private reconnectTonePlaying = false;
  private earlyMediaLoop: AbortController | undefined;
  private lastEarlyPackets = 0;

  // Quality
  private monitor = new QualityMonitor();
  private lastMedia: MediaStats = emptyMediaStats();
  private lastSample: QualitySample = {};
  private lastWarnings: ReadonlySet<QualityWarning> = new Set();

  private statsLoop: AbortController | undefined;
  private readonly loopAbort = new AbortController();
  readonly #log: ComponentLogger;
  readonly #configuration: CallEngineConfiguration;

  constructor(
    args: {
      to: string;
      signaling: SignalingSession;
      media: MediaSession;
      network: NetworkPathMonitoring;
      clock: Clock;
      logger: Logger;
      delegate: CallDelegate;
      tones?: CallTonesConfig;
      tonePlayer: TonePlayer;
      configuration?: Partial<CallEngineConfiguration>;
      statsSink?: CallStatsSink;
      inputDeviceId?: string | null;
      outputDeviceId?: string | null;
    },
  ) {
    // The session knows the device it really opened: the configured one may have been replaced by the default.
    this.inputDeviceId = args.media.inputDeviceId !== undefined ? args.media.inputDeviceId : (args.inputDeviceId ?? null);
    this.outputDeviceId = args.outputDeviceId ?? null;
    this.to = args.to;
    this.#signaling = args.signaling;
    this.#media = args.media;
    this.#network = args.network;
    this.#clock = args.clock;
    this.#delegate = args.delegate;
    this.#tones = args.tones ?? defaultCallTones;
    this.#tonePlayer = args.tonePlayer;
    this.#configuration = { ...defaultEngineConfiguration, ...args.configuration };
    this.#statsSink = args.statsSink;
    this.#log = new ComponentLogger(args.logger, 'CallEngine', 'YollaVoiceSDK');
  }

  readonly #signaling: SignalingSession;
  readonly #media: MediaSession;
  readonly #network: NetworkPathMonitoring;
  readonly #clock: Clock;
  readonly #delegate: CallDelegate;
  readonly #tones: CallTonesConfig;
  readonly #tonePlayer: TonePlayer;
  readonly #statsSink: CallStatsSink | undefined;

  attach(call: Call): void {
    this.#call = call;
  }

  start(): void {
    this.consume(this.#signaling.events, (e) => this.handleSignaling(e));
    this.consume(this.#media.events, (e) => this.handleMedia(e));
    this.#network.start();
    this.consume(this.#network.paths, (p) => this.handlePath(p));
  }

  /** Runs `handler` for every event of `stream`, in order, until the engine ends. */
  private consume<E>(stream: EventStream<E>, handler: (event: E) => Promise<void>): void {
    void (async () => {
      for await (const event of stream) {
        if (this.loopAbort.signal.aborted) return;
        try {
          await handler(event);
        } catch (error) {
          this.#log.error(() => `event handler failed: ${String(error)}`);
        }
      }
    })();
  }

  waitUntilEnded(): Promise<void> {
    if (this.ended) return Promise.resolve();
    return new Promise((resolve) => this.endWaiters.push(resolve));
  }

  // MARK: Signalling events

  private async handleSignaling(event: SIPCallEvent): Promise<void> {
    if (this.ended) return;
    switch (event.type) {
      case 'provisional':
        if (event.status > 100 && this.state === 'connecting' && !this.terminating) {
          this.state = 'ringing';
          if (event.hasSDP) this.startEarlyMediaWatch();
          else this.startRingback();
          this.#statsSink?.record({ type: 'ringing' });
          this.notify((d, c) => d.callDidStartRinging?.(c, event.hasSDP));
        } else if (event.status > 100 && this.state === 'ringing' && event.hasSDP && !this.terminating) {
          this.startEarlyMediaWatch(); // 180 first, then 183 with SDP: hand over to the early media once it is audible
        }
        return;
      case 'remoteAnswer':
        try {
          await this.#media.setRemoteAnswer(event.sdp, event.early);
        } catch (error) {
          this.#log.warning(() => `setRemoteAnswer failed: ${String(error)}`);
          if ((this.state === 'connecting' || this.state === 'ringing') && !this.terminating) {
            // A call that "connects" without usable media is worse than a failed call: end it now.
            this.pendingEndError = Errors.mediaFailed();
            this.terminating = true;
            await this.hangup();
          }
        }
        return;
      case 'stateChanged':
        if (event.state === 'confirmed') {
          if (!(this.state === 'connecting' || this.state === 'ringing') || this.terminating) return;
          this.state = 'connected';
          this.stopRingback();
          this.#statsSink?.record({ type: 'answered' });
          this.notify((d, c) => d.callDidConnect?.(c));
          this.startStatsLoop();
          this.startSetupWatchdog();
        }
        return;
      case 'terminated':
        await this.end(event.reason);
        return;
      case 'info':
        return;
    }
  }

  /**
   * Ends the engine. Every step is guarded: whatever throws (media close, a tone, the delegate), the delegate is told,
   * the final stats are posted and the end waiters are released.
   */
  async end(reason: SIPEndReason): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    const wasConnected = this.state === 'connected' || this.state === 'reconnecting';
    this.state = 'disconnected';
    let { endReason, error } = CallEngine.map(reason);
    const sipError = error;
    if (this.pendingEndError) {
      endReason = 'failed';
      error = this.pendingEndError;
    }
    this.endReason = endReason;
    try {
      this.loopAbort.abort();
      this.statsLoop?.abort();
      this.earlyMediaLoop?.abort();
      this.iceDisconnectTimer?.cancel();
      this.setupWatchdog?.cancel();
      this.reconnectDeadline?.cancel();
      for (const w of this.iceWaiters) w.reject(Errors.invalidCallState());
      this.iceWaiters = [];
    } catch (failure) {
      this.#log.error(() => `end: cleanup failed: ${String(failure)}`);
    }
    this.guard('network stop', () => this.#network.stop());
    try {
      await this.#media.close();
    } catch {
      // closing media must never keep the call from ending
    }
    this.guard('stop ringback', () => this.stopRingback());
    this.guard('stop reconnect tone', () => this.stopReconnectTone());
    this.guard('end tone', () => {
      const tone = this.endTone(endReason, wasConnected);
      if (tone) this.#tonePlayer.play(tone);
    });
    if (wasConnected || endReason === 'cancelled' || endReason === 'localHangup') {
      const reportedError = error;
      this.notify((d, c) => d.callDidDisconnect?.(c, endReason, reportedError));
    } else {
      const reportedError = error ?? new VoiceError('failed', 'Call failed');
      this.notify((d, c) => d.callDidFailToConnect?.(c, reportedError));
    }
    this.guard('final stats', () => this.#statsSink?.finish(endReason, sipError?.sipStatus));
    const waiters = this.endWaiters;
    this.endWaiters = [];
    for (const w of waiters) this.guard('end waiter', w);
  }

  private guard(what: string, body: () => void): void {
    try {
      body();
    } catch (failure) {
      this.#log.error(() => `end: ${what} failed: ${String(failure)}`);
    }
  }

  static map(reason: SIPEndReason): { endReason: CallEndReason; error: VoiceError | undefined } {
    switch (reason.kind) {
      case 'localHangup':
        return { endReason: 'localHangup', error: undefined };
      case 'localCancel':
        return { endReason: 'cancelled', error: undefined };
      case 'remoteHangup':
        return { endReason: 'remoteHangup', error: undefined };
      case 'timeout':
        return { endReason: 'failed', error: new VoiceError('timeout', 'No answer from the gateway') };
      case 'failed': {
        const error = Errors.toVoiceError(reason.error);
        switch (error.sipStatus) {
          case 486:
          case 600:
            return { endReason: 'busy', error };
          case 480:
          case 408:
          case 487:
            return { endReason: 'noAnswer', error };
          case 603:
            return { endReason: 'rejected', error };
          default:
            return { endReason: 'failed', error };
        }
      }
    }
  }

  // MARK: Public operations

  async hangup(): Promise<void> {
    switch (this.state) {
      case 'connecting':
      case 'ringing':
        this.stopRingback(); // the user ended the attempt; do not wait for the 487
        this.terminating = true; // the CANCEL may wait for a provisional: that one must not start the ringing
        await this.#signaling.cancel();
        return;
      case 'connected':
      case 'reconnecting':
        await this.#signaling.hangup();
        return;
      case 'disconnected':
        return;
    }
  }

  /**
   * The page is going away (`pagehide`): the BYE/CANCEL is written to the socket synchronously, but everything that
   * follows it (the 200, `end()`, the final report) is asynchronous and never runs in a document that is unloading.
   * The final report goes out now: its `keepalive` fetch is started synchronously and survives the page. The report
   * is sent once, so `end()` finding the call over later does not duplicate it.
   */
  pageWillUnload(): void {
    if (this.ended) return;
    const early = this.state === 'connecting' || this.state === 'ringing';
    this.guard('final stats on pagehide', () => this.#statsSink?.finish(early ? 'cancelled' : 'localHangup', undefined));
  }

  async setMuted(muted: boolean): Promise<void> {
    this.isMuted = muted;
    await this.applyMicrophone();
  }

  /**
   * The microphone is silent while muted or held: `a=sendonly` alone would keep the user's voice on the wire (there is no
   * hold music to send instead). It closes before the hold offer goes out and opens only after the unhold is answered.
   */
  private async applyMicrophone(): Promise<void> {
    await this.#media.setMuted(this.isMuted || this.isOnHold || this.holdRequested);
  }

  /** Hold/unhold. During a reconnect the request queues behind the ICE restart. */
  async setOnHold(hold: boolean): Promise<void> {
    if (!(this.state === 'connected' || this.state === 'reconnecting')) throw Errors.invalidCallState();
    await this.acquireOperation();
    try {
      if (this.state !== 'connected') throw Errors.invalidCallState();
      this.holdRequested = hold;
      await this.applyMicrophone();
      let offer: string;
      try {
        offer = await this.#media.createOffer({ hold, iceRestart: false });
      } catch (error) {
        await this.#media.rollback(); // the direction is changed before the offer is asked for: put it back
        this.holdRequested = false;
        await this.applyMicrophone();
        throw Errors.toVoiceError(error);
      }
      try {
        const answer = await this.#signaling.reinvite(offer);
        await this.#media.setRemoteAnswer(answer, false);
      } catch (error) {
        await this.#media.rollback(); // leave the peer connection stable so the gateway's next re-INVITE still works
        this.holdRequested = false;
        await this.applyMicrophone();
        if (error instanceof SIPError && error.kind === 'unauthorized') {
          await this.end({ kind: 'failed', error }); // the token was rejected: the session is over, end the call now
        }
        throw Errors.toVoiceError(error);
      }
      this.isOnHold = hold;
      this.holdRequested = false;
      await this.applyMicrophone();
      this.#statsSink?.record({ type: 'holdChanged', held: hold });
    } finally {
      this.releaseOperation();
    }
  }

  /** `''` counts as the default device (what a `<select>` with an empty option yields). */
  private static deviceArgument(deviceId: unknown): string | null {
    if (deviceId === null || deviceId === '') return null;
    if (typeof deviceId !== 'string') throw new VoiceError('invalid_argument', 'deviceId must be a string or null');
    return deviceId;
  }

  /** The media session serialises device switches and keeps the mute/hold state; the engine only guards the call state. */
  async setInputDevice(deviceId: string | null): Promise<void> {
    const id = CallEngine.deviceArgument(deviceId);
    if (this.ended || this.state === 'disconnected') throw Errors.invalidCallState();
    if (!this.#media.setInputDevice) throw Errors.unsupportedEnvironment('switching the microphone');
    try {
      await this.#media.setInputDevice(id);
    } catch (error) {
      throw Errors.toVoiceError(error);
    }
    this.inputDeviceId = id;
    // The new track already follows the session's mute state; stating the rule again costs nothing and covers a hold
    // that was requested while the switch was in flight.
    if (!this.ended) await this.applyMicrophone();
  }

  async setOutputDevice(deviceId: string | null): Promise<void> {
    const id = CallEngine.deviceArgument(deviceId);
    if (this.ended || this.state === 'disconnected') throw Errors.invalidCallState();
    if (!this.#media.setOutputDevice) throw Errors.audioOutputUnsupported('this browser cannot choose the audio output device');
    try {
      await this.#media.setOutputDevice(id);
    } catch (error) {
      throw Errors.toVoiceError(error);
    }
    this.outputDeviceId = id;
    // The tones share the choice where Web Audio can follow it (best effort, never an error).
    try {
      await this.#tonePlayer.setOutputDevice?.(id);
    } catch (error) {
      this.#log.warning(() => `tones stay on the previous output device: ${String(error)}`);
    }
  }

  async sendDigits(digits: string): Promise<void> {
    if (!(this.state === 'connected' || this.state === 'reconnecting')) throw Errors.invalidCallState();
    try {
      await this.#media.sendDTMF(digits);
    } catch (error) {
      throw Errors.toVoiceError(error);
    }
  }

  /**
   * Incoming re-INVITE (gateway hold/unhold or ICE restart): answer from media. While our own offer is in flight the SIP
   * layer answers 491 (glare) on `invalidState`; waiting here would deadlock against that offer.
   */
  async answerRemoteOffer(sdp: string): Promise<string> {
    if (!(this.state === 'connected' || this.state === 'reconnecting') || this.operationInProgress) {
      throw SIPError.invalidState('operation in progress');
    }
    this.operationInProgress = true; // a hold or ICE restart started meanwhile waits until the answer is set
    try {
      return await this.#media.createAnswer(sdp);
    } catch (error) {
      throw error instanceof MediaError ? Errors.fromMedia(error) : error;
    } finally {
      this.releaseOperation();
    }
  }

  transportDidReconnect(): void {
    this.requestReconnect(Errors.signalingReconnected());
  }

  stats(): CallStats {
    return { media: { ...this.lastMedia }, sample: { ...this.lastSample }, warnings: new Set<CallQualityWarning>(this.lastWarnings) };
  }

  private acquireOperation(): Promise<void> {
    if (!this.operationInProgress) {
      this.operationInProgress = true;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.operationWaiters.push(resolve));
  }

  private releaseOperation(): void {
    const next = this.operationWaiters.shift();
    if (next) next(); // the slot passes to the next waiter and stays taken
    else this.operationInProgress = false;
  }

  // MARK: Media / network events

  private async handleMedia(event: MediaEvent): Promise<void> {
    if (this.ended) return;
    switch (event as string) {
      case 'iceConnected':
        this.iceDisconnectTimer?.cancel();
        this.iceDisconnectTimer = undefined;
        this.setupWatchdog?.cancel();
        this.setupWatchdog = undefined;
        this.iceConnectedSinceRestart = true;
        for (const w of this.iceWaiters.splice(0)) w.resolve();
        this.#statsSink?.record({ type: 'iceConnected' });
        return;
      case 'iceDisconnected':
        if (this.state !== 'connected' || this.iceDisconnectTimer) return;
        this.iceDisconnectTimer = this.timer(this.#configuration.iceDisconnectGrace, () => this.iceDisconnectGraceExpired());
        return;
      case 'iceFailed':
        this.iceDisconnectTimer?.cancel();
        this.iceDisconnectTimer = undefined;
        this.requestReconnect(Errors.iceFailed());
        return;
      case 'closed':
        return;
      case 'microphoneEnded':
        // Not awaited: reopening the microphone must not hold up the ICE events queued behind this one.
        void this.recoverMicrophone().catch((error: unknown) => this.#log.error(() => `microphone recovery failed: ${String(error)}`));
        return;
      case 'microphoneMuted':
        this.#log.warning(() => 'microphone track muted by the browser or OS; outgoing audio is silent until it is unmuted');
        return;
      case 'microphoneUnmuted':
        this.#log.info(() => 'microphone track unmuted');
        return;
      case 'playbackBlocked':
        this.#log.warning(() => 'the browser blocked remote audio playback; call resumeAudio() from a user gesture');
        this.notify((d, c) => d.callAudioPlaybackBlocked?.(c));
        return;
    }
  }

  /**
   * The capture track ended (headset unplugged, Bluetooth dropped, OS took the device, permission revoked). The call
   * goes on: reopen the same device, else the system default, and once more after a second (the OS may still be
   * promoting another device to default). Only when all of that fails is the app told (`callMicrophoneDidEnd`).
   */
  private async recoverMicrophone(): Promise<void> {
    if (this.micRecovering || this.ended) return;
    const setInput = this.#media.setInputDevice?.bind(this.#media);
    if (!setInput || this.micRecoveries >= MAX_MIC_RECOVERIES) {
      this.#log.warning(() => 'microphone track ended; the call continues without outgoing audio');
      this.notify((d, c) => d.callMicrophoneDidEnd?.(c));
      return;
    }
    this.micRecovering = true;
    this.micRecoveries += 1;
    this.#log.warning(() => 'microphone track ended; reopening the microphone');
    try {
      const attempts: Array<{ id: string | null; delay: number }> = [
        ...(this.inputDeviceId !== null ? [{ id: this.inputDeviceId, delay: 0 }] : []),
        { id: null, delay: 0 },
        { id: null, delay: MIC_RETRY_DELAY_MS },
      ];
      for (const attempt of attempts) {
        if (attempt.delay > 0) {
          try {
            await this.#clock.sleep(attempt.delay, this.loopAbort.signal);
          } catch {
            return; // the call ended
          }
        }
        if (this.ended) return;
        try {
          await setInput(attempt.id);
        } catch (error) {
          this.#log.warning(() => `reopening the microphone (${attempt.id ?? 'default'}) failed: ${String(error)}`);
          continue;
        }
        this.inputDeviceId = attempt.id;
        if (!this.ended) await this.applyMicrophone();
        this.#log.info(() => `microphone restored on ${attempt.id ?? 'the system default'}`);
        return;
      }
      if (this.ended) return;
      this.#log.warning(() => 'no microphone could be reopened; the call continues without outgoing audio');
      this.notify((d, c) => d.callMicrophoneDidEnd?.(c));
    } finally {
      this.micRecovering = false;
    }
  }

  /** Retries playback of the remote audio after the browser refused it (autoplay policy). */
  async resumeAudio(): Promise<void> {
    const media = this.#media as { resumeAudio?: () => Promise<void> };
    await media.resumeAudio?.();
  }

  private iceDisconnectGraceExpired(): void {
    this.iceDisconnectTimer = undefined;
    this.requestReconnect(Errors.iceFailed());
  }

  private async handlePath(path: NetworkPath): Promise<void> {
    const significant = isSignificantChange(this.lastPath, path);
    this.lastPath = path;
    this.#statsSink?.record({ type: 'networkPath', kind: preferredInterface(path), significant });
    if (significant) this.requestReconnect(Errors.networkChanged());
  }

  /** After 200 OK, ICE must come up within `setupTimeout`; otherwise try an ICE restart (which has its own deadline). */
  private startSetupWatchdog(): void {
    this.setupWatchdog = this.timer(this.#configuration.setupTimeout, () => this.setupWatchdogFired());
  }

  private setupWatchdogFired(): void {
    this.setupWatchdog = undefined;
    if (this.ended || this.state !== 'connected' || this.iceConnectedSinceRestart) return;
    if (this.#media.isICEConnected) return;
    this.#log.warning(() => `ICE not connected ${this.#configuration.setupTimeout} ms after answer, restarting ICE`);
    this.requestReconnect(Errors.iceFailed());
  }

  // MARK: Reconnect

  /**
   * Starts an ICE restart on its own. A restart already running absorbs further requests; a restart parked on a dead
   * signalling connection is retried when signalling comes back (`transportDidReconnect`).
   */
  private requestReconnect(reason: VoiceError): void {
    if (this.ended || this.terminating || !(this.state === 'connected' || this.state === 'reconnecting')) return;
    if (this.reconnectInProgress) return;
    this.reconnectInProgress = true;
    this.reconnectDeadline ??= this.timer(this.#configuration.reconnectTimeout, () => this.reconnectDeadlineFired());
    this.performReconnect(reason).catch((error: unknown) => this.#log.error(() => `reconnect failed unexpectedly: ${String(error)}`));
  }

  private async performReconnect(reason: VoiceError): Promise<void> {
    try {
      if (this.ended) return;
      if (this.state !== 'reconnecting') {
        this.state = 'reconnecting';
        this.startReconnectTone();
        this.#statsSink?.record({ type: 'reconnectStarted' });
        this.notify((d, c) => d.callIsReconnecting?.(c, reason));
      }
      await this.acquireOperation(); // waits for a hold/unhold re-INVITE in flight
      let held = true;
      const release = (): void => {
        if (!held) return;
        held = false;
        this.releaseOperation();
      };
      try {
        if (this.ended) return;
        this.iceConnectedSinceRestart = false;
        const offer = await this.#media.createOffer({ hold: this.isOnHold, iceRestart: true });
        const answer = await this.#signaling.reinvite(offer);
        await this.#media.setRemoteAnswer(answer, false);
        await this.waitForICEConnected();
        release();
      } catch (error) {
        release();
        await this.#media.rollback();
        if (error instanceof SIPError && error.kind === 'unauthorized') {
          // The token was rejected: end with `invalid_token` rather than waiting out the reconnect as `media_timeout`.
          this.#log.warning(() => 're-INVITE for ICE restart was rejected as unauthorized');
          await this.end({ kind: 'failed', error });
          return;
        }
        if (this.ended) return;
        if (error instanceof SIPError && error.kind === 'transport') {
          // Signalling is down; the deadline keeps running and `transportDidReconnect` retries.
          this.#log.info(() => 're-INVITE for ICE restart could not be sent, waiting for signalling');
          return;
        }
        this.#log.warning(() => `reconnect failed: ${String(error)}`);
        await this.failReconnect();
        return;
      } finally {
        release(); // every exit frees the slot (a throwing rollback or `end` included)
      }
      if (this.ended) return;
      this.reconnectDeadline?.cancel();
      this.reconnectDeadline = undefined;
      this.state = 'connected';
      this.stopReconnectTone();
      this.#statsSink?.record({ type: 'reconnectSucceeded' });
      this.notify((d, c) => d.callDidReconnect?.(c));
    } finally {
      this.reconnectInProgress = false;
    }
  }

  private reconnectDeadlineFired(): void {
    this.reconnectDeadline = undefined;
    if (this.ended || this.state !== 'reconnecting') return;
    for (const w of this.iceWaiters.splice(0)) w.reject(Errors.mediaTimeout());
    this.failReconnect().catch((error: unknown) => this.#log.error(() => `failing the reconnect failed: ${String(error)}`));
  }

  private async failReconnect(): Promise<void> {
    if (this.ended || this.terminating) return;
    this.terminating = true;
    this.pendingEndError = Errors.mediaTimeout();
    this.#statsSink?.record({ type: 'reconnectFailed' });
    await this.#signaling.hangup(new SIPReason('SIP', 480, 'Media timeout'));
  }

  /**
   * Succeeds when ICE reports connected after the restart, or is already connected (a restart on a healthy link may not
   * emit any state change). Fails via the reconnect deadline or when the call ends.
   */
  private waitForICEConnected(): Promise<void> {
    if (this.iceConnectedSinceRestart || this.#media.isICEConnected) return Promise.resolve();
    return new Promise((resolve, reject) => this.iceWaiters.push({ resolve, reject }));
  }

  // MARK: Stats

  private startStatsLoop(): void {
    const abort = new AbortController();
    this.statsLoop = abort;
    void (async () => {
      for (;;) {
        try {
          await this.#clock.sleep(this.#configuration.statsInterval, abort.signal);
        } catch {
          return;
        }
        if (this.ended) return;
        await this.sampleStats().catch((error: unknown) => this.#log.warning(() => `stats sample failed: ${String(error)}`));
      }
    })();
  }

  private async sampleStats(): Promise<void> {
    if (this.ended || !(this.state === 'connected' || this.state === 'reconnecting')) return;
    const media = await this.#media.stats();
    if (this.ended) return;
    this.lastMedia = media;
    this.lastSample = this.monitor.ingest(media);
    const warnings = this.monitor.warnings;
    if (!sameSet(warnings, this.lastWarnings)) {
      const previous = this.lastWarnings;
      this.lastWarnings = new Set(warnings);
      const current = new Set<CallQualityWarning>(this.lastWarnings);
      const before = new Set<CallQualityWarning>(previous);
      this.notify((d, c) => d.callDidReceiveQualityWarnings?.(c, current, before));
    }
    this.#statsSink?.recordMedia(media, this.lastSample, this.lastWarnings);
  }

  // MARK: Tones

  private startRingback(): void {
    if (this.ringbackPlaying) return;
    const spec = ringbackSpec(this.#tones, this.to);
    if (!spec) return;
    this.#tonePlayer.play(spec);
    this.ringbackPlaying = true;
  }

  private stopRingback(): void {
    this.earlyMediaLoop?.abort();
    this.earlyMediaLoop = undefined;
    if (!this.ringbackPlaying) return;
    this.#tonePlayer.stop();
    this.ringbackPlaying = false;
  }

  /** Early media was announced (18x with SDP): play ringback unless audible audio arrives within `earlyMediaSilence`, and stop it as soon as it does. */
  private startEarlyMediaWatch(): void {
    if (this.earlyMediaLoop || ringbackSpec(this.#tones, this.to) === null) return;
    this.lastEarlyPackets = 0;
    const abort = new AbortController();
    this.earlyMediaLoop = abort;
    const interval = this.#tones.earlyMediaPollInterval;
    void (async () => {
      let elapsed = 0;
      while (!abort.signal.aborted) {
        try {
          await this.#clock.sleep(interval, abort.signal);
        } catch {
          return;
        }
        elapsed += interval;
        if (!(await this.pollEarlyMedia(elapsed))) return;
      }
    })();
  }

  /** Returns `false` when polling should stop (early media audible, or the call left `ringing`). */
  private async pollEarlyMedia(elapsed: number): Promise<boolean> {
    if (this.ended || this.state !== 'ringing') return false;
    const stats = await this.#media.stats();
    const audible = stats.packetsReceived > this.lastEarlyPackets && (stats.audioLevelIn ?? 0) > 0.01;
    this.lastEarlyPackets = stats.packetsReceived;
    if (audible) {
      if (this.ringbackPlaying) {
        this.#tonePlayer.stop();
        this.ringbackPlaying = false;
      }
      this.earlyMediaLoop = undefined;
      return false;
    }
    if (elapsed >= this.#tones.earlyMediaSilence) this.startRingback();
    return true;
  }

  private startReconnectTone(): void {
    if (this.reconnectTonePlaying || !this.#tones.reconnecting) return;
    this.#tonePlayer.play(this.#tones.reconnecting);
    this.reconnectTonePlaying = true;
  }

  private stopReconnectTone(): void {
    if (!this.reconnectTonePlaying) return;
    this.#tonePlayer.stop();
    this.reconnectTonePlaying = false;
  }

  private endTone(reason: CallEndReason, wasConnected: boolean): ToneSpec | null {
    if (wasConnected) return this.#tones.ended;
    switch (reason) {
      case 'busy': return this.#tones.busy;
      case 'noAnswer': return this.#tones.noAnswer;
      case 'failed':
      case 'rejected': return this.#tones.reorder;
      case 'localHangup':
      case 'remoteHangup':
      case 'cancelled': return null;
    }
  }

  // MARK: Helpers

  private timer(ms: number, action: () => void | Promise<void>): Timer {
    return new Timer(this.#clock, ms, action, (error) => this.#log.error(() => `timer action failed: ${String(error)}`));
  }

  /** Calls the delegate; a throwing or rejecting callback is logged and never affects the call. */
  private notify(body: (delegate: CallDelegate, call: Call) => void | Promise<void>): void {
    const call = this.#call;
    if (!call) return;
    try {
      const result: unknown = body(this.#delegate, call);
      if (typeof (result as { then?: unknown } | undefined)?.then === 'function') {
        Promise.resolve(result).catch((error: unknown) => this.#log.error(() => `delegate callback rejected: ${errorName(error)}`));
      }
    } catch (error) {
      this.#log.error(() => `delegate callback threw: ${errorName(error)}`);
    }
  }
}

function sameSet<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

/** An app's exception by its type only: its message may carry the app's own data, and the SDK log can be uploaded. */
function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
