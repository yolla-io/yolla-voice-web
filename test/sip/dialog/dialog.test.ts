import { describe, expect, it } from 'vitest';
import { SIPDialog } from '../../../src/sip/dialog/dialog';
import { SIPError } from '../../../src/sip/error';
import { inDialogRequest, invite as makeInvite, response } from '../support/test-messages';

describe('SIPDialog', () => {
  it('creates an early dialog from a 1xx with a reversed route set', () => {
    const invite = makeInvite();
    const r = response(183, invite, { recordRoute: '<sip:p1.example.com;lr>' });
    r.headers.add('Record-Route', '<sip:p2.example.com;lr>');
    const d = new SIPDialog(invite, r);
    expect(d.state).toBe('early');
    expect(d.callID).toBe('call1@3k9x1.invalid');
    expect(d.localTag).toBe('ftag');
    expect(d.remoteTag).toBe('srvtag');
    expect(d.remoteTarget.toString()).toBe('sip:gw@10.0.0.1:5060');
    expect(d.routeSet.map((u) => u.host)).toEqual(['p2.example.com', 'p1.example.com']);
    expect(d.localCSeq).toBe(1);
    expect(d.remoteCSeq).toBeUndefined();
  });

  it('falls back to the request URI without Contact and confirm updates the target', () => {
    const invite = makeInvite();
    const d = new SIPDialog(invite, response(180, invite, { contact: null }));
    expect(d.remoteTarget.toString()).toBe(invite.uri.toString());
    d.confirm(response(200, invite, { contact: '<sip:gw2@10.0.0.2>' }));
    expect(d.state).toBe('confirmed');
    expect(d.remoteTarget.host).toBe('10.0.0.2');
  });

  it('rejects a response without a To tag', () => {
    const invite = makeInvite();
    expect(() => new SIPDialog(invite, response(180, invite, { toTag: null }))).toThrow(SIPError);
  });

  it('makes a loose-routed in-dialog request', () => {
    const invite = makeInvite();
    const d = new SIPDialog(invite, response(200, invite, { recordRoute: '<sip:p1.example.com;lr>' }));
    const bye = d.makeRequest('BYE');
    expect(bye.uri.toString()).toBe('sip:gw@10.0.0.1:5060');
    expect(bye.headers.all('Route')).toEqual(['<sip:p1.example.com;lr>']);
    expect(bye.headers.get('To')).toBe('<sip:+4915112345678@sip.example.com>;tag=srvtag');
    expect(bye.headers.get('From')).toBe('<sip:alice@sip.example.com>;tag=ftag');
    expect(bye.headers.get('Call-ID')).toBe('call1@3k9x1.invalid');
    expect(bye.headers.get('CSeq')).toBe('2 BYE');
    expect(d.localCSeq).toBe(2);
    const ack = d.makeRequest('ACK', 1);
    expect(ack.headers.get('CSeq')).toBe('1 ACK');
    expect(d.localCSeq).toBe(2);
  });

  it('makes a strict-routed request', () => {
    const invite = makeInvite();
    const d = new SIPDialog(invite, response(200, invite, { recordRoute: '<sip:strict.example.com>' }));
    const bye = d.makeRequest('BYE');
    expect(bye.uri.host).toBe('strict.example.com');
    expect(bye.headers.all('Route')).toEqual(['<sip:gw@10.0.0.1:5060>']);
  });

  it('matches and tracks the remote CSeq', () => {
    const invite = makeInvite();
    const d = new SIPDialog(invite, response(200, invite));
    const bye = inDialogRequest('BYE', invite, { cseq: 5 });
    expect(d.matchesRequest(bye)).toBe(true);
    expect(d.matchesRequest(inDialogRequest('BYE', invite, { remoteTag: 'other' }))).toBe(false);
    expect(d.matchesResponse(response(200, invite))).toBe(true);
    expect(d.acceptRemoteCSeq(5)).toBe(true);
    expect(d.acceptRemoteCSeq(5)).toBe(true);
    expect(d.acceptRemoteCSeq(4)).toBe(false);
    expect(d.acceptRemoteCSeq(6)).toBe(true);
    d.syncLocalCSeq(10);
    expect(d.localCSeq).toBe(10);
    d.terminate();
    expect(d.state).toBe('terminated');
  });
});
