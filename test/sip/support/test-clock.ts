import { type Clock, abortError } from '../../../src/common/clock';

interface Sleeper {
  deadline: number;
  resolve: () => void;
  reject: (error: unknown) => void;
}

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** A clock driven by hand: `advance` runs every timer that falls due, in order, letting promise chains settle between. */
export class TestClock implements Clock {
  private current = 0;
  private sleepers: Sleeper[] = [];

  now(): number {
    return this.current;
  }

  get pendingSleepers(): number {
    return this.sleepers.length;
  }

  sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(abortError());
      if (ms <= 0) return resolve();
      const onAbort = (): void => {
        const i = this.sleepers.indexOf(sleeper);
        if (i >= 0) {
          this.sleepers.splice(i, 1);
          reject(abortError());
        }
      };
      const sleeper: Sleeper = {
        deadline: this.current + ms,
        resolve: () => {
          signal?.removeEventListener('abort', onAbort); // like SystemClock: no listener left on a long-lived signal
          resolve();
        },
        reject,
      };
      this.sleepers.push(sleeper);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** Lets already-started promise chains reach their `sleep` call. */
  async settle(): Promise<void> {
    for (let i = 0; i < 10; i++) await tick();
  }

  async advance(ms: number): Promise<void> {
    await this.settle();
    const target = this.current + ms;
    for (;;) {
      let next: Sleeper | undefined;
      for (const s of this.sleepers) if (s.deadline <= target && (!next || s.deadline < next.deadline)) next = s;
      if (!next) break;
      this.sleepers.splice(this.sleepers.indexOf(next), 1);
      this.current = next.deadline;
      next.resolve();
      await this.settle();
    }
    this.current = target;
    await this.settle();
  }
}
