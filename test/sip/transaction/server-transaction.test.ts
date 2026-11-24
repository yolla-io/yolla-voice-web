import { describe, expect, it } from 'vitest';
import { NoopLogger } from '../../../src/sip/logger';
import { Method, SIPResponse } from '../../../src/sip/message/message';
import { standardTimers } from '../../../src/sip/timers';
import { TransactionLayer } from '../../../src/sip/transaction/transaction-layer';
import { FakeTransport } from '../support/fake-transport';
import { TestClock } from '../support/test-clock';
import { inDialogRequest, invite } from '../support/test-messages';

function makeLayer(): { layer: TransactionLayer; transport: FakeTransport; clock: TestClock } {
  const transport = new FakeTransport();
  const clock = new TestClock();
  return { layer: new TransactionLayer(transport, clock, standardTimers, NoopLogger), transport, clock };
}

describe('ServerTransaction', () => {
  it('a new request then a final response terminates a non-INVITE', async () => {
    const { layer, transport } = makeLayer();
    const bye = inDialogRequest(Method.BYE, invite());
    const out = await layer.receiveRequest(bye);
    if (out.type !== 'new') throw new Error('expected new');
    expect(out.request.method).toBe(Method.BYE);
    expect(layer.activeServerCount).toBe(1);
    await layer.respond(SIPResponse.to(out.request, 200), out.id);
    const sent = await transport.nextSentResponse();
    expect(sent.statusCode).toBe(200);
    expect(sent.cseq?.method).toBe(Method.BYE);
    expect(layer.activeServerCount).toBe(0);
  });

  it('a retransmission is absorbed and the last response resent', async () => {
    const { layer, transport } = makeLayer();
    const reinvite = inDialogRequest(Method.INVITE, invite(), { sdp: 'v=0\r\n' });
    const out = await layer.receiveRequest(reinvite);
    if (out.type !== 'new') throw new Error('expected new');
    await layer.respond(SIPResponse.to(reinvite, 100), out.id);
    await transport.nextSentResponse();
    expect((await layer.receiveRequest(reinvite)).type).toBe('absorbed');
    expect((await transport.nextSentResponse()).statusCode).toBe(100);
  });

  it('a non-2xx INVITE response waits for ACK then terminates', async () => {
    const { layer, transport, clock } = makeLayer();
    const reinvite = inDialogRequest(Method.INVITE, invite(), { branch: 'z9hG4bKre1' });
    const out = await layer.receiveRequest(reinvite);
    if (out.type !== 'new') throw new Error('expected new');
    await layer.respond(SIPResponse.to(reinvite, 488), out.id);
    await transport.nextSentResponse();
    expect(layer.activeServerCount).toBe(1);
    const ack = inDialogRequest(Method.ACK, invite(), { branch: 'z9hG4bKre1' });
    ack.headers.set('CSeq', '1 ACK');
    expect((await layer.receiveRequest(ack)).type).toBe('absorbed');
    expect(layer.activeServerCount).toBe(0);
    // and without ACK, timer H clears it
    const out2 = await layer.receiveRequest(inDialogRequest(Method.INVITE, invite(), { branch: 'z9hG4bKre2' }));
    if (out2.type !== 'new') throw new Error('expected new');
    await layer.respond(SIPResponse.to(reinvite, 488), out2.id);
    await clock.advance(33_000);
    expect(layer.activeServerCount).toBe(0);
  });

  it('a 2xx INVITE response terminates immediately and the ACK is returned', async () => {
    const { layer, transport } = makeLayer();
    const reinvite = inDialogRequest(Method.INVITE, invite(), { branch: 'z9hG4bKre1' });
    const out = await layer.receiveRequest(reinvite);
    if (out.type !== 'new') throw new Error('expected new');
    await layer.respond(SIPResponse.to(reinvite, 200), out.id);
    await transport.nextSentResponse();
    expect(layer.activeServerCount).toBe(0);
    const ack = inDialogRequest(Method.ACK, invite(), { branch: 'z9hG4bKack1' });
    ack.headers.set('CSeq', '1 ACK');
    const result = await layer.receiveRequest(ack);
    if (result.type !== 'ack') throw new Error('expected ack');
    expect(result.request.method).toBe(Method.ACK);
  });

  it('a CANCEL for a pending INVITE gets 200 and 487', async () => {
    const { layer, transport } = makeLayer();
    const inv = inDialogRequest(Method.INVITE, invite(), { branch: 'z9hG4bKre1' });
    const out = await layer.receiveRequest(inv);
    if (out.type !== 'new') throw new Error('expected new');
    await layer.respond(SIPResponse.to(inv, 180), out.id);
    await transport.nextSentResponse();
    const cancel = inv.clone();
    cancel.method = Method.CANCEL;
    cancel.headers.set('CSeq', '1 CANCEL');
    cancel.body = undefined;
    expect((await layer.receiveRequest(cancel)).type).toBe('absorbed');
    const sent = await transport.waitForSent(3);
    const codes = sent.filter((m): m is SIPResponse => m instanceof SIPResponse).map((r) => [r.statusCode, r.cseq?.method]);
    expect(codes[1]).toEqual([200, Method.CANCEL]);
    expect(codes[2]).toEqual([487, Method.INVITE]);
  });

  it('a CANCEL without an INVITE is reported as new', async () => {
    const { layer } = makeLayer();
    const cancel = inDialogRequest(Method.INVITE, invite(), { branch: 'z9hG4bKnone' });
    cancel.method = Method.CANCEL;
    cancel.headers.set('CSeq', '1 CANCEL');
    cancel.body = undefined;
    expect((await layer.receiveRequest(cancel)).type).toBe('new');
  });

  it('a request without a branch is absorbed', async () => {
    const { layer } = makeLayer();
    const bad = inDialogRequest(Method.BYE, invite());
    bad.headers.set('Via', 'SIP/2.0/UDP 10.0.0.1');
    expect((await layer.receiveRequest(bad)).type).toBe('absorbed');
  });
});

