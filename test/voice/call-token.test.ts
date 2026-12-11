import { describe, expect, it } from 'vitest';
import { parseCallToken } from '../../src/voice/call-token';
import { VoiceError } from '../../src/voice/error';
import { callToken, tokenWith } from './token-fixtures';

const invalid = (reason: string) => expect.objectContaining({ code: 'invalid_token', message: `Call token: ${reason}` });

describe('CallToken', () => {
  it('parses the example token', () => {
    const token = parseCallToken(callToken());
    expect(token.id).toBe('call_01J9ZK3V6H2M8Q4R5S6T7U8V9W');
    expect(token.to).toBe('4915112345678');
    expect(token.callerID).toEqual({ kind: 'verified', number: '4930123456' });
  });

  it('anonymous cli is anonymous', () => {
    expect(parseCallToken(callToken({ cli: 'anonymous' })).callerID).toEqual({ kind: 'anonymous' });
  });

  it('verified caller id from cli', () => {
    expect(parseCallToken(callToken({ cli: '4917612345678' })).callerID).toEqual({ kind: 'verified', number: '4917612345678' });
  });

  it('missing cli is anonymous', () => {
    expect(parseCallToken(callToken({ cli: null })).callerID).toEqual({ kind: 'anonymous' });
  });

  it('rejects missing claims', () => {
    expect(() => parseCallToken(callToken({ jti: '' }))).toThrow(invalid('missing jti'));
    expect(() => parseCallToken(callToken({ to: null }))).toThrow(invalid('missing to'));
    expect(() => parseCallToken(callToken({ to: '' }))).toThrow(invalid('missing to'));
    expect(() => parseCallToken(callToken({ to: null }))).toThrow(VoiceError);
  });

  it('takes numbers as they are', () => {
    for (const number of ['4915112345678', '+4915112345678', '1001', 'l4917612345678']) {
      const token = parseCallToken(callToken({ to: number, cli: number }));
      expect(token.to).toBe(number);
      expect(token.callerID).toEqual({ kind: 'verified', number });
    }
  });

  it('a non-string cli is rejected (JSON null too)', () => {
    for (const cli of [4917612345678, { a: 1 }, ['a'], true, null]) {
      const raw = tokenWith({ jti: 'call_1', to: '4915112345678', cli });
      expect(() => parseCallToken(raw)).toThrow(invalid('cli is not a string'));
    }
  });

  it('rejects malformed strings', () => {
    expect(() => parseCallToken('header.payload')).toThrow(invalid('not a JWT'));
    expect(() => parseCallToken('a.bm90IGpzb24.c')).toThrow(invalid('payload is not JSON'));
  });

  it('an empty payload segment is not JSON, never the third segment', () => {
    expect(() => parseCallToken('a..x')).toThrow(invalid('payload is not JSON'));
    const validPayload = callToken().split('.')[1];
    expect(() => parseCallToken(`a..${validPayload}`)).toThrow(invalid('payload is not JSON'));
  });

  it('decodes base64url without padding', () => {
    const raw = callToken({ jti: 'call_>>>???', sub: 'acc_??>' });
    const payload = raw.split('.')[1] as string;
    expect(payload.includes('-') || payload.includes('_')).toBe(true);
    expect(payload.length % 4).not.toBe(0);
    expect(parseCallToken(raw).id).toBe('call_>>>???');
  });

  it('decodes multi-byte UTF-8 claims', () => {
    expect(parseCallToken(callToken({ jti: 'call_ü€' })).id).toBe('call_ü€');
  });

  it('parses the platform payload', () => {
    const raw = tokenWith({
      iss: 'yolla-voice', sub: 'r_3f9a1c7e5b2d4f6a8c0e1b3d', aud: 'sip-gw',
      exp: 1794403330, nbf: 1794399730, iat: 1794399730,
      jti: 'call_01M74WK2VQTW2VSJAP40BAQHK2', rsl: 'rsl_01M6ZQ8K3V5R7T9X1B3D5F7H9K',
      to: '+4915112345678', cli: '+4930123456',
    });
    const token = parseCallToken(raw);
    expect(token.id).toBe('call_01M74WK2VQTW2VSJAP40BAQHK2');
    expect(token.to).toBe('+4915112345678');
    expect(token.callerID).toEqual({ kind: 'verified', number: '+4930123456' });
    expect(token.raw).toBe(raw);
  });
});

describe('parseCallToken input handling', () => {
  it('trims surrounding whitespace and keeps the trimmed token as raw', () => {
    const t = callToken();
    expect(parseCallToken(`  ${t}\n`).raw).toBe(t);
  });

  it('undefined, null and blank are call_token_required; other types are invalid_token', () => {
    for (const bad of [undefined, null, '', '   ']) expect(() => parseCallToken(bad)).toThrow(expect.objectContaining({ code: 'call_token_required' }));
    for (const bad of [1, {}, [], true]) expect(() => parseCallToken(bad)).toThrow(expect.objectContaining({ code: 'invalid_token' }));
  });
});
