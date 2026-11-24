import { describe, expect, it } from 'vitest';
import type { MediaStats } from '../../../src/media/types';
import type { QualitySample, QualityWarning } from '../../../src/media/quality-monitor';
import { CallStatsAggregator } from '../../../src/voice/stats/stats-aggregator';
import type { CallEndReason } from '../../../src/voice/types';
import type { IntervalStatsBody } from '../../../src/voice/network/requests';

const t0 = 1_793_262_000_000;
const s = (seconds: number): number => t0 + seconds * 1000;

interface Sample {
  media: MediaStats;
  quality: QualitySample;
  warnings: Set<QualityWarning>;
}

function sample(o: {
  rtt?: number; jitter?: number; recv?: number; lost?: number; sent?: number; bytes?: number; level?: number; mos?: number;
  warnings?: QualityWarning[]; codec?: string; candidate?: string;
} = {}): Sample {
  return {
    media: {
      rttMs: o.rtt, jitterMs: o.jitter, packetsSent: o.sent ?? 0, packetsReceived: o.recv ?? 0, packetsLost: o.lost ?? 0,
      bytesReceived: o.bytes ?? 0, audioLevelIn: o.level, codec: o.codec, candidateType: o.candidate,
    },
    quality: { rttMs: o.rtt, jitterMs: o.jitter, mos: o.mos },
    warnings: new Set(o.warnings ?? []),
  };
}

const empty = (): Sample => ({
  media: { packetsSent: 0, packetsReceived: 0, packetsLost: 0, bytesReceived: 0 },
  quality: {},
  warnings: new Set(),
});

const aggregator = (): CallStatsAggregator => new CallStatsAggregator('urn:uuid:dev-1', t0);
const feed = (agg: CallStatsAggregator, x: Sample, at: number): void => agg.recordMedia(x.media, x.quality, x.warnings, s(at));

function flush(agg: CallStatsAggregator, at: number, seq: number): IntervalStatsBody {
  const body = agg.flushWindow(s(at), seq);
  expect(body).toBeDefined();
  return body as IntervalStatsBody;
}

function final(
  agg: CallStatsAggregator,
  endedAt: number,
  o: { endReason?: CallEndReason; sipStatus?: number; intervalsSent?: number } = {},
) {
  return agg.finalReport({
    sipCallId: 'sip-call-1',
    endReason: o.endReason ?? 'remoteHangup',
    sipStatus: o.sipStatus,
    intervalsSent: o.intervalsSent ?? 0,
    endedAt: s(endedAt),
  });
}

