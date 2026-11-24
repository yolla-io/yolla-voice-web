import type { AudioContextLike } from '../../../src/media/tones/tone-player';

export class FakeBuffer {
  data: Float32Array;
  constructor(
    readonly channels: number,
    readonly length: number,
    readonly sampleRate: number,
  ) {
    this.data = new Float32Array(length);
  }
  copyToChannel(source: Float32Array): void {
    this.data.set(source);
  }
}

export class FakeSource {
  buffer: unknown = null;
  loop = false;
  onended: (() => void) | null = null;
  connectedTo: unknown[] = [];
  started = 0;
  stopped = 0;
  disconnected = 0;
  connect(destination: unknown): void {
    this.connectedTo.push(destination);
  }
  disconnect(): void {
    this.disconnected += 1;
  }
  start(): void {
    this.started += 1;
  }
  stop(): void {
    this.stopped += 1;
  }
  /** Simulates the end of a non-looping buffer. */
  finish(): void {
    this.onended?.();
  }
}

export class FakeAudioContext implements AudioContextLike {
  readonly destination = { name: 'destination' };
  buffers: FakeBuffer[] = [];
  sources: FakeSource[] = [];
  /** Starts suspended like a context created without a user gesture. */
  state: 'suspended' | 'running' | 'interrupted' | 'closed' = 'suspended';
  /** `resume()` leaves the context suspended (still no gesture). */
  resumeFails = false;
  resumeCalls = 0;
  closeCalls = 0;
  /** Every `setSinkId` request (`''` = default). */
  sinkIds: string[] = [];
  sinkError: Error | undefined;
  /** Present only where the browser has `AudioContext.setSinkId` (Chrome, Edge). */
  setSinkId?: (sinkId: string) => Promise<void>;
  constructor(
    readonly sampleRate = 8000,
    withSinkId = false,
  ) {
    if (withSinkId) {
      this.setSinkId = async (sinkId) => {
        if (this.sinkError) throw this.sinkError;
        this.sinkIds.push(sinkId);
      };
    }
  }
  createBuffer(channels: number, length: number, sampleRate: number): FakeBuffer {
    const b = new FakeBuffer(channels, length, sampleRate);
    this.buffers.push(b);
    return b;
  }
  createBufferSource(): FakeSource {
    const s = new FakeSource();
    this.sources.push(s);
    return s;
  }
  async resume(): Promise<void> {
    this.resumeCalls += 1;
    if (this.resumeFails) throw new Error('NotAllowedError');
    this.state = 'running';
  }
  async close(): Promise<void> {
    this.closeCalls += 1;
    this.state = 'closed';
  }
  get lastSource(): FakeSource {
    return this.sources[this.sources.length - 1] as FakeSource;
  }
}
