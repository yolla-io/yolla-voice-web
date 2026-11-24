import { describe, expect, it } from 'vitest';
import { SIPError } from '../../../src/sip/error';
import { SIPURI } from '../../../src/sip/message/uri';
import { CallEnvironment, RecordingDelegate } from '../support/call-environment';
import { finishes } from '../support/event-collector';
import { invite as makeInvite, response } from '../support/test-messages';
import { UAEnvironment } from '../support/ua-environment';
import { methodsSent, sentMoreThan, sleep } from '../support/util';

const to1001 = (): SIPURI => new SIPURI({ user: '1001', host: 'sip.example.com' });

describe('SIPUserAgent', () => {
  it('start connects and registers with bearer', async () => {
    const env = new UAEnvironment();
    await env.ua.start();
    expect(env.transport.connectCount).toBe(1);
    const reg = await env.transport.nextSentRequest();
    expect(reg.method).toBe('REGISTER');
    expect(reg.headers.get('Authorization')).toBe('Bearer jwt');
    expect(reg.topVia?.host).toBe('tok1.invalid');
    env.transport.receive(response(200, reg, { toTag: 'reg', contact: reg.headers.get('Contact') ?? null }));
    await env.events.waitFor((e) => e.type === 'registrationStateChanged' && e.state.kind === 'registered' && e.state.expires === 600);
    await env.events.waitFor((e) => e.type === 'transportStateChanged' && e.state.kind === 'connected');
  });

  it('start without register sends nothing', async () => {
    const env = new UAEnvironment({ register: false });
    await env.ua.start();
    expect(await sentMoreThan(env.transport, 0)).toBe(false);
    expect(env.transport.sent).toEqual([]);
  });

  it('start fails when the transport cannot connect', async () => {
    const env = new UAEnvironment();
    env.transport.connectError = SIPError.transport();
    await expect(env.ua.start()).rejects.toBeInstanceOf(SIPError);
  });

  it('OPTIONS gets 200 with Allow', async () => {
    const env = new UAEnvironment({ register: false });
    await env.ua.start();
    env.transport.receive(env.serverRequest('OPTIONS'));
    const r = await env.transport.nextSentResponse();
    expect(r.statusCode).toBe(200);
    expect(r.headers.get('Allow')).toBe('INVITE, ACK, CANCEL, BYE, OPTIONS');
    expect(r.headers.get('Accept')).toBe('application/sdp');
    expect(r.to?.tag).toBeDefined();
  });

  it('out-of-dialog INVITE gets 603', async () => {
    const env = new UAEnvironment({ register: false });
    await env.ua.start();
    const invite = env.serverRequest('INVITE');
    invite.setBody('v=0\r\n', 'application/sdp');
    env.transport.receive(invite);
    expect((await env.transport.nextSentResponse()).statusCode).toBe(603);
    await env.events.waitFor((e) => e.type === 'incomingRequestRejected' && e.method === 'INVITE' && e.status === 603);
  });

  it('stray BYE gets 481 and unknown method gets 405', async () => {
    const env = new UAEnvironment({ register: false });
    await env.ua.start();
    env.transport.receive(env.serverRequest('BYE', 'z9hG4bKb1'));
    expect((await env.transport.nextSentResponse()).statusCode).toBe(481);
    env.transport.receive(env.serverRequest('PUBLISH', 'z9hG4bKp1'));
    const r = await env.transport.nextSentResponse();
    expect(r.statusCode).toBe(405);
    expect(r.headers.get('Allow')).toBe('INVITE, ACK, CANCEL, BYE, OPTIONS');
  });

  it('stray INVITE 2xx gets ACK and BYE', async () => {
    const env = new UAEnvironment({ register: false });
    await env.ua.start();
    const invite = makeInvite({ branch: 'z9hG4bKold' });
    const ok = response(200, invite, { toTag: 'fork2', recordRoute: '<sip:p1.example.com;lr>' });
    ok.headers.set('From', invite.headers.get('From')!);
    env.transport.receive(ok);
    const ack = await env.transport.nextSentRequest();
    expect(ack.method).toBe('ACK');
    expect(ack.uri.toString()).toBe('sip:gw@10.0.0.1:5060');
    expect(ack.cseq?.number).toBe(1);
    expect(ack.to?.tag).toBe('fork2');
    expect(ack.headers.all('Route')).toEqual(['<sip:p1.example.com;lr>']);
    const bye = await env.transport.nextSentRequest();
    expect(bye.method).toBe('BYE');
    expect(bye.cseq?.number).toBe(2);
    expect(bye.callID).toBe(invite.callID);
    expect(bye.from?.tag).toBe('ftag');
  });

  it('ignores a garbage frame', async () => {
    const env = new UAEnvironment({ register: false });
    await env.ua.start();
    env.transport.receive('\r\n\r\n');
    env.transport.receive('not sip at all');
    env.transport.receive(env.serverRequest('OPTIONS'));
    expect((await env.transport.nextSentResponse()).statusCode).toBe(200);
  });

  it('INVITE leaves only after REGISTER succeeds', async () => {
    const env = new UAEnvironment();
    await env.ua.start();
    const call = env.ua.invite({ to: to1001(), offer: 'v=0\r\n', delegate: new RecordingDelegate() });
    const register = await env.transport.nextSentRequest();
    expect(register.method).toBe('REGISTER');
    await sleep(100);
    expect(env.transport.sent.length).toBe(1);
    env.transport.receive(response(200, register, { toTag: 'reg', contact: register.headers.get('Contact') ?? null }));
    expect((await env.transport.nextSentRequest()).method).toBe('INVITE');
    await call;
  });

  it('a rejected REGISTER fails the INVITE', async () => {
    const env = new UAEnvironment();
    await env.ua.start();
    const call = env.ua.invite({ to: to1001(), offer: 'v=0\r\n', delegate: new RecordingDelegate() });
    const outcome = call.then(
      () => undefined,
      (error: unknown) => error,
    );
    const register = await env.transport.nextSentRequest();
    env.transport.receive(response(403, register, { toTag: 'reg', contact: null }));
    const error = await outcome;
    expect(error).toBeInstanceOf(SIPError);
    expect((error as SIPError).status).toBe(403);
    expect(env.transport.sent.length).toBe(1);
  });

  it('emits disconnect and re-registers on reconnect', async () => {
    const env = new UAEnvironment();
    await env.startRegistered();
    env.transport.dropConnection();
    await env.events.waitFor((e) => e.type === 'transportStateChanged' && e.state.kind === 'disconnected');
    env.transport.restoreConnection();
    const reg = await env.transport.nextSentRequest();
    expect(reg.method).toBe('REGISTER');
    expect(reg.cseq?.number).toBe(2);
  });

  it('stop unregisters and disconnects', async () => {
    const env = new UAEnvironment();
    await env.startRegistered();
    const stop = env.ua.stop();
    const unreg = await env.transport.nextSentRequest();
    expect(unreg.method).toBe('REGISTER');
    expect(unreg.headers.get('Expires')).toBe('0');
    env.transport.receive(response(200, unreg, { toTag: 'reg', contact: null }));
    await stop;
    await env.events.waitFor((e) => e.type === 'registrationStateChanged' && e.state.kind === 'unregistered');
    await env.events.waitFor((e) => e.type === 'transportStateChanged' && e.state.kind === 'disconnected');
  });

  it('start passes unauthorized through', async () => {
    const env = new UAEnvironment();
    env.transport.connectError = SIPError.unauthorized();
    await expect(env.ua.start()).rejects.toMatchObject({ kind: 'unauthorized' });
  });

  it('stop during ringing sends CANCEL before disconnecting', async () => {
    const c = await CallEnvironment.create(); // no registration
    c.reply(180);
    await c.waitForState('early');
    const stop = c.env.ua.stop();
    const cancel = await c.transport.nextSentRequest();
    expect(cancel.method).toBe('CANCEL');
    c.reply(200, { toTag: null, contact: null, to: cancel });
    c.reply(487);
    expect(await finishes(() => stop)).toBe(true);
    const before = (c.transport.sentAtDisconnect ?? []).filter((m) => 'method' in m).map((m) => ('method' in m ? m.method : ''));
    expect(before).toEqual(['INVITE', 'CANCEL', 'ACK']);
    expect((await c.waitForTerminated()).kind).toBe('localCancel');
  });

  it('stop before any provisional waits for it and cancels', async () => {
    const c = await CallEnvironment.create();
    const stop = c.env.ua.stop();
    await c.waitForState('cancelling');
    c.reply(100, { toTag: null, contact: null });
    const cancel = await c.transport.nextSentRequest();
    expect(cancel.method).toBe('CANCEL');
    c.reply(487);
    expect(await finishes(() => stop)).toBe(true);
    const before = (c.transport.sentAtDisconnect ?? []).filter((m) => 'method' in m).map((m) => ('method' in m ? m.method : ''));
    expect(before).toEqual(['INVITE', 'CANCEL', 'ACK']);
    expect(methodsSent(c.transport)[0]).toBe('INVITE');
  });

  it('stop does not wait for the call longer than two seconds', async () => {
    const c = await CallEnvironment.create();
    c.reply(180);
    await c.waitForState('early');
    const stop = c.env.ua.stop();
    expect((await c.transport.nextSentRequest()).method).toBe('CANCEL');
    await c.clock.advance(1000);
    expect(c.transport.sentAtDisconnect).toBeUndefined();
    await c.clock.advance(1000);
    expect(await finishes(() => stop)).toBe(true);
    expect(c.transport.sentAtDisconnect).toBeDefined();
  });
});
