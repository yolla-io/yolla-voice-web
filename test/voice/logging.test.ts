import { describe, expect, it } from 'vitest';
import { MAX_LOG_LINE, RingBufferLogger, redactSecrets } from '../../src/voice/logging';

const source = { module: 'YollaVoiceSDK', component: 'APIClient' };
const fixed = () => new Date('2026-10-28T10:22:45.980Z');

describe('RingBufferLogger', () => {
  it('writes lines as `ISO LEVEL [Module.Component] text`', () => {
    const log = new RingBufferLogger({ now: fixed });
    log.log('info', () => 'hello', source);
    log.log('warning', () => 'careful', { module: 'YollaSIP', component: 'Dialog' });
    log.log('error', () => 'bad', source);
    log.log('trace', () => 't', source);
    log.log('debug', () => 'd', source);
    expect(log.text()).toBe(
      [
        '2026-10-28T10:22:45.980Z INFO  [YollaVoiceSDK.APIClient] hello',
        '2026-10-28T10:22:45.980Z WARN  [YollaSIP.Dialog] careful',
        '2026-10-28T10:22:45.980Z ERROR [YollaVoiceSDK.APIClient] bad',
        '2026-10-28T10:22:45.980Z TRACE [YollaVoiceSDK.APIClient] t',
        '2026-10-28T10:22:45.980Z DEBUG [YollaVoiceSDK.APIClient] d',
      ].join('\n') + '\n',
    );
    expect(log.lineCount).toBe(5);
  });

  it('keeps the SIP trace at the default (trace) level', () => {
    const log = new RingBufferLogger();
    log.log('trace', () => 'INVITE sip:4915112345678@sip.example.com SIP/2.0', source);
    expect(log.text()).toContain('INVITE sip:4915112345678@sip.example.com');
  });

  it('filters by minimum level', () => {
    const log = new RingBufferLogger({ minimum: 'warning', now: fixed });
    log.log('info', () => 'no', source);
    log.log('debug', () => 'no', source);
    log.log('warning', () => 'yes', source);
    log.log('error', () => 'yes2', source);
    expect(log.lineCount).toBe(2);
    expect(log.text()).not.toContain('no');
  });

  it('does not evaluate the message of a filtered line', () => {
    const log = new RingBufferLogger({ minimum: 'error' });
    let evaluated = false;
    log.log('debug', () => ((evaluated = true), 'x'), source);
    expect(evaluated).toBe(false);
  });

  it('masks secrets before storing', () => {
    const log = new RingBufferLogger();
    log.log('info', () => 'Authorization: Bearer abc.def.ghi', source);
    expect(log.text()).toContain('Bearer ***');
    expect(log.text()).not.toContain('abc.def.ghi');
  });

  it('size cap drops the oldest lines', () => {
    const log = new RingBufferLogger({ maxSize: 200, now: fixed });
    for (let i = 0; i < 20; i++) log.log('info', () => `line-${i.toString().padStart(2, '0')}`, source);
    const text = log.text();
    expect(text.length).toBeLessThanOrEqual(200);
    expect(text).toContain('line-19');
    expect(text).not.toContain('line-00');
    expect(log.lineCount).toBeLessThan(20);
    // what remains is a contiguous tail
    const kept = text.trim().split('\n').map((l) => Number(l.slice(-2)));
    expect(kept).toEqual(kept.map((_, i) => 20 - kept.length + i));
  });

  it('always keeps the newest line even when it alone exceeds the cap', () => {
    const log = new RingBufferLogger({ maxSize: 10 });
    log.log('info', () => 'a long line that exceeds the cap', source);
    expect(log.lineCount).toBe(1);
  });

  it('discard drops the lines logged before the cursor and keeps the later ones', () => {
    const log = new RingBufferLogger();
    for (const n of [1, 2, 3]) log.log('info', () => `line ${n}`, source);
    const cursor = log.cursor;
    log.log('info', () => 'line 4', source);
    log.discard(cursor);
    expect(log.lineCount).toBe(1);
    expect(log.text()).toContain('line 4');
    log.discard(100);
    expect(log.text()).toBe('');
  });

  it('discard never removes a line that was logged after the snapshot, even when the buffer evicted older ones meanwhile', () => {
    const log = new RingBufferLogger({ maxSize: 120 });
    for (const n of [1, 2]) log.log('info', () => `old ${n}`, source);
    const cursor = log.cursor;
    for (const n of [3, 4, 5, 6, 7]) log.log('info', () => `new ${n}`, source); // evicts the snapshot's lines
    expect(log.text()).not.toContain('old');
    const before = log.lineCount;
    log.discard(cursor);
    expect(log.lineCount).toBe(before);
    expect(log.text()).toContain('new 7');
  });
});

describe('redactSecrets', () => {
  it('masks bearer tokens', () => {
    expect(redactSecrets('Authorization: Bearer eyJhbGciOi.payload_x-y.sig==')).toBe('Authorization: Bearer ***');
    expect(redactSecrets('authorization: bearer abc')).toBe('authorization: bearer ***');
  });
  it('masks digest responses', () => {
    expect(redactSecrets('Authorization: Digest username="u", response="0123abcd", algorithm=MD5')).toBe(
      'Authorization: Digest username="u", response="***", algorithm=MD5',
    );
  });
  it('masks passwords and credentials in JSON and key=value forms', () => {
    expect(redactSecrets('{"username":"u","credential":"base64hmac=="}')).toBe('{"username":"***","credential":"***"}');
    expect(redactSecrets('{"password" : "p w"}')).toBe('{"password" : "***"}');
    expect(redactSecrets('password=hunter2, credential=abc;x')).toBe('password=***, credential=***;x');
  });
  it('leaves ordinary text alone', () => {
    expect(redactSecrets('POST /v1/gateway → 200 (12 ms)')).toBe('POST /v1/gateway → 200 (12 ms)');
  });
});

