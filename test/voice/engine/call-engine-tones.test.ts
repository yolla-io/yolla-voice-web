import { describe, expect, it } from 'vitest';
import { SIPError } from '../../../src/sip/error';
import { SIPHeaders } from '../../../src/sip/message/headers';
import { CallTone } from '../../../src/voice/call-tones';
import { noCallTones } from '../support/tones';
import { EngineEnvironment } from '../support/engine-environment';
import { mediaStats } from '../support/fake-media';
import { sleepReal } from '../support/wait';

const rejected = (status: number, reason: string) =>
  ({ kind: 'failed', error: SIPError.rejected(status, reason, new SIPHeaders()) }) as const;

describe('CallEngine tones', () => {
  it('ringing without early media plays ringback until the answer', async () => {
    const env = new EngineEnvironment(); // to: 4915112345678 -> Europe
    env.signaling.ring();
    await env.delegate.waitFor('ringing:false');
    await env.waitForPlayed(1);
    expect(env.tones.played).toEqual([CallTone.ringbackEurope]);
    env.signaling.answer();
    await env.delegate.waitFor('connected');
    await env.waitForStops(1);
    expect(env.tones.stops).toBe(1);
    expect(env.tones.current).toBeUndefined();
  });

  it('silent early media plays ringback after the grace period', async () => {
    const env = new EngineEnvironment();
    env.media.statsValue = mediaStats({ packetsReceived: 0, audioLevelIn: 0 });
    env.signaling.ring('v=0\r\nearly\r\n');
    await env.delegate.waitFor('ringing:true');
    expect(env.tones.played).toEqual([]);
    await env.clock.advance(500);
    await env.clock.advance(500);
    expect(env.tones.played).toEqual([]);
    await env.clock.advance(500); // 1.5 s of silence
    await env.waitForPlayed(1);
    expect(env.tones.played).toEqual([CallTone.ringbackEurope]);
  });

  it('audible early media stops ringback', async () => {
    const env = new EngineEnvironment();
    env.media.statsValue = mediaStats({ packetsReceived: 0, audioLevelIn: 0 });
    env.signaling.ring('v=0\r\nearly\r\n');
    await env.delegate.waitFor('ringing:true');
    for (let i = 0; i < 3; i++) await env.clock.advance(500);
    await env.waitForPlayed(1);
    env.media.statsValue = mediaStats({ packetsReceived: 50, audioLevelIn: 0.2 });
    await env.clock.advance(500);
    await env.waitForStops(1);
    await env.clock.advance(5000); // polling stopped: no further play
    expect(env.tones.played.length).toBe(1);
  });

  /** 180 without SDP, then 183 with SDP carrying an announcement: local ringback must give way to the early media. */
  it('ringback stops when early media arrives after plain ringing', async () => {
    const env = new EngineEnvironment();
    env.signaling.ring();
    await env.delegate.waitFor('ringing:false');
    await env.waitForPlayed(1);
    env.media.statsValue = mediaStats({ packetsReceived: 50, audioLevelIn: 0.2 });
    env.signaling.ring('v=0\r\nearly\r\n');
    await sleepReal(20);
    await env.clock.advance(500);
    await env.waitForStops(1);
    expect(env.tones.played.length).toBe(1);
    expect(env.tones.current).toBeUndefined();
  });

  it('a local hangup while ringing stops ringback immediately', async () => {
    const env = new EngineEnvironment();
    env.signaling.ring();
    await env.delegate.waitFor('ringing:false');
    await env.waitForPlayed(1);
    await env.engine.hangup(); // CANCEL sent; the 487 has not arrived yet
    expect(env.tones.stops).toBe(1);
    expect(env.tones.current).toBeUndefined();
  });

  it('repeated provisionals do not restart ringback', async () => {
    const env = new EngineEnvironment();
    env.signaling.ring();
    env.signaling.ring();
    await env.delegate.waitFor('ringing:false');
    await sleepReal(20);
    expect(env.tones.played.length).toBe(1);
  });

  it('busy, failure and remote hangup tones', async () => {
    const busy = new EngineEnvironment();
    busy.signaling.ring();
    busy.signaling.terminate(rejected(486, 'Busy'));
    await busy.delegate.waitFor('failed');
    expect(busy.tones.played.at(-1)).toEqual(CallTone.busy);

    const failed = new EngineEnvironment();
    failed.signaling.terminate(rejected(500, 'Error'));
    await failed.delegate.waitFor('failed');
    expect(failed.tones.played).toEqual([CallTone.reorder]);

    const hangup = new EngineEnvironment();
    await hangup.connect();
    hangup.signaling.terminate({ kind: 'remoteHangup', reason: undefined });
    await hangup.delegate.waitFor('disconnected');
    expect(hangup.tones.played).toEqual([CallTone.ringbackEurope, CallTone.ended]);
  });

  it('rejected (603) plays reorder', async () => {
    const env = new EngineEnvironment();
    env.signaling.terminate(rejected(603, 'Decline'));
    await env.delegate.waitFor('failed');
    expect(env.engine.endReason).toBe('rejected');
    expect(env.tones.played).toEqual([CallTone.reorder]);
  });

  it('a local cancel stops ringback without an end tone', async () => {
    const env = new EngineEnvironment();
    env.signaling.ring();
    await env.delegate.waitFor('ringing:false');
    await env.engine.hangup();
    env.signaling.terminate({ kind: 'localCancel' });
    await env.delegate.waitFor('disconnected');
    expect(env.tones.played).toEqual([CallTone.ringbackEurope]);
    expect(env.tones.stops).toBeGreaterThanOrEqual(1);
    expect(env.tones.current).toBeUndefined();
  });

  it('no answer plays its own tone, not reorder', async () => {
    const env = new EngineEnvironment();
    env.signaling.ring();
    await env.delegate.waitFor('ringing:false');
    env.signaling.terminate(rejected(480, 'Temporarily Unavailable'));
    await env.delegate.waitFor('failed');
    expect(env.tones.played).toEqual([CallTone.ringbackEurope, CallTone.noAnswer]);

    // No final response from the gateway (Timer B) is a signalling failure, not "no answer": reorder.
    const timeout = new EngineEnvironment();
    timeout.signaling.terminate({ kind: 'timeout' });
    await timeout.delegate.waitFor('failed');
    expect(timeout.tones.played).toEqual([CallTone.reorder]);
  });

  it('reconnecting plays the reconnect tone until reconnected', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    env.media.emit('iceFailed');
    await env.delegate.waitFor('reconnecting');
    await env.waitForPlayed(2);
    expect(env.tones.played).toEqual([CallTone.ringbackEurope, CallTone.reconnecting]);
    expect(env.tones.current).toEqual(CallTone.reconnecting);
    env.media.emit('iceConnected');
    await env.delegate.waitFor('reconnected');
    await env.waitForStops(2);
    expect(env.tones.current).toBeUndefined();
    expect(env.tones.played.length).toBe(2);
  });

  it('the reconnect tone stops when the call ends during reconnect', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    env.media.emit('iceFailed');
    await env.delegate.waitFor('reconnecting');
    await env.waitForPlayed(2);
    env.signaling.terminate({ kind: 'remoteHangup', reason: undefined });
    await env.delegate.waitFor('disconnected');
    expect(env.tones.played).toEqual([CallTone.ringbackEurope, CallTone.reconnecting, CallTone.ended]);
  });

  it('no tones never touches the player', async () => {
    const env = new EngineEnvironment({ tones: noCallTones });
    env.signaling.ring();
    env.signaling.answer();
    await env.delegate.waitFor('connected');
    env.signaling.terminate({ kind: 'remoteHangup', reason: undefined });
    await env.delegate.waitFor('disconnected');
    expect(env.tones.played).toEqual([]);
  });
});
