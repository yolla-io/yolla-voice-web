import { describe, expect, it } from 'vitest';
import { VoiceError } from '../../../src/voice/error';
import { CallStatsReporter } from '../../../src/voice/stats/stats-reporter';
import { TestClock } from '../../sip/support/test-clock';
import { FakeStatsNetwork, RecordingStatsLogger, poll } from '../support/fake-stats-network';
import * as Errors from '../../../src/voice/error-mapping';

const t0 = 1_793_262_000_000;

class Env {
  readonly clock = new TestClock();
  readonly network = new FakeStatsNetwork();
  readonly logger = new RecordingStatsLogger();
  private packets = 0;

  reporter(): CallStatsReporter {
    return new CallStatsReporter({
      callID: 'call_1',
      bearer: 'tok-1',
      deviceId: 'urn:uuid:dev-1',
      network: this.network,
      clock: this.clock,
      now: () => t0 + this.clock.now(),
      logger: this.logger,
    });
  }

  /** Records one media sample every `step` seconds for `seconds`, advancing the clock after each. */
  async samples(reporter: CallStatsReporter, seconds: number, step = 1): Promise<void> {
    for (let i = 0; i < seconds; i += step) {
      this.packets += 50;
      reporter.recordMedia(
        { rttMs: 40, jitterMs: 5, packetsSent: this.packets, packetsReceived: this.packets, packetsLost: 0, bytesReceived: this.packets * 160 },
        { rttMs: 40, jitterMs: 5, mos: 4.2 },
        new Set(),
      );
      await this.clock.advance(step * 1000);
    }
  }

  waitForSleeper(): Promise<void> {
    return poll(3000, 'no sleeper on the clock', () => this.clock.pendingSleepers > 0);
  }
}

const err = (code: string): VoiceError => new VoiceError(code, code);

describe('CallStatsReporter intervals', () => {
  it('posts nothing before the answer', async () => {
    const env = new Env();
    const reporter = env.reporter();
    reporter.record({ type: 'ringing' });
    await env.samples(reporter, 90, 5);
    expect(env.network.intervals).toEqual([]);
    expect(reporter.intervalsSent).toBe(0);
  });

  it('posts an interval every 30 s with an increasing seq', async () => {
    const env = new Env();
    const reporter = env.reporter();
    reporter.record({ type: 'answered' });
    await env.samples(reporter, 60);
    await env.network.waitForIntervals(2);
    const intervals = env.network.intervals;
    expect(intervals).toHaveLength(2);
    expect(intervals[0]!.body.seq).toBe(1);
    expect(intervals[0]!.body.windowSec).toBe(30);
    expect(intervals[0]!.body.at).toBe(new Date(t0 + 30_000).toISOString());
    expect(intervals[0]!.body.deviceId).toBe('urn:uuid:dev-1');
    expect(intervals[1]!.body.seq).toBe(2);
    expect(intervals[1]!.body.windowSec).toBe(30);
    expect(intervals.every((i) => i.callID === 'call_1' && i.bearer === 'tok-1')).toBe(true);
    await poll(3000, 'intervalsSent', () => reporter.intervalsSent === 2);
    reporter.finish('localHangup', undefined);
  });

  it('an empty window does not consume a seq', async () => {
    const env = new Env();
    const reporter = env.reporter();
    reporter.record({ type: 'answered' });
    await env.clock.advance(30_000);
    await env.samples(reporter, 30);
    await env.network.waitForIntervals(1);
    expect(env.network.intervals).toHaveLength(1);
    const body = env.network.intervals[0]!.body;
    expect(body.seq).toBe(1);
    expect(body.windowSec).toBe(30);
    expect(body.at).toBe(new Date(t0 + 60_000).toISOString());
    reporter.finish('localHangup', undefined);
  });

  it('a 409 stops the intervals', async () => {
    for (const code of ['invalid_call_state', 'http_409']) {
      const env = new Env();
      const reporter = env.reporter();
      env.network.intervalError = err(code);
      reporter.record({ type: 'answered' });
      await env.samples(reporter, 30);
      await env.network.waitForIntervals(1);
      await env.samples(reporter, 60);
      expect(env.network.intervals).toHaveLength(1);
      expect(reporter.intervalsSent).toBe(0);
      expect(env.clock.pendingSleepers).toBe(0);
    }
  });

  it('other interval errors are dropped and the loop goes on', async () => {
    const env = new Env();
    const reporter = env.reporter();
    env.network.intervalError = Errors.networkError();
    reporter.record({ type: 'answered' });
    await env.samples(reporter, 90);
    await env.network.waitForIntervals(3);
    expect(env.network.intervals.map((i) => i.body.seq)).toEqual([1, 2, 3]);
    expect(reporter.intervalsSent).toBe(0);
    reporter.finish('localHangup', undefined);
  });
});

