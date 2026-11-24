import { describe, expect, it } from 'vitest';
import { emptyMediaStats, type MediaStats } from '../../src/media/types';
import { QualityMonitor } from '../../src/media/quality-monitor';

const stats = (o: Partial<MediaStats>): MediaStats => ({ ...emptyMediaStats(), ...o });

describe('QualityMonitor', () => {
  it('mediaStatsCarriesBytesReceived', () => {
    expect(emptyMediaStats().bytesReceived).toBe(0);
    expect(stats({ packetsReceived: 10, bytesReceived: 1600 }).bytesReceived).toBe(1600);
  });

  it('mosFollowsEModel', () => {
    expect(QualityMonitor.mos(40, 5, 0)).toBeGreaterThan(4.3);
    expect(QualityMonitor.mos(400, 40, 5)).toBeLessThan(3.5);
    expect(QualityMonitor.mos(0, 0, 100)).toBeGreaterThanOrEqual(1.0);
  });

  it('computesLossFromDeltasAndRaisesWarnings', () => {
    const m = new QualityMonitor();
    const s0 = m.ingest(stats({ rttMs: 50, jitterMs: 5, packetsReceived: 100, packetsLost: 0 }));
    expect(s0.lossPercent === undefined && m.warnings.size === 0).toBe(true); // first sample: no interval yet
    const s1 = m.ingest(stats({ rttMs: 50, jitterMs: 5, packetsReceived: 190, packetsLost: 10 }));
    expect(s1.lossPercent === 10.0 && m.warnings.has('high_packet_loss') && !m.warnings.has('high_rtt')).toBe(true);
    m.ingest(stats({ rttMs: 450, jitterMs: 35, packetsReceived: 290, packetsLost: 10 }));
    expect(m.warnings.has('high_rtt') && m.warnings.has('high_jitter') && m.warnings.has('low_mos')).toBe(true);
  });

  it('warningClearsAfterTwoGoodIntervals', () => {
    const m = new QualityMonitor();
    m.ingest(stats({ rttMs: 500, jitterMs: 5, packetsReceived: 100, packetsLost: 0 }));
    m.ingest(stats({ rttMs: 500, jitterMs: 5, packetsReceived: 200, packetsLost: 0 }));
    expect(m.warnings.has('high_rtt')).toBe(true);
    m.ingest(stats({ rttMs: 50, jitterMs: 5, packetsReceived: 300, packetsLost: 0 }));
    expect(m.warnings.has('high_rtt')).toBe(true); // one good interval: still warned
    m.ingest(stats({ rttMs: 50, jitterMs: 5, packetsReceived: 400, packetsLost: 0 }));
    expect(m.warnings.has('high_rtt')).toBe(false);
  });

  it('skips the loss figure when the counters went backwards (new SSRC)', () => {
    const m = new QualityMonitor();
    m.ingest(stats({ rttMs: 50, packetsReceived: 1000, packetsLost: 50 }));
    const reset = m.ingest(stats({ rttMs: 50, packetsReceived: 20, packetsLost: 0 }));
    expect(reset.lossPercent).toBeUndefined();
    expect(m.warnings.has('high_packet_loss')).toBe(false);
    const lostReset = m.ingest(stats({ rttMs: 50, packetsReceived: 120, packetsLost: 0 }));
    expect(lostReset.lossPercent).toBe(0);
    const lostBack = m.ingest(stats({ rttMs: 50, packetsReceived: 220, packetsLost: -5 }));
    expect(lostBack.lossPercent).toBeUndefined();
  });

  it('clamps loss to 0..100', () => {
    const m = new QualityMonitor();
    m.ingest(stats({ packetsReceived: 0, packetsLost: 0 }));
    expect(m.ingest(stats({ packetsReceived: 0, packetsLost: 10 })).lossPercent).toBe(100);
    expect(m.ingest(stats({ packetsReceived: 50, packetsLost: 10 })).lossPercent).toBe(0);
  });

  it('exposes warnings read-only', () => {
    const m = new QualityMonitor();
    const view: ReadonlySet<string> = m.warnings;
    // @ts-expect-error a ReadonlySet has no add
    expect(typeof view.add).toBe('function'); // runtime object is a Set; the type is what protects callers
    expect(Object.getOwnPropertyDescriptor(QualityMonitor.prototype, 'warnings')?.set).toBeUndefined();
  });
});
