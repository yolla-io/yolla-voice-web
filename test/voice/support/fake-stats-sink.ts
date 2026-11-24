import { isDeepStrictEqual } from 'node:util';
import type { MediaStats } from '../../../src/media/types';
import type { CallEndReason } from '../../../src/voice/types';
import type { CallStatsEvent, CallStatsSink } from '../../../src/voice/stats/stats-sink';
import { waitUntil } from './wait';

export type SinkEntry =
  | { entry: 'event'; event: CallStatsEvent }
  | { entry: 'sample'; media: MediaStats }
  | { entry: 'finished'; endReason: CallEndReason; sipStatus: number | undefined };

export const eventEntry = (event: CallStatsEvent): SinkEntry => ({ entry: 'event', event });
export const finishedEntry = (endReason: CallEndReason, sipStatus?: number): SinkEntry => ({ entry: 'finished', endReason, sipStatus });

/** Records everything the engine reports to its stats sink, in order. */
export class FakeStatsSink implements CallStatsSink {
  entries: SinkEntry[] = [];

  get events(): CallStatsEvent[] {
    return this.entries.flatMap((e) => (e.entry === 'event' ? [e.event] : []));
  }
  get samples(): MediaStats[] {
    return this.entries.flatMap((e) => (e.entry === 'sample' ? [e.media] : []));
  }

  record(event: CallStatsEvent): void {
    this.entries.push({ entry: 'event', event });
  }
  recordMedia(media: MediaStats): void {
    this.entries.push({ entry: 'sample', media });
  }
  finish(endReason: CallEndReason, sipStatus: number | undefined): void {
    this.entries.push({ entry: 'finished', endReason, sipStatus });
  }

  waitFor(entry: SinkEntry, timeoutMs = 2000): Promise<void> {
    return waitUntil(() => this.entries.some((e) => isDeepStrictEqual(e, entry)), '', timeoutMs).catch(() => {
      throw new Error(`test_timeout: no ${JSON.stringify(entry)}; got ${JSON.stringify(this.entries)}`);
    });
  }
}
