import { MediaError } from '../../../src/media/types';
import type { AudioOutput, WebRTCMediaSessionDeps } from '../../../src/media/webrtc-media-session';

export class FakeTrack {
  readonly kind = 'audio';
  /** The device the track captures from (`undefined` = the system default). */
  constructor(readonly deviceId?: string) {}
  enabled = true;
  stopped = false;
  readyState: 'live' | 'ended' = 'live';
  onended: (() => void) | null = null;
  onmute: (() => void) | null = null;
  onunmute: (() => void) | null = null;
  /** Like the real thing, `stop()` ends the track without firing `ended`. */
  stop(): void {
    this.stopped = true;
    this.readyState = 'ended';
  }
  /** The device went away: the browser ends the track and fires `ended`. */
  endByDevice(): void {
    this.readyState = 'ended';
    this.onended?.();
  }
}

export class FakeMediaStream {
  constructor(readonly tracks: FakeTrack[] = [new FakeTrack()]) {}
  static forDevice(deviceId?: string): FakeMediaStream {
    return new FakeMediaStream([new FakeTrack(deviceId)]);
  }
  getAudioTracks(): FakeTrack[] {
    return this.tracks.filter((t) => t.kind === 'audio');
  }
  getTracks(): FakeTrack[] {
    return [...this.tracks];
  }
  get asStream(): MediaStream {
    return this as unknown as MediaStream;
  }
}

export class FakeAudioOutput implements AudioOutput {
  attached: unknown[] = [];
  detachCount = 0;
  resumeCalls = 0;
  /** `resume()` rejects while set (autoplay still blocked). */
  stillBlocked = false;
  /** Every `setSinkId` request, in order (`null` = default). */
  sinkIds: Array<string | null> = [];
  /** `setSinkId` rejects with this (the device vanished, ...). */
  sinkError: Error | undefined;
  /** Present like `HTMLMediaElement.setSinkId`; absent (`undefined`) on a browser without it (Safari). */
  setSinkId?: (deviceId: string | null) => Promise<void>;
  constructor(withSinkId = true) {
    if (withSinkId) {
      this.setSinkId = async (deviceId) => {
        if (this.sinkError) throw new MediaError('outputUnavailable', this.sinkError.message);
        this.sinkIds.push(deviceId);
      };
    }
  }
  private blocked: (error: unknown) => void = () => {};
  setBlockedHandler(handler: (error: unknown) => void): void {
    this.blocked = handler;
  }
  /** The autoplay policy refuses playback. */
  block(): void {
    this.blocked(new Error('NotAllowedError'));
  }
  async resume(): Promise<void> {
    this.resumeCalls += 1;
    if (this.stillBlocked) throw new Error('NotAllowedError');
  }
  attach(stream: MediaStream): void {
    this.attached.push(stream);
  }
  detach(): void {
    this.detachCount += 1;
  }
}

export class FakeDTMFSender {
  canInsertDTMF = true;
  inserted: Array<{ tones: string; duration: number | undefined; gap: number | undefined }> = [];
  throwOnInsert = false;
  /** `true`: the tone buffer drains on its own shortly after insertion (a macrotask later). */
  autoDrain = true;
  ontonechange: ((event: { tone: string }) => void) | null = null;
  insertDTMF(tones: string, duration?: number, gap?: number): void {
    if (this.throwOnInsert) throw new Error('InvalidStateError');
    this.inserted.push({ tones, duration, gap });
    if (this.autoDrain) setImmediate(() => this.drain());
  }
  /** The browser reports the end of the tone buffer. */
  drain(): void {
    this.ontonechange?.({ tone: '' });
  }
}

export class FakeIceTransport {
  onselectedcandidatepairchange: (() => void) | null = null;
}

export type Direction = 'sendrecv' | 'sendonly' | 'recvonly' | 'inactive' | 'stopped';

export class FakeTransceiver {
  mid: string | null = null;
  stopped = false;
  codecPreferences: Array<{ mimeType: string }> | undefined;
  throwOnCodecPreferences = false;
  private currentDirection: Direction;
  readonly iceTransport = new FakeIceTransport();
  readonly dtmf: FakeDTMFSender | null;
  readonly replacedTracks: unknown[] = [];
  failReplaceTrack = false;
  /** While set, `replaceTrack` waits for it (the swap is in flight); resolve it to let the swap finish. */
  replaceTrackGate: Promise<void> | undefined;
  /** `sender.transport` stays `null` until the first description is applied (and forever on Firefox). */
  negotiated = false;
  hasTransport = true;
  readonly receiver = { track: { kind: 'audio' } };
  readonly sender: {
    track: unknown;
    dtmf: FakeDTMFSender | null;
    readonly transport: { iceTransport: FakeIceTransport } | null;
    replaceTrack: (track: unknown) => Promise<void>;
  };

