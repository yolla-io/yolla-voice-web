import { describe, expect, it } from 'vitest';
import { TestClock } from '../../sip/support/test-clock';
import { APIClient, backoff, errorFromHTTP, parseRetryAfter } from '../../../src/voice/network/api-client';
import type { VoiceError } from '../../../src/voice/error';
import { FetchStub, type Reply, hang, json, reply, settled } from './fetch-stub';
import * as Errors from '../../../src/voice/error-mapping';

interface Echo { ok: boolean }
const decodeEcho = (j: unknown): Echo => {
  if (typeof j !== 'object' || j === null || typeof (j as Echo).ok !== 'boolean') throw new Error('bad');
  return { ok: (j as Echo).ok };
};

function make(replies: Reply[], extra: { random?: () => number; timeoutMs?: number } = {}) {
  const stub = new FetchStub(replies);
  const clock = new TestClock();
  const client = new APIClient({ baseURL: 'https://api.example.com', fetch: stub.fetch, clock, ...extra });
  const echo = (o: { retryable?: boolean; signal?: AbortSignal } = {}) =>
    client.post('/v1/echo', { a: 'b' }, 't1', { decode: decodeEcho, ...o });
  return { stub, clock, client, echo };
}
const code = async (p: Promise<unknown>) => ((await p.then(() => undefined, (e: unknown) => e)) as VoiceError | undefined);
const ERR = (c: string, m?: string) => expect.objectContaining({ code: c, ...(m ? { message: m } : {}) });

