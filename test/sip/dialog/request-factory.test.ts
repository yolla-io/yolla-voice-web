import { describe, expect, it } from 'vitest';
import { makeConfiguration } from '../../../src/sip/core/configuration';
import { RequestFactory } from '../../../src/sip/core/request-factory';
import { NameAddr, SIPURI } from '../../../src/sip/message/uri';
import { FixedRandom } from '../support/fixed-random';

function makeFactory(): RequestFactory {
  const config = makeConfiguration({
    wssURL: 'wss://sip.example.com/sip',
    domain: 'sip.example.com',
    user: 'alice',
    displayName: 'Alice',
    bearerToken: 'jwt',
    userAgent: 'YollaVoice-iOS/0.1.0',
  });
  return new RequestFactory(config, 'abc123.invalid', '00000000-0000-0000-0000-000000000001', new FixedRandom());
}

describe('RequestFactory', () => {
  it('builds REGISTER', () => {
    const f = makeFactory();
    const r = f.register('reg@abc123.invalid', 3, 600);
    expect(r.method).toBe('REGISTER');
    expect(r.uri.toString()).toBe('sip:sip.example.com');
    expect(r.headers.get('Via')).toBe('SIP/2.0/WSS abc123.invalid;branch=z9hG4bKtok1');
    expect(r.headers.get('To')).toBe('"Alice" <sip:alice@sip.example.com>');
    expect(r.headers.get('From')).toBe('"Alice" <sip:alice@sip.example.com>;tag=tok2');
    expect(r.headers.get('Contact')).toBe(
      '<sip:alice@abc123.invalid;transport=ws>;+sip.instance="<urn:uuid:00000000-0000-0000-0000-000000000001>";expires=600',
    );
    expect(r.headers.get('Expires')).toBe('600');
    expect(r.headers.get('CSeq')).toBe('3 REGISTER');
    expect(r.headers.get('Max-Forwards')).toBe('70');
    expect(r.headers.get('User-Agent')).toBe('YollaVoice-iOS/0.1.0');
    expect(r.body).toBeUndefined();
  });

  it('builds INVITE with extra headers and body', () => {
    const f = makeFactory();
    const to = new SIPURI({ user: '+4915112345678', host: 'sip.example.com' });
    const from = new NameAddr({ displayName: 'Anonymous', uri: new SIPURI({ user: 'anonymous', host: 'anonymous.invalid' }) });
    const r = f.invite({
      to, from, callID: 'c1', localTag: 'lt', cseq: 1, offer: 'v=0\r\n',
      extraHeaders: [{ name: 'X-Client-Call-ID', value: 'u1' }, { name: 'Privacy', value: 'id' }],
    });
    expect(r.uri.toString()).toBe(to.toString());
    expect(r.headers.get('To')).toBe('<sip:+4915112345678@sip.example.com>');
    expect(r.headers.get('From')).toBe('"Anonymous" <sip:anonymous@anonymous.invalid>;tag=lt');
    // +sip.instance on the INVITE Contact: the gateway reads the device id from it (platform architecture §4.3).
    expect(r.headers.get('Contact')).toBe(
      '<sip:alice@abc123.invalid;transport=ws>;+sip.instance="<urn:uuid:00000000-0000-0000-0000-000000000001>"',
    );
    expect(r.headers.get('Allow')).toBe('INVITE, ACK, CANCEL, BYE, OPTIONS');
    expect(r.headers.get('X-Client-Call-ID')).toBe('u1');
    expect(r.headers.get('Privacy')).toBe('id');
    expect(r.contentType).toBe('application/sdp');
    expect(r.body).toBe('v=0\r\n');
    expect(r.headers.get('CSeq')).toBe('1 INVITE');
  });

  it('fresh branch and CSeq bump', () => {
    const f = makeFactory();
    const r = f.register('c', 1, 600);
    const r2 = f.withFreshBranch(r);
    expect(r2.topVia?.branch).toBe('z9hG4bKtok3');
    expect(r2.topVia?.host).toBe('abc123.invalid');
    const r3 = f.bumpCSeq(r2);
    expect(r3.cseq?.number).toBe(2);
    expect(r3.cseq?.method).toBe('REGISTER');
  });

  it('CANCEL copies the INVITE identity', () => {
    const f = makeFactory();
    const inv = f.invite({ to: new SIPURI({ user: 'b', host: 'h' }), from: f.localAddress, callID: 'c1', localTag: 'lt', cseq: 7, offer: 'v=0', extraHeaders: [] });
    const c = f.cancel(inv);
    expect(c.method).toBe('CANCEL');
    expect(c.uri.toString()).toBe(inv.uri.toString());
    expect(c.headers.get('Via')).toBe(inv.headers.get('Via'));
    expect(c.headers.get('To')).toBe(inv.headers.get('To'));
    expect(c.headers.get('From')).toBe(inv.headers.get('From'));
    expect(c.headers.get('Call-ID')).toBe('c1');
    expect(c.headers.get('CSeq')).toBe('7 CANCEL');
    expect(c.body).toBeUndefined();
    expect(c.headers.get('Content-Type')).toBeUndefined();
  });
});
