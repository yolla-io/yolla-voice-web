import { describe, expect, it } from 'vitest';
import { SIPError } from '../../../src/sip/error';
import { CallEnvironment } from '../support/call-environment';
import { finishes } from '../support/event-collector';
import { inDialogRequest } from '../support/test-messages';
import { sentMoreThan } from '../support/util';

/** Confirmed call with the initial ACK consumed. */
async function confirmed(): Promise<CallEnvironment> {
  const c = await CallEnvironment.create();
  c.reply(200, { sdp: 'v=0\r\n' });
  await c.waitForState('confirmed');
  await c.transport.nextSentRequest();
  return c;
}

const settle = <T>(p: Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> =>
  p.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );

describe('CallSession re-INVITE', () => {
  it('outgoing re-INVITE returns the answer and ACKs', async () => {
    const c = await confirmed();
    const task = c.session.reinvite('v=0\r\na=sendonly\r\n');
    const re = await c.transport.nextSentRequest();
    expect(re.method).toBe('INVITE');
    expect(re.cseq?.number).toBe(2);
    expect(re.to?.tag).toBe('srvtag');
    expect(re.body).toBe('v=0\r\na=sendonly\r\n');
    expect(re.headers.get('Contact')).toBe('<sip:alice@tok1.invalid;transport=ws>');
    expect(re.uri.toString()).toBe('sip:gw@10.0.0.1:5060');
    c.reply(200, { sdp: 'v=0\r\na=recvonly\r\n', contact: '<sip:gw@10.0.0.2:5060>', to: re });
    expect(await task).toBe('v=0\r\na=recvonly\r\n');
    const ack = await c.transport.nextSentRequest();
    expect(ack.method).toBe('ACK');
    expect(ack.cseq?.number).toBe(2);
    expect(ack.uri.host).toBe('10.0.0.2');
    expect(c.session.state).toBe('confirmed');
  });

  it('retries after a 491 glare delay', async () => {
    const c = await confirmed();
    const task = c.session.reinvite('v=0\r\n');
    const first = await c.transport.nextSentRequest();
    c.reply(491, { to: first });
    await c.transport.nextSentRequest(); // ACK for 491
    await c.clock.advance(2000);
    expect(c.transport.sent.length).toBe(4);
    await c.clock.advance(100);
    const second = await c.transport.nextSentRequest();
    expect(second.method).toBe('INVITE');
    expect(second.cseq?.number).toBe(3);
    c.reply(200, { sdp: 'ok', to: second });
    expect(await task).toBe('ok');
  });

  it('gives up glare after three retries', async () => {
    const c = await confirmed();
    const task = c.session.reinvite('v=0\r\n');
    const outcome = settle(task);
    for (let i = 0; i < 4; i++) {
      const re = await c.transport.nextSentRequest();
      c.reply(491, { to: re });
      await c.transport.nextSentRequest();
      await c.clock.advance(2100);
    }
    const r = await outcome;
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toBeInstanceOf(SIPError);
    expect(c.session.state).toBe('confirmed');
  });

  it('keeps the dialog after a rejected re-INVITE', async () => {
    const c = await confirmed();
    const task = c.session.reinvite('v=0\r\n');
    const outcome = settle(task);
    const re = await c.transport.nextSentRequest();
    c.reply(488, { to: re });
    await c.transport.nextSentRequest(); // ACK
    expect((await outcome).ok).toBe(false);
    expect(c.session.state).toBe('confirmed');
    const hang = c.session.hangup();
    const bye = await c.transport.nextSentRequest();
    expect(bye.method).toBe('BYE');
    expect(bye.cseq?.number).toBe(3);
    c.reply(200, { contact: null, to: bye });
    await hang;
  });

  it('terminates the dialog on a re-INVITE 481', async () => {
    const c = await confirmed();
    const task = c.session.reinvite('v=0\r\n');
    const outcome = settle(task);
    const re = await c.transport.nextSentRequest();
    c.reply(481, { to: re });
    expect((await outcome).ok).toBe(false);
    const reason = await c.waitForTerminated();
    expect(reason.kind === 'failed' && reason.error.kind === 'rejected' && reason.error.details.status === 481).toBe(true);
  });

  it('terminates with unauthorized on a re-INVITE 401', async () => {
    const c = await confirmed();
    const task = c.session.reinvite('v=0\r\n');
    const outcome = settle(task);
    const re = await c.transport.nextSentRequest();
    expect(re.headers.get('Authorization')).toBe('Bearer jwt');
    c.reply(401, { extra: [['WWW-Authenticate', 'Bearer realm="sip.example.com", error="invalid_token"']], to: re });
    const r = await outcome;
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toBeInstanceOf(SIPError);
      expect((r.error as SIPError).kind).toBe('unauthorized');
    }
    const reason = await c.waitForTerminated();
    expect(reason.kind === 'failed' && reason.error.kind === 'unauthorized').toBe(true);
    expect(c.session.state).toBe('terminated');
    expect(c.transport.sentRequests.filter((r) => r.method === 'INVITE').length).toBe(2); // no second attempt
  });

  it('serializes outgoing re-INVITEs', async () => {
    const c = await confirmed();
    const t1 = c.session.reinvite('one');
    const first = await c.transport.nextSentRequest();
    const t2 = c.session.reinvite('two');
    expect(await sentMoreThan(c.transport, 3)).toBe(false); // INVITE, ACK, re-INVITE #1 so far
    expect(c.transport.sent.length).toBe(3);
    c.reply(200, { sdp: 'a1', to: first });
    expect(await t1).toBe('a1');
    await c.transport.nextSentRequest(); // ACK
    const second = await c.transport.nextSentRequest();
    expect(second.body).toBe('two');
    expect(second.cseq?.number).toBe(3);
    c.reply(200, { sdp: 'a2', to: second });
    expect(await t2).toBe('a2');
  });

  it('throws on re-INVITE before confirmed', async () => {
    const c = await CallEnvironment.create();
    await expect(c.session.reinvite('x')).rejects.toBeInstanceOf(SIPError);
  });

  it('answers an incoming re-INVITE via the delegate and an ACK stops the timer', async () => {
    const c = await confirmed();
    c.transport.receive(inDialogRequest('INVITE', c.invite, { cseq: 1, branch: 'z9hG4bKre1', sdp: 'v=0\r\nhold\r\n' }));
    const ok = await c.transport.nextSentResponse();
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toBe(c.delegate.answer);
    expect(ok.headers.get('Contact')).toBe('<sip:alice@tok1.invalid;transport=ws>');
    expect(c.delegate.offers).toEqual(['v=0\r\nhold\r\n']);
    const ack = inDialogRequest('ACK', c.invite, { cseq: 1, branch: 'z9hG4bKack1' });
    ack.headers.set('CSeq', '1 ACK');
    c.transport.receive(ack);
    await c.clock.settle();
    await c.clock.advance(33_000);
    expect(c.session.state).toBe('confirmed');
    expect(c.transport.sentRequests.at(-1)?.method).toBe('ACK'); // no BYE was sent
  });

  it('ends the call with BYE when an incoming re-INVITE is never ACKed', async () => {
    const c = await confirmed();
    c.transport.receive(inDialogRequest('INVITE', c.invite, { cseq: 1, branch: 'z9hG4bKre1', sdp: 'o' }));
    await c.transport.nextSentResponse();
    await c.clock.advance(32_000);
    const bye = await c.transport.nextSentRequest();
    expect(bye.method).toBe('BYE');
    c.reply(200, { contact: null, to: bye });
    const reason = await c.waitForTerminated();
    expect(reason.kind === 'failed' && reason.error.kind === 'timeout').toBe(true);
  });

  it('answers 488 when the delegate refuses', async () => {
    const c = await confirmed();
    c.delegate.shouldThrow = true;
    c.transport.receive(inDialogRequest('INVITE', c.invite, { cseq: 1, branch: 'z9hG4bKre1', sdp: 'o' }));
    expect((await c.transport.nextSentResponse()).statusCode).toBe(488);
    expect(c.session.state).toBe('confirmed');
  });

  it('answers 491, not a final 488, when the delegate reports invalid state', async () => {
    const c = await confirmed();
    c.delegate.throwInvalidState = true;
    c.transport.receive(inDialogRequest('INVITE', c.invite, { cseq: 1, branch: 'z9hG4bKre1', sdp: 'o' }));
    expect((await c.transport.nextSentResponse()).statusCode).toBe(491);
    expect(c.session.state).toBe('confirmed');
  });

  it('answers 491 to an incoming re-INVITE during an outgoing one', async () => {
    const c = await confirmed();
    const task = c.session.reinvite('mine');
    const mine = await c.transport.nextSentRequest();
    c.transport.receive(inDialogRequest('INVITE', c.invite, { cseq: 1, branch: 'z9hG4bKre1', sdp: 'theirs' }));
    expect((await c.transport.nextSentResponse()).statusCode).toBe(491);
    c.reply(200, { sdp: 'a', to: mine });
    expect(await task).toBe('a');
  });

  it('answers 500 to an in-dialog request with a lower CSeq', async () => {
    const c = await confirmed();
    c.transport.receive(inDialogRequest('INFO', c.invite, { cseq: 5, branch: 'z9hG4bKi5' }));
    expect((await c.transport.nextSentResponse()).statusCode).toBe(200);
    c.transport.receive(inDialogRequest('INFO', c.invite, { cseq: 4, branch: 'z9hG4bKi4' }));
    expect((await c.transport.nextSentResponse()).statusCode).toBe(500);
    expect(c.session.state).toBe('confirmed');
  });

  it('times out a re-INVITE with 100 and no final response', async () => {
    const c = await confirmed();
    const outcome = settle(c.session.reinvite('v=0\r\n'));
    const re = await c.transport.nextSentRequest();
    c.reply(100, { toTag: null, contact: null, to: re });
    await c.clock.advance(179_000);
    expect(c.session.state).toBe('confirmed');
    await c.clock.advance(1000);
    expect(await finishes(() => outcome)).toBe(true);
    const r = await outcome;
    expect(!r.ok && r.error instanceof SIPError && r.error.kind === 'timeout').toBe(true);
    const reason = await c.waitForTerminated();
    expect(reason.kind === 'failed' && reason.error.kind === 'timeout').toBe(true);
  });

  it('restarts the proceeding timer on each provisional', async () => {
    const c = await confirmed();
    const task = c.session.reinvite('v=0\r\n');
    const outcome = settle(task);
    const re = await c.transport.nextSentRequest();
    c.reply(100, { toTag: null, contact: null, to: re });
    await c.clock.advance(100_000);
    c.reply(180, { contact: null, to: re });
    await c.clock.advance(100_000);
    expect(c.session.state).toBe('confirmed');
    c.reply(200, { sdp: 'v=0\r\nanswer\r\n', to: re });
    expect(await finishes(() => outcome)).toBe(true);
    const r = await outcome;
    expect(r.ok && r.value).toBe('v=0\r\nanswer\r\n');
  });
});
