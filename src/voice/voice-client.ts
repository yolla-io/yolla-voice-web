//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

import { type Clock, SystemClock } from '../common/clock';
import type { MediaSessionFactory } from '../media';
import { makeMediaConfiguration } from '../media';
import { HTMLAudioOutput, WebRTCMediaFactory } from '../media';
import { AudioToneGenerator, type TonePlayer } from '../media';
import { type SIPCallSession, type SIPCallSessionDelegate } from '../sip';
import { makeConfiguration } from '../sip';
import { SIPUserAgent, type SIPUserAgentEvent } from '../sip';
import { SIPError } from '../sip';
import { ComponentLogger, type Logger } from '../sip/logger';
import { NameAddr, SIPURI } from '../sip';
import { SystemRandom } from '../sip/random';
import type { Call } from './call';
import { createCall } from './call';
import { CallEngine } from './call-engine';
import { type CallTonesConfig, defaultCallTones } from './call-tones';
import { type CallToken, assertSIPUsers, parseCallToken, sipUser } from './call-token';
import { DeviceIdentity } from './device-identity';
import { VoiceError } from './error';
import type { EnvironmentProbe, VoiceClientInternals } from './internal';
import { takeInternals } from './internals-registry';
import { RingBufferLogger, isExportableLogger } from './logging';
import { zipSingleFile } from './log-archive';
import { type NetworkInterfaceKind, BrowserNetworkMonitor, preferredInterface } from './network-monitor';
import { APIClient } from './network/api-client';
import { currentEnvironment, makeDeviceInfo } from './network/device-info';
import { DefaultGatewayNetwork, DefaultLogsNetwork, DefaultStatsNetwork, type Gateway } from './network/requests';
import { CallStatsReporter } from './stats/stats-reporter';
import type { AudioDevice, CallDelegate, CallerID } from './types';
import { detectBrowser, makeUserAgent } from './user-agent-string';
import * as Errors from './error-mapping';

declare const __YOLLA_PLATFORM_API_URL__: string | undefined;

const BUILT_PLATFORM_API_URL = typeof __YOLLA_PLATFORM_API_URL__ === 'string' ? __YOLLA_PLATFORM_API_URL__ : undefined;
const PLATFORM_API_URL = BUILT_PLATFORM_API_URL ?? 'https://platform.yolla.io/api';

/** Options of a `VoiceClient`. Every field is optional: `new VoiceClient()` works as it is. */
export interface VoiceClientConfiguration {
  /** Describes your app in the SIP `User-Agent` and in the platform's device record. All fields are optional. */
  app?: { name?: string; version?: string; build?: string; bundleId?: string };
  /**
   * Devices for the next calls (ids from `listAudioDevices()`). A microphone that no longer exists (device ids change when
   * site data is cleared or the device is unplugged) is replaced by the system default and `call.inputDeviceId` is then
   * `null`; a refused permission still fails `connect` with `microphone_denied`. An output device the browser cannot
   * select (see `supportsOutputDeviceSelection`) is logged and ignored. Omitted: the system defaults.
   */
  audio?: { inputDeviceId?: string; outputDeviceId?: string };
  /**
   * A device was plugged in or removed (`navigator.mediaDevices` `devicechange`): refresh your pickers with
   * `listAudioDevices()`. Removed by `dispose()`. An exception thrown here is logged.
   */
  onAudioDevicesChanged?: () => void;
}

/** Options of one `VoiceClient.connect` call. */
export interface ConnectOptions {
  /** Receives the call's events (the `Call` is also the argument of every callback). */
  delegate?: CallDelegate;
  /**
   * Aborting cancels the attempt while `connect` is still pending: before the INVITE is built nothing is sent; after it
   * was sent the call is cancelled (CANCEL) and `connect` rejects with `cancelled`. Once `connect` has resolved the
   * signal has no effect: use `call.hangup()`.
   */
  signal?: AbortSignal;
}

type TonePlayerLike = TonePlayer & { unlock?(): void; dispose?(): Promise<void> | void };

