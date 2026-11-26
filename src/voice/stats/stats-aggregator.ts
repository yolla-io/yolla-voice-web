//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

import type { MediaStats } from '../../media';
import type { QualitySample, QualityWarning } from '../../media';
import { type NetworkInterfaceKind } from '../network-monitor';
import { networkName } from '../network/device-info';
import type { FinalStatsBody, IntervalStatsBody } from '../network/requests';
import { type CallEndReason, endReasonWireName } from '../types';
import type { CallStatsEvent } from './stats-sink';

/** Mean of the values that were present. */
class Mean {
  private sum = 0;
  private count = 0;
  add(value: number | undefined): void {
    if (value === undefined) return;
    this.sum += value;
    this.count += 1;
  }
  get value(): number | undefined {
    return this.count > 0 ? this.sum / this.count : undefined;
  }
}

/**
 * Growth of one cumulative RTP counter: over the current window (since `windowBase`) and over the whole call (`total`,
 * the sum of every segment). Only growth above the segment's high-water mark counts, so a value below it adds nothing and
 * deltas and totals are never negative. Whether a lower value is a restart (a new RTP stream counting from 0) is decided
 * by `Counters` from the monotonic counters only, which then calls `restart()`.
 */
class Cumulative {
  total = 0;
  private high = 0;
  private windowBase = 0;
  /** A non-zero value below the high-water mark: for a monotonic counter, the stream restarted from 0. */
  fellBelowHigh(value: number): boolean {
    return value !== 0 && value < this.high;
  }
  add(value: number): void {
    if (value <= this.high) return;
    this.total += value - this.high;
    this.high = value;
  }
  /** The counter began a new segment from 0: the window counts it from 0 as well, the old segments stay in `total`. */
  restart(): void {
    this.high = 0;
    this.windowBase = 0;
  }
  get windowDelta(): number {
    return this.high - this.windowBase;
  }
  rebase(): void {
    this.windowBase = this.high;
  }
}

/**
 * The RTP counters of a call. Restarts are detected on the monotonic counters only: a non-zero `packetsReceived` below
 * its high-water mark restarts the inbound counters (received, lost, bytes) together; a non-zero `packetsSent` below its
 * own restarts the outbound one. `packetsLost` is not monotonic (RFC 3550 cumulative loss drops when a late packet
 * arrives), so a decrease in it is no growth and never a restart. Fed samples with RTP data only.
 */
class Counters {
  sent = new Cumulative();
  received = new Cumulative();
  lost = new Cumulative();
  bytes = new Cumulative();
  add(media: MediaStats): void {
    if (this.received.fellBelowHigh(media.packetsReceived)) {
      this.received.restart();
      this.lost.restart();
      this.bytes.restart();
    }
    if (this.sent.fellBelowHigh(media.packetsSent)) this.sent.restart();
    this.sent.add(media.packetsSent);
    this.received.add(media.packetsReceived);
    this.lost.add(media.packetsLost);
    this.bytes.add(media.bytesReceived);
  }
  rebase(): void {
    this.sent.rebase();
    this.received.rebase();
    this.lost.rebase();
    this.bytes.rebase();
  }
}

/** The samples since the last flush. */
class Window {
  rtt = new Mean();
  jitter = new Mean();
  level = new Mean();
  mos = new Mean();
  samples = 0;
  lastWarnings: ReadonlySet<QualityWarning> = new Set();
  lastCandidateType: string | undefined;
}

/** Every sample of the call. */
class Total {
  rtt = new Mean();
  jitter = new Mean();
  mos = new Mean();
  rttMax: number | undefined;
  jitterMax: number | undefined;
  mosMin: number | undefined;
  samples = 0;
}

const names = (warnings: ReadonlySet<QualityWarning>): string[] | undefined =>
  warnings.size === 0 ? undefined : [...warnings].sort();

const lossPercent = (lost: number, received: number): number | undefined =>
  received + lost > 0 ? (lost / (received + lost)) * 100 : undefined;

/** Roundings like Swift's `.rounded()` (half away from zero) for the non-negative values used here. */
const roundHalfUp = (x: number): number => Math.floor(x + 0.5);

/** Warning changes kept for the final report: it is sent with `keepalive`, whose body the browser limits to 64 KB. */
const MAX_TIMELINE = 200;

