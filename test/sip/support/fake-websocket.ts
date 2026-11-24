import type { WebSocketFactory, WebSocketLike } from '../../../src/sip/transport/websocket-transport';

/** A hand-driven WebSocket: the test opens, fails, closes the socket and pushes frames. */
export class FakeWebSocket implements WebSocketLike {
  readyState = 0; // CONNECTING
  binaryType: 'blob' | 'arraybuffer' = 'blob'; // the browser default
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;

  readonly sent: string[] = [];
  readonly closeCalls: Array<number | undefined> = [];
  /** When set, `send` throws it (a socket that is closing). */
  sendError: unknown;

  constructor(
    readonly url: string,
    readonly protocols: string[],
  ) {}

  get closed(): boolean {
    return this.closeCalls.length > 0;
  }

  send(data: string): void {
    if (this.sendError !== undefined) throw this.sendError;
    this.sent.push(data);
  }

  close(code?: number): void {
    this.closeCalls.push(code);
    this.readyState = 3;
  }

  // Test controls (they call whatever handler is currently installed, so a detached socket's callbacks are no-ops,
  // exactly like a real socket whose handlers were cleared).

  /** The handshake completes. */
  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }
  /** The connection attempt or the live connection fails (`error` and then `close`, as browsers do). */
  fail(): void {
    this.readyState = 3;
    this.onerror?.({ type: 'error' });
    this.onclose?.({ type: 'close' });
  }
  /** The server closes the connection. */
  serverClose(): void {
    this.readyState = 3;
    this.onclose?.({ type: 'close', code: 1006 });
  }
  push(data: unknown): void {
    this.onmessage?.({ data });
  }
}

/** Records every socket the transport creates. */
export class FakeWebSocketFactory {
  readonly sockets: FakeWebSocket[] = [];
  /** When set, creating a socket throws it. */
  throwOnCreate: unknown;

  readonly create: WebSocketFactory = (url, protocols) => {
    if (this.throwOnCreate !== undefined) throw this.throwOnCreate;
    const ws = new FakeWebSocket(url, protocols);
    this.sockets.push(ws);
    return ws;
  };

  get last(): FakeWebSocket {
    const ws = this.sockets[this.sockets.length - 1];
    if (!ws) throw new Error('no socket created');
    return ws;
  }
}
