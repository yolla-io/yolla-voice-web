import { describe, expect, it, vi } from 'vitest';
import { SIPHeaders } from '../../src/sip/message/headers';
import { SIPError } from '../../src/sip/error';
import { MediaError } from '../../src/media/types';
import { VoiceError } from '../../src/voice/error';
import * as Errors from '../../src/voice/error-mapping';

function rejected(status: number, phrase: string, headers: Array<[string, string]> = []): VoiceError {
  const h = new SIPHeaders();
  for (const [n, v] of headers) h.add(n, v);
  return Errors.fromSIP(SIPError.rejected(status, phrase, h));
}
const reason = (value: string): Array<[string, string]> => [['Reason', value]];

describe('VoiceError from SIP: Reason text', () => {
  it('the Reason text follows the reason phrase', () => {
    const error = rejected(403, 'Forbidden', reason('SIP;cause=0;text="Credit Expired"'));
    expect(error.message).toBe('Forbidden: Credit Expired');
    expect(error.code).toBe('sip_403');
    expect(error.sipStatus).toBe(403);
  });

  it('without a Reason header the message is the reason phrase', () => {
    expect(rejected(403, 'Forbidden').message).toBe('Forbidden');
  });

  it('a Reason without text or with an empty one adds nothing', () => {
    expect(rejected(403, 'Forbidden', reason('SIP;cause=403')).message).toBe('Forbidden');
    expect(rejected(403, 'Forbidden', reason('SIP;cause=403;text=" "')).message).toBe('Forbidden');
    expect(rejected(403, 'Forbidden', reason(';;')).message).toBe('Forbidden');
  });

  it('a text that repeats the reason phrase is not doubled', () => {
    expect(rejected(486, 'Busy Here', reason('SIP;cause=486;text="busy here"')).message).toBe('Busy Here');
  });

  it('an empty phrase gives the bare text', () => {
    expect(rejected(403, '', reason('SIP;cause=0;text="Credit Expired"')).message).toBe('Credit Expired');
  });
});

describe('VoiceError mapping', () => {
  it('X-Error-Code becomes the code', () => {
    const error = rejected(403, 'Forbidden', [['X-Error-Code', 'destination_not_allowed']]);
    expect(error.code).toBe('destination_not_allowed');
    expect(error.sipStatus).toBe(403);
  });

  it('other SIP errors', () => {
    expect(Errors.fromSIP(SIPError.unauthorized())).toMatchObject({ code: 'invalid_token', sipStatus: 401 });
    expect(Errors.fromSIP(SIPError.timeout()).code).toBe('timeout');
    expect(Errors.fromSIP(SIPError.transport()).code).toBe('connection_lost');
    expect(Errors.fromSIP(SIPError.redirected([])).code).toBe('redirected');
    expect(Errors.fromSIP(SIPError.parse('bad')).code).toBe('protocol_error');
    expect(Errors.fromSIP(SIPError.invalidState('nope'))).toMatchObject({ code: 'invalid_call_state', message: 'nope' });
    expect(Errors.fromSIP(SIPError.cancelled())).toMatchObject({ code: Errors.cancelled().code });
  });

  it('media errors', () => {
    expect(Errors.fromMedia(new MediaError('dtmfUnavailable'))).toMatchObject({ code: Errors.dtmfUnavailable().code });
    expect(Errors.fromMedia(new MediaError('closed'))).toMatchObject({ code: Errors.invalidCallState().code });
    expect(Errors.fromMedia(new MediaError('microphoneDenied'))).toMatchObject({ code: Errors.microphoneDenied().code });
    for (const kind of ['offerFailed', 'answerFailed', 'invalidRemoteSDP', 'inputSwitchFailed'] as const) {
      expect(Errors.fromMedia(new MediaError(kind, 'x'))).toMatchObject({ code: 'media_failed', message: 'x' });
    }
    expect(Errors.fromMedia(new MediaError('microphoneUnavailable', 'x'))).toMatchObject({ code: 'microphone_unavailable', message: 'x' });
    expect(Errors.fromMedia(new MediaError('outputUnsupported', 'x'))).toMatchObject({ code: 'audio_output_unsupported', message: 'x' });
    expect(Errors.fromMedia(new MediaError('outputUnavailable', 'x'))).toMatchObject({ code: 'audio_output_unavailable', message: 'x' });
  });

  it('from() dispatches on the error type', () => {
    expect(Errors.toVoiceError(Errors.callInProgress())).toMatchObject({ code: Errors.callInProgress().code });
    expect(Errors.toVoiceError(SIPError.timeout()).code).toBe('timeout');
    expect(Errors.toVoiceError(new MediaError('closed'))).toMatchObject({ code: Errors.invalidCallState().code });
    expect(Errors.toVoiceError(new Error('boom at /src/x.ts'))).toMatchObject({ code: 'unknown', message: 'Internal error' });
    expect(Errors.toVoiceError('str')).toMatchObject({ code: 'unknown', message: 'Internal error' });
  });

  it('invalidToken carries the reason', () => {
    expect(Errors.invalidToken('x')).toMatchObject({ code: 'invalid_token', message: 'Call token: x', name: 'VoiceError' });
  });
});