export class CallStatsAggregator {
  private ringingAt: number | undefined;
  private answeredAt: number | undefined;
  private iceConnectedAt: number | undefined;
  private lastFlushAt: number | undefined;
  private window = new Window();
  private total = new Total();
  private counters = new Counters();
  private reconnects = 0;
  private reconnectsFailed = 0;
  private networkChanges = 0;
  private holds = 0;
  private warnings: ReadonlySet<QualityWarning> = new Set();
  private warningsEver = new Set<QualityWarning>();
  private timeline: NonNullable<FinalStatsBody['warningsTimeline']> = [];
  private lastNetwork: NetworkInterfaceKind | undefined;
  private lastCandidateType: string | undefined;
  private lastCodec: string | undefined;

  /** `startedAt` (ms since the epoch) is the INVITE mark, the origin of `timing`. */
  constructor(
    private readonly deviceId: string,
    private readonly startedAt: number,
  ) {}

  get hasAnswered(): boolean {
    return this.answeredAt !== undefined;
  }

  recordEvent(event: CallStatsEvent, at: number): void {
    switch (event.type) {
      case 'ringing': this.ringingAt ??= at; break;
      case 'answered': this.answeredAt ??= at; break;
      case 'iceConnected': this.iceConnectedAt ??= at; break;
      case 'reconnectStarted': this.reconnects += 1; break;
      case 'reconnectSucceeded': break;
      case 'reconnectFailed': this.reconnectsFailed += 1; break;
      case 'holdChanged': if (event.held) this.holds += 1; break;
      case 'networkPath':
        this.lastNetwork = event.kind;
        if (event.significant) this.networkChanges += 1;
        break;
    }
  }

  /**
   * A sample whose packet and byte counters are all 0 carries no RTP data (a missing RTP report, or the empty stats of
   * a closed session): it leaves the counters alone, and counts as a sample only if it has a quality value. A sample
   * that does not count leaves the warnings timeline alone too.
   */
  recordMedia(media: MediaStats, sample: QualitySample, sampleWarnings: ReadonlySet<QualityWarning>, at: number): void {
    const hasRTP = media.packetsSent !== 0 || media.packetsReceived !== 0 || media.packetsLost !== 0 || media.bytesReceived !== 0;
    const hasQuality = sample.rttMs !== undefined || sample.jitterMs !== undefined || sample.mos !== undefined || media.audioLevelIn !== undefined;
    const counts = hasRTP || hasQuality;
    if (counts) {
      this.window.samples += 1;
      this.window.lastWarnings = sampleWarnings;
      this.window.lastCandidateType = media.candidateType;
      this.total.samples += 1;
    }
    if (hasRTP) this.counters.add(media);

    this.window.rtt.add(sample.rttMs);
    this.window.jitter.add(sample.jitterMs);
    this.window.level.add(media.audioLevelIn);
    this.window.mos.add(sample.mos);

    const t = this.total;
    t.rtt.add(sample.rttMs);
    t.jitter.add(sample.jitterMs);
    t.mos.add(sample.mos);
    if (sample.rttMs !== undefined) t.rttMax = Math.max(t.rttMax ?? sample.rttMs, sample.rttMs);
    if (sample.jitterMs !== undefined) t.jitterMax = Math.max(t.jitterMax ?? sample.jitterMs, sample.jitterMs);
    if (sample.mos !== undefined) t.mosMin = Math.min(t.mosMin ?? sample.mos, sample.mos);
    if (media.candidateType !== undefined) this.lastCandidateType = media.candidateType;
    if (media.codec !== undefined) this.lastCodec = media.codec;

    if (counts && !sameSet(sampleWarnings, this.warnings)) {
      const since = this.answeredAt ?? this.startedAt;
      const raised = names(difference(sampleWarnings, this.warnings));
      const cleared = names(difference(this.warnings, sampleWarnings));
      if (this.timeline.length < MAX_TIMELINE) this.timeline.push({
        atSec: Math.floor((at - since) / 1000),
        ...(raised ? { raised } : {}),
        ...(cleared ? { cleared } : {}),
      });
      this.warnings = sampleWarnings;
      for (const w of sampleWarnings) this.warningsEver.add(w);
    }
  }

