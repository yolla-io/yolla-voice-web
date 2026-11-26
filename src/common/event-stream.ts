//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

/**
 * A buffered single-consumer event stream (the counterpart of Swift's `AsyncStream`): events emitted before the
 * consumer starts iterating are kept; after `finish()` the buffered events are still delivered, then iteration ends.
 */
export class EventStream<T> implements AsyncIterable<T> {
  private readonly queue: T[] = [];
  private readonly waiters: Array<(result: IteratorResult<T>) => void> = [];
  private finished = false;
  private iterated = false;

  /**
   * @param maxBuffered upper bound on events held while nobody is waiting; the oldest are dropped beyond it
   *   (default: unbounded).
   */
  constructor(private readonly maxBuffered = Number.POSITIVE_INFINITY) {}

  emit(value: T): void {
    if (this.finished) return;
    const waiter = this.waiters.shift();
    if (waiter) waiter({ value, done: false });
    else {
      this.queue.push(value);
      if (this.queue.length > this.maxBuffered) this.queue.shift();
    }
  }

  finish(): void {
    if (this.finished) return;
    this.finished = true;
    for (const waiter of this.waiters.splice(0)) waiter({ value: undefined, done: true });
  }

  get isFinished(): boolean {
    return this.finished;
  }

  /** Single consumer: a second iteration would silently split the events, so it throws. */
  [Symbol.asyncIterator](): AsyncIterator<T> {
    if (this.iterated) throw new Error('EventStream supports a single consumer');
    this.iterated = true;
    return {
      next: () => {
        if (this.queue.length > 0) return Promise.resolve({ value: this.queue.shift() as T, done: false });
        if (this.finished) return Promise.resolve({ value: undefined, done: true });
        return new Promise<IteratorResult<T>>((resolve) => this.waiters.push(resolve));
      },
      return: () => {
        this.finish();
        return Promise.resolve({ value: undefined, done: true });
      },
    };
  }
}
