import { describe, expect, it } from 'vitest';
import { SIPError } from '../../../src/sip/error';
import { SIPReason } from '../../../src/sip/message/message';
import { CallEnvironment } from '../support/call-environment';
import { finishes } from '../support/event-collector';
import { inDialogRequest } from '../support/test-messages';
import { sentMoreThan } from '../support/util';

/** Confirmed call with the initial ACK consumed. */
async function confirmed(): Promise<CallEnvironment> {
  const c = await CallEnvironment.create();
  c.reply(200, { sdp: 'v=0\r\n' });
  await c.waitForState('confirmed');
  await c.transport.nextSentRequest(); // ACK
  return c;
}

describe('CallSession termination', () => {
  it('defers CANCEL before 1xx until a provisional arrives', async () => {
    const c = await CallEnvironment.create();
    await c.session.cancel();
    expect(c.session.state).toBe('cancelling');
    expect(await sentMoreThan(c.transport, 1)).toBe(false);
    expect(c.transport.sent.length).toBe(1);
    c.reply(100, { toTag: null, contact: null });
    const cancel = await c.transport.nextSentRequest();
    expect(cancel.method).toBe('CANCEL');
    expect(cancel.topVia?.branch).toBe(c.invite.topVia?.branch);
    expect(cancel.cseq?.number).toBe(1);
    expect(cancel.cseq?.method).toBe('CANCEL');
    c.reply(200, { toTag: null, contact: null, to: cancel });
    c.reply(487);
    expect((await c.waitForTerminated()).kind).toBe('localCancel');
    expect((await c.transport.nextSentRequest()).method).toBe('ACK');
  });

  it('sends CANCEL immediately after ringing', async () => {
    const c = await CallEnvironment.create();
    c.reply(180);
    await c.waitForState('early');
    await c.session.cancel();
    expect((await c.transport.nextSentRequest()).method).toBe('CANCEL');
    c.reply(487);
    expect((await c.waitForTerminated()).kind).toBe('localCancel');
  });

  it('answers a CANCEL race with 200 by ACK and BYE', async () => {
    const c = await CallEnvironment.create();
    c.reply(180);
    await c.waitForState('early');
    await c.session.cancel();
    await c.transport.nextSentRequest(); // CANCEL
    c.reply(200, { sdp: 'v=0\r\n' });
    const ack = await c.transport.nextSentRequest();
    expect(ack.method).toBe('ACK');
    const bye = await c.transport.nextSentRequest();
    expect(bye.method).toBe('BYE');
    expect(bye.to?.tag).toBe('srvtag');
    expect(bye.cseq?.number).toBe(2);
    c.reply(200, { toTag: 'srvtag', contact: null, to: bye });
    expect((await c.waitForTerminated()).kind).toBe('localCancel');
  });

  it('sends BYE when cancelling an answered call', async () => {
    const c = await CallEnvironment.create();
    c.reply(180);
    c.reply(200, { sdp: 'v=0\r\n' });
    expect((await c.transport.nextSentRequest()).method).toBe('ACK');
    await c.waitForState('confirmed');
    const cancel = c.session.cancel(); // returns once the BYE is answered
    const bye = await c.transport.nextSentRequest();
    expect(bye.method).toBe('BYE');
    expect(bye.to?.tag).toBe('srvtag');
    c.reply(200, { toTag: 'srvtag', contact: null, to: bye });
    await cancel;
    expect((await c.waitForTerminated()).kind).toBe('localHangup');
  });

  it('terminates after a timeout when CANCEL gets no 487', async () => {
    const c = await CallEnvironment.create();
    c.reply(180);
    await c.waitForState('early');
    await c.session.cancel();
    await c.transport.nextSentRequest();
    await c.clock.advance(32_000);
    expect((await c.waitForTerminated()).kind).toBe('localCancel');
  });

  it('hangup sends BYE with Reason and waits for 200', async () => {
    const c = await confirmed();
    const hang = c.session.hangup(new SIPReason('SIP', 200, 'User hung up'));
    const bye = await c.transport.nextSentRequest();
    expect(bye.method).toBe('BYE');
    expect(bye.headers.get('Reason')).toBe('SIP;cause=200;text="User hung up"');
    expect(bye.headers.get('Authorization')).toBe('Bearer jwt');
    c.reply(200, { toTag: 'srvtag', contact: null, to: bye });
    await hang;
    expect((await c.waitForTerminated()).kind).toBe('localHangup');
  });

  it('still terminates locally on a 401 to BYE', async () => {
    const c = await confirmed();
    const hang = c.session.hangup();
    const bye = await c.transport.nextSentRequest();
    expect(bye.method).toBe('BYE');
    c.reply(401, { toTag: 'srvtag', contact: null, to: bye });
    await hang;
    expect((await c.waitForTerminated()).kind).toBe('localHangup');
    expect(c.session.state).toBe('terminated');
    expect(c.transport.sentRequests.filter((r) => r.method === 'BYE').length).toBe(1);
  });

  it('hangup before answer behaves like cancel', async () => {
    const c = await CallEnvironment.create();
    c.reply(180);
    await c.waitForState('early');
    await c.session.hangup();
    expect((await c.transport.nextSentRequest()).method).toBe('CANCEL');
  });

  it('answers and reports a remote BYE', async () => {
    const c = await confirmed();
    const bye = inDialogRequest('BYE', c.invite, {
      cseq: 1,
      extra: [['Reason', 'SIP;cause=200;text="Call transferred"'], ['X-End-Reason', 'transferred']],
    });
    c.transport.receive(bye);
    const ok = await c.transport.nextSentResponse();
    expect(ok.statusCode).toBe(200);
    expect(ok.cseq?.method).toBe('BYE');
    const reason = await c.waitForTerminated();
    expect(reason.kind).toBe('remoteHangup');
    if (reason.kind === 'remoteHangup') expect(reason.reason?.text).toBe('Call transferred');
  });

  it('answers INFO and OPTIONS in dialog with 200 and UPDATE with 501', async () => {
    const c = await confirmed();
    c.transport.receive(inDialogRequest('INFO', c.invite, { cseq: 1, branch: 'z9hG4bKi1', extra: [['Content-Type', 'application/dtmf-relay']] }));
    expect((await c.transport.nextSentResponse()).statusCode).toBe(200);
    await c.callEvents.waitFor((e) => e.type === 'info');
    c.transport.receive(inDialogRequest('OPTIONS', c.invite, { cseq: 2, branch: 'z9hG4bKo1' }));
    expect((await c.transport.nextSentResponse()).statusCode).toBe(200);
    c.transport.receive(inDialogRequest('UPDATE', c.invite, { cseq: 3, branch: 'z9hG4bKu1' }));
    expect((await c.transport.nextSentResponse()).statusCode).toBe(501);
  });

  it('still terminates when BYE fails on the transport', async () => {
    const c = await confirmed();
    c.transport.sendError = SIPError.transport();
    await c.session.hangup();
    expect((await c.waitForTerminated()).kind).toBe('localHangup');
  });

  it('concurrent hangups send one BYE and both wait for it', async () => {
    const c = await confirmed();
    const first = c.session.hangup();
    const bye = await c.transport.nextSentRequest();
    expect(bye.method).toBe('BYE');
    const second = c.session.hangup().then(() => c.session.state);
    expect(await sentMoreThan(c.transport, 3)).toBe(false);
    expect(c.transport.sentRequests.filter((r) => r.method === 'BYE').length).toBe(1);
    c.reply(200, { toTag: 'srvtag', contact: null, to: bye });
    await first;
    // The second caller returns only once the call has ended, like the first.
    expect(await finishes(() => second)).toBe(true);
    expect(await second).toBe('terminated');
    expect((await c.waitForTerminated()).kind).toBe('localHangup');
    expect(c.transport.sentRequests.filter((r) => r.method === 'BYE').length).toBe(1);
  });
});
