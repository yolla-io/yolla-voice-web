import { describe, expect, it } from 'vitest';
import { SIPError } from '../../../src/sip/error';
import { SIPURI } from '../../../src/sip/message/uri';
import { CallEnvironment } from '../support/call-environment';

describe('CallSession invite', () => {
  it('carries identity, offer and extra headers', async () => {
    const c = await CallEnvironment.create({ extraHeaders: [{ name: 'X-Client-Call-ID', value: 'u-1' }] });
    expect(c.invite.method).toBe('INVITE');
    expect(c.invite.uri.user).toBe('+4915112345678');
    expect(c.invite.headers.get('From')?.startsWith('<sip:alice@sip.example.com>;tag=')).toBe(true);
    expect(c.invite.headers.get('Contact')).toBe(
      '<sip:alice@tok1.invalid;transport=ws>;+sip.instance="<urn:uuid:00000000-0000-0000-0000-000000000001>"',
    );
    expect(c.invite.headers.get('Authorization')).toBe('Bearer jwt');
    expect(c.invite.headers.get('X-Client-Call-ID')).toBe('u-1');
    expect(c.invite.body).toBe('v=0\r\noffer\r\n');
    expect(c.session.state).toBe('calling');
    expect(c.session.callID).toBe(c.invite.callID);
  });

  it('progresses through early media to confirmed and ACKs', async () => {
    const c = await CallEnvironment.create();
    c.reply(100, { toTag: null, contact: null });
    await c.waitForState('proceeding');
    c.reply(183, { sdp: 'v=0\r\nearly\r\n' });
    await c.waitForState('early');
    await c.callEvents.waitFor((e) => e.type === 'remoteAnswer' && e.sdp === 'v=0\r\nearly\r\n' && e.early);
    c.reply(180);
    await c.callEvents.waitFor((e) => e.type === 'provisional' && e.status === 180 && !e.hasSDP);
    c.reply(200, { sdp: 'v=0\r\nearly\r\n', recordRoute: '<sip:p1.example.com;lr>' });
    await c.waitForState('confirmed');
    const ack = await c.transport.nextSentRequest();
    expect(ack.method).toBe('ACK');
    expect(ack.cseq?.number).toBe(1);
    expect(ack.cseq?.method).toBe('ACK');
    expect(ack.uri.toString()).toBe('sip:gw@10.0.0.1:5060');
    expect(ack.headers.all('Route')).toEqual(['<sip:p1.example.com;lr>']);
    expect(ack.topVia?.branch).not.toBe(c.invite.topVia?.branch);
    // early answer from 183 (early: true) and the final answer from 200 (early: false), even when identical
    await c.callEvents.waitFor((e) => e.type === 'remoteAnswer' && e.sdp === 'v=0\r\nearly\r\n' && !e.early);
    expect(c.callEvents.items.filter((e) => e.type === 'remoteAnswer').length).toBe(2);
    expect(c.session.dialog?.state).toBe('confirmed');
  });

  it('delivers an answer in 200 without early media', async () => {
    const c = await CallEnvironment.create();
    c.reply(180);
    c.reply(200, { sdp: 'v=0\r\nfinal\r\n' });
    await c.callEvents.waitFor((e) => e.type === 'remoteAnswer' && e.sdp === 'v=0\r\nfinal\r\n' && !e.early);
    await c.waitForState('confirmed');
  });

  it('terminates with a rejected error and headers on rejection', async () => {
    const c = await CallEnvironment.create();
    c.reply(486, { extra: [['Reason', 'SIP;cause=486;text="Busy"'], ['X-Error-Code', 'busy']] });
    const reason = await c.waitForTerminated();
    expect(reason.kind).toBe('failed');
    if (reason.kind !== 'failed') return;
    expect(reason.error.kind).toBe('rejected');
    expect(reason.error.details.status).toBe(486);
    expect(reason.error.details.headers?.get('X-Error-Code')).toBe('busy');
    expect((await c.transport.nextSentRequest()).method).toBe('ACK');
    expect(c.session.state).toBe('terminated');
  });

  it('INVITE timeout cancels and fails', async () => {
    const c = await CallEnvironment.create();
    c.reply(180);
    await c.waitForState('early');
    await c.clock.advance(90_000);
    const cancel = await c.transport.nextSentRequest();
    expect(cancel.method).toBe('CANCEL');
    c.reply(200, { toTag: null, contact: null, to: cancel });
    c.reply(487);
    expect((await c.waitForTerminated()).kind).toBe('timeout');
  });

  it('transaction timeout fails the call', async () => {
    const c = await CallEnvironment.create();
    await c.clock.advance(32_000);
    const reason = await c.waitForTerminated();
    expect(reason.kind).toBe('failed');
    if (reason.kind === 'failed') expect(reason.error.kind).toBe('timeout');
  });

  it('rejects a second concurrent INVITE', async () => {
    const c = await CallEnvironment.create();
    const args = { to: new SIPURI({ user: '+1', host: 'sip.example.com' }), offer: 'v=0', extraHeaders: [], delegate: c.delegate };
    await expect(c.env.ua.invite(args)).rejects.toBeInstanceOf(SIPError);
    c.reply(603);
    await c.waitForTerminated();
    const again = await c.env.ua.invite(args);
    expect(again.state).toBe('calling');
  });

  it('ignores a late provisional after termination', async () => {
    const c = await CallEnvironment.create();
    c.reply(603);
    await c.waitForTerminated();
    c.reply(180);
    await c.clock.settle();
    expect(c.session.state).toBe('terminated');
  });
});
