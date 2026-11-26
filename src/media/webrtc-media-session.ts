//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

import { type Clock, SystemClock } from '../common/clock';
import { EventStream } from '../common/event-stream';
import * as sdp from './sdp';

/** Releases the capture device: every track of the stream is stopped. */
const stopTracks = (stream: MediaStream | undefined): void => stream?.getTracks().forEach((t) => t.stop());
import {
  type MediaConfiguration, type MediaEvent, MediaError, type MediaSession, type MediaStats, emptyMediaStats,
} from './types';

/** Where the remote audio goes. The default plays it through a detached `<audio>` element. */
export interface AudioOutput {
  attach(stream: MediaStream): void;
  detach(): void;
  /** Retries playback that the autoplay policy blocked; call from a user gesture. Rejects while still blocked. */
  resume?(): Promise<void>;
  /**
   * Routes playback to an output device (`null` = default); the choice outlives `detach()`/`attach()`. Throws
   * `MediaError('outputUnsupported')` where the browser has no `setSinkId`, `outputUnavailable` when it refuses the device.
   * Absent on outputs that cannot be redirected.
   */
  setSinkId?(deviceId: string | null): Promise<void>;
  /** The session installs the handler that turns blocked playback into the `playbackBlocked` media event. */
  setBlockedHandler?(handler: (error: unknown) => void): void;
}

type SinkElement = HTMLAudioElement & { setSinkId?: (sinkId: string) => Promise<void> };

export class HTMLAudioOutput implements AudioOutput {
  /** Checks whether the browser exposes `HTMLMediaElement.setSinkId`. */
  static supportsSinkId(): boolean {
    const Ctor = (globalThis as { HTMLMediaElement?: { prototype: object } }).HTMLMediaElement;
    return Ctor !== undefined && typeof (Ctor.prototype as { setSinkId?: unknown }).setSinkId === 'function';
  }

  private element: HTMLAudioElement | undefined;
  /** The chosen output (`''` = default); re-applied to every element created by `attach`. */
  private sinkId = '';
  private blockedHandler: (error: unknown) => void;

  constructor(private readonly onBlocked: (error: unknown) => void = () => {}) {
    this.blockedHandler = onBlocked;
  }

  setBlockedHandler(handler: (error: unknown) => void): void {
    const own = this.onBlocked;
    this.blockedHandler = (error) => {
      own(error);
      handler(error);
    };
  }

  attach(stream: MediaStream): void {
    const previous = this.element;
    const element = previous ?? new Audio();
    this.element = element;
    element.autoplay = true;
    if (this.sinkId !== '' && element !== previous) this.applySink(element as SinkElement).catch(() => {});
    (element as { playsInline?: boolean }).playsInline = true; // iOS Safari: no fullscreen takeover for media
    // The same stream again (renegotiation fires `track` repeatedly) must not restart playback.
    if (element.srcObject !== stream) element.srcObject = stream;
    // Autoplay policy: play() is allowed after a user gesture (the page's "call" click).
    this.play(element).catch(() => {});
  }

  async resume(): Promise<void> {
    const element = this.element;
    if (!element) return;
    await this.play(element);
  }

  async setSinkId(deviceId: string | null): Promise<void> {
    const sinkId = deviceId ?? '';
    const element = this.element as SinkElement | undefined;
    if (element ? typeof element.setSinkId !== 'function' : !HTMLAudioOutput.supportsSinkId()) {
      throw new MediaError('outputUnsupported', 'this browser cannot choose the audio output device (setSinkId)');
    }
    if (element) await this.applyChecked(element, sinkId);
    this.sinkId = sinkId;
  }

  private async applySink(element: SinkElement): Promise<void> {
    if (typeof element.setSinkId === 'function') await element.setSinkId(this.sinkId);
  }

