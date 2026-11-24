import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_TIMEOUT_MS, SystemClock, Timer } from '../../../src/common/clock';
import { isAbortError } from '../../../src/common/clock';
import { TestClock } from './test-clock';

afterEach(() => {
  vi.useRealTimers();
});

describe('SystemClock.sleep', () => {
  it('chunks a sleep longer than setTimeout can express', async () => {
    vi.useFakeTimers();
    const spy = vi.spyOn(globalThis, 'setTimeout');
    let done = false;
    const total = MAX_TIMEOUT_MS * 2 + 1000;
    void new SystemClock().sleep(total).then(() => (done = true));
    for (const call of spy.mock.calls) expect(call[1] as number).toBeLessThanOrEqual(MAX_TIMEOUT_MS);
    await vi.advanceTimersByTimeAsync(MAX_TIMEOUT_MS);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(MAX_TIMEOUT_MS);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(done).toBe(true);
    for (const call of spy.mock.calls) expect(call[1] as number).toBeLessThanOrEqual(MAX_TIMEOUT_MS);
  });

  it('an abort during a chunked sleep rejects and clears the timer', async () => {
    vi.useFakeTimers();
    const abort = new AbortController();
    const p = new SystemClock().sleep(MAX_TIMEOUT_MS * 3, abort.signal);
    await vi.advanceTimersByTimeAsync(MAX_TIMEOUT_MS + 5);
    abort.abort();
    await expect(p).rejects.toSatisfy(isAbortError);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a short sleep leaves no timer behind and NaN or negative wakes at once', async () => {
    vi.useFakeTimers();
    const p = new SystemClock().sleep(100);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(100);
    await p;
    expect(vi.getTimerCount()).toBe(0);
    const a = new SystemClock().sleep(Number.NaN);
    const b = new SystemClock().sleep(-5);
    await vi.advanceTimersByTimeAsync(0);
    await Promise.all([a, b]);
  });
});

describe('Timer', () => {
  it('routes a synchronous throw of the action to onError', async () => {
    const clock = new TestClock();
    const errors: unknown[] = [];
    const boom = new Error('sync');
    new Timer(clock, 10, () => {
      throw boom;
    }, (e) => errors.push(e));
    await clock.advance(10);
    expect(errors).toEqual([boom]);
  });

  it('routes a rejected promise of the action to onError', async () => {
    const clock = new TestClock();
    const errors: unknown[] = [];
    const boom = new Error('async');
    new Timer(clock, 10, () => Promise.reject(boom), (e) => errors.push(e));
    await clock.advance(10);
    expect(errors).toEqual([boom]);
  });

  it('the default onError and a throwing onError never produce an unhandled rejection', async () => {
    const unhandled: unknown[] = [];
    const listener = (reason: unknown): void => void unhandled.push(reason);
    process.on('unhandledRejection', listener);
    try {
      const clock = new TestClock();
      new Timer(clock, 10, () => {
        throw new Error('default handler');
      });
      new Timer(clock, 10, () => {
        throw new Error('x');
      }, () => {
        throw new Error('handler failed too');
      });
      await clock.advance(10);
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', listener);
    }
  });

  it('does not run after cancel', async () => {
    const clock = new TestClock();
    let ran = false;
    const t = new Timer(clock, 10, () => void (ran = true));
    t.cancel();
    await clock.advance(100);
    expect(ran).toBe(false);
  });
});
