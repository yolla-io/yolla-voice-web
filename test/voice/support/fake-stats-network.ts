import type { LogLevel, LogSource, Logger } from '../../../src/sip/logger';
import type { VoiceError } from '../../../src/voice/error';
import type { FinalStatsBody, IntervalStatsBody, StatsNetwork } from '../../../src/voice/network/requests';

/** Records every stats post, failed ones included, and fails them on demand. */
export class FakeStatsNetwork implements StatsNetwork {
  readonly intervals: Array<{ callID: string; body: IntervalStatsBody; bearer: string }> = [];
  readonly finals: Array<{ callID: string; body: FinalStatsBody; bearer: string }> = [];
  /** Thrown by every `postInterval` while set. */
  intervalError: VoiceError | undefined;
  /** Consumed in order by `postFinal`; `undefined` is a success, and so is every post once the list is empty. */
  finalErrors: Array<VoiceError | undefined> = [];

  async postInterval(callID: string, body: IntervalStatsBody, bearer: string): Promise<void> {
    this.intervals.push({ callID, body, bearer });
    if (this.intervalError) throw this.intervalError;
  }

  async postFinal(callID: string, body: FinalStatsBody, bearer: string): Promise<void> {
    this.finals.push({ callID, body, bearer });
    const error = this.finalErrors.shift();
    if (error) throw error;
  }

  /** Rejects if fewer than `count` interval posts arrived within `timeoutMs` (real time). */
  waitForIntervals(count: number, timeoutMs = 3000): Promise<void> {
    return poll(timeoutMs, `${this.intervals.length} of ${count} interval posts`, () => this.intervals.length >= count);
  }

  waitForFinals(count: number, timeoutMs = 3000): Promise<void> {
    return poll(timeoutMs, `${this.finals.length} of ${count} final posts`, () => this.finals.length >= count);
  }
}

export async function poll(timeoutMs: number, message: string, condition: () => boolean): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`test_timeout: ${message}`);
}

export interface LoggedLine {
  level: LogLevel;
  message: string;
  source: LogSource;
}

/** A logger that keeps every line it is given. */
export class RecordingStatsLogger implements Logger {
  readonly lines: LoggedLine[] = [];
  log(level: LogLevel, message: () => string, source: LogSource): void {
    this.lines.push({ level, message: message(), source });
  }
}
