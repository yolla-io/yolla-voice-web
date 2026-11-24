import { describe, expect, it } from 'vitest';
import { MediaError } from '../../../src/media/types';
import { SIPError } from '../../../src/sip/error';
import { SIPHeaders } from '../../../src/sip/message/headers';
import { VoiceError } from '../../../src/voice/error';
import { EngineEnvironment } from '../support/engine-environment';
import { waitUntil } from '../support/wait';

const rejected488 = (): SIPError => SIPError.rejected(488, 'Not Acceptable Here', new SIPHeaders());

describe('CallEngine operations', () => {
  it('hold and unhold round-trip through media and signalling', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    await env.call.setOnHold(true);
    expect(env.media.offers.at(-1)).toEqual({ hold: true, iceRestart: false });
    expect(env.signaling.reinvites).toEqual(['offer-1-hold']);
    expect(env.media.remoteAnswers.at(-1)).toBe('answer-reinvite');
    expect(env.call.isOnHold).toBe(true);
    await env.call.setOnHold(false);
    expect(env.media.offers.at(-1)?.hold).toBe(false);
    expect(env.signaling.reinvites.length).toBe(2);
    expect(env.call.isOnHold).toBe(false);
  });

  it('hold before connect throws invalid state', async () => {
    const env = new EngineEnvironment();
    await expect(env.call.setOnHold(true)).rejects.toBeInstanceOf(VoiceError);
    expect(env.signaling.reinvites).toEqual([]);
  });

  it('a rejected hold keeps the state and maps the error', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    env.signaling.reinviteError = rejected488();
    const error = await env.call.setOnHold(true).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(VoiceError);
    expect((error as VoiceError).sipStatus).toBe(488);
    expect(env.call.isOnHold).toBe(false);
    expect(env.engine.state).toBe('connected');
  });

  /** A 401 on the hold re-INVITE: the token is rejected for the call, so the call ends with `invalid_token`. */
  it.each([false, true])('an unauthorized hold ends the call with invalid_token (session emits terminated: %s)', async (emits) => {
    const env = new EngineEnvironment();
    await env.connect();
    env.signaling.reinviteErrorEndsSession = emits;
    env.signaling.reinviteError = SIPError.unauthorized();
    const error = await env.call.setOnHold(true).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect((error as VoiceError).code).toBe('invalid_token');
    await env.delegate.waitFor('disconnected');
    expect(env.engine.state).toBe('disconnected');
    expect(env.delegate.endReasons).toEqual(['failed']);
    expect(env.delegate.errors.at(-1)?.code).toBe('invalid_token');
    expect(env.signaling.reinvites.length).toBe(1);
  });

  /** `a=sendonly` alone keeps the microphone on the wire: the held party must not hear the user. */
  it('hold silences the microphone and unhold restores it', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    await env.call.setOnHold(true);
    expect(env.media.mutes.at(-1)).toBe(true);
    await env.call.setMuted(false); // an unmute while held must not open the microphone
    expect(env.media.mutes.at(-1)).toBe(true);
    await env.call.setOnHold(false);
    expect(env.media.mutes.at(-1)).toBe(false);
  });

  it('unhold keeps a user mute', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    await env.call.setMuted(true);
    await env.call.setOnHold(true);
    await env.call.setOnHold(false);
    expect(env.media.mutes.at(-1)).toBe(true);
    expect(env.call.isMuted).toBe(true);
  });

  it('a rejected hold opens the microphone again', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    env.signaling.reinviteError = rejected488();
    await expect(env.call.setOnHold(true)).rejects.toBeInstanceOf(VoiceError);
    expect(env.media.mutes).toEqual([true, false]); // silenced before the offer, restored after the rejection
  });

  it('a failing offer opens the microphone again and maps the media error', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    env.media.offerError = new MediaError('offerFailed', 'no offer');
    await expect(env.call.setOnHold(true)).rejects.toMatchObject({ code: 'media_failed' });
    expect(env.media.mutes).toEqual([true, false]);
    expect(env.signaling.reinvites).toEqual([]);
  });

  it('mute and DTMF go to media', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    await env.call.setMuted(true);
    expect(env.call.isMuted).toBe(true);
    expect(env.media.mutes).toEqual([true]);
    await env.call.sendDigits('12#');
    expect(env.media.dtmf).toEqual(['12#']);
    env.media.dtmfError = new MediaError('dtmfUnavailable');
    await expect(env.call.sendDigits('1')).rejects.toMatchObject({ code: 'dtmf_unavailable' });
  });

  it('DTMF before connect throws', async () => {
    const env = new EngineEnvironment();
    await expect(env.call.sendDigits('1')).rejects.toBeInstanceOf(VoiceError);
  });

  it('an incoming offer is answered by media', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    const answer = await env.engine.answerRemoteOffer('remote-hold-offer');
    expect(answer).toBe('fake-answer');
    expect(env.media.remoteOffers).toEqual(['remote-hold-offer']);
  });

  it('concurrent holds are serialized', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    env.signaling.reinviteDelay = 100;
    // Start the unhold only once the hold re-INVITE is in flight, so the order is fixed.
    const hold = env.call.setOnHold(true);
    await waitUntil(() => env.signaling.reinvites.length > 0);
    expect(env.signaling.reinvites).toEqual(['offer-1-hold']);
    await env.call.setOnHold(false);
    await hold;
    expect(env.signaling.reinvites).toEqual(['offer-1-hold', 'offer-2']);
    expect(env.call.isOnHold).toBe(false);
  });
});
