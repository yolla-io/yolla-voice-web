import { describe, expect, it } from 'vitest';
import { SIPError } from '../../../src/sip/error';
import { SIPHeaders } from '../../../src/sip/message/headers';
import { EngineEnvironment } from '../support/engine-environment';
import { cell, wifi } from '../support/fake-network-monitor';
import { mediaStats } from '../support/fake-media';
import { FakeStatsSink, eventEntry, finishedEntry } from '../support/fake-stats-sink';
import { waitUntil } from '../support/wait';

describe('CallEngine stats', () => {
  it('lifecycle events reach the sink in order', async () => {
    const sink = new FakeStatsSink();
    const env = new EngineEnvironment({ statsSink: sink });
    await env.connect();
    env.media.emit('iceConnected');
    await sink.waitFor(eventEntry({ type: 'iceConnected' }));
    await env.call.hangup();
    await sink.waitFor(finishedEntry('localHangup'));
    expect(sink.events).toEqual([{ type: 'ringing' }, { type: 'answered' }, { type: 'iceConnected' }]);
    expect(sink.entries.at(-1)).toEqual(finishedEntry('localHangup'));
  });

  it('samples reach the sink every second', async () => {
    const sink = new FakeStatsSink();
    const env = new EngineEnvironment({ statsSink: sink });
    await env.connect();
    env.media.statsValue = mediaStats({ rttMs: 42 });
    await env.clock.advance(2000);
    expect(sink.samples.length).toBe(2);
    expect(sink.samples.every((m) => m.rttMs === 42)).toBe(true);
  });

  it('hold, network and reconnect are reported', async () => {
    const sink = new FakeStatsSink();
    const env = new EngineEnvironment({ statsSink: sink });
    await env.connect();
    await env.call.setOnHold(true);
    expect(sink.events).toContainEqual({ type: 'holdChanged', held: true });
    env.network.emit(wifi);
    env.network.emit(cell);
    await sink.waitFor(eventEntry({ type: 'reconnectStarted' }));
    const expected = [
      { type: 'networkPath', kind: 'wifi', significant: false },
      { type: 'networkPath', kind: 'cellular', significant: true },
      { type: 'reconnectStarted' },
    ];
    expect(sink.events.filter((e) => expected.some((x) => JSON.stringify(x) === JSON.stringify(e)))).toEqual(expected);
    await waitUntil(() => env.signaling.reinvites.length === 2); // the hold, then the ICE restart
    env.media.emit('iceConnected');
    await sink.waitFor(eventEntry({ type: 'reconnectSucceeded' }));
    const types = sink.events.map((e) => e.type);
    expect(types.indexOf('reconnectStarted')).toBeGreaterThanOrEqual(0);
    expect(types.indexOf('reconnectStarted')).toBeLessThan(types.indexOf('reconnectSucceeded'));
  });

  it('a rejected call finishes with the SIP status', async () => {
    const sink = new FakeStatsSink();
    const env = new EngineEnvironment({ statsSink: sink });
    env.signaling.terminate({ kind: 'failed', error: SIPError.rejected(403, 'Forbidden', new SIPHeaders()) });
    await sink.waitFor(finishedEntry('failed', 403));
    expect(sink.entries).toEqual([finishedEntry('failed', 403)]);
  });

  it('ICE connected before the answer (early media) is reported', async () => {
    const sink = new FakeStatsSink();
    const env = new EngineEnvironment({ statsSink: sink });
    env.signaling.ring('early-sdp');
    await sink.waitFor(eventEntry({ type: 'ringing' }));
    env.media.emit('iceConnected');
    await sink.waitFor(eventEntry({ type: 'iceConnected' }));
    env.signaling.answer();
    await sink.waitFor(eventEntry({ type: 'answered' }));
    expect(sink.events).toEqual([{ type: 'ringing' }, { type: 'iceConnected' }, { type: 'answered' }]);
  });

  it('an engine without a sink behaves as before', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    await env.call.hangup();
    await env.delegate.waitFor('disconnected');
    expect(env.engine.endReason).toBe('localHangup');
  });
});
