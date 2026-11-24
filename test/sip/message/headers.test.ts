import { describe, expect, it } from 'vitest';
import { SIPHeaders, canonicalName } from '../../../src/sip/message/headers';
import { Method } from '../../../src/sip/message/message';

describe('SIPHeaders', () => {
  it('keeps methods as upper-case strings', () => {
    expect(Method.INVITE).toBe('INVITE');
    expect('invite'.toUpperCase()).toBe(Method.INVITE);
    expect('PUBLISH'.toUpperCase()).toBe('PUBLISH');
  });

  it('canonicalises compact and case-insensitive names', () => {
    expect(canonicalName('v')).toBe('Via');
    expect(canonicalName('i')).toBe('Call-ID');
    expect(canonicalName('l')).toBe('Content-Length');
    expect(canonicalName('CONTENT-type')).toBe('Content-Type');
    expect(canonicalName('X-Custom-Params')).toBe('X-Custom-Params');
  });

  it('looks up case-insensitively and keeps order', () => {
    const h = new SIPHeaders();
    h.add('Via', 'SIP/2.0/WSS a.invalid;branch=z9hG4bK1');
    h.add('v', 'SIP/2.0/WSS b.invalid;branch=z9hG4bK2');
    h.add('Call-ID', 'abc');
    expect(h.get('via')).toBe('SIP/2.0/WSS a.invalid;branch=z9hG4bK1');
    expect(h.all('VIA')).toHaveLength(2);
    expect(h.get('i')).toBe('abc');
    expect(h.items.map((i) => i.name)).toEqual(['Via', 'Via', 'Call-ID']);
  });

  it('set replaces all and remove deletes', () => {
    const h = new SIPHeaders();
    h.add('Route', '<sip:a>');
    h.add('Route', '<sip:b>');
    h.set('Route', '<sip:c>');
    expect(h.all('Route')).toEqual(['<sip:c>']);
    h.remove('Route');
    expect(h.get('Route')).toBeUndefined();
    expect(h.has('Route')).toBe(false);
  });

  it('splits list headers respecting quotes and angle brackets', () => {
    const h = new SIPHeaders();
    h.add('Contact', '"A, B" <sip:a@x;p=1,2>;q=0.5, <sip:b@y>');
    h.add('Contact', '<sip:c@z>');
    expect(h.values('Contact')).toEqual(['"A, B" <sip:a@x;p=1,2>;q=0.5', '<sip:b@y>', '<sip:c@z>']);
    h.add('Allow', 'INVITE, ACK,BYE');
    expect(h.values('Allow')).toEqual(['INVITE', 'ACK', 'BYE']);
  });
});