/**
 * Places calls through the Yolla platform. One call at a time: `connect` while another is active rejects with
 * `call_in_progress`. Keep the client for the life of the page.
 *
 * Requirements: a page served over HTTPS (a secure context), and a browser with WebRTC. Call `connect` from a user gesture (click, key press): browsers allow the microphone prompt and audio
 * playback only after one. If playback is still blocked the delegate's `callAudioPlaybackBlocked` fires; call
 * `call.resumeAudio()` from a gesture then.
 */
export class VoiceClient {
  readonly #configuration: Readonly<VoiceClientConfiguration>;
  // ES private fields: the bearer token lives in the user agent and the stats reporter below; none of it is reachable
  // through property enumeration, `JSON.stringify`, `console.log` or the public types.
  readonly #internals: VoiceClientInternals;
  readonly #clock: Clock;
  readonly #now: () => number;
  readonly #logger: Logger;
  readonly #log: ComponentLogger;
  readonly #mediaFactory: MediaSessionFactory;
  readonly #tonePlayer: TonePlayerLike;
  readonly #identity: DeviceIdentity;
  readonly #userAgentString: string;
  readonly #tones: CallTonesConfig;
  readonly #platformURL: string;
  #apiClient: APIClient | undefined;
  #logsUpload: Promise<void> | undefined;
  #current: { call: Call; engine: CallEngine } | undefined;
  #connecting: Promise<Call> | undefined;
  #userAgent: SIPUserAgent | undefined;
  #watchers = new Map<SIPUserAgent, AsyncIterator<SIPUserAgentEvent>>();
  /** User agents of ended calls whose INVITE is not over at the gateway yet. */
  #settling = new Set<SIPUserAgent>();
  #connectAbort: AbortController | undefined;
  #pageEvents: EventTarget | undefined;
  readonly #onPageHide = (): void => this.#handlePageHide();
  #deviceEvents: { removeEventListener?: (type: string, listener: () => void) => void } | undefined;
  readonly #onDeviceChange = (): void => {
    try {
      this.#configuration.onAudioDevicesChanged?.();
    } catch (error) {
      this.#log.warning(() => `onAudioDevicesChanged threw: ${error instanceof Error ? error.name : typeof error}`);
    }
  };

  /** Creates the client; nothing is opened or sent until `connect`. */
  constructor(configuration: VoiceClientConfiguration = {}) {
    const internals = takeInternals(configuration);
    this.#configuration = configuration;
    this.#internals = internals;
    this.#clock = internals.clock ?? new SystemClock();
    this.#now = internals.now ?? Date.now;
    this.#logger = internals.logger ?? new RingBufferLogger();
    this.#log = new ComponentLogger(this.#logger, 'VoiceClient', 'YollaVoiceSDK');
    this.#mediaFactory =
      internals.mediaFactory ??
      new WebRTCMediaFactory({
        inputDeviceId: configuration.audio?.inputDeviceId,
        outputDeviceId: configuration.audio?.outputDeviceId,
        log: mediaLog(this.#logger),
      });
    this.#tonePlayer = internals.tonePlayer ?? new AudioToneGenerator();
    this.#identity = internals.deviceIdentity ?? DeviceIdentity.shared;
    this.#tones = { ...defaultCallTones, ...internals.tones };
    this.#platformURL = internals.apiURL ?? PLATFORM_API_URL;
    const env = currentEnvironment();
    const browser = detectBrowser(env.userAgent, env.brands);
    this.#userAgentString = makeUserAgent({
      appName: configuration.app?.name ?? env.hostname ?? 'WebApp',
      appVersion: configuration.app?.version ?? '0',
      appBuild: configuration.app?.build,
      browser: browser.version ? `${browser.name} ${browser.version}` : browser.name,
    });
    this.#log.info(() => `start ${this.#userAgentString} instance=${this.#identity.deviceId}`);
    this.#watchDevices();
  }

  /** Whether the browser exposes `HTMLMediaElement.setSinkId`. Selecting a particular device may still fail. */
  static supportsOutputDeviceSelection(): boolean {
    return HTMLAudioOutput.supportsSinkId();
  }

  /**
   * The microphones and speakers the browser lists. Device IDs are scoped to the origin, and labels may be empty before
   * microphone access is granted. `isDefault` marks the `default` pseudo-device or the first device of its kind.
   * Both lists are empty if the browser cannot enumerate devices.
   */
  async listAudioDevices(): Promise<{ inputs: AudioDevice[]; outputs: AudioDevice[] }> {
    const result: { inputs: AudioDevice[]; outputs: AudioDevice[] } = { inputs: [], outputs: [] };
    try {
      const mediaDevices = (this.#internals.environment ?? globalThis).navigator?.mediaDevices;
      if (typeof mediaDevices?.enumerateDevices !== 'function') return result;
      const all = await mediaDevices.enumerateDevices();
      for (const [kind, list] of [['audioinput', result.inputs], ['audiooutput', result.outputs]] as const) {
        const own = all.filter((d) => d.kind === kind);
        const hasDefaultEntry = own.some((d) => d.deviceId === 'default');
        own.forEach((d, i) => {
          list.push({
            deviceId: d.deviceId,
            label: d.label,
            kind: kind === 'audioinput' ? 'input' : 'output',
            isDefault: hasDefaultEntry ? d.deviceId === 'default' : i === 0,
          });
        });
      }
    } catch (error) {
      this.#log.warning(() => `listAudioDevices failed: ${String(error)}`);
      return { inputs: [], outputs: [] };
    }
    return result;
  }

  #watchDevices(): void {
    if (!this.#configuration.onAudioDevicesChanged) return;
    try {
      const target = (this.#internals.environment ?? globalThis).navigator?.mediaDevices;
      if (typeof target?.addEventListener !== 'function') return;
      target.addEventListener('devicechange', this.#onDeviceChange);
      this.#deviceEvents = target;
    } catch (error) {
      this.#log.warning(() => `devicechange not observed: ${String(error)}`);
    }
  }

  #unwatchDevices(): void {
    try {
      this.#deviceEvents?.removeEventListener?.('devicechange', this.#onDeviceChange);
    } catch {
      /* nothing to release */
    }
    this.#deviceEvents = undefined;
  }

  /** The call in progress, or `undefined`. An ended call's `callDidDisconnect` may arrive after this has turned `undefined`. */
  get activeCall(): Call | undefined {
    return this.#current?.call;
  }

  /**
   * Places the call the token was issued for. The destination (`to`), the caller id (`cli`) and the call id (`jti`) are
   * read from the token payload (not verified); the token goes to the platform and the gateway as a bearer credential.
   * The caller's number (`cli`) is the SIP user of the call: a token without one (no `cli`, or `anonymous`) is an
   * `invalid_token`.
   *
   * Resolves with the `Call` once the call has been placed: the connection to the gateway is up and the call request
   * was sent. The call is then ringing or about to ring, not answered:
   * follow it through the delegate. The same `Call` is the first argument of every delegate callback, so a delegate
   * may use it before this promise settles.
   *
   * Rejects with a `VoiceError`: `call_token_required`/`invalid_token`, `insecure_context`/`unsupported_environment` (checked before any network or prompt), `call_in_progress`,
   * `microphone_denied`, `cancelled` (the `signal` aborted or `disconnect()` ran), or the platform's/gateway's refusal.
   * Call it from a user gesture.
   */
  async connect(callToken: string, options: ConnectOptions = {}): Promise<Call> {
    this.#tonePlayer.unlock?.(); // synchronously, still inside the user gesture (iOS Safari starts audio only then)
    const token = parseCallToken(callToken);
    assertSIPUsers(token);
    this.#assertEnvironment();
    if (this.#connecting) throw Errors.callInProgress();
    const attempt = this.#placeCall(token, options);
    this.#connecting = attempt;
    const clear = (): void => {
      if (this.#connecting === attempt) this.#connecting = undefined;
    };
    attempt.then(clear, clear);
    return attempt;
  }

  /**
   * Ends the active call and drops the signalling connection. A `connect()` still pending is cancelled and awaited first
   * (its error is swallowed), so `connect()` may be called again as soon as this resolves. Ringback stops at once; the end tone that follows a
   * hang-up of a connected call plays to its end.
   */
  async disconnect(): Promise<void> {
    this.#connectAbort?.abort();
    const pending = this.#connecting;
    if (pending) await pending.catch(() => {});
    const active = this.#current;
    this.#tonePlayer.stop(); // silences ringback now; the end tone the engine plays after the hang-up comes later and is not cut
    try {
      if (active) await active.call.hangup();
    } finally {
      this.#current = undefined;
      await this.#stopUserAgent();
      await Promise.all([...this.#settling].map((ua) => ua.stop().catch(() => {})));
      this.#mediaFactory.cancelPreflight?.();
    }
  }

  /**
   * `disconnect()` plus releasing what the client keeps for the page: the tone player's audio context and the page
   * listeners. Call it when the client is no longer needed (single-page app teardown).
   */
  async dispose(): Promise<void> {
    try {
      await this.disconnect();
    } finally {
      this.#removePageListener();
      this.#unwatchDevices();
      try {
        await this.#tonePlayer.dispose?.();
      } catch (error) {
        this.#log.warning(() => `tone player dispose failed: ${String(error)}`);
      }
    }
  }

  // MARK: Environment

  #assertEnvironment(): void {
    const env: EnvironmentProbe = this.#internals.environment ?? (globalThis);
    if (env.isSecureContext === false) throw Errors.insecureContext();
    if (typeof env.navigator?.mediaDevices?.getUserMedia !== 'function') throw Errors.unsupportedEnvironment('navigator.mediaDevices.getUserMedia');
    if (typeof env.RTCPeerConnection !== 'function') throw Errors.unsupportedEnvironment('RTCPeerConnection');
    if (typeof env.WebSocket !== 'function') throw Errors.unsupportedEnvironment('WebSocket');
    if (typeof env.fetch !== 'function' && !this.#internals.fetch) throw Errors.unsupportedEnvironment('fetch');
  }

  // MARK: Page lifecycle

  #addPageListener(): void {
    if (this.#pageEvents) return;
    const target = this.#internals.pageEvents ?? (typeof globalThis.addEventListener === 'function' ? globalThis : undefined);
    if (!target) return;
    target.addEventListener('pagehide', this.#onPageHide);
    this.#pageEvents = target;
  }

  #removePageListener(): void {
    this.#pageEvents?.removeEventListener('pagehide', this.#onPageHide);
    this.#pageEvents = undefined;
  }

  /** The page is going away: stop the user agent (hangs up or cancels the call, unregisters) without awaiting anything. */
  #handlePageHide(): void {
    this.#connectAbort?.abort();
    const ua = this.#userAgent;
    if (!ua) return;
    this.#log.info(() => 'pagehide: ending the call');
    // Before the (asynchronous) stop: the final report must leave while the document is still alive.
    this.#current?.engine.pageWillUnload();
    ua.stop().catch(() => {});
  }

  // MARK: Placing a call

  async #placeCall(token: CallToken, options: ConnectOptions): Promise<Call> {
    // The log is uploaded per call: lines of earlier calls (maybe placed under another token) never go with this one.
    if (isExportableLogger(this.#logger)) this.#logger.discard(this.#logger.cursor);
    const abort = new AbortController();
    this.#connectAbort = abort;
    const onCallerAbort = (): void => abort.abort();
    options.signal?.addEventListener('abort', onCallerAbort, { once: true });
    if (options.signal?.aborted) abort.abort();
    try {
      if (this.#current && this.#current.call.state !== 'disconnected') throw Errors.callInProgress();
      this.#log.info(() => `call ${token.id} to ${token.to} from ${token.callerID.kind === 'anonymous' ? 'anonymous' : 'verified'}`);
      this.#throwIfAborted(abort);
      try {
        await this.#preflight(abort.signal);
      } catch (error) {
        throw Errors.toVoiceError(error);
      }
      this.#throwIfAborted(abort);
      const gateway = await this.#fetchGateway(token, abort.signal);
      this.#throwIfAborted(abort);
      const ua = await this.#startUserAgent(token, gateway);
      try {
        this.#throwIfAborted(abort);
        return await this.#startCall(ua, token, gateway, options, abort.signal);
      } catch (error) {
        await this.#stopUserAgent(ua);
        throw error;
      }
    } catch (error) {
      this.#mediaFactory.cancelPreflight?.();
      throw Errors.toVoiceError(error);
    } finally {
      options.signal?.removeEventListener('abort', onCallerAbort);
      if (this.#connectAbort === abort) this.#connectAbort = undefined;
    }
  }

  #throwIfAborted(abort: AbortController): void {
    if (abort.signal.aborted) throw Errors.cancelled();
  }

  /** The browser cannot dismiss a permission prompt; stop waiting and discard any stream granted afterwards. */
  async #preflight(signal: AbortSignal): Promise<void> {
    if (signal.aborted) throw Errors.cancelled();
    let onAbort: (() => void) | undefined;
    const cancelled = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(Errors.cancelled());
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      await Promise.race([this.#mediaFactory.preflight?.(), cancelled]);
    } finally {
      if (onAbort) signal.removeEventListener('abort', onAbort);
    }
  }

  #platformClient(): APIClient {
    return (this.#apiClient ??= new APIClient({
      baseURL: this.#platformURL,
      clock: this.#clock,
      logger: this.#logger,
      ...(this.#internals.fetch ? { fetch: this.#internals.fetch } : {}),
    }));
  }

  /** `POST /v1/gateway`: once per call token, never cached (the answer belongs to the token's reseller and subject). */
  async #fetchGateway(token: CallToken, signal: AbortSignal): Promise<Gateway> {
    const network = this.#internals.gatewayNetwork ?? new DefaultGatewayNetwork(this.#platformClient());
    const kind = await this.#currentNetworkKind();
    const device = makeDeviceInfo({
      deviceId: this.#identity.deviceId,
      network: kind,
      app: { version: this.#configuration.app?.version, build: this.#configuration.app?.build, bundleId: this.#configuration.app?.bundleId },
    });
    return network.gateway(device, token.raw, signal);
  }

  /**
   * Sends this call's log to `POST /v1/logs` as a zip. One upload at a time; a failure is only logged and not retried:
   * the next call starts a fresh log.
   */
  #uploadLogs(bearer: string): void {
    const logger = this.#logger;
    if (this.#logsUpload || !isExportableLogger(logger)) return;
    const cursor = logger.cursor;
    const text = logger.text();
    if (text === '') return;
    const network = this.#internals.logsNetwork ?? new DefaultLogsNetwork(this.#platformClient());
    const now = new Date(this.#now());
    const stamp = now.toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
    const zip = zipSingleFile('yolla-voice-web.log', text, now);
    this.#logsUpload = network
      .upload(zip, `yolla-voice-web-${stamp}.zip`, this.#identity.deviceId, bearer)
      .then(
        () => {
          logger.discard(cursor);
          this.#log.info(() => 'logs uploaded');
        },
        (error: unknown) => this.#log.warning(() => `log upload failed: ${error instanceof VoiceError ? error.code : String(error)}`),
      )
      .finally(() => {
        this.#logsUpload = undefined;
      });
  }

  /** The interface in use right now, if the monitor reports one within 100 ms (it reports at start; the budget guards a monitor that never does). */
  async #currentNetworkKind(): Promise<NetworkInterfaceKind | undefined> {
    const monitor = (this.#internals.networkMonitorFactory ?? (() => new BrowserNetworkMonitor()))();
    monitor.start();
    const budget = new AbortController();
    try {
      const first = (async (): Promise<NetworkInterfaceKind | undefined> => {
        for await (const path of monitor.paths) return preferredInterface(path);
        return undefined;
      })();
      const timeout = this.#clock.sleep(100, budget.signal).then(
        () => undefined,
        () => undefined,
      );
      return await Promise.race([first, timeout]);
    } finally {
      budget.abort();
      monitor.stop();
    }
  }

  async #startUserAgent(token: CallToken, gateway: Gateway): Promise<SIPUserAgent> {
    await this.#stopUserAgent();
    const configuration = makeConfiguration({
      wssURL: gateway.sip.wssURL,
      domain: gateway.sip.domain,
      user: sipUser(token), // To, From and Contact of REGISTER, Contact of INVITE
      bearerToken: token.raw,
      userAgent: this.#userAgentString,
      register: this.#internals.register ?? true,
      instanceID: this.#identity.instanceID,
    });
    const transport = this.#internals.sipTransportFactory?.(gateway.sip.wssURL);
    const ua = new SIPUserAgent(configuration, {
      clock: this.#clock,
      random: this.#internals.random ?? new SystemRandom(),
      logger: this.#logger,
      ...(transport ? { transport } : {}),
    });
    try {
      await ua.start();
    } catch (error) {
      throw error instanceof SIPError ? Errors.fromSIP(error) : error;
    }
    this.#userAgent = ua;
    this.#watchTransport(ua);
    this.#addPageListener();
    return ua;
  }

  /** A signalling connection that came back after a loss makes the active call restart ICE. The loop ends with the user agent. */
  #watchTransport(ua: SIPUserAgent): void {
    const iterator = ua.events[Symbol.asyncIterator]();
    this.#watchers.set(ua, iterator);
    void (async () => {
      let lost = false;
      try {
        for (;;) {
          const next = await iterator.next();
          if (next.done || this.#userAgent !== ua) return;
          const event = next.value;
          if (event.type !== 'transportStateChanged') continue;
          if (event.state.kind === 'disconnected') {
            lost = true;
          } else if (event.state.kind === 'connected' && lost) {
            lost = false;
            const active = this.#current;
            if (active && (active.call.state === 'connected' || active.call.state === 'reconnecting')) active.engine.transportDidReconnect();
          }
        }
      } catch (error) {
        this.#log.warning(() => `transport watcher stopped: ${String(error)}`);
      } finally {
        this.#watchers.delete(ua);
      }
    })();
  }

  async #stopUserAgent(only?: SIPUserAgent): Promise<void> {
    const ua = this.#userAgent;
    if (!ua || (only && ua !== only)) {
      if (only && !ua) {
        await only.stop().catch(() => {});
        this.#endWatcher(only);
      }
      return;
    }
    this.#userAgent = undefined;
    this.#removePageListener();
    this.#endWatcher(ua);
    await ua.stop().catch(() => {});
  }

  /**
   * The call is over, so its user agent stops. A call the user hung up can end before its INVITE is over at the
   * gateway: the user agent then stays, apart from the client (the next call gets its own), until the INVITE is over,
   * because a late provisional still needs the CANCEL and a late answer its ACK and BYE.
   */
  async #releaseUserAgent(ua: SIPUserAgent): Promise<void> {
    if (this.#userAgent !== ua) {
      await this.#stopUserAgent(ua); // a newer call or `disconnect()` has taken it over
      return;
    }
    this.#userAgent = undefined;
    this.#removePageListener();
    this.#endWatcher(ua);
    this.#settling.add(ua);
    try {
      await ua.stopWhenCallSettles();
    } catch {
      /* the connection is closing anyway */
    } finally {
      this.#settling.delete(ua);
    }
  }

  #endWatcher(ua: SIPUserAgent): void {
    const iterator = this.#watchers.get(ua);
    this.#watchers.delete(ua);
    void iterator?.return?.().catch(() => {});
  }

  async #startCall(ua: SIPUserAgent, token: CallToken, gateway: Gateway, options: ConnectOptions, signal: AbortSignal): Promise<Call> {
    const delegate = options.delegate ?? {};
    // The tone player outlives calls: point it at this call's configured speaker (or back to the default).
    const outputDeviceId = this.#configuration.audio?.outputDeviceId;
    this.#tonePlayer.setOutputDevice?.(outputDeviceId ?? null)?.catch(() => {});
    const media = await this.#mediaFactory.makeSession(
      makeMediaConfiguration({
        iceServers: [...gateway.iceServers, ...(this.#internals.iceServers ?? [])],
        preferRelay: this.#internals.preferRelay ?? false,
      }),
    );
    if (signal.aborted) {
      await media.close().catch(() => {});
      throw Errors.cancelled();
    }
    let offer: string;
    try {
      offer = await media.createOffer({ hold: false, iceRestart: false });
    } catch (error) {
      await media.close().catch(() => {});
      throw Errors.toVoiceError(error);
    }
    if (signal.aborted) {
      await media.close().catch(() => {});
      throw Errors.cancelled(); // no INVITE has been built: nothing was sent
    }

    // From of the INVITE is the SIP user, the caller's number from the token (`cli`), as in the REGISTER; the gateway
    // takes the call id from the bearer token. To is the token's destination.
    const from = new NameAddr({ uri: new SIPURI({ user: sipUser(token), host: gateway.sip.domain }) });

    // Created before the INVITE: its creation instant is the call's start mark.
    const reporter = new CallStatsReporter({
      callID: token.id,
      bearer: token.raw,
      deviceId: this.#identity.deviceId,
      network: this.#internals.statsNetwork ?? new DefaultStatsNetwork(this.#platformClient()),
      clock: this.#clock,
      now: this.#now,
      logger: this.#logger,
      ...(this.#internals.statsWindow !== undefined ? { window: this.#internals.statsWindow } : {}),
    });

    // The INVITE goes out before the engine exists; an offer that arrives in between (a re-INVITE) is refused.
    // eslint-disable-next-line prefer-const -- assigned once, but read by the delegate below before that assignment
    let engine: CallEngine | undefined;
    const sipDelegate: SIPCallSessionDelegate = {
      didReceiveOffer: (_session, sdp) => {
        if (!engine) throw SIPError.invalidState('no call');
        return engine.answerRemoteOffer(sdp);
      },
    };
    let session: SIPCallSession;
    try {
      session = await ua.invite({
        to: new SIPURI({ user: token.to, host: gateway.sip.domain }),
        from,
        offer,
        delegate: sipDelegate,
        signal,
      });
    } catch (error) {
      await media.close().catch(() => {});
      throw Errors.toVoiceError(error);
    }
    if (signal.aborted) {
      // Aborted while the INVITE was going out: cancel it and release the media.
      // CANCEL is not awaited: it settles only with the gateway's 487, and the caller is waiting for its rejection.
      session.cancel().catch(() => {});
      await media.close().catch(() => {});
      throw Errors.cancelled();
    }
    reporter.setSIPCallID(session.callID);

    const monitor = (this.#internals.networkMonitorFactory ?? (() => new BrowserNetworkMonitor()))();
    engine = new CallEngine({
      to: token.to,
      signaling: session,
      media,
      network: monitor,
      clock: this.#clock,
      logger: this.#logger,
      delegate,
      tones: this.#tones,
      tonePlayer: this.#tonePlayer,
      ...(this.#internals.engine ? { configuration: this.#internals.engine } : {}),
      statsSink: reporter,
      inputDeviceId: this.#configuration.audio?.inputDeviceId ?? null,
      outputDeviceId: outputDeviceId ?? null,
    });
    const call = createCall({ callID: token.id, to: token.to, from: token.callerID, engine });
    engine.attach(call);
    engine.start();
    this.#current = { call, engine };
    // A token call owns its user agent: the WebSocket closes when the call ends.
    void engine
      .waitUntilEnded()
      .then(async () => {
        if (this.#current?.call === call) this.#current = undefined;
        await this.#releaseUserAgent(ua);
        if (gateway.sendLogsAfterCall) this.#uploadLogs(token.raw); // the platform decides
      })
      .catch((error: unknown) => this.#log.warning(() => `stopping the user agent failed: ${String(error)}`));
    return call;
  }
}

/** The media layer's diagnostics go into the SDK log (and with it into the uploaded call log). */
function mediaLog(logger: Logger): (message: string, error?: unknown) => void {
  const log = new ComponentLogger(logger, 'Media', 'YollaVoiceSDK');
  const describe = (error: unknown): string =>
    error instanceof Error ? `${error.name}: ${error.message}` : typeof error === 'string' ? error : JSON.stringify(error);
  return (message, error) => log.info(() => (error === undefined ? message : `${message}: ${describe(error)}`));
}


export type { CallerID };