  constructor(track: unknown, direction: Direction, withDtmf = true) {
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- the fake sender hands `this` to closures defined below
    const self = this;
    this.currentDirection = direction;
    this.dtmf = withDtmf ? new FakeDTMFSender() : null;
    this.sender = {
      track,
      dtmf: this.dtmf,
      get transport() {
        return self.negotiated && self.hasTransport ? { iceTransport: self.iceTransport } : null;
      },
      replaceTrack: async (t) => {
        await Promise.resolve(); // like the browser: never synchronous
        if (this.replaceTrackGate) await this.replaceTrackGate;
        if (this.failReplaceTrack) throw new Error('replaceTrack failed');
        this.replacedTracks.push(t);
        this.sender.track = t;
      },
    };
  }

  get direction(): Direction {
    return this.currentDirection;
  }
  set direction(d: Direction) {
    if (this.stopped) throw new Error('InvalidStateError: transceiver stopped');
    this.currentDirection = d;
  }
  setCodecPreferences(codecs: Array<{ mimeType: string }>): void {
    if (this.throwOnCodecPreferences) throw new Error('InvalidModificationError');
    this.codecPreferences = codecs;
  }
  stop(): void {
    this.stopped = true;
  }
}

type SDPType = 'offer' | 'answer' | 'pranswer' | 'rollback';
interface Desc {
  type: SDPType;
  sdp?: string;
}
type Signaling = 'stable' | 'have-local-offer' | 'have-remote-offer' | 'have-local-pranswer' | 'have-remote-pranswer' | 'closed';

export interface FakePeerConnectionOptions {
  /** `auto`: a gathering round (gathering → complete) runs synchronously inside setLocalDescription when due. */
  gathering?: 'auto' | 'manual';
  /** Remote offer on a session that never offered creates a new recvonly transceiver instead of using ours. */
  orphanOnRemoteOffer?: boolean;
  withDtmf?: boolean;
  /** `false`: no `sender.transport` at all (Firefox). */
  withTransport?: boolean;
  /** `true`: `connectionState` / `connectionstatechange` exist (older browsers lack them). */
  withConnectionState?: boolean;
  /** A remote offer in have-local-offer succeeds by rolling the local offer back (the real behaviour). */
  implicitRollback?: boolean;
}

/** Builds a minimal single-section audio SDP. */
export function makeSdp(opts: {
  direction: string;
  ufrag?: string;
  bundle?: boolean;
  mid?: boolean;
  candidate?: boolean;
  media?: string;
}): string {
  const lines = ['v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0'];
  if (opts.bundle ?? true) lines.push('a=group:BUNDLE 0');
  lines.push(`m=${opts.media ?? 'audio'} 9 UDP/TLS/RTP/SAVPF 111 126`, 'c=IN IP4 0.0.0.0');
  lines.push(`a=ice-ufrag:${opts.ufrag ?? 'uf1'}`);
  if (opts.mid ?? true) lines.push('a=mid:0');
  lines.push('a=rtpmap:111 opus/48000/2', 'a=rtpmap:126 telephone-event/8000', `a=${opts.direction}`);
  if (opts.candidate) lines.push('a=candidate:1 1 UDP 2122 192.0.2.1 5000 typ host');
  return lines.join('\r\n') + '\r\n';
}

const dirOf = (sdp: string): string => /^a=(sendrecv|sendonly|recvonly|inactive)\r?$/m.exec(sdp)?.[1] ?? 'sendrecv';
const ufragOf = (sdp: string): string | undefined => /^a=ice-ufrag:(.*?)\r?$/m.exec(sdp)?.[1];

const hasSend = (d: string): boolean => d === 'sendrecv' || d === 'sendonly';
const hasRecv = (d: string): boolean => d === 'sendrecv' || d === 'recvonly';

