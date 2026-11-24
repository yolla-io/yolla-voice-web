import type { EventStream } from '../../../src/common/event-stream';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Collects a stream in the background and lets a test wait for an event (real time, polling). */
export class EventCollector<E> {
  readonly items: E[] = [];

  constructor(stream: EventStream<E>) {
    void (async () => {
      for await (const e of stream) this.items.push(e);
    })();
  }

  async waitFor(predicate: (event: E) => boolean, timeoutMs = 2000): Promise<E> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const hit = this.items.find(predicate);
      if (hit !== undefined) return hit;
      await sleep(5);
    }
    throw new Error('timed out waiting for an event');
  }
}

/** Resolves `true` when `operation` finishes within `limitMs` of real time. */
export async function finishes(operation: () => Promise<unknown>, limitMs = 3000): Promise<boolean> {
  let done = false;
  void operation().then(
    () => (done = true),
    () => (done = true),
  );
  const deadline = Date.now() + limitMs;
  while (Date.now() < deadline) {
    if (done) return true;
    await sleep(5);
  }
  return done;
}
