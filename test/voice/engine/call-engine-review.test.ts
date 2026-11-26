import { describe, expect, it } from 'vitest';
import { MediaError } from '../../../src/media/types';
import { SIPError } from '../../../src/sip/error';
import { SIPHeaders } from '../../../src/sip/message/headers';
import { EngineEnvironment } from '../support/engine-environment';
import { cell, wifi } from '../support/fake-network-monitor';
import { sleepReal, waitUntil } from '../support/wait';

/** Connected call whose media reports ICE connected (as a real link does). */
async function connected(): Promise<EngineEnvironment> {
  const env = new EngineEnvironment();
  env.media.iceConnectedValue = true;
  env.network.emit(wifi);
  await env.connect();
  env.media.emit('iceConnected');
  return env;
}

describe('CallEngine review fixes', () => {
  // C1
  it('a restart on a healthy link reports reconnected without an ICE event', async () => {
    const env = await connected();
    env.network.emit(cell);
    await env.delegate.waitFor('reconnecting');
    await waitUntil(() => env.signaling.reinvites.length === 1);
    await env.delegate.waitFor('reconnected'); // no iceConnected emitted: isICEConnected is enough
    expect(env.engine.state).toBe('connected');
  });

  // C2
  it('a transport error during reconnect waits for signalling to come back', async () => {
    const env = await connected();
    env.signaling.reinviteError = SIPError.transport();
    env.media.emit('iceFailed');
    await env.delegate.waitFor('reconnecting');
    await waitUntil(() => env.signaling.reinvites.length === 1);
    await sleepReal(50);
    expect(env.signaling.hangups).toBe(0);
    expect(env.engine.state).toBe('reconnecting');
    env.signaling.reinviteError = undefined;
    env.engine.transportDidReconnect();
    await waitUntil(() => env.signaling.reinvites.length === 2);
    await env.delegate.waitFor('reconnected');
  });

  it('the reconnect deadline covers a signalling outage', async () => {
    const env = await connected();
    env.signaling.reinviteError = SIPError.transport();
    env.media.emit('iceFailed');
    await env.delegate.waitFor('reconnecting');
    await waitUntil(() => env.signaling.reinvites.length === 1);
    await env.clock.advance(20_000);
    await env.delegate.waitFor('disconnected');
    expect(env.signaling.hangups).toBe(1);
    expect(env.delegate.errors.at(-1)?.code).toBe('media_timeout');
  });

  // I3
  it('an initial answer failure fails the call instead of connecting silently', async () => {
    const env = new EngineEnvironment();
    env.media.remoteAnswerError = new MediaError('invalidRemoteSDP', 'bad');
    env.signaling.ring();
    env.signaling.answer('answer-200');
    await waitUntil(() => env.signaling.hangups + env.signaling.cancelled === 1);
    env.signaling.terminate({ kind: 'localCancel' });
    await env.delegate.waitFor('failed');
    expect(env.delegate.errors.at(-1)?.code).toBe('media_failed');
    expect(env.delegate.events).not.toContain('connected');
  });

  it('ICE never connecting after the answer triggers a reconnect, then a timeout', async () => {
    const env = new EngineEnvironment();
    await env.connect(); // no iceConnected, isICEConnected stays false
    await env.clock.advance(20_000);
    await env.delegate.waitFor('reconnecting');
    expect(env.delegate.errors[0]?.code).toBe('ice_failed');
    await waitUntil(() => env.signaling.reinvites.length === 1);
    await env.clock.advance(20_000);
    await env.delegate.waitFor('disconnected');
    expect(env.delegate.errors.at(-1)?.code).toBe('media_timeout');
  });

  // I4
  it('a hold during reconnect is queued behind the restart', async () => {
    const env = await connected();
    env.media.iceConnectedValue = false;
    env.media.emit('iceFailed');
    await env.delegate.waitFor('reconnecting');
    await waitUntil(() => env.signaling.reinvites.length === 1);
    const hold = env.call.setOnHold(true);
    await sleepReal(50);
    expect(env.signaling.reinvites.length).toBe(1);
    env.media.emit('iceConnected');
    await env.delegate.waitFor('reconnected');
    await hold;
    expect(env.signaling.reinvites.at(-1)).toBe('offer-2-hold');
    expect(env.call.isOnHold).toBe(true);
  });

  // I5
  it('a remote offer during a local operation is refused immediately', async () => {
    const env = await connected();
    env.signaling.reinviteDelay = 200;
    const hold = env.call.setOnHold(true);
    await sleepReal(30);
    // The SIP layer answers 491 (glare) on `invalidState`.
    await expect(env.engine.answerRemoteOffer('remote')).rejects.toMatchObject({ kind: 'invalidState' });
    await hold;
    expect(env.media.remoteOffers).toEqual([]);
  });

  it('a hold requested while a remote offer is being answered waits for the answer', async () => {
    const env = await connected();
    env.media.answerDelay = 100;
    const answering = env.engine.answerRemoteOffer('remote');
    await sleepReal(10);
    const hold = env.call.setOnHold(true);
    await sleepReal(30);
    expect(env.media.offers).toEqual([]); // no createOffer between the remote offer and our answer
    await answering;
    await hold;
    expect(env.media.offers).toEqual([{ hold: true, iceRestart: false }]);
    expect(env.call.isOnHold).toBe(true);
  });

  // I2
  it('a rejected hold rolls the media back', async () => {
    const env = await connected();
    env.signaling.reinviteError = SIPError.rejected(488, 'x', new SIPHeaders());
    await expect(env.call.setOnHold(true)).rejects.toBeDefined();
    expect(env.media.rollbacks).toBe(1);
    expect(env.call.isOnHold).toBe(false);
  });
});
