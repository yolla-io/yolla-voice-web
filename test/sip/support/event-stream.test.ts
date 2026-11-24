import { describe, expect, it } from 'vitest';
import { EventStream } from '../../../src/common/event-stream';

async function collect<T>(stream: EventStream<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const e of stream) out.push(e);
  return out;
}

describe('EventStream', () => {
  it('buffers events emitted before consumption', async () => {
    const s = new EventStream<number>();
    s.emit(1);
    s.emit(2);
    const it = s[Symbol.asyncIterator]();
    expect(await it.next()).toEqual({ value: 1, done: false });
    expect(await it.next()).toEqual({ value: 2, done: false });
  });

  it('finish delivers buffered events then ends', async () => {
    const s = new EventStream<string>();
    s.emit('a');
    s.emit('b');
    s.finish();
    s.emit('ignored');
    expect(s.isFinished).toBe(true);
    expect(await collect(s)).toEqual(['a', 'b']);
  });

  it('finish wakes a waiting consumer', async () => {
    const s = new EventStream<number>();
    const pending = collect(s);
    s.emit(7);
    await Promise.resolve();
    s.finish();
    expect(await pending).toEqual([7]);
  });

  it('breaking out of iteration finishes the stream', async () => {
    const s = new EventStream<number>();
    s.emit(1);
    const it = s[Symbol.asyncIterator]();
    await it.next();
    await it.return?.();
    expect(s.isFinished).toBe(true);
  });
});

describe('EventStream hardening', () => {
  it('a second iterator throws instead of splitting the events', () => {
    const s = new EventStream<number>();
    s[Symbol.asyncIterator]();
    expect(() => s[Symbol.asyncIterator]()).toThrow(/single consumer/);
  });

  it('maxBuffered drops the oldest events while nobody reads', async () => {
    const s = new EventStream<number>(3);
    for (let i = 1; i <= 10; i++) s.emit(i);
    s.finish();
    expect(await collect(s)).toEqual([8, 9, 10]);
  });

  it('maxBuffered does not drop events handed straight to a waiting consumer', async () => {
    const s = new EventStream<number>(1);
    const it = s[Symbol.asyncIterator]();
    const first = it.next();
    s.emit(1);
    s.emit(2);
    expect(await first).toEqual({ value: 1, done: false });
    expect(await it.next()).toEqual({ value: 2, done: false });
  });
});
