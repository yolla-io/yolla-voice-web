import { afterEach, describe, expect, it } from 'vitest';
import { SIPError } from '../../../src/sip/error';
import { WebSocketTransport } from '../../../src/sip/transport/websocket-transport';
import type { SIPTransportEvent } from '../../../src/sip/transport/transport';
import { EventCollector, finishes } from '../support/event-collector';
import { FakeWebSocketFactory } from '../support/fake-websocket';
import { TestClock } from '../support/test-clock';

const URL_ = 'wss://sip.example.com/sip';
const OPTIONS = 'OPTIONS sip:a SIP/2.0\r\nContent-Length: 0\r\n\r\n';
const RESPONSE = 'SIP/2.0 200 OK\r\nContent-Length: 0\r\n\r\n';

const isType =
  (type: SIPTransportEvent['type']) =>
  (e: SIPTransportEvent): boolean =>
    e.type === type;

class Env {
  readonly sockets = new FakeWebSocketFactory();
  readonly clock = new TestClock();
  readonly transport: WebSocketTransport;
  readonly events: EventCollector<SIPTransportEvent>;

  constructor(o: { keepaliveInterval?: number; connectTimeout?: number; jitter?: () => number } = {}) {
    this.transport = new WebSocketTransport({
      url: URL_,
      clock: this.clock,
      webSocketFactory: this.sockets.create,
      jitter: o.jitter ?? (() => 0),
      ...(o.keepaliveInterval !== undefined ? { keepaliveInterval: o.keepaliveInterval } : {}),
      ...(o.connectTimeout !== undefined ? { connectTimeout: o.connectTimeout } : {}),
    });
    this.events = new EventCollector(this.transport.events);
  }

  count(type: SIPTransportEvent['type']): number {
    return this.events.items.filter(isType(type)).length;
  }

  /** `connect()` plus the handshake; resolves once connected. */
  async connected(): Promise<void> {
    const connect = this.transport.connect();
    this.sockets.last.open();
    await connect;
  }
}

const envs: Env[] = [];
function makeEnv(o: ConstructorParameters<typeof Env>[0] = {}): Env {
  const env = new Env(o);
  envs.push(env);
  return env;
}
afterEach(async () => {
  for (const env of envs.splice(0)) await env.transport.disconnect();
});

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected a rejection');
}

