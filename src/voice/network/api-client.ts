//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

import { type Clock, SystemClock, isAbortError } from '../../common/clock';
import { ComponentLogger, type Logger, NoopLogger } from '../../sip/logger';
import { VoiceError } from '../error';
import * as Errors from '../error-mapping';

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface APIClientOptions {
  /** Base of the Client HTTP API; paths are appended (`/v1/gateway` → `<base>/v1/gateway`). */
  baseURL: string;
  fetch?: FetchLike;
  clock?: Clock;
  logger?: Logger;
  /** Per-request timeout in milliseconds. Default 15 000. */
  timeoutMs?: number;
  /** Random value in `[0, 1)` for the backoff jitter. */
  random?: () => number;
}

/** Statuses a retryable request is repeated on. */
const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
const MAX_RETRIES = 2;
const BASE_DELAY_MS = 500;
const MAX_DELAY_MS = 30_000;

interface APIErrorEnvelope {
  error?: { code?: unknown; message?: unknown; moreInfo?: unknown; requestId?: unknown };
}

/** Maps a non-2xx platform answer: the error envelope gives `code` and `message`; a `401` without it is `invalid_token`. */
export function errorFromHTTP(status: number, body: string | undefined, responseRequestId?: string): VoiceError {
  let envelope: APIErrorEnvelope['error'];
  try {
    envelope = (JSON.parse(body ?? '') as APIErrorEnvelope).error;
  } catch {
    envelope = undefined;
  }
  const requestId = responseRequestId ?? (typeof envelope?.requestId === 'string' ? envelope.requestId : undefined);
  const code = typeof envelope?.code === 'string' ? Errors.serverCode(envelope.code) : undefined;
  if (envelope && code && typeof envelope.message === 'string') {
    return new VoiceError(code, envelope.message, undefined, requestId);
  }
  if (status === 401) return new VoiceError('invalid_token', 'Authentication failed', undefined, requestId);
  return new VoiceError(`http_${status}`, `Platform HTTP API answered ${status}`, undefined, requestId);
}

/**
 * The platform's Client HTTP API: JSON in camelCase, `Authorization: Bearer <call token>` on every request, 15 s
 * timeout. A `401` is never repeated and the token is never refreshed. A request marked `retryable` (idempotent on the
 * platform) is also repeated with backoff on transient failures, up to two extra attempts.
 *
 * Browsers do not let a page set `User-Agent` on a request, so the platform learns the SDK version from the body.
 */
export class APIClient {
  private readonly baseURL: string;
  private readonly fetchImpl: FetchLike;
  private readonly clock: Clock;
  private readonly log: ComponentLogger;
  private readonly timeoutMs: number;
  private readonly random: () => number;

  constructor(options: APIClientOptions) {
    this.baseURL = options.baseURL.replace(/\/+$/, '');
    this.fetchImpl = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.clock = options.clock ?? new SystemClock();
    this.log = new ComponentLogger(options.logger ?? NoopLogger, 'APIClient', 'YollaVoiceSDK');
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.random = options.random ?? Math.random;
  }

  /** `POST` of a JSON body; the answer is decoded with `decode` (a failure is `protocol_error`). */
  async post<R>(
    path: string,
    body: unknown,
    bearer: string,
    options: { retryable?: boolean; signal?: AbortSignal; decode: (json: unknown) => R },
  ): Promise<R> {
    const answer = await this.perform(path, JSON.stringify(body), 'application/json', bearer, options.retryable ?? false, options.signal);
    try {
      return options.decode(JSON.parse(answer));
    } catch {
      this.log.warning(() => `POST ${path} → undecodable body`);
      throw Errors.protocolError();
    }
  }

  /**
   * `POST` of a JSON body whose answer body is not needed (`204`). Goes out once. Sent with `keepalive` so that the
   * browser finishes it when the page is being closed (the final stats report); keep such bodies under 64 KB.
   */
  async postWithoutResponse(path: string, body: unknown, bearer: string, signal?: AbortSignal): Promise<void> {
    await this.perform(path, JSON.stringify(body), 'application/json', bearer, false, signal, true);
  }

  /** `POST` of a multipart form. Goes out once. */
  async upload(path: string, form: FormData, bearer: string, signal?: AbortSignal): Promise<void> {
    await this.perform(path, form, undefined, bearer, false, signal);
  }

