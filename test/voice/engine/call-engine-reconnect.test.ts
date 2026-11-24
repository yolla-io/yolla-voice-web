import { describe, expect, it } from 'vitest';
import { SIPError } from '../../../src/sip/error';
import { mediaStats } from '../support/fake-media';
import { EngineEnvironment } from '../support/engine-environment';
import { cell, wifi } from '../support/fake-network-monitor';
import { sleepReal, waitUntil } from '../support/wait';

describe('CallEngine reconnect', () => {
  it('a network change triggers an ICE restart and reconnects', async () => {
    const env = new EngineEnvironment();
    env.network.emit(wifi);
    await env.connect();
    env.network.emit(cell);
    await env.delegate.waitFor('reconnecting');
    expect(env.engine.state).toBe('reconnecting');
    expect(env.delegate.errors[0]?.code).toBe('network_changed');
    await waitUntil(() => env.signaling.reinvites.length === 1);
    expect(env.media.offers.at(-1)).toEqual({ hold: false, iceRestart: true });
    expect(env.media.remoteAnswers.at(-1)).toBe('answer-reinvite');
    env.media.emit('iceConnected');
    await env.delegate.waitFor('reconnected');
    expect(env.engine.state).toBe('connected');
  });

  it('the first path and an unchanged path do not reconnect', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    env.network.emit(wifi);
    env.network.emit(wifi);
    await sleepReal(100);
    expect(env.signaling.reinvites).toEqual([]);
  });

  it('ICE failed reconnects and preserves hold', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    await env.call.setOnHold(true);
    env.media.emit('iceFailed');
    await env.delegate.waitFor('reconnecting');
    await waitUntil(() => env.signaling.reinvites.length === 2);
    expect(env.media.offers.at(-1)).toEqual({ hold: true, iceRestart: true });
    env.media.emit('iceConnected');
    await env.delegate.waitFor('reconnected');
  });

  it('ICE disconnected recovers within the grace period without a re-INVITE', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    env.media.emit('iceDisconnected');
    await env.clock.advance(3000);
    env.media.emit('iceConnected');
    await env.clock.advance(3000);
    expect(env.signaling.reinvites).toEqual([]);
    expect(env.engine.state).toBe('connected');
  });

  it('ICE disconnected beyond the grace period reconnects', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    env.media.emit('iceDisconnected');
    await env.clock.advance(5000);
    await env.delegate.waitFor('reconnecting');
    expect(env.delegate.errors[0]?.code).toBe('ice_failed');
  });

  /** A 401 on the ICE-restart re-INVITE ends the call with `invalid_token`, not with the reconnect's `media_timeout`. */
  it.each([false, true])('an unauthorized ICE restart ends the call with invalid_token (session emits terminated: %s)', async (emits) => {
    const env = new EngineEnvironment();
    await env.connect();
    env.signaling.reinviteErrorEndsSession = emits;
    env.signaling.reinviteError = SIPError.unauthorized();
    env.media.emit('iceFailed');
    await env.delegate.waitFor('disconnected');
    expect(env.engine.state).toBe('disconnected');
    expect(env.delegate.endReasons).toEqual(['failed']);
    expect(env.delegate.errors.at(-1)?.code).toBe('invalid_token');
    expect(env.signaling.reinvites.length).toBe(1);
  });

  it('the reconnect timeout hangs up with media_timeout and a Reason of cause 480', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    env.media.emit('iceFailed');
    await env.delegate.waitFor('reconnecting');
    await waitUntil(() => env.signaling.reinvites.length === 1);
    await env.clock.advance(20_000);
    await env.delegate.waitFor('disconnected');
    expect(env.signaling.hangups).toBe(1);
    expect(env.signaling.hangupReasons[0]?.cause).toBe(480);
    expect(env.delegate.endReasons).toEqual(['failed']);
    expect(env.delegate.errors.at(-1)?.code).toBe('media_timeout');
  });

  it('a network change during hold waits, then reconnects', async () => {
    const env = new EngineEnvironment();
    env.network.emit(wifi);
    await env.connect();
    env.signaling.reinviteDelay = 150;
    const hold = env.call.setOnHold(true);
    await sleepReal(30);
    env.network.emit(cell);
    await hold;
    await waitUntil(() => env.signaling.reinvites.length === 2);
    expect(env.signaling.reinvites).toEqual(['offer-1-hold', 'offer-2-hold-restart']);
    env.media.emit('iceConnected');
    await env.delegate.waitFor('reconnected');
    expect(env.call.isOnHold).toBe(true);
  });

  it('a remote BYE during reconnect ends the call cleanly', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    env.media.emit('iceFailed');
    await env.delegate.waitFor('reconnecting');
    await waitUntil(() => env.signaling.reinvites.length === 1);
    env.signaling.terminate({ kind: 'remoteHangup', reason: undefined });
    await env.delegate.waitFor('disconnected');
    expect(env.delegate.endReasons).toEqual(['remoteHangup']);
    await env.clock.advance(25_000);
    expect(env.signaling.hangups).toBe(0);
    expect(env.delegate.count('disconnected')).toBe(1);
  });

  it('a signalling reconnect triggers an ICE restart', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    env.engine.transportDidReconnect();
    await env.delegate.waitFor('reconnecting');
    expect(env.delegate.errors[0]?.code).toBe('signaling_reconnected');
  });

  it('the stats loop reports warnings on change only', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    env.media.statsValue = mediaStats({ rttMs: 500, jitterMs: 5, packetsReceived: 100, packetsLost: 0 });
    await env.clock.advance(1000);
    await env.clock.advance(1000);
    await env.delegate.waitFor('warnings');
    expect([...(env.delegate.warnings.at(-1) ?? [])]).toEqual(['high_rtt']);
    await env.clock.advance(1000);
    expect(env.delegate.count('warnings')).toBe(1);
    const stats = env.call.stats();
    expect([...stats.warnings]).toEqual(['high_rtt']);
    expect(stats.media.rttMs).toBe(500);
  });
});
