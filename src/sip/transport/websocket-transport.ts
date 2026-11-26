//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

import { type Clock, SystemClock, Timer } from '../../common/clock';
import { SIPError } from '../error';
import { EventStream } from '../../common/event-stream';
import { type Logger, ComponentLogger, NoopLogger } from '../logger';
import type { SIPTransport, SIPTransportEvent } from './transport';

/** The slice of the WebSocket API the transport uses; the browser's and Node's `WebSocket` both satisfy it. */
export interface WebSocketLike {
  readonly readyState: number;
  /** Set to `'arraybuffer'`: a `Blob` frame would need an async read that reorders messages. */
  binaryType: 'blob' | 'arraybuffer';
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

/** Longest SIP message accepted from the gateway, in characters: a real one is a few kilobytes even with SDP. */
const MAX_FRAME_LENGTH = 65_536;

/** Default for `WebSocketTransportOptions.connectTimeout`. */
const defaultConnectTimeout = 15_000;

export type WebSocketFactory = (url: string, protocols: string[]) => WebSocketLike;

const OPEN = 1;

interface PendingOpen {
  resolve: () => void;
  reject: (error: unknown) => void;
}
interface Detached {
  ws: WebSocketLike | undefined;
  pending: PendingOpen | undefined;
}

interface WebSocketTransportOptions {
  url: string;
  /**
   * Keepalive interval in milliseconds; `0` disables it (default). Browsers cannot send WebSocket ping frames, so a
   * keepalive here is a CRLFCRLF ping answered by a CRLF pong (RFC 5626 §4.4.1). Two pings without any inbound frame
   * in a row count as a lost connection (any received frame, not only a pong, proves the connection is alive).
   * Enable only against a gateway that answers it.
   */
  keepaliveInterval?: number;
  /** How long an opening WebSocket may stay in CONNECTING, milliseconds; default 15 000. Applies to reconnects too. */
  connectTimeout?: number;
  clock?: Clock;
  logger?: Logger;
  webSocketFactory?: WebSocketFactory;
  /** Jitter source for the reconnect backoff, in `[-0.2, 0.2]`. */
  jitter?: () => number;
}

/** SIP over WebSocket (RFC 7118): subprotocol `sip`, one message per text frame, reconnect with backoff. */
export class WebSocketTransport implements SIPTransport {
  readonly events = new EventStream<SIPTransportEvent>();

  private readonly url: string;
  private readonly keepaliveInterval: number;
  private readonly connectTimeout: number;
  private readonly clock: Clock;
  private readonly log: ComponentLogger;
  private readonly factory: WebSocketFactory;
  private readonly jitter: () => number;

  private ws: WebSocketLike | undefined;
  private pendingOpen: PendingOpen | undefined;
  private wantsConnection = false;
  /** Bumped by `connect()` and `disconnect()`: an open or a reconnect loop started before that is stale. */
  private epoch = 0;
  private reconnectAbort: AbortController | undefined;
  private keepaliveTimer: Timer | undefined;
  private connectTimer: AbortController | undefined;
  private missedPongs = 0;

  constructor(options: WebSocketTransportOptions) {
    this.url = options.url;
    this.keepaliveInterval = options.keepaliveInterval ?? 0;
    this.connectTimeout = options.connectTimeout ?? defaultConnectTimeout;
    this.clock = options.clock ?? new SystemClock();
    this.log = new ComponentLogger(options.logger ?? NoopLogger, 'WebSocketTransport');
    // `WebSocketLike` is the slice of `WebSocket` the transport uses; the DOM type's handler signatures are stricter than ours.
    this.factory = options.webSocketFactory ?? ((url, protocols) => new WebSocket(url, protocols) as unknown as WebSocketLike);
    this.jitter = options.jitter ?? (() => Math.random() * 0.4 - 0.2);
  }

  /** 1, 2, 4, 8, 16, 16, … seconds, scaled by `(1 + jitter)`; returns milliseconds. */
  static backoff(attempt: number, jitter: number): number {
    const base = Math.min(16, 2 ** Math.max(0, attempt - 1));
    return Math.round(base * (1 + jitter) * 1000);
  }

  async connect(): Promise<void> {
    this.wantsConnection = true;
    this.epoch += 1;
    this.reconnectAbort?.abort();
    this.reconnectAbort = undefined;
    await this.open(this.epoch);
  }

  private isWanted(epoch: number): boolean {
    return this.wantsConnection && this.epoch === epoch;
  }

  /** Detaches the current connection and returns what must be closed or failed outside the state change. */
  private detach(): Detached {
    this.keepaliveTimer?.cancel();
    this.keepaliveTimer = undefined;
    this.connectTimer?.abort();
    this.connectTimer = undefined;
    const old = { ws: this.ws, pending: this.pendingOpen };
    if (old.ws) {
      old.ws.onopen = old.ws.onmessage = old.ws.onclose = old.ws.onerror = null;
    }
    this.ws = undefined;
    this.pendingOpen = undefined;
    return old;
  }

  private closeDetached(old: Detached, code?: number): void {
    old.pending?.reject(SIPError.transport());
    try {
      old.ws?.close(code);
    } catch {
      /* already closed */
    }
  }