describe('APIClient', () => {
  it('post sends bearer and JSON', async () => {
    const { stub, echo } = make([json(200, '{"ok":true}')]);
    expect(await echo()).toEqual({ ok: true });
    const r = stub.requests[0]!;
    expect(r.method).toBe('POST');
    expect(r.url).toBe('https://api.example.com/v1/echo');
    expect(r.headers['Authorization']).toBe('Bearer t1');
    expect(r.headers['Content-Type']).toBe('application/json');
    expect(stub.jsonBody()).toEqual({ a: 'b' });
  });

  it('platform error becomes VoiceError', async () => {
    const { echo } = make([json(403, '{"error":{"code":"destination_not_allowed","message":"Calls to +882 are not allowed"}}')]);
    expect(await code(echo())).toEqual(ERR('destination_not_allowed', 'Calls to +882 are not allowed'));
  });

  it('401 is returned without a second request, even when retryable', async () => {
    const { stub, echo } = make([json(401, '{"error":{"code":"token_expired","message":"expired"}}')]);
    expect(await code(echo({ retryable: true }))).toEqual(ERR('token_expired', 'expired'));
    expect(stub.requests).toHaveLength(1);
  });

  it('a bare 401 is invalid_token', async () => {
    const { stub, echo } = make([reply(401, '<html>denied</html>')]);
    expect(await code(echo())).toEqual(ERR('invalid_token', 'Authentication failed'));
    expect(stub.requests).toHaveLength(1);
  });

  it('keeps the response request ID even when the error body is unreadable', async () => {
    const { echo } = make([reply(413, '<html>too large</html>', { 'X-Request-Id': 'req_header' })]);
    expect(await code(echo())).toMatchObject({ code: 'http_413', requestId: 'req_header' });
  });

  it('403 is not retried', async () => {
    const { stub, echo } = make([json(403, '{"error":{"code":"caller_id_not_allowed","message":"no"}}')]);
    expect(await code(echo({ retryable: true }))).toEqual(ERR('caller_id_not_allowed', 'no'));
    expect(stub.requests).toHaveLength(1);
  });

  it('keeps the path of the platform address and tolerates trailing slashes', async () => {
    const stub = new FetchStub([json(200, '{"ok":true}'), reply(204)]);
    const client = new APIClient({ baseURL: 'https://platform.yolla.io/api//', fetch: stub.fetch, clock: new TestClock() });
    await client.post('/v1/echo', {}, 't1', { decode: decodeEcho });
    await client.postWithoutResponse('/v1/logs', {}, 't1');
    expect(stub.requests.map((r) => r.url)).toEqual(['https://platform.yolla.io/api/v1/echo', 'https://platform.yolla.io/api/v1/logs']);
  });

  it('upload sends the form without a Content-Type of our own, with bearer, and maps errors', async () => {
    const stub = new FetchStub([reply(204), json(413, '{"error":{"code":"payload_too_large","message":"max 5 MB"}}')]);
    const client = new APIClient({ baseURL: 'https://api.example.com', fetch: stub.fetch, clock: new TestClock() });
    const form = new FormData();
    form.append('deviceId', 'urn:uuid:x');
    await client.upload('/v1/logs', form, 't1');
    expect(stub.requests[0]!.body).toBe(form);
    expect(stub.requests[0]!.headers['Authorization']).toBe('Bearer t1');
    expect(stub.requests[0]!.headers['Content-Type']).toBeUndefined();
    expect(await code(client.upload('/v1/logs', form, 't1'))).toEqual(ERR('payload_too_large', 'max 5 MB'));
    expect(stub.requests).toHaveLength(2);
  });

  it('transport failure is network_error', async () => {
    const { echo } = make([new TypeError('Failed to fetch')]);
    expect(await code(echo())).toMatchObject({ code: Errors.networkError().code });
  });

  it('undecodable success is protocol_error', async () => {
    for (const body of ['<html>proxy</html>', '', '{"nope":1}']) {
      const { stub, echo } = make([reply(200, body)]);
      expect(await code(echo({ retryable: true }))).toMatchObject({ code: Errors.protocolError().code });
      expect(stub.requests).toHaveLength(1);
    }
  });

  it('a non-retryable post is not repeated', async () => {
    const { stub, echo } = make([reply(503), json(200, '{"ok":true}')]);
    expect(await code(echo())).toEqual(ERR('http_503'));
    expect(stub.requests).toHaveLength(1);
  });

  it('postWithoutResponse and upload are never retried', async () => {
    const stub = new FetchStub([reply(503), reply(204)]);
    const client = new APIClient({ baseURL: 'https://a', fetch: stub.fetch, clock: new TestClock() });
    expect(await code(client.postWithoutResponse('/x', {}, 't'))).toEqual(ERR('http_503'));
    expect(await code(client.upload('/x', new FormData(), 't'))).toBeUndefined(); // second reply, a fresh request
    expect(stub.requests).toHaveLength(2);
  });
});

describe('APIClient robustness', () => {
  it('an error envelope without a code keeps the HTTP status', async () => {
    const { echo } = make([json(502, '{"error":{"message":"bad gateway"}}')]);
    expect(await code(echo())).toEqual(ERR('http_502'));
  });

  it('a request that times out is network_error after 15 s', async () => {
    const { stub, clock, echo } = make([hang]);
    const s = settled(echo());
    await clock.advance(14_999);
    expect(s.result()).toBeUndefined();
    expect(stub.requests[0]!.signal?.aborted).toBe(false);
    await clock.advance(1);
    const r = s.result();
    expect(r).toMatchObject({ ok: false, error: Errors.networkError() });
    expect(stub.requests[0]!.signal?.aborted).toBe(true);
  });

  it('the timeout is configurable', async () => {
    const { clock, echo } = make([hang], { timeoutMs: 1000 });
    const s = settled(echo());
    await clock.advance(1000);
    expect(s.result()).toMatchObject({ ok: false, error: Errors.networkError() });
  });

  it('an abort signal cancels an in-flight request', async () => {
    const { clock, echo } = make([hang]);
    const ac = new AbortController();
    const s = settled(echo({ signal: ac.signal }));
    await clock.settle();
    ac.abort();
    await clock.settle();
    expect(s.result()).toMatchObject({ ok: false, error: Errors.cancelled() });
  });

  it('an already aborted signal never yields network_error', async () => {
    const { echo } = make([hang]);
    const ac = new AbortController();
    ac.abort();
    expect(await code(echo({ signal: ac.signal }))).toMatchObject({ code: Errors.cancelled().code });
  });

  it('the timeout timer is released after a quick answer', async () => {
    const { clock, echo } = make([json(200, '{"ok":true}')]);
    await echo();
    expect(clock.pendingSleepers).toBe(0);
  });
});

