import { describe, expect, it, vi } from 'vitest';
import { RequestSender } from '../../../src/sip/auth/request-sender';
import { Registration, type SIPRegistrationState } from '../../../src/sip/core/registration';
import { NoopLogger } from '../../../src/sip/logger';
import type { SIPRequest } from '../../../src/sip/message/message';
import { standardTimers } from '../../../src/sip/timers';
import { TransactionLayer } from '../../../src/sip/transaction/transaction-layer';
import { FakeTransport } from '../support/fake-transport';
import { makeFactory } from '../support/request-factory-env';
import { TestClock } from '../support/test-clock';
import { response } from '../support/test-messages';

class Env {
  readonly transport = new FakeTransport();
  readonly clock = new TestClock();
  readonly layer = new TransactionLayer(this.transport, this.clock, standardTimers, NoopLogger);
  readonly factory = makeFactory();
  readonly sender = new RequestSender(this.layer, 'jwt');
  readonly states: SIPRegistrationState[] = [];
  readonly registration: Registration;

  constructor(expires = 600) {
    const config = { ...this.factory.configuration, registerExpires: expires };
    this.registration = new Registration(this.factory, this.sender, this.clock, config, NoopLogger, (s) => this.states.push(s));
  }

  get registeredExpires(): number[] {
    return this.states.flatMap((s) => (s.kind === 'registered' ? [s.expires] : []));
  }
  get failed(): number {
    return this.states.filter((s) => s.kind === 'failed').length;
  }

  async waitForRegistered(timeoutMs = 2000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (this.registeredExpires.length === 0) {
      if (Date.now() >= deadline) throw new Error('timed out waiting for registered');
      await new Promise((r) => setTimeout(r, 5));
    }
  }

  async reply(
    status: number,
    o: { contactExpires?: number; expiresHeader?: number; minExpires?: number } = {},
  ): Promise<SIPRequest> {
    const req = await this.transport.nextSentRequest();
    const extra: Array<[string, string]> = [];
    if (o.expiresHeader !== undefined) extra.push(['Expires', String(o.expiresHeader)]);
    if (o.minExpires !== undefined) extra.push(['Min-Expires', String(o.minExpires)]);
    const contact = o.contactExpires === undefined ? null : `<sip:alice@abc123.invalid;transport=ws>;expires=${o.contactExpires}`;
    await this.layer.receiveResponse(response(status, req, { toTag: 'reg', contact, extra }));
    return req;
  }
}

describe('Registration', () => {
  it('registers on start and refreshes before expiry', async () => {
    const env = new Env();
    env.registration.start();
    const first = await env.reply(200, { contactExpires: 300 });
    expect(first.headers.get('Expires')).toBe('600');
    expect(first.cseq?.number).toBe(1);
    await env.clock.settle();
    expect(env.registeredExpires).toEqual([300]);
    await env.clock.advance(269_000);
    expect(env.transport.sent.length).toBe(1);
    await env.clock.advance(1_000);
    const refresh = await env.reply(200, { contactExpires: 300 });
    expect(refresh.cseq?.number).toBe(2);
    expect(refresh.callID).toBe(first.callID);
  });

  it('effective expires prefers the matching contact, then the header, then the requested value', () => {
    const factory = makeFactory();
    const req = factory.register('c', 1, 600);
    const byContact = response(200, req, { contact: '<sip:alice@abc123.invalid;transport=ws>;expires=120', extra: [['Expires', '500']] });
    expect(Registration.effectiveExpires(byContact, 600, factory.contact.uri)).toBe(120);
    const byHeader = response(200, req, { contact: '<sip:other@x>;expires=120', extra: [['Expires', '500']] });
    expect(Registration.effectiveExpires(byHeader, 600, factory.contact.uri)).toBe(500);
    const fallback = response(200, req, { contact: null });
    expect(Registration.effectiveExpires(fallback, 600, factory.contact.uri)).toBe(600);
    expect(Registration.refreshDelay(600)).toBe(540_000);
    expect(Registration.refreshDelay(20)).toBe(15_000);
    expect(Registration.retryDelay(1)).toBe(5_000);
    expect(Registration.retryDelay(4)).toBe(40_000);
    expect(Registration.retryDelay(9)).toBe(60_000);
  });

  it('423 Interval Too Brief retries with Min-Expires', async () => {
    const env = new Env();
    env.registration.start();
    await env.reply(423, { minExpires: 1800 });
    const retry = await env.reply(200, { contactExpires: 1800 });
    expect(retry.headers.get('Expires')).toBe('1800');
    expect(retry.contacts[0]?.expires).toBe(1800);
    expect(retry.cseq?.number).toBe(2);
    await env.clock.settle();
    expect(env.registeredExpires).toEqual([1800]);
  });

  it('a failure retries with backoff', async () => {
    const env = new Env();
    env.registration.start();
    await env.reply(503);
    await env.clock.settle();
    expect(env.failed).toBe(1);
    await env.clock.advance(4_000);
    expect(env.transport.sent.length).toBe(1);
    await env.clock.advance(1_000);
    await env.reply(503);
    await env.clock.advance(9_000);
    expect(env.transport.sent.length).toBe(2);
    await env.clock.advance(1_000);
    await env.reply(200, { contactExpires: 600 });
    await env.clock.settle();
    expect(env.registeredExpires).toEqual([600]);
  });

  it('a transport reconnect re-registers immediately and cancels the refresh', async () => {
    const env = new Env();
    env.registration.start();
    await env.reply(200, { contactExpires: 600 });
    env.registration.transportDidConnect();
    const again = await env.reply(200, { contactExpires: 600 });
    expect(again.cseq?.number).toBe(2);
    await env.clock.advance(539_000);
    expect(env.transport.sent.length).toBe(2);
    await env.clock.advance(1_000);
    expect((await env.transport.waitForSent(3)).length).toBe(3);
  });

  it('a reconnect during an in-flight REGISTER is queued once', async () => {
    const env = new Env();
    env.registration.start();
    await env.transport.waitForSent(1); // first REGISTER in flight, not consumed
    env.registration.transportDidConnect();
    env.registration.transportDidConnect();
    await env.reply(200, { contactExpires: 600 });
    const second = await env.reply(200, { contactExpires: 600 });
    expect(second.cseq?.number).toBe(2);
    await expect(env.transport.waitForSent(3, 100)).rejects.toBeDefined();
    expect(env.transport.sent.length).toBe(2);
  });

  it('stop sends an un-REGISTER and waits for the response', async () => {
    const env = new Env();
    env.registration.start();
    await env.reply(200, { contactExpires: 600 });
    await env.waitForRegistered();
    const stopTask = env.registration.stop();
    const unreg = await env.reply(200, { contactExpires: 0 });
    expect(unreg.headers.get('Expires')).toBe('0');
    expect(unreg.contacts[0]?.expires).toBe(0);
    await stopTask;
    await env.clock.settle();
    expect(env.registration.state.kind).toBe('unregistered');
  });

  it('stop gives up after two seconds', async () => {
    const env = new Env();
    env.registration.start();
    await env.reply(200, { contactExpires: 600 });
    await env.waitForRegistered();
    const stopTask = env.registration.stop();
    await env.transport.nextSentRequest();
    await env.clock.advance(2_000);
    await stopTask;
  });
});

