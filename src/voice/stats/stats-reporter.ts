//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

import { type Clock, Timer } from '../../common/clock';
import type { MediaStats } from '../../media/types';
import type { QualitySample, QualityWarning } from '../../media/quality-monitor';
import { ComponentLogger, type Logger } from '../../sip/logger';
import { VoiceError } from '../error';
import type { StatsNetwork } from '../network/requests';
import type { CallEndReason } from '../types';
import { CallStatsAggregator } from './stats-aggregator';
import type { CallStatsEvent, CallStatsSink } from './stats-sink';
import * as Errors from '../error-mapping';

const RETRYABLE_CODES = new Set(['service_unavailable', 'http_503', 'network_error']);

export interface CallStatsReporterOptions {
  callID: string;
  bearer: string;
  deviceId: string;
  network: StatsNetwork;
  clock: Clock;
  /** Wall-clock time in ms since the epoch; the aggregator's `startedAt` is its value at construction. */
  now: () => number;
  logger: Logger;
  /** Interval window in ms. Default 30 000. */
  window?: number;
  /** Delays of the final report's retries in ms. Default 5 s, 15 s, 45 s. */
  finalRetryDelays?: number[];
}

/**
 * Reports a call's quality to the platform: an interval every 30 s of connected time and one final report. Reporting
 * never delays or breaks the call: every failure is logged and swallowed.
 */
export class CallStatsReporter implements CallStatsSink {
  readonly #callID: string;
  readonly #bearer: string;
  readonly #network: StatsNetwork;
  readonly #clock: Clock;
  readonly #now: () => number;
  readonly #log: ComponentLogger;
  readonly #window: number;
  readonly #finalRetryDelays: number[];
  readonly #aggregator: CallStatsAggregator;
  #sipCallID: string | undefined;
  /** Consumed only when a window produced a body. */
  #nextSeq = 1;
  intervalsSent = 0;
  #intervalsStopped = false;
  #finished = false;
  #intervalTimer: Timer | undefined;
  #finalPromise: Promise<void> | undefined;

  constructor(options: CallStatsReporterOptions) {
    this.#callID = options.callID;
    this.#bearer = options.bearer;
    this.#network = options.network;
    this.#clock = options.clock;
    this.#now = options.now;
    this.#log = new ComponentLogger(options.logger, 'CallStatsReporter', 'YollaVoiceSDK');
    this.#window = options.window ?? 30_000;
    this.#finalRetryDelays = options.finalRetryDelays ?? [5000, 15_000, 45_000];
    this.#aggregator = new CallStatsAggregator(options.deviceId, this.#now());
  }

  setSIPCallID(id: string): void {
    this.#sipCallID = id;
  }

  record(event: CallStatsEvent): void {
    if (this.#finished) return;
    const wasAnswered = this.#aggregator.hasAnswered;
    this.#aggregator.recordEvent(event, this.#now());
    if (event.type === 'answered' && !wasAnswered) this.scheduleFlush();
  }

  recordMedia(media: MediaStats, sample: QualitySample, warnings: ReadonlySet<QualityWarning>): void {
    if (this.#finished) return;
    this.#aggregator.recordMedia(media, sample, warnings, this.#now());
  }

  /**
   * Stops the intervals and posts the final report in the background, so the report and its retries outlive the owner.
   * An interval post already in flight is left to complete. Only the first call counts.
   */
  finish(endReason: CallEndReason, sipStatus: number | undefined): void {
    if (this.#finished) return;
    this.#finished = true;
    this.#intervalTimer?.cancel();
    this.#intervalTimer = undefined;
    const body = this.#aggregator.finalReport({
      sipCallId: this.#sipCallID ?? '',
      endReason,
      sipStatus,
      intervalsSent: this.intervalsSent,
      endedAt: this.#now(),
    });
    this.#finalPromise = this.postFinal(body);
  }

  /** Test hook: resolves when the final report (retries included) is done, or at once if there is none. */
  waitForFinal(): Promise<void> {
    return this.#finalPromise ?? Promise.resolve();
  }

  // MARK: Intervals

  private scheduleFlush(): void {
    this.#intervalTimer = new Timer(this.#clock, this.#window, () => this.flush());
  }

  private flush(): void {
    if (this.#finished || this.#intervalsStopped) return;
    const body = this.#aggregator.flushWindow(this.#now(), this.#nextSeq);
    if (body) {
      this.#nextSeq += 1;
      void this.postInterval(body);
    }
    this.scheduleFlush();
  }

  private async postInterval(body: Parameters<StatsNetwork['postInterval']>[1]): Promise<void> {
    try {
      await this.#network.postInterval(this.#callID, body, this.#bearer);
      this.intervalsSent += 1;
    } catch (error) {
      const code = errorCode(error);
      // 409: the platform says the call is over.
      if (code === 'invalid_call_state' || code === 'http_409') {
        this.#intervalsStopped = true;
        this.#intervalTimer?.cancel();
        this.#intervalTimer = undefined;
      }
    }
  }

  // MARK: Final report

  private async postFinal(body: Parameters<StatsNetwork['postFinal']>[1]): Promise<void> {
    let attempts = 0;
    const delays = [...this.#finalRetryDelays];
    for (;;) {
      attempts += 1;
      try {
        await this.#network.postFinal(this.#callID, body, this.#bearer);
        return;
      } catch (error) {
        const code = errorCode(error);
        const delay = RETRYABLE_CODES.has(code) ? delays.shift() : undefined;
        if (delay === undefined) {
          this.#log.warning(() => `final stats for ${this.#callID} failed after ${attempts} attempts: ${code}`);
          return;
        }
        try {
          await this.#clock.sleep(delay);
        } catch {
          return;
        }
      }
    }
  }
}

function errorCode(error: unknown): string {
  return error instanceof VoiceError ? error.code : Errors.networkError().code;
}