describe('APIClient retries (retryable requests)', () => {
  it.each([408, 429, 500, 502, 503, 504])('%i is retried and the second answer is returned', async (status) => {
    const { stub, clock, echo } = make([reply(status), json(200, '{"ok":true}')], { random: () => 0 });
    const s = settled(echo({ retryable: true }));
    await clock.settle();
    expect(stub.requests).toHaveLength(1);
    await clock.advance(250); // lower edge of the first window
    expect(s.result()).toEqual({ ok: true, value: { ok: true } });
    expect(stub.requests).toHaveLength(2);
  });

  it.each([400, 403, 404, 409, 413, 426, 501])('%i is not retried', async (status) => {
    const { stub, echo } = make([reply(status), json(200, '{"ok":true}')]);
    expect(await code(echo({ retryable: true }))).toEqual(ERR(`http_${status}`));
    expect(stub.requests).toHaveLength(1);
  });

  it('retries at most twice, then reports the last answer; windows are 500 ms then 1 s', async () => {
    const { stub, clock, echo } = make([reply(503), reply(503), reply(503), json(200, '{"ok":true}')], { random: () => 0 });
    const s = settled(echo({ retryable: true }));
    await clock.advance(249);
    expect(stub.requests).toHaveLength(1);
    await clock.advance(1);
    expect(stub.requests).toHaveLength(2);
    await clock.advance(499);
    expect(stub.requests).toHaveLength(2);
    await clock.advance(1);
    expect(stub.requests).toHaveLength(3);
    expect(s.result()).toMatchObject({ ok: false, error: ERR('http_503') });
    await clock.advance(60_000);
    expect(stub.requests).toHaveLength(3);
  });

  it('with the highest jitter the waits are just under 500 ms and 1 s', async () => {
    const { stub, clock, echo } = make([reply(503), reply(503), json(200, '{"ok":true}')], { random: () => 0.999999 });
    const s = settled(echo({ retryable: true }));
    await clock.advance(498);
    expect(stub.requests).toHaveLength(1);
    await clock.advance(2);
    expect(stub.requests).toHaveLength(2);
    await clock.advance(997); // the second wait started at 499 ms and lasts 999 ms
    expect(stub.requests).toHaveLength(2);
    await clock.advance(2);
    expect(s.result()).toEqual({ ok: true, value: { ok: true } });
  });

  it('a network failure is retried', async () => {
    const { stub, clock, echo } = make([new TypeError('Failed to fetch'), json(200, '{"ok":true}')], { random: () => 0 });
    const s = settled(echo({ retryable: true }));
    await clock.advance(500);
    expect(s.result()).toEqual({ ok: true, value: { ok: true } });
    expect(stub.requests).toHaveLength(2);
  });

  it('a timeout is retried as a network failure', async () => {
    const { stub, clock, echo } = make([hang, json(200, '{"ok":true}')], { random: () => 0 });
    const s = settled(echo({ retryable: true }));
    await clock.advance(15_000 + 250);
    expect(s.result()).toEqual({ ok: true, value: { ok: true } });
    expect(stub.requests).toHaveLength(2);
  });

  it('Retry-After (seconds) replaces the backoff', async () => {
    const { stub, clock, echo } = make([reply(429, '', { 'Retry-After': '2' }), json(200, '{"ok":true}')], { random: () => 0 });
    const s = settled(echo({ retryable: true }));
    await clock.advance(1999);
    expect(stub.requests).toHaveLength(1);
    await clock.advance(1);
    expect(stub.requests).toHaveLength(2);
    expect(s.result()).toEqual({ ok: true, value: { ok: true } });
  });

  it('Retry-After of exactly 30 s is honoured', async () => {
    const { stub, clock, echo } = make([reply(503, '', { 'Retry-After': '30' }), json(200, '{"ok":true}')]);
    const s = settled(echo({ retryable: true }));
    await clock.advance(29_999);
    expect(stub.requests).toHaveLength(1);
    await clock.advance(1);
    expect(s.result()).toEqual({ ok: true, value: { ok: true } });
  });

  it('Retry-After beyond 30 s is not waited for: one request, the answer comes back at once', async () => {
    const { stub, echo } = make([reply(503, '', { 'Retry-After': '3600' }), json(200, '{"ok":true}')]);
    expect(await code(echo({ retryable: true }))).toEqual(ERR('http_503'));
    expect(stub.requests).toHaveLength(1);
  });

  it('an unreadable Retry-After falls back to the backoff', async () => {
    const { stub, clock, echo } = make([reply(503, '', { 'Retry-After': 'soon' }), json(200, '{"ok":true}')], { random: () => 0 });
    const s = settled(echo({ retryable: true }));
    await clock.advance(250);
    expect(s.result()).toEqual({ ok: true, value: { ok: true } });
    expect(stub.requests).toHaveLength(2);
  });

  it('cancelling while waiting between attempts ends the request: no further attempt', async () => {
    const { stub, clock, echo } = make([reply(503), json(200, '{"ok":true}')], { random: () => 0 });
    const ac = new AbortController();
    const s = settled(echo({ retryable: true, signal: ac.signal }));
    await clock.settle();
    expect(stub.requests).toHaveLength(1);
    ac.abort();
    await clock.advance(60_000);
    expect(s.result()).toMatchObject({ ok: false, error: Errors.cancelled() });
    expect(stub.requests).toHaveLength(1);
  });
});

