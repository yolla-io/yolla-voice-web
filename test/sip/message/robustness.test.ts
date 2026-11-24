import { describe, expect, it } from 'vitest';
import { SIPError } from '../../../src/sip/error';
import { SIPReason, SIPRequest, SIPResponse } from '../../../src/sip/message/message';
import { SIPParameters } from '../../../src/sip/message/params';
import { NameAddr, SIPURI } from '../../../src/sip/message/uri';
import { parseSIP, serializeSIP } from '../../../src/sip/parser';

describe('URI parsing', () => {
  it('keeps `;` in the user part when an `@` follows', () => {
    const uri = SIPURI.parse('sip:+1234;phone-context=example.com@host.example.com;transport=ws');
    expect(uri.user).toBe('+1234;phone-context=example.com');
    expect(uri.host).toBe('host.example.com');
    expect(uri.parameters.value('transport')).toBe('ws');
    expect(uri.toString()).toBe('sip:+1234;phone-context=example.com@host.example.com;transport=ws');
  });

  it('still reads parameters of a host-only URI', () => {
    const uri = SIPURI.parse('sip:proxy.example.com;lr');
    expect(uri.user).toBeUndefined();
    expect(uri.parameters.has('lr')).toBe(true);
  });

  it.each(['sip:host:abc', 'sip:host:', 'sip:host:70000', 'sip:user@host:-1', 'sip:[::1]:xx', 'sip:[::1]junk'])(
    'rejects an invalid port or host tail: %s',
    (text) => {
      expect(() => SIPURI.parse(text)).toThrow(SIPError);
    },
  );

  it('accepts valid ports', () => {
    expect(SIPURI.parse('sip:h:5060').port).toBe(5060);
    expect(SIPURI.parse('sip:[::1]:65535').port).toBe(65535);
  });
});

describe('NameAddr parsing', () => {
  it('finds the `<` outside the quoted display name', () => {
    const n = NameAddr.parse('"a<b" <sip:x@y.example>;tag=1');
    expect(n.displayName).toBe('a<b');
    expect(n.uri.toString()).toBe('sip:x@y.example');
    expect(n.tag).toBe('1');
  });

  it('survives an escaped quote before the `<`', () => {
    const n = NameAddr.parse('"say \\"<hi>\\"" <sip:x@y.example>');
    expect(n.displayName).toBe('say "<hi>"');
    expect(n.uri.host).toBe('y.example');
  });

  it('escapes backslashes and quotes in the display name, and round-trips them', () => {
    const n = new NameAddr({ displayName: 'a\\b"c', uri: new SIPURI({ user: 'x', host: 'y.example' }) });
    expect(n.toString()).toBe('"a\\\\b\\"c" <sip:x@y.example>');
    expect(NameAddr.parse(n.toString()).displayName).toBe('a\\b"c');
  });

  it('a display name ending in a backslash cannot swallow the closing quote', () => {
    const n = new NameAddr({ displayName: 'evil\\', uri: new SIPURI({ user: 'x', host: 'y.example' }) });
    const parsed = NameAddr.parse(n.toString());
    expect(parsed.displayName).toBe('evil\\');
    expect(parsed.uri.host).toBe('y.example');
  });
});

describe('parameters and Reason', () => {
  it('splits parameters at `;` outside quotes only', () => {
    const p = SIPParameters.parse('cause=200;text="Call completed; elsewhere";x');
    expect(p.value('cause')).toBe('200');
    expect(p.value('text')).toBe('"Call completed; elsewhere"');
    expect(p.has('x')).toBe(true);
    expect(p.items.length).toBe(3);
  });

  it('keeps the whole text of a Reason with a `;` inside it', () => {
    const r = SIPReason.parse('Q.850 ;cause=16 ;text="Call completed; elsewhere"');
    expect(r.protocol).toBe('Q.850');
    expect(r.cause).toBe(16);
    expect(r.text).toBe('Call completed; elsewhere');
  });
});

describe('serializeSIP rejects line breaks', () => {
  const request = (): SIPRequest => {
    const r = new SIPRequest('BYE', new SIPURI({ host: 'h.example' }));
    r.headers.add('Call-ID', 'c1');
    return r;
  };

  it('in a header value', () => {
    const r = request();
    r.headers.add('X-Evil', 'a\r\nRoute: <sip:evil>');
    expect(() => serializeSIP(r)).toThrow(SIPError);
    const lf = request();
    lf.headers.add('X-Evil', 'a\nb');
    expect(() => serializeSIP(lf)).toThrow(/line break/);
  });

  it('in a header name, the method, the URI and the reason phrase', () => {
    const name = request();
    name.headers.add('X\r\nEvil', 'v');
    expect(() => serializeSIP(name)).toThrow(SIPError);
    const method = request();
    method.method = 'BYE\r\nX: y';
    expect(() => serializeSIP(method)).toThrow(SIPError);
    const uri = request();
    uri.uri = new SIPURI({ user: 'a\r\nb', host: 'h.example' });
    expect(() => serializeSIP(uri)).toThrow(SIPError);
    expect(() => serializeSIP(new SIPResponse(200, 'OK\r\nX: y'))).toThrow(SIPError);
  });

  it('still serializes a clean message byte for byte', () => {
    const r = request();
    expect(serializeSIP(r)).toBe('BYE sip:h.example SIP/2.0\r\nCall-ID: c1\r\nContent-Length: 0\r\n\r\n');
  });

  it('parseSIP rejects a bare CR inside a header so that logging never throws on received frames', () => {
    expect(() => parseSIP('OPTIONS sip:a SIP/2.0\r\nX: a\rb\r\n\r\n')).toThrow(SIPError);
  });
});