describe('CallStatsAggregator interval windows', () => {
  it('averages and deltas of a window', () => {
    const agg = aggregator();
    agg.recordEvent({ type: 'answered' }, s(0));
    feed(agg, sample({ rtt: 40, jitter: 10, recv: 100, lost: 0, sent: 100, bytes: 0, level: 0.2, mos: 4.2 }), 1);
    feed(agg, sample({ rtt: 60, jitter: 20, recv: 1600, lost: 15, sent: 1600, bytes: 96_000, level: 0.4, mos: 4.0 }), 30);

    const body = flush(agg, 30, 1);
    expect(body.deviceId).toBe('urn:uuid:dev-1');
    expect(body.seq).toBe(1);
    expect(body.windowSec).toBe(30);
    expect(body.at).toBe(new Date(s(30)).toISOString());
    const a = body.audio!;
    expect(a.rttMs).toBeCloseTo(50, 2);
    expect(a.jitterMs).toBeCloseTo(15, 2);
    expect(a.packetsSent).toBe(1600);
    expect(a.packetsReceived).toBe(1600);
    expect(a.packetsLost).toBe(15);
    expect(a.packetLossPct).toBeCloseTo(0.93, 2);
    expect(a.bitrateKbps).toBeCloseTo(25.6, 2);
    expect(a.audioLevel).toBeCloseTo(0.3, 2);
    expect(a.mosEstimate).toBeCloseTo(4.1, 2);
    expect(body.warnings).toEqual([]);
  });

  it('counts the second window from the previous flush', () => {
    const agg = aggregator();
    agg.recordEvent({ type: 'answered' }, s(0));
    feed(agg, sample({ recv: 1600, sent: 1600, bytes: 96_000 }), 30);
    flush(agg, 30, 1);
    feed(agg, sample({ recv: 2400, sent: 2400, bytes: 150_000 }), 45);
    feed(agg, sample({ recv: 3100, lost: 5, sent: 3100, bytes: 186_000 }), 60);

    const body = flush(agg, 60, 2);
    expect(body.seq).toBe(2);
    expect(body.windowSec).toBe(30);
    const a = body.audio!;
    expect(a.packetsReceived).toBe(1500);
    expect(a.packetsSent).toBe(1500);
    expect(a.packetsLost).toBe(5);
    expect(a.bitrateKbps).toBeCloseTo(24, 2);
  });

  it('returns undefined for an empty window', () => {
    const agg = aggregator();
    agg.recordEvent({ type: 'answered' }, s(0));
    expect(agg.flushWindow(s(30), 1)).toBeUndefined();

    feed(agg, sample({ rtt: 80, recv: 500 }), 50);
    const body = flush(agg, 60, 1);
    expect(body.windowSec).toBe(30);
    expect(body.audio?.packetsReceived).toBe(500);
    expect(body.audio?.rttMs).toBeCloseTo(80, 2);
    expect(agg.flushWindow(s(90), 2)).toBeUndefined();
  });

  it('windowSec is at least one and rounds half away from zero', () => {
    const agg = aggregator();
    agg.recordEvent({ type: 'answered' }, s(5));
    feed(agg, sample({ recv: 10, bytes: 1_000 }), 5);
    const body = flush(agg, 5, 1);
    expect(body.windowSec).toBe(1);
    expect(body.audio?.bitrateKbps).toBeCloseTo(8, 2);

    const agg2 = aggregator();
    agg2.recordEvent({ type: 'answered' }, s(0));
    feed(agg2, sample({ recv: 10 }), 1);
    expect(flush(agg2, 2.5, 1).windowSec).toBe(3);
    feed(agg2, sample({ recv: 20 }), 3);
    expect(flush(agg2, 3.9, 2).windowSec).toBe(1); // 1.4 rounds down
  });

  it('a restarted counter never gives negative deltas', () => {
    const agg = aggregator();
    agg.recordEvent({ type: 'answered' }, s(0));
    feed(agg, sample({ recv: 1000, lost: 10, sent: 1000, bytes: 60_000 }), 10);
    expect(flush(agg, 30, 1).audio?.packetsReceived).toBe(1000);

    agg.recordMedia(empty().media, empty().quality, new Set(), s(40));
    feed(agg, sample({ recv: 50, lost: 2, sent: 60, bytes: 3_000 }), 50);
    const a = flush(agg, 60, 2).audio!;
    expect(a.packetsReceived).toBe(50);
    expect(a.packetsLost).toBe(2);
    expect(a.packetsSent).toBe(60);
    expect(a.bitrateKbps).toBeCloseTo(0.8, 2);

    const total = final(agg, 70).audio!;
    expect(total.packetsReceived).toBe(1050);
    expect(total.packetsLost).toBe(12);
    expect(total.packetsSent).toBe(1060);
    expect(total.packetLossPct).toBeCloseTo((12 / 1062) * 100, 2);
  });

  it('a zeroed sample does not reset the counters', () => {
    const agg = aggregator();
    agg.recordEvent({ type: 'answered' }, s(0));
    feed(agg, sample({ recv: 1000, lost: 10, sent: 1000, bytes: 60_000 }), 10);
    flush(agg, 30, 1);

    agg.recordMedia(empty().media, empty().quality, new Set(), s(40));
    expect(agg.flushWindow(s(45), 2)).toBeUndefined();
    feed(agg, sample({ recv: 1010, lost: 10, sent: 1012, bytes: 60_600 }), 50);
    const a = flush(agg, 75, 2).audio!;
    expect(a.packetsReceived).toBe(10);
    expect(a.packetsLost).toBe(0);
    expect(a.packetsSent).toBe(12);
    expect(a.bitrateKbps).toBeCloseTo(0.16, 2);

    const total = final(agg, 80).audio!;
    expect(total.packetsReceived).toBe(1010);
    expect(total.packetsLost).toBe(10);
    expect(total.packetsSent).toBe(1012);
  });

  it('dips of the lost counter are not restarts', () => {
    const agg = aggregator();
    agg.recordEvent({ type: 'answered' }, s(0));
    feed(agg, sample({ recv: 100, lost: 10, sent: 100, bytes: 6_000 }), 10);
    flush(agg, 15, 1);

    feed(agg, sample({ recv: 200, lost: 9, sent: 200, bytes: 12_000 }), 20);
    feed(agg, sample({ recv: 300, lost: 11, sent: 300, bytes: 18_000 }), 30);
    const a = flush(agg, 45, 2).audio!;
    expect(a.packetsReceived).toBe(200);
    expect(a.packetsLost).toBe(1);
    expect(a.packetsSent).toBe(200);

    const total = final(agg, 50).audio!;
    expect(total.packetsReceived).toBe(300);
    expect(total.packetsLost).toBe(11);
    expect(total.packetsSent).toBe(300);
  });

  it('a lost-packet dip across a flush is no growth', () => {
    const agg = aggregator();
    agg.recordEvent({ type: 'answered' }, s(0));
    feed(agg, sample({ recv: 100, lost: 10, sent: 100 }), 10);
    flush(agg, 15, 1);
    feed(agg, sample({ recv: 200, lost: 9, sent: 200 }), 20);
    expect(flush(agg, 45, 2).audio?.packetsLost).toBe(0);
    feed(agg, sample({ recv: 300, lost: 11, sent: 300 }), 50);
    expect(flush(agg, 75, 3).audio?.packetsLost).toBe(1);
    expect(final(agg, 80).audio?.packetsLost).toBe(11);
  });

  it('the warnings of a window are those of its last sample', () => {
    const agg = aggregator();
    agg.recordEvent({ type: 'answered' }, s(0));
    feed(agg, sample({ rtt: 500, warnings: ['high_rtt', 'low_mos'] }), 10);
    feed(agg, sample({ rtt: 450, warnings: ['high_rtt'] }), 20);
    expect(flush(agg, 30, 1).warnings).toEqual(['high_rtt']);
  });

  it('omits unknown fields from a window', () => {
    const agg = aggregator();
    agg.recordEvent({ type: 'answered' }, s(0));
    feed(agg, sample({ recv: 10 }), 5);
    const body = flush(agg, 30, 1);
    expect(Object.keys(body.audio!).sort()).toEqual(['bitrateKbps', 'packetLossPct', 'packetsLost', 'packetsReceived', 'packetsSent']);
    expect('network' in body).toBe(false);
    expect('iceCandidateType' in body).toBe(false);
  });

  it('reports the network and the last candidate type', () => {
    const agg = aggregator();
    agg.recordEvent({ type: 'networkPath', kind: 'wifi', significant: false }, s(0));
    agg.recordEvent({ type: 'answered' }, s(1));
    agg.recordEvent({ type: 'networkPath', kind: 'cellular', significant: true }, s(10));
    feed(agg, sample({ recv: 400, candidate: 'srflx' }), 15);
    feed(agg, sample({ recv: 1100, candidate: 'relay' }), 25);

    const body = flush(agg, 31, 1);
    expect(body.network).toBe('cellular');
    expect(body.iceCandidateType).toBe('relay');

    const report = final(agg, 40);
    expect(report.network).toBe('cellular');
    expect(report.iceCandidateType).toBe('relay');
    expect(report.events?.['networkChanges']).toBe(1);
  });
});

