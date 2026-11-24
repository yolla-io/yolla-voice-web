import { describe, expect, it } from 'vitest';
import { NoopLogger } from '../../../src/sip/logger';
import { SIPUserAgent } from '../../../src/sip/core/user-agent';
import { standardTimers } from '../../../src/sip/timers';
import { TransactionLayer } from '../../../src/sip/transaction/transaction-layer';
import { CallEnvironment } from '../support/call-environment';
import { FakeTransport } from '../support/fake-transport';
import { TestClock } from '../support/test-clock';
import { invite as makeInvite, register, response } from '../support/test-messages';
import { UAEnvironment } from '../support/ua-environment';
import { sentMoreThan, sleep } from '../support/util';

/** Regression tests for the final-review findings (C1, C2, I1, I2, I3, I4, I6). */
describe('review fixes', () => {
  // C1
  it('re-ACKs a retransmitted 200 instead of sending BYE', async () => {
    const c = await CallEnvironment.create();
    c.reply(200, { sdp: 'v=0\r\n' });
    await c.waitForState('confirmed');
    await c.transport.nextSentRequest(); // first ACK
    c.reply(200, { sdp: 'v=0\r\n' }); // UAS retransmits 2xx (ACK not yet seen)
    const again = await c.transport.nextSentRequest();
    expect(again.method).toBe('ACK');
    expect(again.cseq?.number).toBe(1);
    expect(again.to?.tag).toBe('srvtag');
    await sentMoreThan(c.transport, c.transport.sent.length, 150);
    expect(c.transport.sentRequests.filter((r) => r.method === 'BYE')).toEqual([]);
    expect(c.session.state).toBe('confirmed');
  });

  // C2
  it('a stray INVITE 2xx does not block the receive loop', async () => {
    const env = new UAEnvironment({ register: false });
    await env.ua.start();
    const invite = makeInvite({ branch: 'z9hG4bKold' });
    env.transport.receive(response(200, invite, { toTag: 'fork2' }));
    await env.transport.nextSentRequest(); // ACK
    expect((await env.transport.nextSentRequest()).method).toBe('BYE');
    env.transport.receive(env.serverRequest('OPTIONS'));
    expect((await env.transport.nextSentResponse()).statusCode).toBe(200);
  });

  // I1
  it('ACKs and BYEs a late 200 after the CANCEL timeout', async () => {
    const c = await CallEnvironment.create();
    c.reply(180);
    await c.waitForState('early');
    await c.session.cancel();
    await c.transport.nextSentRequest(); // CANCEL
    await c.clock.advance(32_000);
    expect((await c.waitForTerminated()).kind).toBe('localCancel');
    c.reply(200, { sdp: 'v=0\r\n' });
    expect((await c.transport.nextSentRequest()).method).toBe('ACK');
    expect((await c.transport.nextSentRequest()).method).toBe('BYE');
  });

  // I3
  it('matches a response arriving before the send completes', async () => {
    const transport = new FakeTransport();
    transport.sendDelay = 200;
    const layer = new TransactionLayer(transport, new TestClock(), standardTimers, NoopLogger);
    const reg = register();
    const task = layer.send(reg);
    await sleep(50);
    expect(await layer.receiveResponse(response(200, reg, { toTag: null, contact: null }))).toBe(true);
    expect((await task).statusCode).toBe(200);
  });

  // I4
  it('can restart after stop', async () => {
    const env = new UAEnvironment({ register: false });
    await env.ua.start();
    await env.ua.stop();
    await env.ua.start();
    expect(env.transport.connectCount).toBe(2);
    env.transport.receive(env.serverRequest('OPTIONS'));
    expect((await env.transport.nextSentResponse()).statusCode).toBe(200);
  });

  // I6
  it('uses the configured instance id in the REGISTER contact', async () => {
    const env = new UAEnvironment({ register: true });
    const ua = new SIPUserAgent(
      { ...env.config, instanceID: '11111111-2222-3333-4444-555555555555' },
      { transport: env.transport, clock: env.clock, random: env.random, logger: NoopLogger },
    );
    await ua.start();
    const reg = await env.transport.nextSentRequest();
    expect(reg.headers.get('Contact')).toContain('urn:uuid:11111111-2222-3333-4444-555555555555');
  });
});
