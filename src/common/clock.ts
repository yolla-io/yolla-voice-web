//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

/** Time source of the SIP layer. Production uses `SystemClock`; tests drive `TestClock` by hand. */
export interface Clock {
  /** Resolves after `ms`; rejects with an `AbortError` when `signal` aborts first. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  now(): number;
}

export function abortError(): Error {
  const e = new Error('aborted');
  e.name = 'AbortError';
  return e;
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

/** `setTimeout` stores its delay as a signed 32-bit integer: a longer delay fires immediately (in a loop for a refresh). */
export const MAX_TIMEOUT_MS = 2 ** 31 - 1;

export class SystemClock implements Clock {
  /**
   * Sleeps `ms`. A sleep longer than `setTimeout` can express (2^31 - 1 ms, about 24.8 days) is chunked: the timer is
   * re-armed for the remainder, so it never overflows into an immediate wake-up. NaN and negative values wake at once.
   */
  sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(abortError());
      let remaining = Number.isNaN(ms) ? 0 : Math.max(0, ms);
      let timer: ReturnType<typeof setTimeout>;
      const arm = (): void => {
        const chunk = Math.min(remaining, MAX_TIMEOUT_MS);
        remaining -= chunk;
        timer = setTimeout(() => {
          if (remaining > 0) {
            arm();
            return;
          }
          signal?.removeEventListener('abort', onAbort);
          resolve();
        }, chunk);
      };
      const onAbort = (): void => {
        clearTimeout(timer);
        reject(abortError());
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      arm();
    });
  }
  now(): number {
    return Date.now();
  }
}

/**
 * A cancellable one-shot timer on a `Clock`. `cancel()` is idempotent; the action does not run after it.
 * Errors thrown by the action, synchronously or through a rejected promise, are routed to `onError` (default: ignored,
 * nothing is logged) so they never become unhandled rejections; an `onError` that throws is swallowed too.
 */
export class Timer {
  private readonly controller = new AbortController();

  constructor(
    clock: Clock,
    ms: number,
    action: () => void | Promise<void>,
    onError: (error: unknown) => void = () => {},
  ) {
    clock.sleep(ms, this.controller.signal).then(
      async () => {
        if (this.controller.signal.aborted) return;
        try {
          await action();
        } catch (error) {
          try {
            onError(error);
          } catch {
            /* an error handler must not become an unhandled rejection */
          }
        }
      },
      () => {},
    );
  }

  cancel(): void {
    this.controller.abort();
  }
}
