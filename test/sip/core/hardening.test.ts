import { describe, expect, it, vi } from 'vitest';
import { SIPUserAgent } from '../../../src/sip/core/user-agent';
import { NoopLogger } from '../../../src/sip/logger';
import { CallEnvironment } from '../support/call-environment';
import { FakeTransport } from '../support/fake-transport';
import { FixedRandom } from '../support/fixed-random';
import { TestClock } from '../support/test-clock';
import { inDialogRequest, invite as makeInvite, response } from '../support/test-messages';
import { UAEnvironment } from '../support/ua-environment';
import { methodsSent, sleep } from '../support/util';

describe('BYE of a stray or late 2xx carries the credentials (M21)', () => {
  it('a late 200 after the CANCEL timeout: ACK without credentials, BYE with Authorization: Bearer', async () => {
    const c = await CallEnvironment.create();
    c.reply(180);
    await c.waitForState('early');
    await c.session.cancel();
    await c.transport.nextSentRequest(); // CANCEL
    await c.clock.advance(32_000);
    expect((await c.waitForTerminated()).kind).toBe('localCancel');
    c.reply(200, { sdp: 'v=0\r\n' });
    const ack = await c.transport.nextSentRequest();
    expect(ack.method).toBe('ACK');
    expect(ack.headers.get('Authorization')).toBeUndefined();
    const bye = await c.transport.nextSentRequest();
    expect(bye.method).toBe('BYE');
    expect(bye.headers.get('Authorization')).toBe('Bearer jwt');
    // still detached: the receive loop keeps working while the BYE waits for its answer
    c.transport.receive(c.env.serverRequest('OPTIONS'));
    expect((await c.transport.nextSentResponse()).statusCode).toBe(200);
  });

  it('a stray INVITE 2xx: ACK without credentials, BYE with Authorization: Bearer', async () => {
    const env = new UAEnvironment({ register: false });
    await env.ua.start();
    const invite = makeInvite({ branch: 'z9hG4bKold' });
    const ok = response(200, invite, { toTag: 'fork2' });
    ok.headers.set('From', invite.headers.get('From')!);
    env.transport.receive(ok);
    const ack = await env.transport.nextSentRequest();
    expect(ack.method).toBe('ACK');
    expect(ack.headers.get('Authorization')).toBeUndefined();
    const bye = await env.transport.nextSentRequest();
    expect(bye.method).toBe('BYE');
    expect(bye.headers.get('Authorization')).toBe('Bearer jwt');
  });
});

describe('CANCEL (low 1)', () => {
  it('does not follow a redirect once the caller has cancelled', async () => {
    const c = await CallEnvironment.create();
    c.reply(180);
    await c.waitForState('early');
    await c.session.cancel();
    expect((await c.transport.nextSentRequest()).method).toBe('CANCEL');
    c.reply(302, { toTag: 'r1', contact: '<sip:+4915112345678@gw2.example.com>' });
    expect((await c.waitForTerminated()).kind).toBe('localCancel');
    expect(c.transport.sentRequests.filter((r) => r.method === 'INVITE').length).toBe(1);
  });
});

describe('a terminated call stays terminated (low 2)', () => {
  it('a BYE that arrives while the 2xx ACK is being written is not undone by the 2xx', async () => {
    const c = await CallEnvironment.create();
    c.transport.sendDelay = 100; // the ACK write takes a while
    c.reply(200, { sdp: 'v=0\r\n' });
    await sleep(20);
    c.transport.sendDelay = undefined; // only the ACK write is slow
    c.transport.receive(inDialogRequest('BYE', c.invite));
    expect((await c.waitForTerminated()).kind).toBe('remoteHangup');
    await sleep(400);
    expect(c.session.state).toBe('terminated');
    const events = c.callEvents.items;
    const terminatedAt = events.findIndex((e) => e.type === 'terminated');
    expect(events.slice(terminatedAt + 1)).toEqual([]);
    expect(events.some((e) => e.type === 'remoteAnswer')).toBe(false);
    expect(methodsSent(c.transport)).not.toContain('BYE');
  });

  it('a call that timed out while the ACK was being written is BYEd, not left half-open', async () => {
    const c = await CallEnvironment.create();
    c.transport.sendDelay = 500;
    c.reply(200, { sdp: 'v=0\r\n' });
    await sleep(20);
    c.transport.sendDelay = undefined;
    await c.clock.advance(90_000); // the INVITE timer fires: cancelling, the 2xx is still being ACKed
    await c.clock.advance(32_000); // the CANCEL wait ends: terminated
    expect(c.session.state).toBe('terminated');
    await sleep(600);
    expect(c.session.state).toBe('terminated');
    const bye = c.transport.sentRequests.find((r) => r.method === 'BYE');
    expect(bye?.headers.get('Authorization')).toBe('Bearer jwt');
  });
});

