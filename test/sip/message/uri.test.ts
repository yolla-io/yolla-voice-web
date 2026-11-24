import { describe, expect, it } from 'vitest';
import { SIPError } from '../../../src/sip/error';
import { SIPParameters } from '../../../src/sip/message/params';
import { SIPURI } from '../../../src/sip/message/uri';

describe('SIPURI', () => {
  it('parses a full URI', () => {
    const uri = SIPURI.parse('sips:+4915112345678@sip.example.com:5061;transport=ws;lr?h=1');
    expect(uri.scheme).toBe('sips');
    expect(uri.user).toBe('+4915112345678');
    expect(uri.host).toBe('sip.example.com');
    expect(uri.port).toBe(5061);
    expect(uri.parameters.value('transport')).toBe('ws');
    expect(uri.parameters.has('lr')).toBe(true);
    expect(uri.headers['h']).toBe('1');
  });

  it('parses host-only and IPv6', () => {
    const a = SIPURI.parse('sip:sip.example.com');
    expect(a.user).toBeUndefined();
    expect(a.host).toBe('sip.example.com');
    expect(a.port).toBeUndefined();
    const b = SIPURI.parse('sip:[2001:db8::1]:5060');
    expect(b.host).toBe('[2001:db8::1]');
    expect(b.port).toBe(5060);
  });

  it('rejects non-SIP', () => {
    expect(() => SIPURI.parse('tel:+123')).toThrow(SIPError);
    expect(() => SIPURI.parse('sip:')).toThrow(SIPError);
  });

  it('serializes canonically', () => {
    const uri = new SIPURI({ user: 'alice', host: 'a.invalid' });
    uri.parameters.set('transport', 'ws');
    uri.parameters.set('lr', null);
    expect(uri.toString()).toBe('sip:alice@a.invalid;transport=ws;lr');
    expect(new SIPURI({ scheme: 'sips', host: 'h', port: 5061 }).toString()).toBe('sips:h:5061');
  });

  it('keeps parameters case-insensitive and ordered', () => {
    const p = new SIPParameters();
    p.set('Transport', 'ws');
    p.set('tag', 'abc');
    p.set('TRANSPORT', 'wss');
    expect(p.value('transport')).toBe('wss');
    expect(p.toString()).toBe(';Transport=wss;tag=abc');
    p.remove('tag');
    expect(p.value('tag')).toBeUndefined();
    expect(p.toString()).toBe(';Transport=wss');
  });
});