describe('WebSocketTransport', () => {
  it('backoff sequence is capped, with jitter', () => {
    const delays = [1, 2, 3, 4, 5, 6, 7].map((n) => WebSocketTransport.backoff(n, 0));
    expect(delays).toEqual([1000, 2000, 4000, 8000, 16000, 16000, 16000]);
    expect(WebSocketTransport.backoff(1, 0.2)).toBe(1200);
    expect(WebSocketTransport.backoff(1, -0.2)).toBe(800);
  });

  it('opens a socket with the sip subprotocol and connects on open', async () => {
    const env = makeEnv();
    const connect = env.transport.connect();
    expect(env.sockets.sockets.length).toBe(1);
    expect(env.sockets.last.url).toBe(URL_);
    expect(env.sockets.last.protocols).toEqual(['sip']);
    expect(env.count('connected')).toBe(0); // not before the handshake
    env.sockets.last.open();
    await connect;
    await env.events.waitFor(isType('connected'));
    expect(env.count('connected')).toBe(1);
  });

  it('connects, sends, receives and disconnects', async () => {
    const env = makeEnv();
    await env.connected();
    await env.transport.send(OPTIONS);
    expect(env.sockets.last.sent).toEqual([OPTIONS]);
    env.sockets.last.push(RESPONSE);
    const received = await env.events.waitFor(isType('received'));
    expect(received).toEqual({ type: 'received', data: RESPONSE });
    await env.transport.disconnect();
    await env.events.waitFor(isType('disconnected'));
    expect(env.count('disconnected')).toBe(1);
    expect(env.sockets.last.closeCalls).toEqual([1000]);
  });

  it('a failed open rejects connect() and does not reconnect on its own', async () => {
    const env = makeEnv();
    const connect = env.transport.connect();
    env.sockets.last.fail();
    expect(await rejection(connect)).toBeInstanceOf(SIPError);
    await env.clock.advance(60_000);
    expect(env.sockets.sockets.length).toBe(1);
    expect(env.count('reconnecting')).toBe(0);
    expect(env.count('connected')).toBe(0);
    expect(env.sockets.last.closed).toBe(true);
    // and it can be retried
    const again = env.transport.connect();
    env.sockets.last.fail();
    expect(await rejection(again)).toBeInstanceOf(SIPError);
    expect(env.sockets.sockets.length).toBe(2);
  });

  it('a socket factory that throws rejects connect()', async () => {
    const env = makeEnv();
    env.sockets.throwOnCreate = new Error('boom');
    expect(await rejection(env.transport.connect())).toBeInstanceOf(SIPError);
  });

  it('send fails when not connected, after a drop and when the socket throws', async () => {
    const env = makeEnv();
    expect(await rejection(env.transport.send(OPTIONS))).toBeInstanceOf(SIPError);
    const connect = env.transport.connect();
    expect(await rejection(env.transport.send(OPTIONS))).toBeInstanceOf(SIPError); // still connecting
    env.sockets.last.open();
    await connect;
    env.sockets.last.sendError = new Error('closing');
    expect(await rejection(env.transport.send(OPTIONS))).toBeInstanceOf(SIPError);
    env.sockets.last.sendError = undefined;
    env.sockets.last.serverClose();
    expect(await rejection(env.transport.send(OPTIONS))).toBeInstanceOf(SIPError);
  });

  it('CRLF-only frames are filtered, text and binary frames are delivered', async () => {
    const env = makeEnv();
    await env.connected();
    const ws = env.sockets.last;
    ws.push('\r\n');
    ws.push('\r\n\r\n');
    ws.push('');
    ws.push(RESPONSE);
    ws.push(new TextEncoder().encode(OPTIONS));
    ws.push(new TextEncoder().encode(OPTIONS).buffer);
    ws.push(42); // neither text nor bytes
    await env.clock.settle();
    const received = env.events.items.filter((e) => e.type === 'received');
    expect(received.map((e) => (e.type === 'received' ? e.data : ''))).toEqual([RESPONSE, OPTIONS, OPTIONS]);
  });

  it('a drop reports disconnected and reconnects with the 1,2,4,8,16,16 s backoff', async () => {
    const env = makeEnv();
    await env.connected();
    const dropped = env.sockets.last;
    dropped.serverClose();
    await env.clock.settle();
    expect(env.count('disconnected')).toBe(1);
    const disconnected = env.events.items.find(isType('disconnected'));
    expect(disconnected && 'error' in disconnected && disconnected.error !== undefined).toBe(true);
    expect(dropped.closed).toBe(true);
    expect(env.sockets.sockets.length).toBe(1);

    let created = 1;
    for (const [attempt, seconds] of [[1, 1], [2, 2], [3, 4], [4, 8], [5, 16], [6, 16]] as const) {
      await env.clock.advance(seconds * 1000 - 1);
      expect(env.sockets.sockets.length).toBe(created); // not a moment earlier
      await env.clock.advance(1);
      created += 1;
      expect(env.sockets.sockets.length).toBe(created);
      expect(env.events.items.filter(isType('reconnecting')).length).toBe(attempt);
      expect(env.events.items.filter(isType('reconnecting')).at(-1)).toEqual({ type: 'reconnecting', attempt });
      env.sockets.last.fail(); // the open fails: next attempt after a longer wait
      await env.clock.settle();
    }
    // the next one succeeds
    await env.clock.advance(16_000);
    expect(env.sockets.sockets.length).toBe(created + 1);
    env.sockets.last.open();
    await env.clock.settle();
    expect(env.count('connected')).toBe(2);
    // after a successful reconnect the backoff starts over
    env.sockets.last.serverClose();
    await env.clock.advance(999);
    expect(env.sockets.sockets.length).toBe(created + 1);
    await env.clock.advance(1);
    expect(env.sockets.sockets.length).toBe(created + 2);
  });

  it('applies the jitter to the reconnect delay', async () => {
    const env = makeEnv({ jitter: () => 0.2 });
    await env.connected();
    env.sockets.last.serverClose();
    await env.clock.advance(1199);
    expect(env.sockets.sockets.length).toBe(1);
    await env.clock.advance(1);
    expect(env.sockets.sockets.length).toBe(2);
  });

  it('a server drop triggers disconnect and reconnect to a connected state', async () => {
    const env = makeEnv();
    await env.connected();
    env.sockets.last.serverClose();
    await env.events.waitFor(isType('disconnected'));
    await env.clock.advance(2000);
    await env.events.waitFor((e) => e.type === 'reconnecting' && e.attempt === 1);
    env.sockets.last.open();
    await env.clock.settle();
    expect(env.count('connected')).toBe(2);
    await env.transport.send(OPTIONS);
    expect(env.sockets.last.sent).toEqual([OPTIONS]);
  });

  it('an error event on a live socket is a drop too, reported once', async () => {
    const env = makeEnv();
    await env.connected();
    env.sockets.last.fail(); // error then close
    await env.clock.settle();
    expect(env.count('disconnected')).toBe(1);
  });

  it('callbacks of a replaced or torn-down socket are ignored', async () => {
    const env = makeEnv();
    await env.connected();
    const first = env.sockets.last;
    const staleOnClose = first.onclose;
    const staleOnMessage = first.onmessage;
    const staleOnOpen = first.onopen;
    await env.transport.disconnect();
    const disconnects = env.count('disconnected');
    const second = env.transport.connect();
    env.sockets.last.open();
    await second;
    const connects = env.count('connected');
    // late callbacks from the first socket, captured before it was detached
    staleOnClose?.({});
    staleOnMessage?.({ data: RESPONSE });
    staleOnOpen?.({});
    await env.clock.advance(60_000);
    expect(env.count('disconnected')).toBe(disconnects);
    expect(env.count('connected')).toBe(connects);
    expect(env.count('received')).toBe(0);
    expect(env.sockets.sockets.length).toBe(2); // no reconnect started by the stale close
    await env.transport.send(OPTIONS);
    expect(env.sockets.last.sent).toEqual([OPTIONS]);
  });

  it('the handlers of a detached socket are cleared', async () => {
    const env = makeEnv();
    await env.connected();
    const ws = env.sockets.last;
    await env.transport.disconnect();
    expect(ws.onopen).toBeNull();
    expect(ws.onmessage).toBeNull();
    expect(ws.onclose).toBeNull();
    expect(ws.onerror).toBeNull();
  });

  it('a second connect replaces a pending first one without leaving it hanging', async () => {
    const env = makeEnv();
    const first = env.transport.connect();
    const second = env.transport.connect();
    expect(env.sockets.sockets.length).toBe(2);
    expect(env.sockets.sockets[0]?.closed).toBe(true);
    expect(await finishes(() => first.catch(() => {}))).toBe(true);
    expect(await rejection(first)).toBeInstanceOf(SIPError);
    env.sockets.sockets[0]?.open(); // the superseded socket opens late: ignored
    env.sockets.last.open();
    await second;
    expect(env.count('connected')).toBe(1);
    await env.transport.send(OPTIONS);
    expect(env.sockets.sockets[0]?.sent).toEqual([]);
    expect(env.sockets.last.sent).toEqual([OPTIONS]);
  });

  it('a second connect on an open transport reports the old connection as gone', async () => {
    const env = makeEnv();
    await env.connected();
    const old = env.sockets.last;
    const connect = env.transport.connect();
    expect(old.closed).toBe(true);
    env.sockets.last.open();
    await connect;
    await env.clock.settle();
    expect(env.events.items.map((e) => e.type)).toEqual(['connected', 'disconnected', 'connected']);
  });

  it('disconnect during an open makes connect() return and leaves nothing open', async () => {
    const env = makeEnv();
    const connect = env.transport.connect();
    const ws = env.sockets.last;
    await env.transport.disconnect();
    expect(await finishes(() => connect.catch(() => {}))).toBe(true);
    expect(await rejection(connect)).toBeInstanceOf(SIPError);
    expect(ws.closeCalls).toEqual([1000]);
    ws.open(); // late open of a torn-down socket
    await env.clock.settle();
    expect(env.count('connected')).toBe(0);
    expect(await rejection(env.transport.send(OPTIONS))).toBeInstanceOf(SIPError);
    expect(env.events.items.at(-1)).toEqual({ type: 'disconnected' });
  });

  /** disconnect() at different points of an open: the last reported state is always the true one. */
  it('disconnect before, during and after the open leaves the reported state true', async () => {
    for (const when of ['before', 'during', 'after'] as const) {
      const env = makeEnv();
      let connect: Promise<void>;
      if (when === 'before') {
        await env.transport.disconnect();
        connect = env.transport.connect();
        env.sockets.last.fail();
      } else if (when === 'during') {
        connect = env.transport.connect();
        await env.transport.disconnect();
      } else {
        connect = env.transport.connect();
        env.sockets.last.open();
        await env.transport.disconnect();
      }
      expect(await finishes(() => connect.catch(() => {}))).toBe(true);
      await env.clock.advance(60_000);
      const states = env.events.items.filter((e) => e.type !== 'received');
      const last = states.at(-1);
      if (last?.type === 'connected') throw new Error(`${when}: connected reported after disconnect`);
      expect(await rejection(env.transport.send(OPTIONS))).toBeInstanceOf(SIPError);
      expect(env.sockets.sockets.every((s) => s.closed || s.readyState !== 1)).toBe(true);
      expect(env.clock.pendingSleepers).toBe(0);
    }
  });

  it('disconnect during the reconnect backoff cancels the reconnect', async () => {
    const env = makeEnv();
    await env.connected();
    env.sockets.last.serverClose();
    await env.clock.advance(500);
    expect(env.clock.pendingSleepers).toBe(1);
    await env.transport.disconnect();
    expect(env.clock.pendingSleepers).toBe(0);
    await env.clock.advance(60_000);
    expect(env.sockets.sockets.length).toBe(1);
    expect(env.count('reconnecting')).toBe(0);
  });

  it('a manual connect during the reconnect backoff takes over from the loop', async () => {
    const env = makeEnv();
    await env.connected();
    env.sockets.last.serverClose();
    await env.clock.advance(500);
    const connect = env.transport.connect();
    env.sockets.last.open();
    await connect;
    await env.clock.advance(60_000);
    expect(env.sockets.sockets.length).toBe(2);
    expect(env.count('reconnecting')).toBe(0);
  });

  it('disconnect during a reconnect attempt stops the loop', async () => {
    const env = makeEnv();
    await env.connected();
    env.sockets.last.serverClose();
    await env.clock.advance(1000);
    expect(env.sockets.sockets.length).toBe(2);
    await env.transport.disconnect();
    expect(env.sockets.last.closed).toBe(true);
    await env.clock.advance(60_000);
    expect(env.sockets.sockets.length).toBe(2);
    expect(env.clock.pendingSleepers).toBe(0);
  });

  describe('keepalive', () => {
    it('is off by default', async () => {
      const env = makeEnv();
      await env.connected();
      expect(env.clock.pendingSleepers).toBe(0);
      await env.clock.advance(300_000);
      expect(env.sockets.last.sent).toEqual([]);
    });

    it('pings with CRLFCRLF every interval and a CRLF pong keeps the connection', async () => {
      const env = makeEnv({ keepaliveInterval: 25_000 });
      await env.connected();
      const ws = env.sockets.last;
      await env.clock.advance(24_999);
      expect(ws.sent).toEqual([]);
      await env.clock.advance(1);
      expect(ws.sent).toEqual(['\r\n\r\n']);
      ws.push('\r\n');
      await env.clock.advance(25_000);
      expect(ws.sent).toEqual(['\r\n\r\n', '\r\n\r\n']);
      ws.push('\r\n');
      await env.clock.advance(25_000 * 10);
      // pongs are never delivered as SIP messages
      expect(env.count('received')).toBe(0);
    });

    it('two missed pongs in a row lose the connection and trigger a reconnect', async () => {
      const env = makeEnv({ keepaliveInterval: 25_000 });
      await env.connected();
      const ws = env.sockets.last;
      await env.clock.advance(25_000);
      await env.clock.advance(25_000);
      expect(ws.sent).toEqual(['\r\n\r\n', '\r\n\r\n']);
      expect(env.count('disconnected')).toBe(0);
      await env.clock.advance(25_000); // third tick: two pings went unanswered
      expect(ws.sent.length).toBe(2);
      expect(env.count('disconnected')).toBe(1);
      const gone = env.events.items.find(isType('disconnected'));
      expect(gone && 'error' in gone && gone.error instanceof SIPError).toBe(true);
      expect(ws.closed).toBe(true);
      await env.clock.advance(1000);
      expect(env.sockets.sockets.length).toBe(2);
      expect(env.count('reconnecting')).toBe(1);
    });

    it('a pong between pings resets the missed count', async () => {
      const env = makeEnv({ keepaliveInterval: 25_000 });
      await env.connected();
      const ws = env.sockets.last;
      await env.clock.advance(50_000); // two pings, no pong yet
      ws.push('\r\n');
      await env.clock.advance(50_000);
      expect(env.count('disconnected')).toBe(0);
      expect(ws.sent.length).toBe(4);
    });

    it('stops with disconnect() and leaves no timer behind', async () => {
      const env = makeEnv({ keepaliveInterval: 25_000 });
      await env.connected();
      expect(env.clock.pendingSleepers).toBe(1);
      await env.transport.disconnect();
      expect(env.clock.pendingSleepers).toBe(0);
    });

    it('a ping the socket refuses does not throw out of the timer', async () => {
      const env = makeEnv({ keepaliveInterval: 25_000 });
      await env.connected();
      env.sockets.last.sendError = new Error('closing');
      await env.clock.advance(25_000);
      expect(env.count('disconnected')).toBe(0); // the close event reports the loss
      env.sockets.last.serverClose();
      await env.clock.settle();
      expect(env.count('disconnected')).toBe(1);
    });
  });
});