describe('redactSecrets (M7)', () => {
  const jwt = 'eyJhbGciOiJFUzI1NiJ9.eyJqdGkiOiJjYWxsXzEiLCJ0byI6IjQ5MTUxIn0.c2lnbmF0dXJl';

  it('masks the ICE password in SDP', () => {
    const out = redactSecrets('a=ice-ufrag:abcd\r\na=ice-pwd:SuperSecretPassword0123456789\r\na=fingerprint:sha-256 AA');
    expect(out).not.toContain('SuperSecretPassword');
    expect(out).toContain('a=ice-pwd:***');
    expect(out).toContain('a=ice-ufrag:abcd');
    expect(out).toContain('a=fingerprint:sha-256 AA');
  });

  it('masks a bare JWT anywhere', () => {
    const out = redactSecrets(`token was ${jwt} here`);
    expect(out).not.toContain('eyJhbGci');
    expect(out).not.toContain('c2lnbmF0dXJl');
    expect(out).toBe('token was *** here');
  });

  it('masks JSON token and access_token values', () => {
    expect(redactSecrets('{"token":"abc.def","x":1}')).toBe('{"token":"***","x":1}');
    expect(redactSecrets('{"access_token" : "abc","refresh_token":"r"}')).toBe('{"access_token" : "***","refresh_token":"***"}');
  });

  it('masks token query values', () => {
    expect(redactSecrets('wss://h/sip?access_token=abc123&x=1')).toBe('wss://h/sip?access_token=***&x=1');
    expect(redactSecrets('GET /a?token=zzz')).toBe('GET /a?token=***');
    expect(redactSecrets('GET /a?x=1&token=zzz#f')).toBe('GET /a?x=1&token=***#f');
  });

  it('keeps the existing patterns', () => {
    expect(redactSecrets('Authorization: Bearer abc.def')).toBe('Authorization: Bearer ***');
    expect(redactSecrets('Digest response="deadbeef"')).toBe('Digest response="***"');
    expect(redactSecrets('{"credential":"hmac"}')).toBe('{"credential":"***"}');
    expect(redactSecrets('password=hunter2 next')).toBe('password=*** next');
  });

  it('leaves ordinary text alone', () => {
    expect(redactSecrets('INVITE sip:4915112345678@sip.example.com SIP/2.0')).toBe('INVITE sip:4915112345678@sip.example.com SIP/2.0');
  });

  it('the logger stores redacted lines and keeps at most 256 000 units by default', () => {
    const log = new RingBufferLogger();
    log.log('info', () => `a=ice-pwd:secretsecretsecretsecret ${jwt}`, source);
    expect(log.text()).not.toContain('secretsecret');
    expect(log.text()).not.toContain('eyJ');
    const line = 'x'.repeat(1000);
    for (let i = 0; i < 1000; i++) log.log('info', () => line, source);
    expect(log.text().length).toBeLessThanOrEqual(256_000 + 2000);
    expect(log.lineCount).toBeLessThan(300);
  });

  it('masks camelCase and single-quoted keys, other query keys, Basic, cookies, X-…-Token headers and SDES keys', () => {
    expect(redactSecrets('{"accessToken":"a1","callToken":"c1","clientSecret":"s"}')).toBe('{"accessToken":"***","callToken":"***","clientSecret":"***"}');
    expect(redactSecrets("{'token': 'abc'}")).toBe("{'token': '***'}");
    expect(redactSecrets('https://h/x?jwt=abc&auth=def&ok=1')).toBe('https://h/x?jwt=***&auth=***&ok=1');
    expect(redactSecrets('Authorization: Basic dXNlcjpwYXNz')).toBe('Authorization: Basic ***');
    expect(redactSecrets('Cookie: sid=1; other=2')).toBe('Cookie: ***');
    expect(redactSecrets('X-Auth-Token: abc')).toBe('X-Auth-Token: ***');
    expect(redactSecrets('a=crypto:1 AES_CM_128_HMAC_SHA1_80 inline:WVNfX19zZW1jdGwgKCkgewkyMjA7fQp9CnVubGVz|2^20|1:32')).toBe(
      'a=crypto:1 AES_CM_128_HMAC_SHA1_80 inline:***|2^20|1:32',
    );
    expect(redactSecrets('{"credential":"a\\"tail"}')).toBe('{"credential":"***"}');
  });

  it('stays fast on hostile input', () => {
    const t0 = performance.now();
    redactSecrets('eyJ'.repeat(3000));
    redactSecrets('"token":"' + 'x'.repeat(8000));
    expect(performance.now() - t0).toBeLessThan(500);
  });

  it('cuts a line longer than MAX_LOG_LINE before it is kept', () => {
    const logger = new RingBufferLogger();
    logger.log('info', () => 'x'.repeat(MAX_LOG_LINE * 10), { module: 'M', component: 'C' });
    const text = logger.text();
    expect(text.length).toBeLessThan(MAX_LOG_LINE + 200);
    expect(text).toContain('more characters cut');
  });
});