describe('Registration hardening (M24 and low 9)', () => {
  it('refreshDelay is clamped to [5 s, 2^31-1 ms]', () => {
    expect(Registration.refreshDelay(600)).toBe(540_000);
    expect(Registration.refreshDelay(30)).toBe(25_000);
    expect(Registration.refreshDelay(1)).toBe(5000);
    expect(Registration.refreshDelay(0)).toBe(5000);
    expect(Registration.refreshDelay(-100)).toBe(5000);
    expect(Registration.refreshDelay(Number.NaN)).toBe(5000);
    expect(Registration.refreshDelay(2_592_000)).toBe(2 ** 31 - 1);
    expect(Registration.refreshDelay(Number.MAX_SAFE_INTEGER)).toBe(2 ** 31 - 1);
  });

  it('expires=0 in the Contact falls back to the requested lease, with no 1 s refresh loop', async () => {
    const env = new Env();
    env.registration.start();
    await env.reply(200, { contactExpires: 0 });
    await env.clock.settle();
    expect(env.registeredExpires).toEqual([600]);
    await env.clock.advance(60_000);
    expect(env.transport.sent.length).toBe(1);
    await env.clock.advance(480_000); // 540 s in all
    const refresh = await env.reply(200, { contactExpires: 0 });
    expect(refresh.cseq?.number).toBe(2);
  });

  it('expires=0 or a negative Expires header falls back too', async () => {
    const zero = new Env();
    zero.registration.start();
    await zero.reply(200, { expiresHeader: 0 });
    await zero.clock.settle();
    expect(zero.registeredExpires).toEqual([600]);
    const negative = new Env();
    negative.registration.start();
    await negative.reply(200, { expiresHeader: -5 });
    await negative.clock.settle();
    expect(negative.registeredExpires).toEqual([600]);
  });

  it('expires=2_592_000 refreshes after the clamped delay, not at once and not never', async () => {
    const env = new Env();
    env.registration.start();
    await env.reply(200, { contactExpires: 2_592_000 });
    await env.clock.settle();
    expect(env.registeredExpires).toEqual([2_592_000]);
    await env.clock.advance(2 ** 31 - 2);
    expect(env.transport.sent.length).toBe(1);
    await env.clock.advance(1);
    const refresh = await env.reply(200, { contactExpires: 2_592_000 });
    expect(refresh.cseq?.number).toBe(2);
  });

  it('a 423 answered after stop() does not send a second REGISTER', async () => {
    const env = new Env();
    env.registration.start();
    const first = await env.transport.nextSentRequest();
    await env.registration.stop(); // nothing registered yet: no un-REGISTER
    await env.layer.receiveResponse(response(423, first, { toTag: 'reg', contact: null, extra: [['Min-Expires', '3600']] }));
    await env.clock.advance(5000);
    expect(env.transport.sentRequests.length).toBe(1);
    expect(env.registration.state.kind).toBe('unregistered');
  });

  it('waitUntilRegistered removes its abort listener when it settles', async () => {
    const env = new Env();
    const abort = new AbortController();
    const remove = vi.spyOn(abort.signal, 'removeEventListener');
    env.registration.start();
    const waiting = env.registration.waitUntilRegistered(abort.signal);
    await env.reply(200, { contactExpires: 300 });
    await waiting;
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
  });

  it('waitUntilRegistered removes its abort listener on failure and on abort too', async () => {
    const failing = new Env();
    const a = new AbortController();
    const removeA = vi.spyOn(a.signal, 'removeEventListener');
    failing.registration.start();
    const waiting = failing.registration.waitUntilRegistered(a.signal).catch((e: unknown) => e);
    await failing.reply(500);
    expect(await waiting).toBeDefined();
    expect(removeA).toHaveBeenCalled();

    const aborted = new Env();
    const b = new AbortController();
    const waitingB = aborted.registration.waitUntilRegistered(b.signal).catch((e: unknown) => e);
    b.abort();
    expect(((await waitingB) as { kind: string }).kind).toBe('cancelled');
  });
});