  /** The interval body of the window ending at `at`, or `undefined` when no sample landed since the last flush. Either way the next window starts at `at`. */
  flushWindow(at: number, seq: number): IntervalStatsBody | undefined {
    const windowStart = this.lastFlushAt ?? this.answeredAt ?? this.startedAt;
    this.lastFlushAt = at;
    const window = this.window;
    const c = this.counters;
    try {
      if (window.samples === 0) return undefined;
      const windowSec = Math.max(1, roundHalfUp((at - windowStart) / 1000));
      const received = c.received.windowDelta;
      const lost = c.lost.windowDelta;
      const audio: NonNullable<IntervalStatsBody['audio']> = {
        packetsSent: c.sent.windowDelta,
        packetsReceived: received,
        packetsLost: lost,
        bitrateKbps: (c.bytes.windowDelta * 8) / 1000 / windowSec,
      };
      assign(audio, 'rttMs', window.rtt.value);
      assign(audio, 'jitterMs', window.jitter.value);
      assign(audio, 'packetLossPct', lossPercent(lost, received));
      assign(audio, 'audioLevel', window.level.value);
      assign(audio, 'mosEstimate', window.mos.value);
      return {
        deviceId: this.deviceId,
        seq,
        at: new Date(at).toISOString(),
        windowSec,
        ...(this.lastNetwork ? { network: networkName(this.lastNetwork) } : {}),
        ...(window.lastCandidateType ? { iceCandidateType: window.lastCandidateType } : {}),
        audio,
        warnings: names(window.lastWarnings) ?? [],
      };
    } finally {
      this.window = new Window();
      this.counters.rebase();
    }
  }

  finalReport(args: { sipCallId: string; endReason: CallEndReason; sipStatus: number | undefined; intervalsSent: number; endedAt: number }): FinalStatsBody {
    const ms = (at: number): number => roundHalfUp(at - this.startedAt);
    const timing: Record<string, number> = { endedMs: ms(args.endedAt) };
    if (this.ringingAt !== undefined) timing['ringingMs'] = ms(this.ringingAt);
    if (this.answeredAt !== undefined) timing['answeredMs'] = ms(this.answeredAt);
    if (this.iceConnectedAt !== undefined) timing['iceConnectedMs'] = ms(this.iceConnectedAt);

    let audio: FinalStatsBody['audio'];
    if (this.total.samples > 0) {
      const received = this.counters.received.total;
      const lost = this.counters.lost.total;
      const t = this.total;
      audio = { packetsSent: this.counters.sent.total, packetsReceived: received, packetsLost: lost };
      assign(audio, 'rttMsAvg', t.rtt.value);
      assign(audio, 'rttMsMax', t.rttMax);
      assign(audio, 'jitterMsAvg', t.jitter.value);
      assign(audio, 'jitterMsMax', t.jitterMax);
      assign(audio, 'packetLossPct', lossPercent(lost, received));
      assign(audio, 'mosEstimate', t.mos.value);
      assign(audio, 'mosMin', t.mosMin);
    }

    return {
      deviceId: this.deviceId,
      sipCallId: args.sipCallId,
      duration: this.answeredAt !== undefined ? Math.max(0, Math.floor((args.endedAt - this.answeredAt) / 1000)) : 0,
      endReason: endReasonWireName(args.endReason),
      ...(args.sipStatus !== undefined ? { sipCode: args.sipStatus } : {}),
      ...(this.lastCodec ? { codec: this.lastCodec.split('/').pop() ?? this.lastCodec } : {}),
      ...(this.lastNetwork ? { network: networkName(this.lastNetwork) } : {}),
      ...(this.lastCandidateType ? { iceCandidateType: this.lastCandidateType } : {}),
      timing,
      events: { reconnects: this.reconnects, reconnectsFailed: this.reconnectsFailed, networkChanges: this.networkChanges, holds: this.holds },
      ...(audio ? { audio } : {}),
      intervalsSent: args.intervalsSent,
      warnings: names(this.warningsEver) ?? [],
      ...(this.timeline.length > 0 ? { warningsTimeline: this.timeline } : {}),
    };
  }
}

/** Sets an optional field only when the value is present (never sends `null` or `undefined`). */
function assign<T extends object, K extends keyof T>(target: T, key: K, value: number | undefined): void {
  if (value !== undefined) (target as Record<K, number>)[key] = value;
}

function sameSet<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

function difference<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): Set<T> {
  return new Set([...a].filter((x) => !b.has(x)));
}