describe('VoiceError factories and brand (M4)', () => {
  it('each call returns a fresh instance with its own stack', () => {
    const a = Errors.callInProgress();
    const b = Errors.callInProgress();
    expect(a).not.toBe(b);
    expect(a.stack).toContain('error.test');
    a.message = 'changed';
    expect(Errors.callInProgress().message).toBe('Another call is active');
  });

  it('the dead codes are gone', () => {
    const dead = ['notImplemented', 'invalidNumber', 'apiNotConfigured', 'invalidConfiguration'];
    for (const name of dead) expect(name in VoiceError).toBe(false);
  });

  it('isVoiceError works across realms and copies of the module', async () => {
    expect(VoiceError.isVoiceError(Errors.cancelled())).toBe(true);
    expect(VoiceError.isVoiceError(new Error('x'))).toBe(false);
    expect(VoiceError.isVoiceError({ code: 'cancelled' })).toBe(false);
    expect(VoiceError.isVoiceError(null)).toBe(false);
    // A second copy of the module (as with dual ESM/CJS loading) has its own class but the same brand.
    vi.resetModules();
    const other = (await import('../../src/voice/error'));
    expect(other.VoiceError).not.toBe(VoiceError);
    const foreign = new other.VoiceError('microphone_denied', 'x');
    expect(foreign instanceof VoiceError).toBe(false);
    expect(VoiceError.isVoiceError(foreign)).toBe(true);
    expect(Errors.toVoiceError(foreign)).toBe(foreign);
  });

  it('the brand is not an enumerable property', () => {
    expect(Object.keys(Errors.cancelled()).sort()).toEqual(['code', 'name', 'sipStatus']);
    expect(Object.getOwnPropertySymbols(Errors.cancelled()).length).toBe(1);
    expect(JSON.parse(JSON.stringify(Errors.cancelled()))).toEqual({ code: 'cancelled', name: 'VoiceError' });
  });

  it('environment errors', () => {
    expect(Errors.insecureContext().code).toBe('insecure_context');
    expect(Errors.unsupportedEnvironment('fetch')).toMatchObject({ code: 'unsupported_environment' });
    expect(Errors.networkError().message).toContain('CORS');
  });

  it('invalid DTMF digits from media map to invalid_argument', () => {
    expect(Errors.fromMedia(new MediaError('invalidDigits', 'bad digit'))).toMatchObject({ code: 'invalid_argument', message: 'bad digit' });
  });
});

describe('server text reaching the app', () => {
  it('a server error code that is not a plain code falls back to sip_<status> / http_<status>', async () => {
    expect(rejected(402, 'Payment Required', [['X-Error-Code', 'insufficient_balance']]).code).toBe('insufficient_balance');
    expect(rejected(402, 'Payment Required', [['X-Error-Code', 'Bad Code <script>']]).code).toBe('sip_402');
    expect(rejected(402, 'Payment Required', [['X-Error-Code', 'x'.repeat(65)]]).code).toBe('sip_402');
    const { errorFromHTTP } = await import('../../src/voice/network/api-client');
    expect(errorFromHTTP(400, JSON.stringify({ error: { code: 'Not A Code!', message: 'm' } })).code).toBe('http_400');
    expect(errorFromHTTP(400, JSON.stringify({ error: { code: 'bad_request', message: 'm' } })).code).toBe('bad_request');
  });

  it('messages carry no control characters and are bounded', () => {
    const e = new VoiceError('x', `line1\r\nline2\u0000${'y'.repeat(1000)}`);
    expect(e.message).not.toMatch(/[\u0000-\u001f]/);
    expect(e.message.length).toBeLessThanOrEqual(300);
    expect(e.message.startsWith('line1 line2 y')).toBe(true);
  });
});