describe('ServerTransaction respond guard', () => {
  it('does not answer a transaction that is no longer proceeding (after the layer sent 487 for a CANCEL)', async () => {
    const { layer, transport } = makeLayer();
    const reinvite = inDialogRequest(Method.INVITE, invite(), { branch: 'z9hG4bKre9', sdp: 'v=0\r\n' });
    const out = await layer.receiveRequest(reinvite);
    if (out.type !== 'new') throw new Error('expected new');
    const cancel = inDialogRequest(Method.CANCEL, invite(), { branch: 'z9hG4bKre9' });
    expect((await layer.receiveRequest(cancel)).type).toBe('absorbed');
    expect((await transport.nextSentResponse()).statusCode).toBe(200); // for the CANCEL
    expect((await transport.nextSentResponse()).statusCode).toBe(487);
    const before = transport.sent.length;
    await expect(layer.respond(SIPResponse.to(reinvite, 200), out.id)).rejects.toMatchObject({ kind: 'invalidState' });
    expect(transport.sent.length).toBe(before);
  });

  it('does not send a second final response, even concurrently', async () => {
    const { layer, transport } = makeLayer();
    const reinvite = inDialogRequest(Method.INVITE, invite(), { branch: 'z9hG4bKre8', sdp: 'v=0\r\n' });
    const out = await layer.receiveRequest(reinvite);
    if (out.type !== 'new') throw new Error('expected new');
    const first = layer.respond(SIPResponse.to(reinvite, 488), out.id);
    const second = layer.respond(SIPResponse.to(reinvite, 200), out.id);
    await expect(second).rejects.toMatchObject({ kind: 'invalidState' });
    await first;
    expect(transport.sentResponses.map((r) => r.statusCode)).toEqual([488]);
  });
});