describe('CallStatsAggregator final report', () => {
  it('aggregates the whole call', () => {
    const agg = aggregator();
    agg.recordEvent({ type: 'answered' }, s(2));
    feed(agg, sample({ rtt: 40, jitter: 5, recv: 500, lost: 0, sent: 510, mos: 4.3, codec: 'audio/opus' }), 10);
    agg.flushWindow(s(32), 1);
    feed(agg, sample({ rtt: 120, jitter: 25, recv: 1500, lost: 30, sent: 1520, mos: 3.7 }), 40);
    feed(agg, sample({ rtt: 80, jitter: 15, recv: 2970, lost: 30, sent: 3000, mos: 4.0 }), 60);

    const report = final(agg, 64.9, { endReason: 'remoteHangup', intervalsSent: 2 });
    expect(report.deviceId).toBe('urn:uuid:dev-1');
    expect(report.sipCallId).toBe('sip-call-1');
    expect(report.duration).toBe(62);
    expect(report.endReason).toBe('remote_hangup');
    expect('sipCode' in report).toBe(false);
    expect(report.codec).toBe('opus');
    expect(report.intervalsSent).toBe(2);
    const a = report.audio!;
    expect(a.rttMsAvg).toBeCloseTo(80, 2);
    expect(a.rttMsMax).toBeCloseTo(120, 2);
    expect(a.jitterMsAvg).toBeCloseTo(15, 2);
    expect(a.jitterMsMax).toBeCloseTo(25, 2);
    expect(a.packetLossPct).toBeCloseTo(1, 2);
    expect(a.mosEstimate).toBeCloseTo(4.0, 2);
    expect(a.mosMin).toBeCloseTo(3.7, 2);
    expect(a.packetsSent).toBe(3000);
    expect(a.packetsReceived).toBe(2970);
    expect(a.packetsLost).toBe(30);
  });

  it('timing marks are milliseconds from the INVITE; the first mark wins', () => {
    const agg = aggregator();
    agg.recordEvent({ type: 'ringing' }, s(1.5));
    agg.recordEvent({ type: 'iceConnected' }, s(2));
    agg.recordEvent({ type: 'answered' }, s(4));
    agg.recordEvent({ type: 'iceConnected' }, s(30));
    const report = final(agg, 64);
    expect(report.timing).toEqual({ ringingMs: 1500, answeredMs: 4000, iceConnectedMs: 2000, endedMs: 64000 });
    expect(agg.hasAnswered).toBe(true);
  });

  it('counts events and holds', () => {
    const agg = aggregator();
    agg.recordEvent({ type: 'answered' }, s(0));
    agg.recordEvent({ type: 'reconnectStarted' }, s(10));
    agg.recordEvent({ type: 'reconnectSucceeded' }, s(12));
    agg.recordEvent({ type: 'holdChanged', held: true }, s(20));
    agg.recordEvent({ type: 'holdChanged', held: false }, s(25));
    agg.recordEvent({ type: 'holdChanged', held: true }, s(26));
    agg.recordEvent({ type: 'holdChanged', held: false }, s(28));
    agg.recordEvent({ type: 'reconnectStarted' }, s(30));
    agg.recordEvent({ type: 'reconnectFailed' }, s(40));
    expect(final(agg, 41, { endReason: 'failed' }).events).toEqual({ reconnects: 2, reconnectsFailed: 1, networkChanges: 0, holds: 2 });
  });

  it('records the warnings timeline with atSec from the answer', () => {
    const agg = aggregator();
    agg.recordEvent({ type: 'answered' }, s(0));
    feed(agg, sample({ rtt: 100 }), 5);
    feed(agg, sample({ rtt: 500, warnings: ['high_rtt'] }), 10);
    feed(agg, sample({ rtt: 500, warnings: ['high_rtt'] }), 15);
    feed(agg, sample({ rtt: 500, warnings: ['low_mos', 'high_rtt'] }), 20);
    feed(agg, sample({ rtt: 100 }), 40);

    const report = final(agg, 50);
    expect(report.warningsTimeline).toEqual([
      { atSec: 10, raised: ['high_rtt'] },
      { atSec: 20, raised: ['low_mos'] },
      { atSec: 40, cleared: ['high_rtt', 'low_mos'] },
    ]);
    expect(report.warnings).toEqual(['high_rtt', 'low_mos']);
  });

  it('timeline atSec counts from the INVITE before an answer, and floors', () => {
    const agg = aggregator();
    feed(agg, sample({ rtt: 500, warnings: ['high_rtt'] }), 3.9);
    expect(final(agg, 10).warningsTimeline).toEqual([{ atSec: 3, raised: ['high_rtt'] }]);
  });

  it('a sample that does not count leaves the timeline alone', () => {
    const agg = aggregator();
    agg.recordEvent({ type: 'answered' }, s(0));
    feed(agg, sample({ rtt: 500, warnings: ['high_rtt'] }), 10);
    feed(agg, sample(), 20);
    expect(final(agg, 30).warningsTimeline).toEqual([{ atSec: 10, raised: ['high_rtt'] }]);
  });

  it('a never-connected call has no audio, duration 0 and no optionals', () => {
    const agg = aggregator();
    agg.recordEvent({ type: 'ringing' }, s(2));
    const report = final(agg, 3, { endReason: 'rejected', sipStatus: 403 });
    expect(agg.hasAnswered).toBe(false);
    expect(report.duration).toBe(0);
    expect(report.audio).toBeUndefined();
    expect(report.timing).toEqual({ ringingMs: 2000, endedMs: 3000 });
    expect(report.events).toEqual({ reconnects: 0, reconnectsFailed: 0, networkChanges: 0, holds: 0 });
    expect(report.endReason).toBe('rejected');
    expect(report.sipCode).toBe(403);
    expect(report.intervalsSent).toBe(0);
    expect(report.warnings).toEqual([]);
    expect(report.warningsTimeline).toBeUndefined();
    expect(report.codec).toBeUndefined();
    expect(report.network).toBeUndefined();
    expect(report.iceCandidateType).toBeUndefined();
  });

  it('optionals are absent in the JSON', () => {
    const report = aggregator().finalReport({ sipCallId: 'sip-call-1', endReason: 'cancelled', sipStatus: undefined, intervalsSent: 0, endedAt: s(1) });
    const json = JSON.parse(JSON.stringify(report)) as Record<string, unknown>;
    for (const key of ['network', 'audio', 'sipCode', 'codec', 'iceCandidateType', 'warningsTimeline']) expect(key in json).toBe(false);
    expect(json['warnings']).toEqual([]);
    expect(json['endReason']).toBe('cancelled');
  });
});