  /**
   * Opens a socket for the `connect()` call numbered `epoch`. An attempt that is no longer wanted fails without touching
   * the newer state; a connection or a pending open this one replaces is closed, and its waiter fails.
   */
  private open(epoch: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (!this.isWanted(epoch)) {
        reject(SIPError.transport());
        return;
      }
      const wasOpen = this.ws !== undefined && this.pendingOpen === undefined;
      const old = this.detach();
      if (wasOpen) this.events.emit({ type: 'disconnected' });
      this.closeDetached(old);

      let ws: WebSocketLike;
      try {
        ws = this.factory(this.url, ['sip']);
      } catch (error) {
        reject(SIPError.transport(error));
        return;
      }
      try {
        ws.binaryType = 'arraybuffer';
      } catch {
        /* a socket that refuses it keeps its default; non-text frames are then logged and dropped */
      }
      this.ws = ws;
      this.missedPongs = 0;
      this.pendingOpen = { resolve, reject };
      this.armConnectTimeout(ws);
      ws.onopen = () => {
        if (this.ws !== ws) return; // torn down or replaced while opening
        this.connectTimer?.abort();
        this.connectTimer = undefined;
        const pending = this.pendingOpen;
        this.pendingOpen = undefined;
        this.startKeepalive();
        this.events.emit({ type: 'connected' });
        pending?.resolve();
      };
      ws.onmessage = (event) => {
        if (this.ws !== ws) return;
        // Any inbound frame proves the connection is alive, even from a server that ignores CRLF pings.
        this.missedPongs = 0;
        const data = toText(event.data);
        if (data === undefined) {
          this.log.debug(() => `dropping a ${describeFrame(event.data)} frame`);
          return;
        }
        if (data.trim() === '') return; // CRLF pong (or a stray keepalive): never a SIP message
        if (data.length > MAX_FRAME_LENGTH) {
          this.log.warning(() => `dropping a ${data.length}-character frame (limit ${MAX_FRAME_LENGTH})`);
          return;
        }
        this.events.emit({ type: 'received', data });
      };
      ws.onerror = (event) => this.handleFailure(ws, event);
      ws.onclose = (event) => this.handleFailure(ws, event);
    });
  }

  /** A socket still CONNECTING after `connectTimeout` is closed and its `connect()` (or reconnect attempt) fails. */
  private armConnectTimeout(ws: WebSocketLike): void {
    if (this.connectTimeout <= 0) return;
    const abort = new AbortController();
    this.connectTimer = abort;
    this.clock.sleep(this.connectTimeout, abort.signal).then(
      () => {
        if (abort.signal.aborted || this.ws !== ws) return;
        this.log.warning(() => `WebSocket did not open within ${this.connectTimeout} ms`);
        const old = this.detach();
        old.pending?.reject(SIPError.transport(SIPError.timeout()));
        try {
          old.ws?.close();
        } catch {
          /* already closed */
        }
      },
      () => {},
    );
  }

  /** Tears down the current connection if `failed` is still the current one; stale callbacks are ignored. */
  private handleFailure(failed: WebSocketLike, error: unknown): void {
    if (this.ws !== failed) return;
    const old = this.detach();
    if (old.pending) {
      // Failed open: reported to connect() or to the reconnect loop. Browsers do not expose the upgrade's HTTP status,
      // so every failed open is a transport error.
      this.closeDetached(old);
      return;
    }
    this.events.emit({ type: 'disconnected', error });
    this.closeDetached(old);
    if (this.wantsConnection) this.scheduleReconnect(this.epoch);
  }

  private scheduleReconnect(epoch: number): void {
    if (!this.isWanted(epoch)) return;
    this.reconnectAbort?.abort();
    const abort = new AbortController();
    this.reconnectAbort = abort;
    void (async () => {
      let attempt = 1;
      while (!abort.signal.aborted && this.isWanted(epoch)) {
        try {
          await this.clock.sleep(WebSocketTransport.backoff(attempt, this.jitter()), abort.signal);
        } catch {
          return;
        }
        if (abort.signal.aborted || !this.isWanted(epoch)) return;
        this.events.emit({ type: 'reconnecting', attempt });
        try {
          await this.open(epoch);
          return;
        } catch (error) {
          // Replaced by a new connect() or stopped by disconnect(): not a failed attempt.
          if (abort.signal.aborted || !this.isWanted(epoch)) return;
          this.log.warning(() => `reconnect attempt ${attempt} failed: ${String(error)}`);
          attempt += 1;
        }
      }
    })();
  }

  private startKeepalive(): void {
    if (this.keepaliveInterval <= 0) return;
    const tick = (): void => {
      const ws = this.ws;
      if (!ws) return;
      this.missedPongs += 1;
      if (this.missedPongs > 2) {
        this.handleFailure(ws, SIPError.timeout());
        return;
      }
      try {
        ws.send('\r\n\r\n');
      } catch {
        /* the close event reports it */
      }
      this.keepaliveTimer = new Timer(this.clock, this.keepaliveInterval, tick);
    };
    this.keepaliveTimer = new Timer(this.clock, this.keepaliveInterval, tick);
  }

  async send(data: string): Promise<void> {
    const ws = this.ws;
    if (!ws || ws.readyState !== OPEN) throw SIPError.transport();
    try {
      ws.send(data);
    } catch (error) {
      throw SIPError.transport(error);
    }
  }

  async disconnect(): Promise<void> {
    this.wantsConnection = false;
    this.epoch += 1;
    this.reconnectAbort?.abort();
    this.reconnectAbort = undefined;
    const old = this.detach();
    this.events.emit({ type: 'disconnected' });
    this.closeDetached(old, 1000); // an open still pending fails here: its connect() returns
  }
}

function describeFrame(data: unknown): string {
  if (typeof Blob !== 'undefined' && data instanceof Blob) return `Blob (${data.size} bytes)`;
  return typeof data;
}

function toText(data: unknown): string | undefined {
  if (typeof data === 'string') return data;
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(data);
  if (ArrayBuffer.isView(data)) return new TextDecoder().decode(data);
  return undefined;
}
