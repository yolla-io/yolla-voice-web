import { SIPError } from '../../../src/sip/error';
import { EventStream } from '../../../src/common/event-stream';
import { type SIPMessage, SIPRequest, SIPResponse } from '../../../src/sip/message/message';
import { parseSIP, serializeSIP } from '../../../src/sip/parser';
import type { SIPTransport, SIPTransportEvent } from '../../../src/sip/transport/transport';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** An in-memory transport: records what the UA sends and lets a test play the server. */
export class FakeTransport implements SIPTransport {
  readonly events = new EventStream<SIPTransportEvent>();
  readonly sent: SIPMessage[] = [];
  connectError: unknown;
  sendError: unknown;
  connectCount = 0;
  /** Real-time delay of every `send`, in milliseconds. */
  sendDelay: number | undefined;
  /** What had been sent by the time `disconnect()` was called (a real socket sends nothing after it). */
  sentAtDisconnect: SIPMessage[] | undefined;
  private consumed = 0;

  get sentRequests(): SIPRequest[] {
    return this.sent.filter((m): m is SIPRequest => m instanceof SIPRequest);
  }
  get sentResponses(): SIPResponse[] {
    return this.sent.filter((m): m is SIPResponse => m instanceof SIPResponse);
  }

  async connect(): Promise<void> {
    this.connectCount += 1;
    if (this.connectError !== undefined) throw this.connectError;
    this.events.emit({ type: 'connected' });
  }

  async send(data: string): Promise<void> {
    if (this.sendError !== undefined) throw this.sendError;
    if (this.sendDelay !== undefined) await sleep(this.sendDelay);
    this.sent.push(parseSIP(data));
  }

  async disconnect(): Promise<void> {
    this.sentAtDisconnect = [...this.sent];
    this.events.emit({ type: 'disconnected' });
  }

  // Test controls
  receive(message: string | SIPMessage): void {
    this.events.emit({ type: 'received', data: typeof message === 'string' ? message : serializeSIP(message) });
  }
  dropConnection(error?: unknown): void {
    this.events.emit({ type: 'disconnected', error });
  }
  restoreConnection(): void {
    this.events.emit({ type: 'connected' });
  }
  clearSent(): void {
    this.sent.length = 0;
    this.consumed = 0;
  }

  /** Polls (real time) until at least `count` messages were sent. */
  async waitForSent(count: number, timeoutMs = 2000): Promise<SIPMessage[]> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (this.sent.length >= count) return [...this.sent];
      await sleep(5);
    }
    throw SIPError.timeout();
  }

  /** The first message not yet consumed by `nextSent*`, waiting for it if necessary. */
  async nextSent(): Promise<SIPMessage> {
    const index = this.consumed;
    const all = await this.waitForSent(index + 1);
    this.consumed = index + 1;
    return all[index] as SIPMessage;
  }

  async nextSentRequest(): Promise<SIPRequest> {
    const m = await this.nextSent();
    if (!(m instanceof SIPRequest)) throw SIPError.invalidState('expected request');
    return m;
  }

  async nextSentResponse(): Promise<SIPResponse> {
    const m = await this.nextSent();
    if (!(m instanceof SIPResponse)) throw SIPError.invalidState('expected response');
    return m;
  }
}
