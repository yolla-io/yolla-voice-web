//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

import type { MediaStats } from './types';

export type QualityWarning = 'high_rtt' | 'high_jitter' | 'high_packet_loss' | 'low_mos';
export const ALL_QUALITY_WARNINGS: readonly QualityWarning[] = ['high_rtt', 'high_jitter', 'high_packet_loss', 'low_mos'];

export interface QualitySample {
  rttMs?: number | undefined;
  jitterMs?: number | undefined;
  lossPercent?: number | undefined;
  mos?: number | undefined;
}

export interface QualityThresholds {
  rttMs: number;
  jitterMs: number;
  lossPercent: number;
  mos: number;
  clearIntervals: number;
}

export const defaultThresholds: QualityThresholds = { rttMs: 400, jitterMs: 30, lossPercent: 3, mos: 3.5, clearIntervals: 2 };

/** Turns one `MediaStats` snapshot per second into a quality sample and hysteretic warnings (same thresholds as iOS). */
export class QualityMonitor {
  private readonly current = new Set<QualityWarning>();
  private previous: MediaStats | undefined;
  private goodStreak = new Map<QualityWarning, number>();

  constructor(readonly thresholds: QualityThresholds = defaultThresholds) {}

  /** Currently raised warnings (hysteretic); read-only for callers. */
  get warnings(): ReadonlySet<QualityWarning> {
    return this.current;
  }

  ingest(stats: MediaStats): QualitySample {
    const sample: QualitySample = { rttMs: stats.rttMs, jitterMs: stats.jitterMs };
    if (this.previous) {
      const received = stats.packetsReceived - this.previous.packetsReceived;
      const lost = stats.packetsLost - this.previous.packetsLost;
      // A negative delta means the counters restarted (new SSRC after a renegotiation): no loss figure this interval.
      if (received >= 0 && lost >= 0 && received + lost > 0) {
        sample.lossPercent = Math.min(100, Math.max(0, (lost / (received + lost)) * 100));
      }
    }
    if (stats.rttMs !== undefined) {
      sample.mos = QualityMonitor.mos(stats.rttMs, stats.jitterMs ?? 0, sample.lossPercent ?? 0);
    }
    this.previous = stats;

    const t = this.thresholds;
    const raised = new Set<QualityWarning>();
    if (sample.rttMs !== undefined && sample.rttMs >= t.rttMs) raised.add('high_rtt');
    if (sample.jitterMs !== undefined && sample.jitterMs >= t.jitterMs) raised.add('high_jitter');
    if (sample.lossPercent !== undefined && sample.lossPercent >= t.lossPercent) raised.add('high_packet_loss');
    if (sample.mos !== undefined && sample.mos < t.mos) raised.add('low_mos');

    for (const w of ALL_QUALITY_WARNINGS) {
      if (raised.has(w)) {
        this.current.add(w);
        this.goodStreak.set(w, 0);
      } else if (this.current.has(w)) {
        const streak = (this.goodStreak.get(w) ?? 0) + 1;
        this.goodStreak.set(w, streak);
        if (streak >= t.clearIntervals) {
          this.current.delete(w);
          this.goodStreak.set(w, 0);
        }
      }
    }
    return sample;
  }

  /** Simplified ITU-T G.107 E-model as commonly used for WebRTC MOS estimates. */
  static mos(rttMs: number, jitterMs: number, lossPercent: number): number {
    const latency = rttMs / 2 + jitterMs * 2 + 10;
    let r = latency < 160 ? 93.2 - latency / 40 : 93.2 - (latency - 120) / 10;
    r -= lossPercent * 2.5;
    r = Math.max(0, Math.min(100, r));
    const mos = 1 + 0.035 * r + 0.000007 * r * (r - 60) * (100 - r);
    return Math.max(1.0, Math.min(4.5, mos));
  }
}