describe('CallStatsReporter final report', () => {
  it('is posted on finish with intervalsSent', async () => {
    const env = new Env();
    const reporter = env.reporter();
    reporter.setSIPCallID('sip-1');
    reporter.record({ type: 'answered' });
    await env.samples(reporter, 60);
    await poll(3000, 'intervalsSent', () => reporter.intervalsSent === 2);
    reporter.finish('remoteHangup', undefined);
    await reporter.waitForFinal();
    const finals = env.network.finals;
    expect(finals).toHaveLength(1);
    expect(finals[0]!.callID).toBe('call_1');
    expect(finals[0]!.bearer).toBe('tok-1');
    expect(finals[0]!.body.intervalsSent).toBe(2);
    expect(finals[0]!.body.endReason).toBe('remote_hangup');
    expect(finals[0]!.body.sipCallId).toBe('sip-1');
    expect(finals[0]!.body.duration).toBe(60);
    expect(env.logger.lines).toEqual([]);
  });

  it('retries on 503 and succeeds', async () => {
    const env = new Env();
    const reporter = env.reporter();
    env.network.finalErrors = [err('service_unavailable'), err('http_503'), undefined];
    reporter.finish('localHangup', undefined);
    await env.network.waitForFinals(1);
    await env.waitForSleeper();
    await env.clock.advance(5000);
    await env.network.waitForFinals(2);
    await env.waitForSleeper();
    await env.clock.advance(15_000);
    await reporter.waitForFinal();
    expect(env.network.finals).toHaveLength(3);
    expect(env.network.finalErrors).toEqual([]);
  });

  it('gives up after the 5/15/45 s retry budget', async () => {
    const env = new Env();
    const reporter = env.reporter();
    env.network.finalErrors = Array.from({ length: 4 }, () => Errors.networkError());
    reporter.finish('failed', 503);
    for (const [attempt, delay] of [[1, 5000], [2, 15_000], [3, 45_000]] as const) {
      await env.network.waitForFinals(attempt);
      await env.waitForSleeper();
      await env.clock.advance(delay);
    }
    await reporter.waitForFinal();
    expect(env.network.finals).toHaveLength(4);
    expect(env.network.finals.at(-1)!.body.sipCode).toBe(503);
    expect(env.logger.lines.filter((l) => l.level === 'warning').map((l) => l.message)).toContain(
      'final stats for call_1 failed after 4 attempts: network_error',
    );
    expect(env.logger.lines.some((l) => l.message.includes('tok-1'))).toBe(false);
  });

  it('uses the 5 s, 15 s, 45 s delays exactly', async () => {
    const env = new Env();
    const reporter = env.reporter();
    env.network.finalErrors = Array.from({ length: 4 }, () => err('http_503'));
    reporter.finish('failed', undefined);
    await env.network.waitForFinals(1);
    await env.waitForSleeper();
    await env.clock.advance(4999);
    expect(env.network.finals).toHaveLength(1);
    await env.clock.advance(1);
    await env.network.waitForFinals(2);
    await env.waitForSleeper();
    await env.clock.advance(14_999);
    expect(env.network.finals).toHaveLength(2);
    await env.clock.advance(1);
    await env.network.waitForFinals(3);
    await env.waitForSleeper();
    await env.clock.advance(44_999);
    expect(env.network.finals).toHaveLength(3);
    await env.clock.advance(1);
    await reporter.waitForFinal();
    expect(env.network.finals).toHaveLength(4);
  });

  it('is not retried on other errors', async () => {
    const env = new Env();
    const reporter = env.reporter();
    env.network.finalErrors = [err('call_not_found')];
    reporter.finish('remoteHangup', undefined);
    await reporter.waitForFinal();
    expect(env.network.finals).toHaveLength(1);
    await env.clock.advance(60_000);
    expect(env.network.finals).toHaveLength(1);
  });

  it('finish is idempotent and later events are ignored', async () => {
    const env = new Env();
    const reporter = env.reporter();
    reporter.finish('remoteHangup', undefined);
    reporter.finish('failed', 500);
    reporter.record({ type: 'answered' });
    await env.samples(reporter, 60, 5);
    await reporter.waitForFinal();
    expect(env.network.finals).toHaveLength(1);
    expect(env.network.finals[0]!.body.endReason).toBe('remote_hangup');
    expect(env.network.intervals).toEqual([]);
  });

  it('the report and its retries do not depend on the owner calling again', async () => {
    const env = new Env();
    env.network.finalErrors = [err('http_503'), undefined];
    env.reporter().finish('remoteHangup', undefined); // the owner drops its reference at once
    await env.network.waitForFinals(1);
    await env.waitForSleeper();
    await env.clock.advance(5000);
    await env.network.waitForFinals(2);
    expect(env.network.finals).toHaveLength(2);
  });

  it('finish cancels the interval loop', async () => {
    const env = new Env();
    const reporter = env.reporter();
    reporter.record({ type: 'answered' });
    await env.samples(reporter, 10);
    reporter.finish('localHangup', undefined);
    await env.clock.advance(60_000);
    await reporter.waitForFinal();
    expect(env.network.intervals).toEqual([]);
    expect(env.network.finals).toHaveLength(1);
    expect(env.clock.pendingSleepers).toBe(0);
  });
});