describe('SIPUserAgent hardening', () => {
  it('stop() races hangup() itself against the 2 s limit (a BYE nobody answers cannot hold it for 32 s)', async () => {
    const c = await CallEnvironment.create();
    c.reply(200, { sdp: 'v=0\r\n' });
    await c.waitForState('confirmed');
    await c.transport.nextSentRequest(); // ACK
    let done = false;
    void c.env.ua.stop().then(() => (done = true));
    await c.clock.advance(1999);
    expect(c.transport.sentRequests.some((r) => r.method === 'BYE')).toBe(true);
    expect(done).toBe(false);
    await c.clock.advance(1);
    await sleep(20);
    expect(done).toBe(true);
    expect(c.clock.pendingSleepers).toBeGreaterThanOrEqual(0);
  });

  it('stop() of a call that ends at once does not wait', async () => {
    const c = await CallEnvironment.create();
    c.reply(200, { sdp: 'v=0\r\n' });
    await c.waitForState('confirmed');
    await c.transport.nextSentRequest();
    const stopping = c.env.ua.stop();
    const bye = await c.transport.nextSentRequest();
    c.transport.receive(response(200, bye, { toTag: null, contact: null }));
    await stopping; // no clock advance needed
    expect(c.session.state).toBe('terminated');
  });

  it('UA.events keeps at most 1000 unread events, dropping the oldest', async () => {
    const env = new UAEnvironment({ register: false });
    const transport = new FakeTransport();
    const ua = new SIPUserAgent({ ...env.config, register: false }, {
      transport, clock: new TestClock(), random: new FixedRandom(), logger: NoopLogger,
    });
    await ua.start();
    for (let attempt = 1; attempt <= 1500; attempt++) transport.events.emit({ type: 'reconnecting', attempt });
    await sleep(100);
    const it = ua.events[Symbol.asyncIterator]();
    const first = await it.next();
    expect(first.value).toMatchObject({ type: 'transportStateChanged', state: { kind: 'reconnecting', attempt: 501 } });
    for (let i = 1; i < 1000; i++) await it.next();
    const next = await Promise.race([it.next().then(() => 'event'), sleep(30).then(() => 'empty')]);
    expect(next).toBe('empty');
    await it.return?.();
  });
});

describe('keepalive configuration (M20)', () => {
  it('is disabled by default', async () => {
    const { makeConfiguration } = await import('../../../src/sip/core/configuration');
    const config = makeConfiguration({
      wssURL: 'wss://sip.example.com/sip', domain: 'sip.example.com', user: 'alice',
      bearerToken: 'jwt', userAgent: 'x',
    });
    expect(config.keepaliveInterval).toBe(0);
  });

  it('SIPUserAgent hands SIPConfiguration.keepaliveInterval to its WebSocket transport', async () => {
    const { FakeWebSocketFactory } = await import('../support/fake-websocket');
    const sockets = new FakeWebSocketFactory();
    vi.stubGlobal('WebSocket', function (url: string, protocols: string[]) {
      return sockets.create(url, protocols);
    });
    try {
      const env = new UAEnvironment({ register: false });
      const clock = new TestClock();
      const ua = new SIPUserAgent({ ...env.config, register: false, keepaliveInterval: 25_000 }, {
        clock, random: new FixedRandom(), logger: NoopLogger,
      });
      const started = ua.start();
      sockets.last.open();
      await started;
      await clock.advance(25_000);
      expect(sockets.last.sent).toEqual(['\r\n\r\n']);
      await ua.stop();

      // and with the default (0) nothing is ever pinged
      const quiet = new SIPUserAgent({ ...env.config, register: false }, { clock, random: new FixedRandom(), logger: NoopLogger });
      const quietStarted = quiet.start();
      sockets.last.open();
      await quietStarted;
      await clock.advance(300_000);
      expect(sockets.last.sent).toEqual([]);
      await quiet.stop();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
