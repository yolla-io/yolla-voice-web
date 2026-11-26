import { EventStream } from '../../../src/common/event-stream';
import { MediaError, type MediaEvent, type MediaSession, type MediaStats, emptyMediaStats } from '../../../src/media/types';

export class FakeMedia implements MediaSession {
  readonly events = new EventStream<MediaEvent>();
  offers: Array<{ hold: boolean; iceRestart: boolean }> = [];
  remoteAnswers: string[] = [];
  provisionalAnswers: string[] = [];
  remoteOffers: string[] = [];
  rollbacks = 0;
  mutes: boolean[] = [];
  dtmf: string[] = [];
  closed = false;
  statsValue: MediaStats = emptyMediaStats();
  offerError: MediaError | undefined;
  dtmfError: MediaError | undefined;
  remoteAnswerError: MediaError | undefined;
  iceConnectedValue = false;
  answerSDP = 'fake-answer';
  inputDevices: Array<string | null> = [];
  outputDevices: Array<string | null> = [];
  inputError: MediaError | undefined;
  outputError: MediaError | undefined;
  /** While set, `setInputDevice` waits for it (the new microphone is being opened). */
  inputGate: Promise<void> | undefined;

  get isICEConnected(): boolean {
    return this.iceConnectedValue;
  }

  async createOffer(options: { hold: boolean; iceRestart: boolean }): Promise<string> {
    if (this.offerError) throw this.offerError;
    this.offers.push({ hold: options.hold, iceRestart: options.iceRestart });
    return `offer-${this.offers.length}${options.hold ? '-hold' : ''}${options.iceRestart ? '-restart' : ''}`;
  }

  async setRemoteAnswer(sdp: string, provisional: boolean): Promise<void> {
    if (this.remoteAnswerError) throw this.remoteAnswerError;
    (provisional ? this.provisionalAnswers : this.remoteAnswers).push(sdp);
  }

  async rollback(): Promise<void> {
    this.rollbacks += 1;
  }

  /** Real milliseconds `createAnswer` takes (a real session awaits setRemoteDescription, replaceTrack, setLocalDescription). */
  answerDelay = 0;

  async createAnswer(remoteOffer: string): Promise<string> {
    this.remoteOffers.push(remoteOffer);
    if (this.answerDelay > 0) await new Promise((r) => setTimeout(r, this.answerDelay));
    return this.answerSDP;
  }

  async setMuted(muted: boolean): Promise<void> {
    this.mutes.push(muted);
  }

  /** Like the real session: nothing changes on failure, and a closed session rejects with `closed`. */
  async setInputDevice(deviceId: string | null): Promise<void> {
    if (this.inputGate) await this.inputGate;
    if (this.closed) throw new MediaError('closed');
    if (this.inputError) throw this.inputError;
    this.inputDevices.push(deviceId);
  }

  async setOutputDevice(deviceId: string | null): Promise<void> {
    if (this.closed) throw new MediaError('closed');
    if (this.outputError) throw this.outputError;
    this.outputDevices.push(deviceId);
  }

  async sendDTMF(digits: string): Promise<void> {
    if (this.dtmfError) throw this.dtmfError;
    this.dtmf.push(digits);
  }

  async stats(): Promise<MediaStats> {
    return { ...this.statsValue };
  }

  async close(): Promise<void> {
    this.closed = true;
    this.events.emit('closed');
    this.events.finish();
  }

  emit(event: MediaEvent): void {
    this.events.emit(event);
  }
}

/** A `MediaStats` with every counter zero unless overridden (the iOS `MediaStats(...)` initializer). */
export function mediaStats(overrides: Partial<MediaStats> = {}): MediaStats {
  return { ...emptyMediaStats(), ...overrides };
}
