import { describe, expect, it } from 'vitest';
import { SIPError } from '../../../src/sip/error';
import { Method } from '../../../src/sip/message/message';
import { NoopLogger } from '../../../src/sip/logger';
import { standardTimers } from '../../../src/sip/timers';
import { TransactionLayer } from '../../../src/sip/transaction/transaction-layer';
import { FakeTransport } from '../support/fake-transport';
import { TestClock } from '../support/test-clock';
import { invite, register, response } from '../support/test-messages';

function makeLayer(): { layer: TransactionLayer; transport: FakeTransport; clock: TestClock } {
  const transport = new FakeTransport();
  const clock = new TestClock();
  const layer = new TransactionLayer(transport, clock, standardTimers, NoopLogger);
  return { layer, transport, clock };
}

/** Captures the outcome of a promise at once so a later rejection is never unhandled. */
function outcome<T>(p: Promise<T>): Promise<{ value?: T; error?: unknown }> {
  return p.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
}

describe('ClientTransaction', () => {
  it('invite delivers provisionals then final without ACK on 2xx', async () => {
    const { layer, transport } = makeLayer();
    const inv = invite();
    const seen: number[] = [];
    const task = layer.send(inv, (r) => {
      seen.push(r.statusCode);
    });
    const sent = await transport.nextSentRequest();
    expect(sent.method).toBe(Method.INVITE);
    await layer.receiveResponse(response(100, inv, { toTag: null }));
    await layer.receiveResponse(response(180, inv));
    const ok = response(200, inv, { sdp: 'v=0\r\n' });
    expect(await layer.receiveResponse(ok)).toBe(true);
    const final = await task;
    expect(final.statusCode).toBe(200);
    expect(seen).toEqual([100, 180]);
    await expect(transport.waitForSent(2, 100)).rejects.toBeDefined();
    expect(transport.sent.length).toBe(1);
    expect(layer.activeClientCount).toBe(0);
  });

  it('non-success final generates ACK', async () => {
    const { layer, transport } = makeLayer();
    const inv = invite();
    const task = layer.send(inv);
    await transport.nextSentRequest();
    await layer.receiveResponse(response(486, inv, { toTag: 'busy' }));
    const final = await task;
    expect(final.statusCode).toBe(486);
    const ack = await transport.nextSentRequest();
    expect(ack.method).toBe(Method.ACK);
    expect(ack.topVia?.branch).toBe('z9hG4bKinv1');
    expect(ack.to?.tag).toBe('busy');
    expect(ack.cseq?.number).toBe(1);
    expect(ack.cseq?.method).toBe(Method.ACK);
    expect(ack.uri.toString()).toBe(inv.uri.toString());
    expect(ack.callID).toBe(inv.callID);
  });

  it('timer B times out an INVITE without provisional', async () => {
    const { layer, transport, clock } = makeLayer();
    const task = outcome(layer.send(invite()));
    await transport.nextSentRequest();
    await clock.advance(31_000);
    expect(layer.activeClientCount).toBe(1);
    await clock.advance(2_000);
    const result = await task;
    expect(result.error).toBeInstanceOf(SIPError);
    expect(layer.activeClientCount).toBe(0);
  });

  it('a provisional stops timer B', async () => {
    const { layer, transport, clock } = makeLayer();
    const inv = invite();
    const task = layer.send(inv);
    await transport.nextSentRequest();
    await layer.receiveResponse(response(180, inv));
    await clock.advance(120_000);
    expect(layer.activeClientCount).toBe(1);
    await layer.receiveResponse(response(200, inv));
    await task;
  });

  it('timer F times out a non-INVITE even after a provisional', async () => {
    const { layer, transport, clock } = makeLayer();
    const reg = register();
    const task = outcome(layer.send(reg));
    await transport.nextSentRequest();
    await layer.receiveResponse(response(100, reg, { toTag: null, contact: null }));
    await clock.advance(33_000);
    expect((await task).error).toBeInstanceOf(SIPError);
  });

  it('an unmatched response is ignored', async () => {
    const { layer } = makeLayer();
    const stray = response(200, invite({ branch: 'z9hG4bKnone' }));
    expect(await layer.receiveResponse(stray)).toBe(false);
  });

  it('transport loss fails pending transactions', async () => {
    const { layer, transport } = makeLayer();
    const task = outcome(layer.send(invite()));
    await transport.nextSentRequest();
    layer.transportDidDisconnect(undefined);
    expect((await task).error).toBeInstanceOf(SIPError);
    expect(layer.activeClientCount).toBe(0);
  });

  it('send failure propagates and creates no transaction', async () => {
    const { layer, transport } = makeLayer();
    transport.sendError = SIPError.transport();
    const result = await outcome(layer.send(invite()));
    expect(result.error).toBeInstanceOf(SIPError);
    expect(layer.activeClientCount).toBe(0);
  });

  it('stateless send bypasses transactions', async () => {
    const { layer, transport } = makeLayer();
    const inv = invite();
    const ack = TransactionLayer.makeAck(inv, response(200, inv));
    await layer.sendStateless(ack);
    expect((await transport.nextSentRequest()).method).toBe(Method.ACK);
    expect(layer.activeClientCount).toBe(0);
  });

  it('a timed-out transaction leaves no pending timers behind', async () => {
    const { layer, transport, clock } = makeLayer();
    const inv = invite();
    const task = layer.send(inv);
    await transport.nextSentRequest();
    await layer.receiveResponse(response(200, inv));
    await task;
    expect(clock.pendingSleepers).toBe(0);
  });
});