  private async applyChecked(element: SinkElement, sinkId: string): Promise<void> {
    try {
      await element.setSinkId?.(sinkId);
    } catch (error) {
      const name = error instanceof Error ? error.name : 'Error';
      throw new MediaError('outputUnavailable', `${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  detach(): void {
    if (!this.element) return;
    this.element.pause();
    this.element.srcObject = null;
    this.element = undefined;
  }

  private async play(element: HTMLAudioElement): Promise<void> {
    try {
      await element.play();
    } catch (error) {
      // Only the autoplay policy is "blocked". An AbortError (a newer srcObject or a pause() interrupted this play) is
      // superseded by the next play() and must not make the app ask the user to "enable audio".
      if ((error as { name?: unknown } | null)?.name === 'NotAllowedError') this.blockedHandler(error);
      throw error;
    }
  }
}

export interface WebRTCMediaSessionDeps {
  createPeerConnection: (configuration: RTCConfiguration) => RTCPeerConnection;
  /** The microphone stream of this call; the session owns it and stops its tracks on close. */
  microphone: MediaStream;
  /**
   * New capture stream for `setInputDevice` (`null` = system default), with the call's processing constraints. Must
   * reject with a `MediaError` (`microphoneDenied`/`microphoneUnavailable`). Without it the input cannot be switched.
   */
  acquireMicrophone?: ((deviceId: string | null) => Promise<MediaStream>) | undefined;
  /** The device `microphone` was opened on (`null` = system default). */
  inputDeviceId?: string | null | undefined;
  /** Output device for the remote audio from the start (best effort: a failure is logged, the call goes on). */
  outputDeviceId?: string | null | undefined;
  audioOutput: AudioOutput;
  clock: Clock;
  /** Receiver audio codecs from the platform (`RTCRtpReceiver.getCapabilities`); may be missing or throw. */
  getReceiverCodecs: () => RTCRtpCodec[] | undefined;
  /** Diagnostics for failures the session survives (rejected provisional answer, `replaceTrack`, ...). */
  log?: ((message: string, error?: unknown) => void) | undefined;
}

/**
 * Audio codecs that stay in every offer and answer: Opus and DTMF. A whitelist (not a blacklist of G.722, G.711, CN,
 * RED, ...) so that codecs a browser adds later do not leak into the SDP either.
 */
export const offeredCodecs: ReadonlySet<string> = new Set(['opus', 'telephone-event']);

/** `audio/opus` → `opus`. */
export function codecName(mimeType: string): string {
  return (mimeType.split('/')[1] ?? mimeType).toLowerCase();
}

export function isOffered(mimeType: string): boolean {
  return offeredCodecs.has(codecName(mimeType));
}

/** How long a stalled ICE restart may leave the gathering state on `complete` before it is accepted (ms). */
const RESTART_GATHERING_GRACE = 500;
const DTMF_DURATION = 160;
const DTMF_GAP = 70;
const DTMF_TIMEOUT_MARGIN = 500;
/** How long DTMF waits for the connection to finish coming up (DTLS) before it is refused, and how often it looks (ms). */
const DTMF_READY_TIMEOUT = 5000;
const DTMF_READY_POLL = 50;
/** Browsers pause 2 s for `,`. */
const DTMF_COMMA_PAUSE = 2000;
const DTMF_PATTERN = /^[0-9A-D#*,]+$/;

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

type LinkState = 'connected' | 'disconnected' | 'failed' | 'pending';

/** `RTCPeerConnection` wrapper: one audio transceiver, full ICE gathering before returning SDP, DTMF, stats. */
export class WebRTCMediaSession implements MediaSession {
  readonly events = new EventStream<MediaEvent>();

  private readonly pc: RTCPeerConnection;
  private transceiver: RTCRtpTransceiver;
  private track: MediaStreamTrack;
  /** The stream the current capture track belongs to (after a device switch: not `deps.microphone`). */
  private liveStream: MediaStream;
  /** The engine's rule survives a device switch: the microphone is closed while muted or held. */
  private micClosed = false;
  private mediaOps: Promise<void> = Promise.resolve();
  private gatheringRounds = 0;
  private readonly gatheringWaiters = new Set<() => void>();
  private lastRemoteAnswer: string | undefined;
  private lastRemoteUfrag: string | undefined;
  private directionBeforeOffer: RTCRtpTransceiverDirection | undefined;
  private watchedTransport: RTCIceTransport | undefined;
  private lastLink: LinkState = 'pending';
  private dtmfQueue: Promise<void> = Promise.resolve();
  private cancelDtmf: (() => void) | undefined;
  private closed = false;
  private currentInputId: string | null = null;
  /** The last successful `stats()` result, repeated when `getStats` fails once. */
  private lastStats: MediaStats | undefined;
  /** The stream made for a remote track that arrived without one; reused when the `track` event repeats. */
  private trackStream: { track: MediaStreamTrack; stream: MediaStream } | undefined;

  constructor(
    private readonly configuration: MediaConfiguration,
    private readonly deps: WebRTCMediaSessionDeps,
  ) {
    const track = deps.microphone.getAudioTracks()[0];
    if (!track) throw new MediaError('microphoneUnavailable', 'no audio track in the microphone stream');
    this.track = track;
    this.liveStream = deps.microphone;
    this.currentInputId = deps.inputDeviceId ?? null;
    this.pc = deps.createPeerConnection({
      bundlePolicy: 'max-bundle',
      rtcpMuxPolicy: 'require',
      iceTransportPolicy: configuration.preferRelay ? 'relay' : 'all',
      iceServers: configuration.iceServers.map((s) => ({
        urls: s.urls,
        ...(s.username !== undefined ? { username: s.username } : {}),
        ...(s.credential !== undefined ? { credential: s.credential } : {}),
      })),
    });
    try {
      this.transceiver = this.pc.addTransceiver(track, { direction: 'sendrecv', streams: [deps.microphone] });
    } catch (error) {
      this.pc.close();
      throw new MediaError('offerFailed', `audio transceiver: ${String(error)}`);
    }
    this.applyCodecPreferences(this.transceiver);
    this.pc.oniceconnectionstatechange = () => this.linkChanged();
    // Not available everywhere (older Firefox/Safari): then only the ICE state is observed.
    this.pc.onconnectionstatechange = () => this.linkChanged();
    this.pc.onicegatheringstatechange = () => {
      if (this.pc.iceGatheringState === 'gathering') this.gatheringRounds += 1;
      this.wakeGatheringWaiters();
    };
    this.pc.ontrack = (event) => {
      let stream = event.streams[0];
      if (!stream) {
        if (this.trackStream?.track !== event.track) this.trackStream = { track: event.track, stream: new MediaStream([event.track]) };
        stream = this.trackStream.stream;
      }
      deps.audioOutput.attach(stream);
    };
    deps.audioOutput.setBlockedHandler?.((error) => {
      this.log('remote audio playback blocked', error);
      if (!this.closed) this.events.emit('playbackBlocked');
    });
    this.installTrackHandlers(track);
    if (deps.outputDeviceId) {
      this.setOutputDevice(deps.outputDeviceId).catch((error: unknown) => this.log('the configured output device was not applied', error));
    }
  }

  /** The capture track can end or mute under the call (headset unplugged, iOS interruption): report, do not hang up. */
  private installTrackHandlers(track: MediaStreamTrack): void {
    track.onended = () => this.emitUnlessClosed('microphoneEnded');
    track.onmute = () => this.emitUnlessClosed('microphoneMuted');
    track.onunmute = () => this.emitUnlessClosed('microphoneUnmuted');
  }

  private removeTrackHandlers(track: MediaStreamTrack): void {
    track.onended = null;
    track.onmute = null;
    track.onunmute = null;
  }

  private log(message: string, error?: unknown): void {
    this.deps.log?.(message, error);
  }

  private emitUnlessClosed(event: MediaEvent): void {
    if (!this.closed) this.events.emit(event);
  }

  /**
   * One place for codec preferences, used for our transceiver and for an adopted one. Degrades gracefully: with no
   * `getCapabilities`, no `setCodecPreferences`, or either throwing, every codec is offered and nothing fails.
   */
  private applyCodecPreferences(transceiver: RTCRtpTransceiver): void {
    try {
      if (typeof transceiver.setCodecPreferences !== 'function') return;
      const codecs = this.deps.getReceiverCodecs()?.filter((c) => isOffered(c.mimeType));
      // Never prefer a list without Opus (it would leave only telephone-event).
      if (codecs && codecs.some((c) => codecName(c.mimeType) === 'opus')) transceiver.setCodecPreferences(codecs);
    } catch (error) {
      this.log('codec preferences not applied, offering every codec', error);
    }
  }

  /** `iceConnectionState` and, where present, `connectionState` folded into the SDK's link health. */
  private linkState(): LinkState {
    const ice = this.pc.iceConnectionState;
    const connection = (this.pc as { connectionState?: RTCPeerConnectionState }).connectionState;
    if (ice === 'failed' || connection === 'failed') return 'failed';
    if (ice === 'disconnected' || connection === 'disconnected') return 'disconnected';
    if ((ice === 'connected' || ice === 'completed') && (connection === undefined || connection === 'connected')) return 'connected';
    return 'pending';
  }

  /**
   * Emits on a change of the folded state only: `connected` then `completed`, or the same fact reported by both state
   * properties, is one event. Any intermediate state (`checking`, `connecting`) resets it, so a restart that goes
   * through `checking` back to `connected` is reported again.
   */
  private linkChanged(): void {
    if (this.closed) return;
    const link = this.linkState();
    if (link === this.lastLink) return;
    this.lastLink = link;
    switch (link) {
      case 'connected':
        this.events.emit('iceConnected');
        break;
      case 'disconnected':
        this.events.emit('iceDisconnected');
        break;
      case 'failed':
        this.events.emit('iceFailed');
        break;
      case 'pending':
        break;
    }
  }

  /**
   * Selected candidate pair changed (e.g. after an ICE restart on a link that never dropped): media flows again.
   * Best effort: `sender.transport` is `null` until the first negotiation completes (so this is called after every
   * `setLocalDescription`/`setRemoteDescription`; it is idempotent) and Firefox does not implement it at all. On such
   * browsers the `iceconnectionstatechange` path is the only signal.
   */
  private watchSelectedPair(): void {
    const transport = this.transceiver.sender.transport?.iceTransport;
    if (!transport || transport === this.watchedTransport) return;
    if (this.watchedTransport) this.watchedTransport.onselectedcandidatepairchange = null;
    this.watchedTransport = transport;
    transport.onselectedcandidatepairchange = () => {
      if (this.closed) return;
      // Chrome selects the first pair while the state is still `checking`/`connecting` (before DTLS is up): that is not
      // "media flows". Only a pair change on a link that is healthy by both state properties (an ICE restart that kept
      // `connected`) counts; the state events report the real connection.
      if (this.linkState() !== 'connected') return;
      this.lastLink = 'connected';
      this.events.emit('iceConnected');
    };
  }

  get isICEConnected(): boolean {
    return !this.closed && this.linkState() === 'connected';
  }

  private restoreDirection(): void {
    if (this.directionBeforeOffer === undefined) return;
    try {
      this.transceiver.direction = this.directionBeforeOffer;
    } catch {
      /* transceiver stopped */
    }
    this.directionBeforeOffer = undefined;
  }

  async createOffer(options: { hold: boolean; iceRestart: boolean }): Promise<string> {
    if (this.closed) throw new MediaError('closed');
    // A second offer before the first was answered must not record the already changed direction as the old one.
    const freshDirection = this.directionBeforeOffer === undefined;
    this.directionBeforeOffer ??= this.transceiver.direction;
    this.transceiver.direction = options.hold ? 'sendonly' : 'sendrecv';
    const roundsBefore = this.gatheringRounds;
    try {
      const offer = await this.pc.createOffer(options.iceRestart ? { iceRestart: true } : undefined);
      await this.pc.setLocalDescription(offer);
    } catch (error) {
      if (freshDirection) this.restoreDirection();
      if (this.closed) throw new MediaError('closed');
      throw new MediaError('offerFailed', String(error));
    }
    this.watchSelectedPair();
    // The first offer and every ICE restart start a new gathering round; a plain re-offer reuses the candidates.
    const newRound = options.iceRestart || roundsBefore === 0;
    await this.waitForGathering(newRound ? roundsBefore : undefined, options.iceRestart && roundsBefore > 0);
    const local = this.pc.localDescription?.sdp;
    if (local === undefined) throw new MediaError('offerFailed', 'no local description');
    return local;
  }

  async setRemoteAnswer(answer: string, provisional: boolean): Promise<void> {
    if (this.closed) throw new MediaError('closed');
    const state = this.pc.signalingState;
    if (provisional && state !== 'have-local-offer' && state !== 'have-remote-pranswer') {
      // A late 18x after the final answer (or after a rollback) has nothing to apply to.
      this.log(`provisional answer ignored in ${state}`);
      return;
    }
    if (!provisional && answer === this.lastRemoteAnswer && state === 'stable') return;
    if (!sdp.hasAudio(answer)) throw new MediaError('invalidRemoteSDP', 'no audio m-line');
    // Gateways (FreeSWITCH) may answer a bundled offer without the BUNDLE group; `max-bundle` refuses such an answer.
    const local = this.pc.localDescription;
    const applied = local ? sdp.restoringBundle(answer, local.sdp) : answer;
    try {
      await this.pc.setRemoteDescription({ type: provisional ? 'pranswer' : 'answer', sdp: applied });
    } catch (error) {
      if (this.closed) throw new MediaError('closed');
      if (provisional) {
        // Early media is a courtesy; the 2xx will carry the final answer (iOS parity: it ignores early SDP failures).
        this.log('provisional answer rejected, waiting for the final one', error);
        return;
      }
      throw new MediaError('invalidRemoteSDP', String(error));
    }
    this.watchSelectedPair();
    if (!provisional) {
      this.lastRemoteAnswer = answer;
      this.directionBeforeOffer = undefined;
    }
    this.lastRemoteUfrag = sdp.iceUfrag(answer);
  }

  /** Rolls back from `have-local-offer` or `have-remote-offer` only (never `have-remote-pranswer` or `stable`). */
  async rollback(): Promise<void> {
    if (this.closed) return;
    await this.rollbackPending();
    this.restoreDirection();
  }

  private async rollbackPending(only?: RTCSignalingState): Promise<void> {
    const state = this.pc.signalingState;
    if (state !== 'have-local-offer' && state !== 'have-remote-offer') return;
    if (only !== undefined && state !== only) return;
    try {
      await this.pc.setLocalDescription({ type: 'rollback' });
    } catch (error) {
      this.log('rollback failed, the peer connection stays as it is', error);
    }
  }

  async createAnswer(remoteOffer: string): Promise<string> {
    if (this.closed) throw new MediaError('closed');
    if (!sdp.hasAudio(remoteOffer)) throw new MediaError('invalidRemoteSDP', 'no audio m-line');
    const remoteUfrag = sdp.iceUfrag(remoteOffer);
    const newRound = this.lastRemoteUfrag === undefined || remoteUfrag !== this.lastRemoteUfrag;
    const roundsBefore = this.gatheringRounds;
    const hadLocalOffer = this.pc.signalingState === 'have-local-offer';
    let adoption: { orphan: RTCRtpTransceiver; associated: RTCRtpTransceiver } | undefined;
    try {
      await this.pc.setRemoteDescription({ type: 'offer', sdp: remoteOffer });
      // A remote offer in have-local-offer rolls our offer back implicitly (glare): its direction change is stale.
      if (hadLocalOffer) this.restoreDirection();
      adoption = await this.adoptAssociatedTransceiverIfNeeded();
      const answer = await this.pc.createAnswer();
      await this.pc.setLocalDescription(answer);
    } catch (error) {
      // Leave have-remote-offer, or every later offer fails with InvalidStateError.
      // Only the remote offer we applied: a failed SRD in have-local-offer leaves our own pending offer alone.
      if (!this.closed) await this.rollbackPending('have-remote-offer');
      if (this.closed) throw new MediaError('closed');
      throw error instanceof MediaError ? error : new MediaError('answerFailed', String(error));
    }
    if (adoption) {
      // Only now: a failed answer rolls the remote offer back and our own transceiver must still be alive then.
      try {
        adoption.orphan.stop();
      } catch {
        /* already stopped */
      }
      this.transceiver = adoption.associated;
    }
    this.watchSelectedPair();
    this.lastRemoteUfrag = remoteUfrag;
    await this.waitForGathering(newRound ? roundsBefore : undefined, newRound && roundsBefore > 0);
    const local = this.pc.localDescription?.sdp;
    if (local === undefined) throw new MediaError('answerFailed', 'no local description');
    return local;
  }

  /**
   * When this session answers before it ever offered, the browser may create a fresh recvonly transceiver for the
   * remote m-line instead of associating ours. Move our track onto that transceiver (same codec preferences) so the
   * answer is sendrecv and later offers carry a single audio section; the orphan is stopped once the answer is set.
   */
  private async adoptAssociatedTransceiverIfNeeded(): Promise<{ orphan: RTCRtpTransceiver; associated: RTCRtpTransceiver } | undefined> {
    if (this.transceiver.mid !== null) return undefined;
    const associated = this.pc.getTransceivers().find((t) => t.mid !== null && t !== this.transceiver && t.receiver.track.kind === 'audio');
    if (!associated) return undefined;
    this.applyCodecPreferences(associated);
    try {
      await associated.sender.replaceTrack(this.track);
    } catch (error) {
      this.log('replaceTrack on the adopted transceiver failed', error);
      throw new MediaError('answerFailed', `replaceTrack: ${String(error)}`);
    }
    associated.direction = 'sendrecv';
    return { orphan: this.transceiver, associated };
  }

  /** The capture device in use (`null` = system default). */
  get inputDeviceId(): string | null {
    return this.currentInputId;
  }

  async setMuted(muted: boolean): Promise<void> {
    this.micClosed = muted;
    this.track.enabled = !muted;
  }

  /** Serialised: concurrent switches run one after another, the last one wins. */
  setInputDevice(deviceId: string | null): Promise<void> {
    if (this.closed) return Promise.reject(new MediaError('closed'));
    const run = this.mediaOps.then(() => this.switchInput(deviceId));
    this.mediaOps = run.catch(() => {});
    return run;
  }

  /**
   * Gets the new capture stream, swaps the track on the sender (`replaceTrack`: no renegotiation, the DTMF sender and the
   * SDP stay), then retires the old track. Until `replaceTrack` has succeeded nothing about the call changed, so every
   * failure leaves the old track live. The mute/hold state is applied to the new track before it can send a sample and
   * once more after the swap (a `setMuted` during the await went to the old track).
   */
  private async switchInput(deviceId: string | null): Promise<void> {
    if (this.closed) throw new MediaError('closed');
    const acquire = this.deps.acquireMicrophone;
    if (!acquire) throw new MediaError('microphoneUnavailable', 'switching the microphone is not available');
    const stream = await acquire(deviceId);
    const stopNew = (): void => {
      stopTracks(stream);
    };
    const next = stream.getAudioTracks()[0];
    if (!next) {
      stopNew();
      throw new MediaError('microphoneUnavailable', 'the new microphone stream has no audio track');
    }
    if (this.closed) {
      stopNew();
      throw new MediaError('closed');
    }
    next.enabled = !this.micClosed;
    try {
      await this.transceiver.sender.replaceTrack(next);
    } catch (error) {
      stopNew();
      if (this.closed) throw new MediaError('closed');
      throw new MediaError('inputSwitchFailed', `replaceTrack: ${String(error)}`);
    }
    if (this.closed) {
      stopNew();
      throw new MediaError('closed');
    }
    next.enabled = !this.micClosed;
    const old = this.track;
    const oldStream = this.liveStream;
    this.removeTrackHandlers(old);
    this.track = next;
    this.liveStream = stream;
    this.currentInputId = deviceId;
    this.installTrackHandlers(next);
    stopTracks(oldStream);
    old.stop();
  }

  async setOutputDevice(deviceId: string | null): Promise<void> {
    if (this.closed) throw new MediaError('closed');
    const output = this.deps.audioOutput;
    if (!output.setSinkId) throw new MediaError('outputUnsupported', 'this audio output cannot be redirected');
    await output.setSinkId(deviceId);
  }

  async resumeAudio(): Promise<void> {
    if (this.closed) return;
    await this.deps.audioOutput.resume?.();
  }

  /**
   * Serialised per session. `insertDTMF` replaces the sender's tone buffer, so each call waits until the browser
   * reports the buffer drained (`ontonechange` with an empty tone) before the next one inserts; the wait is capped by
   * a timeout derived from the digits in case the event never comes.
   */
  sendDTMF(digits: string): Promise<void> {
    if (this.closed) return Promise.reject(new MediaError('closed'));
    const tones = digits.toUpperCase();
    if (!DTMF_PATTERN.test(tones)) {
      return Promise.reject(new MediaError('invalidDigits', 'DTMF accepts 0-9, A-D, #, * and ,'));
    }
    const run = this.dtmfQueue.then(() => this.insertTones(tones));
    this.dtmfQueue = run.catch(() => {});
    return run;
  }

  private async insertTones(tones: string): Promise<void> {
    if (this.closed) throw new MediaError('closed');
    const dtmf = this.transceiver.sender.dtmf;
    if (!dtmf) throw new MediaError('dtmfUnavailable');
    await this.waitUntilDTMFReady(dtmf);
    if (this.closed) throw new MediaError('closed');
    if (!dtmf.canInsertDTMF) throw new MediaError('dtmfUnavailable');
    let timeout = DTMF_TIMEOUT_MARGIN;
    for (const tone of tones) timeout += tone === ',' ? DTMF_COMMA_PAUSE : DTMF_DURATION + DTMF_GAP;
    const timer = new AbortController();
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: MediaError): void => {
        if (this.cancelDtmf !== cancel) return;
        this.cancelDtmf = undefined;
        dtmf.ontonechange = null;
        timer.abort();
        if (error) reject(error);
        else resolve();
      };
      const cancel = (): void => finish(new MediaError('closed'));
      this.cancelDtmf = cancel;
      dtmf.ontonechange = (event) => {
        if (event.tone === '') finish();
      };
      try {
        dtmf.insertDTMF(tones, DTMF_DURATION, DTMF_GAP);
      } catch {
        finish(new MediaError('dtmfUnavailable'));
        return;
      }
      this.deps.clock.sleep(timeout, timer.signal).then(() => finish(), () => {});
    });
  }

  /**
   * `canInsertDTMF` turns true only once the DTLS transport is up, which is after ICE connects and after the answer (the app
   * sees `callDidConnect`). Digits pressed in that window wait for it instead of failing; a connection that is up but still
   * cannot send DTMF (telephone-event not negotiated) fails at once.
   */
  private async waitUntilDTMFReady(dtmf: RTCDTMFSender): Promise<void> {
    let waited = 0;
    while (!dtmf.canInsertDTMF && !this.closed && waited < DTMF_READY_TIMEOUT) {
      const state = this.pc.connectionState as RTCPeerConnectionState | undefined;
      if (state !== 'new' && state !== 'connecting') return;
      await this.deps.clock.sleep(DTMF_READY_POLL);
      waited += DTMF_READY_POLL;
    }
  }

  async stats(): Promise<MediaStats> {
    if (this.closed) return emptyMediaStats();
    let report: RTCStatsReport;
    try {
      report = await this.pc.getStats();
    } catch (error) {
      // Typically `InvalidStateError` from a peer connection that was closed meanwhile.
      this.log('getStats failed', error);
      return this.lastStats ? { ...this.lastStats } : emptyMediaStats();
    }
    const stats = emptyMediaStats();
    const byId = new Map<string, Record<string, unknown>>();
    report.forEach((value: unknown, key: string) => byId.set(key, value as Record<string, unknown>));
    const codecs = new Map<string, string>();
    const pairs: Array<Record<string, unknown>> = [];
    let selectedPairId: string | undefined;
    for (const [id, s] of byId) {
      switch (s['type']) {
        case 'codec': {
          const mime = str(s['mimeType']);
          if (mime) codecs.set(id, mime);
          break;
        }
        case 'transport':
          selectedPairId ??= str(s['selectedCandidatePairId']);
          break;
        case 'candidate-pair':
          pairs.push(s);
          break;
        default:
          break;
      }
    }
    for (const s of byId.values()) {
      const kind = str(s['kind']) ?? str(s['mediaType']);
      switch (s['type']) {
        case 'inbound-rtp': {
          if (kind !== 'audio') break;
          stats.packetsReceived = num(s['packetsReceived']) ?? 0;
          stats.packetsLost = num(s['packetsLost']) ?? 0;
          stats.bytesReceived = num(s['bytesReceived']) ?? 0;
          const jitter = num(s['jitter']);
          if (jitter !== undefined) stats.jitterMs = jitter * 1000;
          const level = num(s['audioLevel']);
          if (level !== undefined) stats.audioLevelIn = level;
          const codecId = str(s['codecId']);
          if (codecId !== undefined) stats.codec = codecs.get(codecId);
          break;
        }
        case 'outbound-rtp':
          if (kind === 'audio') stats.packetsSent = num(s['packetsSent']) ?? 0;
          break;
        case 'remote-inbound-rtp': {
          if (kind !== 'audio') break;
          const rtt = num(s['roundTripTime']);
          if (rtt !== undefined) stats.rttMs = rtt * 1000;
          break;
        }
        default:
          break;
      }
    }
    // Active pair: the transport's selected pair (Chrome, Safari), `selected` (Firefox), else a nominated succeeded
    // one. A merely `nominated` pair can be a stale one from before a network change.
    const pair =
      (selectedPairId !== undefined ? byId.get(selectedPairId) : undefined) ??
      pairs.find((p) => p['selected'] === true) ??
      pairs.find((p) => p['nominated'] === true && p['state'] === 'succeeded');
    if (pair) {
      const localId = str(pair['localCandidateId']);
      const type = localId !== undefined ? str(byId.get(localId)?.['candidateType']) : undefined;
      if (type !== undefined) stats.candidateType = type;
      const current = num(pair['currentRoundTripTime']);
      if (stats.rttMs === undefined && current !== undefined) stats.rttMs = current * 1000;
    }
    this.lastStats = stats;
    return { ...stats };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.pc.oniceconnectionstatechange = null;
    this.pc.onconnectionstatechange = null;
    this.pc.onicegatheringstatechange = null;
    this.pc.ontrack = null;
    if (this.watchedTransport) this.watchedTransport.onselectedcandidatepairchange = null;
    this.watchedTransport = undefined;
    this.removeTrackHandlers(this.track);
    this.cancelDtmf?.();
    this.wakeGatheringWaiters();
    this.pc.close();
    stopTracks(this.deps.microphone);
    stopTracks(this.liveStream);
    this.deps.audioOutput.detach();
    this.events.emit('closed');
    this.events.finish();
  }

  private wakeGatheringWaiters(): void {
    const waiters = [...this.gatheringWaiters];
    this.gatheringWaiters.clear();
    for (const wake of waiters) wake();
  }

  /**
   * Waits for ICE gathering to complete (no trickle ICE in this SDK), driven by `icegatheringstatechange` with the
   * configured timeout from the injected clock as the only timer (no polling). With `newRoundAfter` set, a new gathering
   * round must have started since that count: right after `setLocalDescription` the state can still read `complete`
   * from the previous round, which would return a restart SDP without candidates.
   *
   * `restartGrace`: some browsers keep the candidates and never start a new round for an ICE restart that reuses the
   * transport. If no round starts within `RESTART_GATHERING_GRACE` and the state is `complete`, that state is accepted
   * instead of burning the whole timeout (the call would otherwise sit silent for 3 s on every such restart).
   * Throws `closed` as soon as the session is closed.
   */
  private async waitForGathering(newRoundAfter: number | undefined, restartGrace: boolean): Promise<void> {
    const timers = new AbortController();
    let timedOut = false;
    let graceOver = false;
    const wake = (): void => this.wakeGatheringWaiters();
    this.deps.clock.sleep(this.configuration.gatheringTimeout, timers.signal).then(() => {
      timedOut = true;
      wake();
    }, () => {});
    if (restartGrace) {
      this.deps.clock.sleep(RESTART_GATHERING_GRACE, timers.signal).then(() => {
        graceOver = true;
        wake();
      }, () => {});
    }
    try {
      for (;;) {
        if (this.closed) throw new MediaError('closed');
        const newRoundSeen = newRoundAfter === undefined || this.gatheringRounds > newRoundAfter;
        if (this.pc.iceGatheringState === 'complete' && (newRoundSeen || graceOver)) return;
        if (timedOut) return;
        await new Promise<void>((resolve) => this.gatheringWaiters.add(resolve));
      }
    } finally {
      timers.abort();
    }
  }
}

/** Creates sessions on the browser's WebRTC; `deps` exist so tests can substitute fakes. */
export class WebRTCMediaFactory {
  constructor(
    private readonly overrides: {
      createPeerConnection?: WebRTCMediaSessionDeps['createPeerConnection'];
      getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
      audioOutput?: () => AudioOutput;
      clock?: Clock;
      getReceiverCodecs?: WebRTCMediaSessionDeps['getReceiverCodecs'];
      /** Capture device of the call (`getUserMedia` `deviceId: { exact }`); the system default when absent. */
      inputDeviceId?: string | undefined;
      /** Output device for the remote audio; the system default when absent. */
      outputDeviceId?: string | undefined;
      /** Remote audio was refused by the autoplay policy (in addition to the session's `playbackBlocked` event). */
      onPlaybackBlocked?: (error: unknown) => void;
      log?: WebRTCMediaSessionDeps['log'];
    } = {},
  ) {}

  private pendingMicrophone: { stream: MediaStream; deviceId: string | null } | undefined;
  private inFlightPreflight: Promise<void> | undefined;
  /** Bumped by every `preflight` and `cancelPreflight`; a stream that arrives for an older value is discarded. */
  private generation = 0;

  /** `deviceId` `null`/`undefined`: the system default; otherwise exactly that device (no fallback here). */
  private async acquireMicrophone(deviceId?: string | null): Promise<MediaStream> {
    const getUserMedia = this.overrides.getUserMedia ?? defaultGetUserMedia;
    try {
      return await getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, ...(deviceId ? { deviceId: { exact: deviceId } } : {}) },
      });
    } catch (error) {
      if (error instanceof MediaError) throw error;
      const name = error instanceof Error ? error.name : '';
      const message = `${name || 'Error'}: ${error instanceof Error ? error.message : String(error)}`;
      // SecurityError (insecure context, permissions policy) is a denial from the user's point of view too, but the
      // original name stays in the message so it can be told apart.
      if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
        throw new MediaError('microphoneDenied', message);
      }
      // NotFoundError, NotReadableError, OverconstrainedError, AbortError, anything else: no usable microphone.
      throw new MediaError('microphoneUnavailable', message);
    }
  }

  /**
   * The microphone for a new call: the configured device, or the system default when the configured one no longer
   * exists (device ids change when site data is cleared, in private windows, after the device was unplugged). A refused
   * permission or a busy device is not a reason to switch devices and still fails.
   */
  private async acquireConfiguredMicrophone(): Promise<{ stream: MediaStream; deviceId: string | null }> {
    const configured = this.overrides.inputDeviceId || null;
    if (configured === null) return { stream: await this.acquireMicrophone(null), deviceId: null };
    try {
      return { stream: await this.acquireMicrophone(configured), deviceId: configured };
    } catch (error) {
      if (!(error instanceof MediaError && error.kind === 'microphoneUnavailable' && /^(OverconstrainedError|NotFoundError)\b/.test(error.message))) {
        throw error;
      }
      this.overrides.log?.('the configured microphone was not found, using the system default', error);
      return { stream: await this.acquireMicrophone(null), deviceId: null };
    }
  }

  async preflight(): Promise<void> {
    this.cancelPreflight();
    const generation = this.generation;
    const attempt = (async () => {
      const acquired = await this.acquireConfiguredMicrophone();
      if (generation !== this.generation) {
        // Cancelled or superseded while the permission prompt was open: a late grant must not keep the mic live.
        stopTracks(acquired.stream);
        throw new MediaError('closed', 'preflight cancelled');
      }
      this.pendingMicrophone = acquired;
    })();
    this.inFlightPreflight = attempt;
    try {
      await attempt;
    } finally {
      if (this.inFlightPreflight === attempt) this.inFlightPreflight = undefined;
    }
  }

  cancelPreflight(): void {
    this.generation += 1;
    const pending = this.pendingMicrophone;
    this.pendingMicrophone = undefined;
    stopTracks(pending?.stream);
  }

  async makeSession(configuration: MediaConfiguration): Promise<MediaSession> {
    // A preflight still waiting for the prompt: use its result rather than asking the user a second time.
    if (this.inFlightPreflight) await this.inFlightPreflight.catch(() => {});
    let acquired = this.pendingMicrophone;
    this.pendingMicrophone = undefined;
    if (acquired && !isLive(acquired.stream)) {
      // Unplugged or revoked since the preflight: ask again instead of building a call on a dead track.
      stopTracks(acquired.stream);
      acquired = undefined;
    }
    acquired ??= await this.acquireConfiguredMicrophone();
    const microphone = acquired.stream;
    let session: WebRTCMediaSession;
    try {
      session = new WebRTCMediaSession(configuration, {
        createPeerConnection: this.overrides.createPeerConnection ?? ((c) => new RTCPeerConnection(c)),
        microphone,
        inputDeviceId: acquired.deviceId,
        acquireMicrophone: (id) => this.acquireMicrophone(id),
        outputDeviceId: this.overrides.outputDeviceId,
        audioOutput: this.overrides.audioOutput?.() ?? new HTMLAudioOutput(this.overrides.onPlaybackBlocked),
        clock: this.overrides.clock ?? new SystemClock(),
        getReceiverCodecs: this.overrides.getReceiverCodecs ?? defaultReceiverCodecs,
        log: this.overrides.log,
      });
    } catch (error) {
      stopTracks(microphone);
      throw error;
    }
    return session;
  }
}

function isLive(stream: MediaStream): boolean {
  const track = stream.getAudioTracks()[0];
  return track !== undefined && track.readyState === 'live';
}

function defaultGetUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream> {
  const devices = (globalThis as { navigator?: Navigator }).navigator?.mediaDevices;
  // `mediaDevices` is undefined outside secure contexts (plain http) and in some embedded webviews.
  if (!devices || typeof devices.getUserMedia !== 'function') {
    return Promise.reject(new MediaError('microphoneUnavailable', 'microphone access needs HTTPS'));
  }
  return devices.getUserMedia(constraints);
}

function defaultReceiverCodecs(): RTCRtpCodec[] | undefined {
  try {
    return (globalThis as { RTCRtpReceiver?: typeof RTCRtpReceiver }).RTCRtpReceiver?.getCapabilities?.('audio')?.codecs;
  } catch {
    return undefined;
  }
}
