import type { EventStream } from '../../common/event-stream';

export type SIPTransportEvent =
  | { type: 'connected' }
  | { type: 'received'; data: string }
  | { type: 'disconnected'; error?: unknown }
  | { type: 'reconnecting'; attempt: number };

/** One SIP message per frame. `events` is a single-consumer stream. */
export interface SIPTransport {
  readonly events: EventStream<SIPTransportEvent>;
  connect(): Promise<void>;
  send(data: string): Promise<void>;
  disconnect(): Promise<void>;
}
