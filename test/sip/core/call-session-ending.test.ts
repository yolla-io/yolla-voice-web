import { describe, expect, it } from 'vitest';
import { CallEnvironment } from '../support/call-environment';

/** Ending a call waits for the gateway only briefly (`endWait`); what the gateway does later is still handled. */
describe('CallSession ending', () => {
  it('ends a confirmed call when the BYE is not answered in endWait', async () => {
    const c = await CallEnvironment.create();
    c.reply(200, { sdp: 'v=0\r\n' });
    await c.waitForState('confirmed');
    await c.transport.nextSentRequest(); // ACK
    const hang = c.session.hangup();
    expect((await c.transport.nextSentRequest()).method).toBe('BYE');
    await c.clock.advance(3_000);
    await hang;
    expect((await c.waitForTerminated()).kind).toBe('localHangup');
  });

  it('lets the user hang up while an INVITE timeout is cancelling: the call then ends as a local cancel', async () => {
    const c = await CallEnvironment.create();
    c.reply(180);
    await c.waitForState('early');
    await c.clock.advance(90_000); // the INVITE timeout starts a cancel
    expect((await c.transport.nextSentRequest()).method).toBe('CANCEL');
    expect(c.session.state).toBe('cancelling');
    await c.session.hangup();
    c.reply(487);
    expect((await c.waitForTerminated()).kind).toBe('localCancel');
  });

  it('keeps a timeout as the end reason when the 2xx crosses its cancel', async () => {
    const c = await CallEnvironment.create();
    c.reply(180);
    await c.waitForState('early');
    await c.clock.advance(90_000);
    await c.transport.nextSentRequest(); // CANCEL
    c.reply(200, { sdp: 'v=0\r\n' });
    expect((await c.transport.nextSentRequest()).method).toBe('ACK');
    const bye = await c.transport.nextSentRequest();
    expect(bye.method).toBe('BYE');
    c.reply(200, { toTag: 'srvtag', contact: null, to: bye });
    expect((await c.waitForTerminated()).kind).toBe('timeout');
  });

  it('does not follow a redirect that crossed the cancel', async () => {
    const c = await CallEnvironment.create();
    c.reply(180);
    await c.waitForState('early');
    await c.session.cancel();
    await c.transport.nextSentRequest(); // CANCEL
    c.reply(302, { contact: '<sip:other@sip.example.com>' });
    expect((await c.waitForTerminated()).kind).toBe('localCancel');
    expect(c.transport.sentRequests.filter((r) => r.method === 'INVITE').length).toBe(1);
  });

  it('sends the deferred CANCEL on a provisional that arrives after the call has already ended', async () => {
    const c = await CallEnvironment.create();
    await c.session.cancel(); // no provisional yet: the CANCEL waits
    await c.clock.advance(3_000); // the wait ends the call for the app
    expect((await c.waitForTerminated()).kind).toBe('localCancel');
    expect(c.transport.sent.length).toBe(1);
    c.reply(100, { toTag: null, contact: null });
    const cancel = await c.transport.nextSentRequest();
    expect(cancel.method).toBe('CANCEL');
  });

  it('writes the deferred CANCEL before the connection closes', async () => {
    const c = await CallEnvironment.create();
    await c.session.cancel();
    await c.clock.advance(3_000);
    await c.waitForTerminated();
    await c.session.sendCancelBeforeClosing();
    expect((await c.transport.nextSentRequest()).method).toBe('CANCEL');
    await c.session.sendCancelBeforeClosing(); // only once
    expect(c.transport.sentRequests.filter((r) => r.method === 'CANCEL').length).toBe(1);
  });

  it('reports the INVITE as settled once it has its final answer', async () => {
    const c = await CallEnvironment.create();
    let settled = false;
    void c.session.waitUntilSettled().then(() => (settled = true));
    c.reply(180);
    await c.waitForState('early');
    expect(settled).toBe(false);
    c.reply(486);
    await c.waitForTerminated();
    await c.session.waitUntilSettled();
    expect(settled).toBe(true);
  });

  it('stopWhenCallSettles keeps the connection until the live INVITE is over, and the late provisional gets its CANCEL', async () => {
    const c = await CallEnvironment.create();
    await c.session.cancel();
    await c.clock.advance(3_000);
    await c.waitForTerminated();
    let stopped = false;
    const stopping = c.env.ua.stopWhenCallSettles().then(() => (stopped = true));
    await c.clock.advance(1_000);
    expect(stopped).toBe(false); // the INVITE is still live at the gateway
    c.reply(100, { toTag: null, contact: null });
    const cancel = await c.transport.nextSentRequest();
    expect(cancel.method).toBe('CANCEL');
    c.reply(487);
    await stopping;
    expect(stopped).toBe(true);
  });

  it('stopWhenCallSettles stops at once when the call ended in the ordinary way', async () => {
    const c = await CallEnvironment.create();
    c.reply(486);
    await c.waitForTerminated();
    await c.env.ua.stopWhenCallSettles();
  });
});