export class FakePeerConnection {
  signalingState: Signaling = 'stable';
  iceGatheringState: 'new' | 'gathering' | 'complete' = 'new';
  iceConnectionState: 'new' | 'checking' | 'connected' | 'completed' | 'disconnected' | 'failed' | 'closed' = 'new';
  oniceconnectionstatechange: (() => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  connectionState: string | undefined;
  onicegatheringstatechange: (() => void) | null = null;
  ontrack: ((event: { streams: unknown[]; track: unknown }) => void) | null = null;

  readonly transceivers: FakeTransceiver[] = [];
  readonly offerOptions: Array<unknown> = [];
  readonly appliedRemote: Desc[] = [];
  readonly appliedLocal: Desc[] = [];
  readonly addTransceiverCalls: Array<{ track: unknown; init: unknown }> = [];
  statsEntries: Record<string, Record<string, unknown>> = {};
  closeCount = 0;
  throwOnAddTransceiver = false;
  failNextCreateOffer = false;
  failNextCreateAnswer = false;
  failNextSetLocalAnswer = false;
  failNextSetRemote: SDPType | undefined;
  failGetStats = false;

  private localBase: Desc | null = null;
  private committedLocal: Desc | null = null;
  private candidatesGathered = false;
  private everGathered = false;
  private restartPending = false;
  private ufragCounter = 1;
  private lastRemoteUfrag: string | undefined;
  private remoteDesc: Desc | null = null;
  private pendingRemoteOfferUfrag: string | undefined;
  private mustGatherForAnswer = false;

  private committedRemote: Desc | null = null;

  constructor(
    readonly configuration: Record<string, unknown>,
    readonly options: FakePeerConnectionOptions = {},
  ) {
    if (options.withConnectionState) this.connectionState = 'new';
  }

  private markNegotiated(): void {
    for (const t of this.transceivers) if (t.mid !== null) t.negotiated = true;
  }

  get asPC(): RTCPeerConnection {
    return this as unknown as RTCPeerConnection;
  }

  get localDescription(): Desc | null {
    if (!this.localBase) return null;
    const base = this.localBase.sdp ?? '';
    return { type: this.localBase.type, sdp: this.candidatesGathered ? base + 'a=candidate:1 1 UDP 2122 192.0.2.1 5000 typ host\r\n' : base };
  }

  get remoteDescription(): Desc | null {
    return this.remoteDesc;
  }

  addTransceiver(track: unknown, init: unknown): FakeTransceiver {
    this.addTransceiverCalls.push({ track, init });
    if (this.throwOnAddTransceiver) throw new Error('addTransceiver failed');
    const t = new FakeTransceiver(track, ((init as { direction?: Direction }).direction) ?? 'sendrecv', this.options.withDtmf ?? true);
    t.hasTransport = this.options.withTransport ?? true;
    this.transceivers.push(t);
    return t;
  }

  getTransceivers(): FakeTransceiver[] {
    return [...this.transceivers];
  }

  async createOffer(options?: { iceRestart?: boolean }): Promise<Desc> {
    this.offerOptions.push(options);
    if (this.failNextCreateOffer) {
      this.failNextCreateOffer = false;
      throw new Error('createOffer failed');
    }
    if (this.signalingState !== 'stable' && this.signalingState !== 'have-local-offer') throw new Error(`InvalidStateError: createOffer in ${this.signalingState}`);
    if (options?.iceRestart) {
      this.restartPending = true;
      this.ufragCounter += 1;
    }
    const t = this.transceivers.find((x) => !x.stopped);
    return { type: 'offer', sdp: makeSdp({ direction: t?.direction ?? 'sendrecv', ufrag: `loc${this.ufragCounter}` }) };
  }

  async createAnswer(): Promise<Desc> {
    if (this.signalingState !== 'have-remote-offer' && this.signalingState !== 'have-local-pranswer') throw new Error(`InvalidStateError: createAnswer in ${this.signalingState}`);
    if (this.failNextCreateAnswer) {
      this.failNextCreateAnswer = false;
      throw new Error('createAnswer failed');
    }
    const t = this.transceivers.find((x) => !x.stopped && x.mid !== null);
    const remote = dirOf(this.remoteDesc?.sdp ?? '');
    const local = t?.direction ?? 'sendrecv';
    const send = hasSend(local) && hasRecv(remote);
    const recv = hasRecv(local) && hasSend(remote);
    const direction = send && recv ? 'sendrecv' : send ? 'sendonly' : recv ? 'recvonly' : 'inactive';
    return { type: 'answer', sdp: makeSdp({ direction, ufrag: `loc${this.ufragCounter}` }) };
  }

  async setLocalDescription(desc: Desc): Promise<void> {
    this.appliedLocal.push(desc);
    if (desc.type === 'rollback') {
      // Only have-local-offer and have-remote-offer can be rolled back (have-remote-pranswer cannot).
      if (this.signalingState !== 'have-local-offer' && this.signalingState !== 'have-remote-offer') throw new Error('InvalidStateError: nothing to roll back');
      this.signalingState = 'stable';
      this.localBase = this.committedLocal;
      this.remoteDesc = this.committedRemote;
      return;
    }
    if (desc.type === 'offer') {
      if (this.signalingState !== 'stable' && this.signalingState !== 'have-local-offer') throw new Error(`InvalidStateError: local offer in ${this.signalingState}`);
      const first = this.transceivers.find((x) => !x.stopped && x.mid === null);
      if (first) first.mid = '0';
      this.signalingState = 'have-local-offer';
    } else {
      if (this.signalingState !== 'have-remote-offer' && this.signalingState !== 'have-local-pranswer') throw new Error(`InvalidStateError: local answer in ${this.signalingState}`);
      if (this.failNextSetLocalAnswer) {
        this.failNextSetLocalAnswer = false;
        throw new Error('setLocalDescription(answer) failed');
      }
      this.committedRemote = this.remoteDesc;
      this.signalingState = 'stable';
      this.committedLocal = desc;
    }
    this.localBase = desc;
    this.markNegotiated();
    if (desc.type === 'answer') this.committedLocal = desc;
    const due = !this.everGathered || this.restartPending || this.mustGatherForAnswer;
    this.restartPending = false;
    this.mustGatherForAnswer = false;
    if (due && (this.options.gathering ?? 'auto') === 'auto') {
      this.beginGathering();
      this.finishGathering();
    }
  }

  async setRemoteDescription(desc: Desc): Promise<void> {
    const sdp = desc.sdp ?? '';
    if (this.failNextSetRemote === desc.type) {
      this.failNextSetRemote = undefined;
      throw new Error(`setRemoteDescription(${desc.type}) failed`);
    }
    if (desc.type === 'offer') {
      if (this.signalingState === 'have-local-offer' && this.options.implicitRollback) {
        // Browsers roll a pending local offer back implicitly when a remote offer arrives (glare).
        this.signalingState = 'stable';
        this.localBase = this.committedLocal;
      }
      if (this.signalingState !== 'stable' && this.signalingState !== 'have-remote-offer') throw new Error(`InvalidStateError: remote offer in ${this.signalingState}`);
      this.signalingState = 'have-remote-offer';
      const ufrag = ufragOf(sdp);
      this.mustGatherForAnswer = !this.everGathered || ufrag !== this.lastRemoteUfrag;
      this.lastRemoteUfrag = ufrag;
      const own = this.transceivers.find((x) => !x.stopped);
      if (own && own.mid === null) {
        if (this.options.orphanOnRemoteOffer) {
          const orphan = new FakeTransceiver(null, 'recvonly', this.options.withDtmf ?? true);
          orphan.mid = '0';
          this.transceivers.push(orphan);
        } else own.mid = '0';
      }
    } else {
      if (desc.type === 'rollback') throw new Error('unsupported');
      if (this.signalingState !== 'have-local-offer' && this.signalingState !== 'have-remote-pranswer') throw new Error(`InvalidStateError: remote ${desc.type} in ${this.signalingState}`);
      const local = this.localBase?.sdp ?? '';
      if (local.includes('a=group:BUNDLE') && !sdp.includes('a=group:BUNDLE')) throw new Error('max-bundle: answer lacks BUNDLE group');
      this.signalingState = desc.type === 'pranswer' ? 'have-remote-pranswer' : 'stable';
      if (desc.type === 'answer') {
        this.committedLocal = this.localBase;
        this.committedRemote = desc;
      }
      this.lastRemoteUfrag = ufragOf(sdp);
    }
    this.appliedRemote.push(desc);
    this.remoteDesc = desc;
    this.markNegotiated();
  }

  beginGathering(): void {
    this.everGathered = true;
    this.candidatesGathered = false;
    this.iceGatheringState = 'gathering';
    this.onicegatheringstatechange?.();
  }

  finishGathering(): void {
    this.candidatesGathered = true;
    this.iceGatheringState = 'complete';
    this.onicegatheringstatechange?.();
  }

  setIce(state: FakePeerConnection['iceConnectionState']): void {
    this.iceConnectionState = state;
    this.oniceconnectionstatechange?.();
  }

  setConnectionState(state: string): void {
    this.connectionState = state;
    this.onconnectionstatechange?.();
  }

  async getStats(): Promise<{ forEach(cb: (value: unknown, key: string) => void): void }> {
    if (this.failGetStats) throw new Error('InvalidStateError: closed');
    const entries = Object.entries(this.statsEntries);
    return { forEach: (cb) => entries.forEach(([k, v]) => cb(v, k)) };
  }

  close(): void {
    this.closeCount += 1;
    this.signalingState = 'closed';
    this.iceConnectionState = 'closed';
  }
}

export function codec(mimeType: string): { mimeType: string; clockRate: number } {
  return { mimeType, clockRate: 48000 };
}

export const allCodecs = [
  codec('audio/opus'),
  codec('audio/G722'),
  codec('audio/PCMU'),
  codec('audio/PCMA'),
  codec('audio/CN'),
  codec('audio/RED'),
  codec('audio/telephone-event'),
];

export type { WebRTCMediaSessionDeps };
