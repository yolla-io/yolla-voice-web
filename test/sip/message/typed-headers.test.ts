import { describe, expect, it } from 'vitest';
import { SIPError } from '../../../src/sip/error';
import { SIPReason } from '../../../src/sip/message/message';
import { CSeq, NameAddr, SIPURI, Via } from '../../../src/sip/message/uri';

describe('typed headers', () => {
  it('parses name-addr forms', () => {
    const a = NameAddr.parse('"Anonymous" <sip:anonymous@anonymous.invalid>;tag=9fx');
    expect(a.displayName).toBe('Anonymous');
    expect(a.uri.host).toBe('anonymous.invalid');
    expect(a.tag).toBe('9fx');

    const b = NameAddr.parse('<sip:+49@sip.x;transport=ws>;expires=600;+sip.instance="<urn:uuid:1>"');
    expect(b.uri.parameters.value('transport')).toBe('ws');
    expect(b.expires).toBe(600);
    expect(b.parameters.value('+sip.instance')).toBe('"<urn:uuid:1>"');

    const c = NameAddr.parse('sip:bob@biloxi.com;tag=a6c85cf');
    expect(c.uri.user).toBe('bob');
    expect(c.uri.parameters.items).toHaveLength(0);
    expect(c.tag).toBe('a6c85cf');

    const d = NameAddr.parse('Bob Smith <sip:bob@b.com>');
    expect(d.displayName).toBe('Bob Smith');
  });

  it('serializes name-addr', () => {
    const n = new NameAddr({ displayName: 'Al "x"', uri: new SIPURI({ user: 'al', host: 'h' }) });
    n.tag = 't1';
    expect(n.toString()).toBe('"Al \\"x\\"" <sip:al@h>;tag=t1');
    expect(new NameAddr({ uri: new SIPURI({ host: 'h' }) }).toString()).toBe('<sip:h>');
  });

  it('parses Via', () => {
    const v = Via.parse('SIP/2.0/WSS 3k9x1.invalid;branch=z9hG4bK7a8f1c;rport=443;received=1.2.3.4');
    expect(v.transport).toBe('WSS');
    expect(v.host).toBe('3k9x1.invalid');
    expect(v.port).toBeUndefined();
    expect(v.branch).toBe('z9hG4bK7a8f1c');
    expect(v.parameters.value('received')).toBe('1.2.3.4');
    expect(v.toString()).toBe('SIP/2.0/WSS 3k9x1.invalid;branch=z9hG4bK7a8f1c;rport=443;received=1.2.3.4');
    const w = Via.parse('SIP/2.0/UDP 10.0.0.1:5060;branch=z9hG4bKx');
    expect(w.port).toBe(5060);
  });

  it('parses CSeq', () => {
    const c = CSeq.parse('314159 INVITE');
    expect(c.number).toBe(314159);
    expect(c.method).toBe('INVITE');
    expect(c.toString()).toBe('314159 INVITE');
    expect(() => CSeq.parse('abc')).toThrow(SIPError);
  });

  it('parses Reason', () => {
    const r = SIPReason.parse('SIP;cause=200;text="Call completed elsewhere"');
    expect(r.protocol).toBe('SIP');
    expect(r.cause).toBe(200);
    expect(r.text).toBe('Call completed elsewhere');
    expect(r.toString()).toBe('SIP;cause=200;text="Call completed elsewhere"');
    const q = SIPReason.parse('Q.850;cause=16');
    expect(q.protocol).toBe('Q.850');
    expect(q.cause).toBe(16);
    expect(q.text).toBeUndefined();
  });
});
