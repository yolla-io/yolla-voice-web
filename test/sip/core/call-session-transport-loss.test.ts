import { describe, expect, it } from 'vitest';
import { SIPError } from '../../../src/sip/error';
import { CallEnvironment } from '../support/call-environment';

describe('CallSession transport loss', () => {
  it('fails with a transport error when lost while calling', async () => {
    const c = await CallEnvironment.create();
    c.reply(180);
    await c.waitForState('early');
    c.transport.dropConnection();
    const reason = await c.waitForTerminated();
    expect(reason.kind === 'failed' && reason.error.kind === 'transport').toBe(true);
  });

  it('reports localCancel when lost while cancelling', async () => {
    const c = await CallEnvironment.create();
    c.reply(180);
    await c.waitForState('early');
    await c.session.cancel();
    await c.transport.nextSentRequest();
    c.transport.dropConnection();
    expect((await c.waitForTerminated()).kind).toBe('localCancel');
  });

  it('keeps a confirmed dialog through loss and can re-INVITE after reconnect', async () => {
    const c = await CallEnvironment.create();
    c.reply(200, { sdp: 'v=0\r\n' });
    await c.waitForState('confirmed');
    await c.transport.nextSentRequest();
    c.transport.dropConnection();
    await c.env.events.waitFor((e) => e.type === 'transportStateChanged' && e.state.kind === 'disconnected');
    expect(c.session.state).toBe('confirmed');
    c.transport.restoreConnection();
    await c.env.events.waitFor((e) => e.type === 'transportStateChanged' && e.state.kind === 'connected');
    const task = c.session.reinvite('v=0\r\nice-restart\r\n');
    const re = await c.transport.nextSentRequest();
    expect(re.method).toBe('INVITE');
    expect(re.cseq?.number).toBe(2);
    c.reply(200, { sdp: 'ok', to: re });
    expect(await task).toBe('ok');
  });

  it('throws but keeps the dialog when lost during an outgoing re-INVITE', async () => {
    const c = await CallEnvironment.create();
    c.reply(200, { sdp: 'v=0\r\n' });
    await c.waitForState('confirmed');
    await c.transport.nextSentRequest();
    const task = c.session.reinvite('x');
    const settled = expect(task).rejects.toBeInstanceOf(SIPError);
    await c.transport.nextSentRequest();
    c.transport.dropConnection();
    await settled;
    expect(c.session.state).toBe('confirmed');
  });

  it('UA stop hangs up an active call', async () => {
    const c = await CallEnvironment.create();
    c.reply(200, { sdp: 'v=0\r\n' });
    await c.waitForState('confirmed');
    await c.transport.nextSentRequest();
    const stop = c.env.ua.stop();
    const bye = await c.transport.nextSentRequest();
    expect(bye.method).toBe('BYE');
    c.reply(200, { contact: null, to: bye });
    await stop;
    expect((await c.waitForTerminated()).kind).toBe('localHangup');
    await c.env.events.waitFor((e) => e.type === 'transportStateChanged' && e.state.kind === 'disconnected');
  });
});
