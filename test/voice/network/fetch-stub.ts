import type { FetchLike } from '../../../src/voice/network/api-client';

export interface RecordedRequest {
  url: string;
  method: string | undefined;
  headers: Record<string, string>;
  body: unknown;
  signal: AbortSignal | undefined;
}

export type Reply = { status: number; body?: string; headers?: Record<string, string> } | Error | ((req: RecordedRequest) => Promise<Response>);

export const reply = (status: number, body = '', headers: Record<string, string> = {}): Reply => ({ status, body, headers });
export const json = (status: number, body: string): Reply => reply(status, body, { 'Content-Type': 'application/json' });

/** A fake `fetch` answering from a queue (the last reply repeats), recording every request. */
export class FetchStub {
  readonly requests: RecordedRequest[] = [];
  constructor(private readonly replies: Reply[]) {}

  readonly fetch: FetchLike = async (url, init) => {
    const req: RecordedRequest = {
      url,
      method: init.method,
      headers: { ...(init.headers as Record<string, string>) },
      body: init.body,
      signal: init.signal ?? undefined,
    };
    this.requests.push(req);
    const next = this.replies[Math.min(this.requests.length - 1, this.replies.length - 1)] as Reply;
    if (next instanceof Error) throw next;
    if (typeof next === 'function') return next(req);
    // 204 and friends must not carry a body
    const bodyless = next.status === 204 || next.status === 205 || next.status === 304;
    return new Response(bodyless ? null : (next.body ?? ''), { status: next.status, headers: next.headers ?? {} });
  };

  /** The JSON body of request `index`. */
  jsonBody(index = 0): Record<string, unknown> {
    return JSON.parse(this.requests[index]?.body as string) as Record<string, unknown>;
  }
}

/** A fetch that never answers until its signal aborts, like a hung connection. */
export const hang: Reply = (req) =>
  new Promise((_, reject) => {
    if (req.signal?.aborted) return reject(new DOMException('aborted', 'AbortError')); // as real fetch does
    req.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
  });

/** Runs `promise` to settlement without leaving an unhandled rejection behind. */
export function settled<T>(promise: Promise<T>): { result: () => { ok: true; value: T } | { ok: false; error: unknown } | undefined } {
  let outcome: { ok: true; value: T } | { ok: false; error: unknown } | undefined;
  promise.then(
    (value) => (outcome = { ok: true, value }),
    (error: unknown) => (outcome = { ok: false, error }),
  );
  return { result: () => outcome };
}