  private async perform(
    path: string,
    body: string | FormData,
    contentType: string | undefined,
    bearer: string,
    retryable: boolean,
    signal: AbortSignal | undefined,
    keepalive = false,
  ): Promise<string> {
    const started = this.clock.now();
    const elapsed = (): string => `(${this.clock.now() - started} ms)`;
    for (let attempt = 1; ; attempt++) {
      let status: number | undefined;
      let text: string | undefined;
      let requestId: string | undefined;
      let retryAfterMs: number | undefined;
      let failure: VoiceError | undefined;
      try {
        const response = await this.send(path, body, contentType, bearer, signal, keepalive);
        status = response.status;
        text = response.text;
        requestId = response.requestId;
        retryAfterMs = parseRetryAfter(response.retryAfter, this.clock.now());
      } catch (error) {
        if (signal?.aborted) throw Errors.cancelled();
        failure = error instanceof VoiceError ? error : Errors.networkError();
      }
      if (status !== undefined && status >= 200 && status < 300) {
        this.log.debug(() => `POST ${path} → ${status} ${elapsed()}`);
        return text ?? '';
      }
      if (retryable && attempt <= MAX_RETRIES && (failure !== undefined || (status !== undefined && RETRYABLE_STATUSES.has(status)))) {
        let delay = backoff(attempt, this.random());
        if (retryAfterMs !== undefined) {
          if (retryAfterMs > MAX_DELAY_MS) throw this.fail(path, status, text, requestId, failure, elapsed());
          delay = retryAfterMs;
        }
        try {
          await this.clock.sleep(delay, signal);
        } catch (error) {
          if (isAbortError(error)) throw Errors.cancelled();
          throw error;
        }
        continue;
      }
      throw this.fail(path, status, text, requestId, failure, elapsed());
    }
  }

  private fail(path: string, status: number | undefined, text: string | undefined, requestId: string | undefined, failure: VoiceError | undefined, elapsed: string): VoiceError {
    const error = failure ?? errorFromHTTP(status ?? 0, text, requestId);
    this.log.warning(() => `POST ${path} → ${status ?? error.code} ${error.code} ${elapsed}${error.requestId ? ` requestId=${error.requestId}` : ''}`);
    return error;
  }

  /** One request; the timeout and the caller's abort stay armed until the body is read, so a server that stops after the headers cannot hang it. */
  private async send(
    path: string,
    body: string | FormData,
    contentType: string | undefined,
    bearer: string,
    signal: AbortSignal | undefined,
    keepalive: boolean,
  ): Promise<{ status: number; text: string; retryAfter: string | null; requestId: string | undefined }> {
    const controller = new AbortController();
    const onAbort = (): void => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort(); // a signal that is already aborted never fires `abort`
    let timedOut = false;
    const timeout = new AbortController();
    this.clock.sleep(this.timeoutMs, timeout.signal).then(
      () => {
        timedOut = true;
        controller.abort();
      },
      () => {},
    );
    const headers: Record<string, string> = { Authorization: `Bearer ${bearer}`, Accept: 'application/json' };
    if (contentType) headers['Content-Type'] = contentType;
    try {
      const response = await this.fetchImpl(`${this.baseURL}${path}`, {
        method: 'POST',
        headers,
        body,
        // The platform answers CORS with `Access-Control-Allow-Origin: *`, which browsers refuse together with credentials:
        // authorization is the bearer header only, so cookies and HTTP auth are never sent (and never leak to the platform).
        credentials: 'omit',
        mode: 'cors',
        signal: controller.signal,
        ...(keepalive ? { keepalive: true } : {}),
      });
      const text = await response.text();
      return { status: response.status, text, retryAfter: response.headers.get('Retry-After'), requestId: response.headers.get('X-Request-Id') ?? undefined };
    } catch (error) {
      if (timedOut || !signal?.aborted) throw Errors.networkError();
      throw error;
    } finally {
      timeout.abort();
      signal?.removeEventListener('abort', onAbort);
    }
  }
}

/** Exponential backoff with jitter: the window of the first retry is 500 ms, doubling, capped at 30 s; the delay is uniform in the upper half. */
export function backoff(attempt: number, random: number): number {
  const cap = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** (attempt - 1));
  return Math.floor(cap / 2 + random * (cap / 2));
}

/** `Retry-After` as milliseconds: delay-seconds or an HTTP date. */
export function parseRetryAfter(value: string | null, nowMs: number): number | undefined {
  if (value === null) return undefined;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  if (!/[A-Za-z]/.test(trimmed)) return undefined; // `Date.parse` reads "-5" or "1.5" as a year or day: not an HTTP date
  const date = Date.parse(trimmed);
  return Number.isNaN(date) ? undefined : Math.max(0, date - nowMs);
}
