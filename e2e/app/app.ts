// The page under test for Part 2: the BUILT public bundle (dist/index.js) driven like the example app drives it.
// Bundled by e2e/build.mjs into e2e/.build/app.js; `/dist/index.js` and `/media.js` stay URL imports served at run time.
import {
  type Call,
  type CallDelegate,
  type CallEndReason,
  type CallQualityWarning,
  type CallState,
  type ConnectOptions,
  VoiceClient,
  type VoiceClientConfiguration,
} from '/dist/index.js';
import type { VoiceClientInternals } from '../../src/voice/internal';

export interface ErrorInfo {
  code: string;
  message: string;
  sipStatus: number | undefined;
}

/** One delegate callback as the page recorded it. */
export interface AppEvent {
  name: string;
  at: number;
  early?: boolean;
  error?: ErrorInfo | undefined;
  state?: CallState;
  endReason?: CallEndReason | undefined;
  reason?: CallEndReason;
  current?: CallQualityWarning[];
  previous?: CallQualityWarning[];
}

export interface DTMFInsert {
  tones: string;
  duration: number | undefined;
  gap: number | undefined;
  at: number;
}

export type ConnectResult =
  | { call: { callID: string | undefined; to: string }; error?: undefined }
  | { call?: undefined; error: ErrorInfo | undefined };

/** What `catching` returns: the value, or the error described. */
export type Caught<T> = { value: T; error?: undefined } | { value?: undefined; error: ErrorInfo | undefined };

export interface App {
  events: AppEvent[];
  /** Every `new Audio()` the SDK made. */
  audios: HTMLAudioElement[];
  /** Every stream `getUserMedia` returned. */
  mics: MediaStream[];
  /** Every peer connection the SDK created, so a test can look at the sender's track. */
  pcs: RTCPeerConnection[];
  dtmfInserted: DTMFInsert[];
  client: VoiceClient | undefined;
  call: Call | undefined;
  supportsOutput: boolean;
  create(config?: VoiceClientConfiguration): void;
  /** Settles with `{call}` or `{error}`; the delegate events are in `events`. */
  connect(token: string, options?: Omit<ConnectOptions, 'delegate'>): Promise<ConnectResult>;
  /** A client with the SDK's internal test seams (a short stats window), from the media bundle. */
  createInternal(config: VoiceClientConfiguration, internals: VoiceClientInternals): Promise<void>;
  /** The call `connect` returned; throws when there is none. */
  activeCall(): Call;
  /** The client `create` made; throws when there is none. */
  activeClient(): VoiceClient;
  /** The `index`-th peer connection / audio element the SDK created; throws when there is none. */
  pc(index?: number): RTCPeerConnection;
  audio(index?: number): HTMLAudioElement;
  names(): string[];
  catching<T>(fn: () => Promise<T> | T): Promise<Caught<T>>;
}

// Instrumentation (browser APIs only, the SDK is untouched): audio elements, inserted DTMF, tone starts.
const audios: HTMLAudioElement[] = [];
const NativeAudio = window.Audio;
window.Audio = class extends NativeAudio {
  constructor(src?: string) {
    super(src);
    audios.push(this);
  }
};

const dtmfInserted: DTMFInsert[] = [];
const nativeInsert = RTCDTMFSender.prototype.insertDTMF;
RTCDTMFSender.prototype.insertDTMF = function (this: RTCDTMFSender, tones: string, duration?: number, gap?: number): void {
  dtmfInserted.push({ tones, duration, gap, at: performance.now() });
  nativeInsert.call(this, tones, duration, gap);
};

const pcs: RTCPeerConnection[] = [];
const NativePeerConnection = window.RTCPeerConnection;
window.RTCPeerConnection = class extends NativePeerConnection {
  constructor(configuration?: RTCConfiguration) {
    super(configuration);
    pcs.push(this);
  }
};

const mics: MediaStream[] = [];
const nativeGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
navigator.mediaDevices.getUserMedia = async (constraints?: MediaStreamConstraints) => {
  const stream = await nativeGetUserMedia(constraints);
  mics.push(stream);
  return stream;
};

const events: AppEvent[] = [];
const record = (name: string, extra: Omit<AppEvent, 'name' | 'at'> = {}): void => void events.push({ name, at: performance.now(), ...extra });
const describeError = (e: unknown): ErrorInfo | undefined => {
  if (typeof e !== 'object' || e === null) return undefined;
  const { code, message, sipStatus } = e as { code: string; message: string; sipStatus: number | undefined };
  return { code, message, sipStatus };
};

const delegate: CallDelegate = {
  callDidStartRinging: (_c, early) => record('ringing', { early }),
  callDidConnect: () => record('connected'),
  callIsReconnecting: (_c, e) => record('reconnecting', { error: describeError(e) }),
  callDidReconnect: () => record('reconnected'),
  callAudioPlaybackBlocked: () => record('playbackBlocked'),
  callMicrophoneDidEnd: () => record('microphoneEnded'),
  callDidFailToConnect: (c, e) => record('failedToConnect', { error: describeError(e), state: c.state, endReason: c.endReason }),
  callDidDisconnect: (_c, reason, e) => record('disconnected', { reason, error: describeError(e) }),
  callDidReceiveQualityWarnings: (_c, current, previous) => record('quality', { current: [...current], previous: [...previous] }),
};

const app: App = {
  events,
  audios,
  mics,
  pcs,
  dtmfInserted,
  client: undefined,
  call: undefined,
  supportsOutput: VoiceClient.supportsOutputDeviceSelection(),
  create(config) {
    app.client = new VoiceClient(config);
  },
  async connect(token, options = {}) {
    try {
      const call = await app.activeClient().connect(token, { delegate, ...options });
      app.call = call;
      return { call: { callID: call.callID, to: call.to } };
    } catch (e) {
      return { error: describeError(e) };
    }
  },
  async createInternal(config, internals) {
    const { createVoiceClientWithInternals } = await import('/media.js');
    app.client = createVoiceClientWithInternals(config, internals);
  },
  activeCall() {
    if (!app.call) throw new Error('there is no call');
    return app.call;
  },
  activeClient() {
    if (!app.client) throw new Error('create() the client first');
    return app.client;
  },
  pc(index = 0) {
    const pc = pcs[index];
    if (!pc) throw new Error(`there is no peer connection #${index}`);
    return pc;
  },
  audio(index = 0) {
    const audio = audios[index];
    if (!audio) throw new Error(`there is no audio element #${index}`);
    return audio;
  },
  names: () => events.map((e) => e.name),
  async catching(fn) {
    try {
      return { value: await fn() };
    } catch (e) {
      return { error: describeError(e) };
    }
  },
};
window.app = app;
window.appReady = true;