describe('backoff and Retry-After', () => {
  it('window of the first retry is 500 ms, the jitter is in the upper half', () => {
    expect(backoff(1, 0)).toBe(250);
    expect(backoff(1, 0.5)).toBe(375);
    expect(backoff(1, 0.999999)).toBe(499);
    expect(backoff(2, 0)).toBe(500);
    expect(backoff(2, 0.999999)).toBe(999);
  });
  it('doubles and is capped at 30 s', () => {
    expect(backoff(3, 0)).toBe(1000);
    expect(backoff(6, 0)).toBe(8000);
    expect(backoff(7, 0)).toBe(15_000); // 500 * 2^6 = 32 s, capped at a 30 s window
    expect(backoff(8, 0)).toBe(15_000);
    expect(backoff(40, 0.999999)).toBe(29_999);
  });
  it('parses delay-seconds', () => {
    expect(parseRetryAfter('0', 0)).toBe(0);
    expect(parseRetryAfter('2', 0)).toBe(2000);
    expect(parseRetryAfter(' 120 ', 0)).toBe(120_000);
  });
  it('parses an HTTP date relative to now and never goes negative', () => {
    const now = Date.parse('Wed, 21 Oct 2026 07:28:00 GMT');
    expect(parseRetryAfter('Wed, 21 Oct 2026 07:28:30 GMT', now)).toBe(30_000);
    expect(parseRetryAfter('Wed, 21 Oct 2026 07:20:00 GMT', now)).toBe(0);
  });
  it('rejects the unreadable and absent', () => {
    expect(parseRetryAfter(null, 0)).toBeUndefined();
    expect(parseRetryAfter('soon', 0)).toBeUndefined();
    expect(parseRetryAfter('-5', 0)).toBeUndefined();
    expect(parseRetryAfter('1.5', 0)).toBeUndefined();
  });
});

