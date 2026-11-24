import { describe, expect, it } from 'vitest';
import { FixedRandom } from './fixed-random';
import { TestClock } from './test-clock';

describe('TestClock', () => {
  it('advance wakes sleepers in deadline order', async () => {
    const clock = new TestClock();
    const log: string[] = [];
    const t1 = clock.sleep(5000).then(() => log.push('five'));
    const t2 = clock.sleep(2000).then(() => log.push('two'));
    await clock.settle();
    await clock.advance(3000);
    expect(log).toEqual(['two']);
    await clock.advance(3000);
    expect(log).toEqual(['two', 'five']);
    await t1;
    await t2;
    expect(clock.now()).toBe(6000);
  });

  it('cancellation rejects with AbortError', async () => {
    const clock = new TestClock();
    const ac = new AbortController();
    const p = clock.sleep(60_000, ac.signal);
    await clock.settle();
    expect(clock.pendingSleepers).toBe(1);
    ac.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(clock.pendingSleepers).toBe(0);
  });

  it('rejects immediately for an already-aborted signal', async () => {
    const clock = new TestClock();
    await expect(clock.sleep(10, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('FixedRandom is deterministic', () => {
    const r = new FixedRandom();
    expect(r.token()).toBe('tok1');
    expect(r.token()).toBe('tok2');
    expect(r.double(2.1)).toBe(2.1);
  });
});
