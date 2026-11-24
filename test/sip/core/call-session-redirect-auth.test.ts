import { describe, expect, it } from 'vitest';
import { SIPUserAgent } from '../../../src/sip/core/user-agent';
import { NoopLogger } from '../../../src/sip/logger';
import { SIPURI } from '../../../src/sip/message/uri';
import { CallEnvironment, RecordingDelegate } from '../support/call-environment';
import { EventCollector } from '../support/event-collector';
import { response } from '../support/test-messages';
import { UAEnvironment } from '../support/ua-environment';
import { asRequest } from '../support/util';

describe('CallSession redirect and auth', () => {
  it('follows a redirect with the same Call-ID and next CSeq', async () => {
    const c = await CallEnvironment.create();
    c.reply(302, { toTag: 'r1', contact: '<sip:+4915112345678@gw2.example.com>' });
    const second = await c.transport.waitForSent(3); // INVITE, ACK(302), INVITE
    const ack = asRequest(second[1]);
    const next = asRequest(second[2]);
    expect(ack.method).toBe('ACK');
    expect(next.method).toBe('INVITE');
    expect(next.uri.host).toBe('gw2.example.com');
    expect(next.callID).toBe(c.invite.callID);
    expect(next.from?.tag).toBe(c.invite.from?.tag);
    expect(next.cseq?.number).toBe(2);
    expect(next.headers.get('To')).toBe('<sip:+4915112345678@gw2.example.com>');
    expect(next.topVia?.branch).not.toBe(c.invite.topVia?.branch);
    expect(c.session.state).toBe('calling');
    c.reply(200, { sdp: 'v=0\r\n', to: next });
    await c.waitForState('confirmed');
    const finalAck = asRequest((await c.transport.waitForSent(4))[3]);
    expect(finalAck.method).toBe('ACK');
    expect(finalAck.cseq?.number).toBe(2);
  });

  it('fails a redirect without a usable contact', async () => {
    const c = await CallEnvironment.create();
    c.reply(302, { toTag: 'r1', contact: null });
    const reason = await c.waitForTerminated();
    expect(reason.kind === 'failed' && reason.error.kind === 'redirected').toBe(true);
    if (reason.kind === 'failed') expect(reason.error.details.contacts).toEqual([]);
  });

  it('fails a redirect loop', async () => {
    const c = await CallEnvironment.create();
    c.reply(302, { toTag: 'r1', contact: '<sip:+4915112345678@sip.example.com>' });
    const reason = await c.waitForTerminated();
    expect(reason.kind === 'failed' && reason.error.kind === 'redirected').toBe(true);
  });

  it('limits redirects to three hops', async () => {
    const c = await CallEnvironment.create();
    let last = c.invite;
    for (let hop = 1; hop <= 3; hop++) {
      c.reply(302, { toTag: `r${hop}`, contact: `<sip:+4915112345678@gw${hop}.example.com>`, to: last });
      const sent = await c.transport.waitForSent(1 + hop * 2);
      const next = asRequest(sent[sent.length - 1]);
      expect(next.method).toBe('INVITE');
      expect(next.cseq?.number).toBe(hop + 1);
      last = next;
    }
    c.reply(302, { toTag: 'r4', contact: '<sip:+4915112345678@gw4.example.com>', to: last });
    const reason = await c.waitForTerminated();
    expect(reason.kind === 'failed' && reason.error.kind === 'redirected').toBe(true);
  });

  it('can disable redirects', async () => {
    const env = new UAEnvironment({ register: false });
    const ua = new SIPUserAgent(
      { ...env.config, followRedirects: false },
      { transport: env.transport, clock: env.clock, random: env.random, logger: NoopLogger },
    );
    await ua.start();
    const session = await ua.invite({ to: new SIPURI({ user: '+1', host: 'sip.example.com' }), offer: 'v=0', delegate: new RecordingDelegate() });
    const events = new EventCollector(session.events);
    const invite = await env.transport.nextSentRequest();
    env.transport.receive(response(302, invite, { toTag: 'r1', contact: '<sip:+1@gw2.example.com>' }));
    await events.waitFor((e) => e.type === 'terminated' && e.reason.kind === 'failed' && e.reason.error.kind === 'redirected');
  });

  it('terminates the call on a bearer 401 for INVITE', async () => {
    const c = await CallEnvironment.create({ bearerToken: 't1' });
    expect(c.invite.headers.get('Authorization')).toBe('Bearer t1');
    c.reply(401, { toTag: null, contact: null, extra: [['WWW-Authenticate', 'Bearer realm="sip.example.com", error="invalid_token"']] });
    const reason = await c.waitForTerminated();
    expect(reason.kind === 'failed' && reason.error.kind === 'unauthorized').toBe(true);
    expect(c.transport.sentRequests.filter((r) => r.method === 'INVITE').length).toBe(1);
  });
});
