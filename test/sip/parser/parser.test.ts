import { describe, expect, it } from 'vitest';
import { SIPError } from '../../../src/sip/error';
import { SIPRequest, SIPResponse, redactedDescription } from '../../../src/sip/message/message';
import { SIPURI } from '../../../src/sip/message/uri';
import { parseSIP, serializeSIP } from '../../../src/sip/parser';
import { compactResponseFixture, inviteFixture } from '../support/fixtures';

function asRequest(text: string): SIPRequest {
  const m = parseSIP(text);
  if (!(m instanceof SIPRequest)) throw new Error('not a request');
  return m;
}

describe('SIPParser', () => {
  it('parses a request with a body', () => {
    const r = asRequest(inviteFixture);
    expect(r.method).toBe('INVITE');
    expect(r.uri.user).toBe('+4915112345678');
    expect(r.callID).toBe('a84b4c76e66710@3k9x1.invalid');
    expect(r.cseq?.number).toBe(1);
    expect(r.cseq?.method).toBe('INVITE');
    expect(r.from?.tag).toBe('9fxced76sl');
    expect(r.to?.tag).toBeUndefined();
    expect(r.topVia?.branch).toBe('z9hG4bK7a8f1c');
    expect(r.contacts[0]?.uri.parameters.value('transport')).toBe('ws');
    expect(r.contentType).toBe('application/sdp');
    expect(r.body).toBe('v=0\r\no=- 1 2 IN IP4 0.0.0.0\r\n');
  });

  it('parses compact headers and folding', () => {
    const r = parseSIP(compactResponseFixture);
    if (!(r instanceof SIPResponse)) throw new Error('not a response');
    expect(r.statusCode).toBe(180);
    expect(r.reasonPhrase).toBe('Ringing');
    expect(r.vias).toHaveLength(2);
    expect(r.vias[0]?.parameters.value('received')).toBe('1.2.3.4');
    expect(r.vias[1]?.host).toBe('10.0.0.1');
    expect(r.to?.tag).toBe('srv1');
    expect(r.callID).toBe('a84b4c76e66710@3k9x1.invalid');
    expect(r.contacts[0]?.uri.port).toBe(5060);
    expect(r.recordRoutes[0]?.uri.parameters.has('lr')).toBe(true);
    expect(r.body === undefined || r.body === '').toBe(true);
    expect(r.isProvisional && !r.isFinal).toBe(true);
  });

  it('uses Content-Length when shorter than the frame', () => {
    const r = asRequest('OPTIONS sip:a SIP/2.0\r\nContent-Length: 3\r\n\r\nabcdef');
    expect(r.body).toBe('abc');
  });

  it('rejects garbage and empty input', () => {
    expect(() => parseSIP('\r\n\r\n')).toThrow(SIPError);
    expect(() => parseSIP('HELLO\r\n\r\n')).toThrow(SIPError);
    expect(() => parseSIP('SIP/2.0 abc Bad\r\n\r\n')).toThrow(SIPError);
  });

  it('serializer round-trips and sets Content-Length', () => {
    const req = new SIPRequest('REGISTER', new SIPURI({ host: 'sip.example.com' }));
    req.headers.add('Via', 'SIP/2.0/WSS x.invalid;branch=z9hG4bK1');
    req.headers.add('Call-ID', 'c1');
    req.headers.add('CSeq', '2 REGISTER');
    req.setBody('hello', 'text/plain');
    const text = serializeSIP(req);
    expect(text.startsWith('REGISTER sip:sip.example.com SIP/2.0\r\nVia: SIP/2.0/WSS x.invalid;branch=z9hG4bK1\r\n')).toBe(true);
    expect(text).toContain('\r\nContent-Length: 5\r\n\r\nhello');
    const back = asRequest(text);
    expect(back.body).toBe('hello');
    expect(back.headers.get('Content-Length')).toBe('5');
  });

  it('response builder copies dialog headers', () => {
    const invite = asRequest(inviteFixture);
    const ok = SIPResponse.to(invite, 200, { toTag: 'abc' });
    expect(ok.reasonPhrase).toBe('OK');
    expect(ok.vias.map(String)).toEqual(invite.vias.map(String));
    expect(ok.from?.toString()).toBe(invite.from?.toString());
    expect(ok.to?.tag).toBe('abc');
    expect(ok.callID).toBe(invite.callID);
    expect(ok.cseq?.toString()).toBe(invite.cseq?.toString());
    expect(ok.headers.get('Authorization')).toBeUndefined();
    expect(SIPResponse.reasonPhraseFor(487)).toBe('Request Terminated');
    expect(SIPResponse.reasonPhraseFor(299)).toBe('Unknown');
  });

  it('redacts Authorization in the description', () => {
    const m = parseSIP(inviteFixture);
    const text = redactedDescription(m, serializeSIP);
    expect(text).toContain('Authorization: ***');
    expect(text).not.toContain('eyJhbGciOiJIUzI1NiIs');
  });

  it('measures Content-Length in UTF-8 bytes', () => {
    const req = new SIPRequest('MESSAGE', new SIPURI({ host: 'h' }));
    req.setBody('привет', 'text/plain');
    const text = serializeSIP(req);
    expect(text).toContain('Content-Length: 12\r\n');
    expect((parseSIP(text) as SIPRequest).body).toBe('привет');
  });
});