describe('WebSocketTransport hardening', () => {
  describe('connect timeout (M22)', () => {
    it('a socket stuck in CONNECTING fails connect() with a transport error after 15 s and is closed', async () => {
      const env = makeEnv();
      const connect = rejection(env.transport.connect());
      await env.clock.advance(14_999);
      expect(env.sockets.last.closed).toBe(false);
      await env.clock.advance(1);
      const error = await connect;
      expect(error).toBeInstanceOf(SIPError);
      expect((error as SIPError).kind).toBe('transport');
      expect(env.sockets.last.closed).toBe(true);
      expect(env.count('connected')).toBe(0);
      expect(env.clock.pendingSleepers).toBe(0);
    });

    it('is injectable', async () => {
      const env = makeEnv({ connectTimeout: 2000 });
      const connect = rejection(env.transport.connect());
      await env.clock.advance(2000);
      expect((await connect) as SIPError).toBeInstanceOf(SIPError);
    });

    it('a late open of the timed-out socket changes nothing', async () => {
      const env = makeEnv({ connectTimeout: 2000 });
      const connect = rejection(env.transport.connect());
      const stale = env.sockets.last;
      await env.clock.advance(2000);
      await connect;
      stale.open();
      await env.clock.settle();
      expect(env.count('connected')).toBe(0);
    });

    it('leaves no timer behind once the socket opens', async () => {
      const env = makeEnv();
      await env.connected();
      expect(env.clock.pendingSleepers).toBe(0);
      await env.clock.advance(60_000);
      expect(env.sockets.last.closed).toBe(false);
    });

    it('a failed open cancels the timer', async () => {
      const env = makeEnv();
      const connect = rejection(env.transport.connect());
      env.sockets.last.fail();
      await connect;
      expect(env.clock.pendingSleepers).toBe(0);
    });

    it('applies to reconnect attempts, which then back off and try again', async () => {
      const env = makeEnv({ connectTimeout: 5000 });
      await env.connected();
      env.sockets.last.serverClose();
      await env.clock.advance(1000); // attempt 1 starts, the socket never opens
      expect(env.sockets.sockets.length).toBe(2);
      await env.clock.advance(5000);
      expect(env.sockets.sockets[1]?.closed).toBe(true);
      await env.clock.advance(2000); // attempt 2 after the 2 s backoff
      expect(env.sockets.sockets.length).toBe(3);
      expect(env.count('reconnecting')).toBe(2);
      env.sockets.last.open();
      await env.events.waitFor(() => env.count('connected') === 2);
      expect(env.clock.pendingSleepers).toBe(0);
    });

    it('disconnect() during an open cancels the timer', async () => {
      const env = makeEnv();
      const connect = rejection(env.transport.connect());
      await env.transport.disconnect();
      await connect;
      expect(env.clock.pendingSleepers).toBe(0);
    });
  });

  describe('keepalive (M20)', () => {
    it('any inbound frame, not only a CRLF pong, keeps a busy connection alive', async () => {
      const env = makeEnv({ keepaliveInterval: 25_000 });
      await env.connected();
      const ws = env.sockets.last;
      for (let i = 0; i < 10; i++) {
        await env.clock.advance(25_000);
        ws.push(OPTIONS); // the server ignores CRLF pings but is talking
      }
      await env.clock.settle();
      expect(env.count('disconnected')).toBe(0);
      expect(env.count('received')).toBe(10);
    });

    it('a connection with no inbound frames at all is still dropped', async () => {
      const env = makeEnv({ keepaliveInterval: 25_000 });
      await env.connected();
      await env.clock.advance(75_000);
      expect(env.count('disconnected')).toBe(1);
    });

    it('a frame that cannot be decoded still counts as proof of life', async () => {
      const env = makeEnv({ keepaliveInterval: 25_000 });
      await env.connected();
      for (let i = 0; i < 5; i++) {
        await env.clock.advance(25_000);
        env.sockets.last.push({ not: 'a frame' });
      }
      expect(env.count('disconnected')).toBe(0);
    });
  });

  it('drops a frame over 64 KB instead of parsing it', async () => {
    const lines: string[] = [];
    const sockets = new FakeWebSocketFactory();
    const transport = new WebSocketTransport({
      url: URL_,
      clock: new TestClock(),
      webSocketFactory: sockets.create,
      logger: { log: (level, message) => void lines.push(`${level} ${message()}`) },
    });
    const received: unknown[] = [];
    void (async () => {
      for await (const e of transport.events) if (e.type === 'received') received.push(e);
    })();
    const connect = transport.connect();
    sockets.last.open();
    await connect;
    sockets.last.push('x'.repeat(70_000));
    await new Promise((r) => setTimeout(r, 10));
    expect(received).toEqual([]);
    expect(lines.some((l) => l.startsWith('warning') && l.includes('70000-character frame'))).toBe(true);
    await transport.disconnect();
  });

  describe('binary frames (low 4)', () => {
    it('sets binaryType to arraybuffer and decodes such frames', async () => {
      const env = makeEnv();
      const connect = env.transport.connect();
      expect(env.sockets.last.binaryType).toBe('arraybuffer');
      env.sockets.last.open();
      await connect;
      env.sockets.last.push(new TextEncoder().encode(RESPONSE).buffer);
      const received = await env.events.waitFor(isType('received'));
      expect(received).toEqual({ type: 'received', data: RESPONSE });
    });

    it('logs a dropped frame it cannot read', async () => {
      const lines: string[] = [];
      const sockets = new FakeWebSocketFactory();
      const transport = new WebSocketTransport({
        url: URL_,
        clock: new TestClock(),
        webSocketFactory: sockets.create,
        logger: { log: (level, message) => void lines.push(`${level} ${message()}`) },
      });
      const connect = transport.connect();
      sockets.last.open();
      await connect;
      sockets.last.push(new Blob(['abc']));
      sockets.last.push(42);
      expect(lines.filter((l) => l.startsWith('debug') && l.includes('dropping'))).toEqual([
        'debug dropping a Blob (3 bytes) frame',
        'debug dropping a number frame',
      ]);
      await transport.disconnect();
    });
  });
});