describe('errorFromHTTP (APIError)', () => {
  it('the envelope maps to code and message', () => {
    const e = errorFromHTTP(401, '{"error":{"code":"token_expired","message":"Token expired","moreInfo":"https://docs.example.com/errors#token_expired","requestId":"req_1"}}');
    expect(e.code).toBe('token_expired');
    expect(e.message).toBe('Token expired');
    expect(e.sipStatus).toBeUndefined();
    expect(e.requestId).toBe('req_1');
  });
  it('a missing envelope maps to the HTTP status', () => {
    expect(errorFromHTTP(503, undefined)).toMatchObject({ code: 'http_503', message: 'Platform HTTP API answered 503' });
  });
  it('a garbage body maps to the HTTP status', () => {
    expect(errorFromHTTP(500, '<html>oops</html>').code).toBe('http_500');
    expect(errorFromHTTP(500, '{"error":"string"}').code).toBe('http_500');
    expect(errorFromHTTP(500, 'null').code).toBe('http_500');
    expect(errorFromHTTP(500, '{"error":{"code":1,"message":"x"}}').code).toBe('http_500');
  });
  it('a bare 401 is invalid_token', () => {
    expect(errorFromHTTP(401, '')).toMatchObject({ code: 'invalid_token', message: 'Authentication failed' });
  });
});

describe('APIClient keepalive, body timeout and CORS hint (M10, M12)', () => {
  it('postWithoutResponse sends keepalive; post and upload do not', async () => {
    const seen: Array<boolean | undefined> = [];
    const client = new APIClient({
      baseURL: 'https://api.example.com',
      clock: new TestClock(),
      fetch: async (_url, init) => {
        seen.push(init.keepalive);
        return new Response('{"ok":true}', { status: 200 });
      },
    });
    await client.postWithoutResponse('/v1/calls/c/stats', { a: 1 }, 't');
    await client.post('/v1/echo', {}, 't', { decode: decodeEcho });
    await client.upload('/v1/logs', new FormData(), 't');
    expect(seen).toEqual([true, undefined, undefined]);
  });

  it('a server that sends headers and then stalls on the body times out', async () => {
    const stalled: Reply = async (req) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          req.signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')), { once: true });
        },
      });
      return new Response(body, { status: 200 });
    };
    const { clock, echo } = make([stalled]);
    const s = settled(echo());
    await clock.advance(14_999);
    expect(s.result()).toBeUndefined();
    await clock.advance(1);
    expect(s.result()).toMatchObject({ ok: false, error: { code: 'network_error' } });
  });

  it('a caller abort during the body read is cancelled', async () => {
    const stalled: Reply = async (req) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          req.signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')), { once: true });
        },
      });
      return new Response(body, { status: 200 });
    };
    const { clock, echo } = make([stalled]);
    const ac = new AbortController();
    const s = settled(echo({ signal: ac.signal }));
    await clock.settle();
    ac.abort();
    await clock.settle();
    expect(s.result()).toMatchObject({ ok: false, error: { code: 'cancelled' } });
  });

  it('network_error says to check CORS and connectivity', async () => {
    const { echo } = make([new TypeError('Failed to fetch')]);
    const error = await code(echo());
    expect(error?.code).toBe('network_error');
    expect(error?.message).toMatch(/CORS/);
    expect(error?.message).toMatch(/connectivity/);
  });
});

describe('APIClient CORS request shape', () => {
  it('every request is a cors request without credentials (the platform answers `Access-Control-Allow-Origin: *`)', async () => {
    const seen: Array<{ credentials: RequestCredentials | undefined; mode: RequestMode | undefined }> = [];
    const client = new APIClient({
      baseURL: 'https://platform.example/api',
      fetch: async (_url, init) => {
        seen.push({ credentials: init.credentials, mode: init.mode });
        return new Response(null, { status: 204 });
      },
    });
    await client.postWithoutResponse('/v1/calls/c/stats', {}, 'tok');
    await client.upload('/v1/logs', new FormData(), 'tok');
    expect(seen).toEqual([
      { credentials: 'omit', mode: 'cors' },
      { credentials: 'omit', mode: 'cors' },
    ]);
  });
});
