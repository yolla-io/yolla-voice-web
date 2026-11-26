import { describe, expect, it } from 'vitest';
import { MediaError } from '../../../src/media/types';
import type { VoiceError } from '../../../src/voice/error';
import { EngineEnvironment } from '../support/engine-environment';
import { waitUntil } from '../support/wait';

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    return (error as VoiceError).code;
  }
  return 'resolved';
}

const deferred = (): { promise: Promise<void>; resolve: () => void } => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
};

describe('Call.setInputDevice', () => {
  it('switches the media session and reports the choice; null is the default', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    expect(env.call.inputDeviceId).toBeNull();
    await env.call.setInputDevice('mic-headset');
    expect(env.media.inputDevices).toEqual(['mic-headset']);
    expect(env.call.inputDeviceId).toBe('mic-headset');
    await env.call.setInputDevice(null);
    expect(env.call.inputDeviceId).toBeNull();
    expect(env.media.inputDevices).toEqual(['mic-headset', null]);
  });

  it('starts from the configured device; an empty string means the default', async () => {
    const env = new EngineEnvironment({ inputDeviceId: 'mic-1', outputDeviceId: 'spk-1' });
    expect(env.call.inputDeviceId).toBe('mic-1');
    expect(env.call.outputDeviceId).toBe('spk-1');
    await env.connect();
    await env.call.setInputDevice('');
    expect(env.call.inputDeviceId).toBeNull();
    expect(env.media.inputDevices).toEqual([null]);
  });

  it('rejects a device id that is not a string', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    expect(await code(env.call.setInputDevice(42 as unknown as string))).toBe('invalid_argument');
    expect(env.media.inputDevices).toEqual([]);
  });

  it('a switch while muted states the closed microphone again after the switch', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    await env.call.setMuted(true);
    env.media.mutes.length = 0;
    await env.call.setInputDevice('mic-headset');
    expect(env.media.mutes).toEqual([true]);
    expect(env.call.isMuted).toBe(true);
  });

  it('a switch while on hold keeps the microphone closed', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    await env.call.setOnHold(true);
    env.media.mutes.length = 0;
    await env.call.setInputDevice('mic-headset');
    expect(env.media.mutes).toEqual([true]);
    expect(env.call.isOnHold).toBe(true);
    await env.call.setOnHold(false);
    expect(env.media.mutes.at(-1)).toBe(false); // unhold opens it again
  });

  it('a hold that starts while the switch is in flight still closes the microphone afterwards', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    const gate = deferred();
    env.media.inputGate = gate.promise;
    const switching = env.call.setInputDevice('mic-headset');
    await env.call.setOnHold(true);
    gate.resolve();
    await switching;
    expect(env.media.mutes.at(-1)).toBe(true);
  });

  it('works while ringing, before the call is answered', async () => {
    const env = new EngineEnvironment();
    env.signaling.ring();
    await env.delegate.waitFor('ringing:false');
    await env.call.setInputDevice('mic-headset');
    expect(env.call.inputDeviceId).toBe('mic-headset');
  });

  it('a device that cannot be opened rejects with the mapped code and changes nothing', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    env.media.inputError = new MediaError('microphoneUnavailable', 'NotFoundError');
    expect(await code(env.call.setInputDevice('gone'))).toBe('microphone_unavailable');
    env.media.inputError = new MediaError('microphoneDenied', 'NotAllowedError');
    expect(await code(env.call.setInputDevice('x'))).toBe('microphone_denied');
    env.media.inputError = new MediaError('inputSwitchFailed', 'replaceTrack');
    expect(await code(env.call.setInputDevice('x'))).toBe('media_failed');
    expect(env.call.inputDeviceId).toBeNull();
    expect(env.engine.state).toBe('connected');
  });

  it('after the call ended it rejects with invalid_call_state', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    await env.call.hangup();
    await env.delegate.waitFor('disconnected');
    expect(await code(env.call.setInputDevice(null))).toBe('invalid_call_state');
    expect(env.media.inputDevices).toEqual([]);
  });

  it('a call that ends while the new microphone is being opened rejects with invalid_call_state', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    const gate = deferred();
    env.media.inputGate = gate.promise;
    const switching = env.call.setInputDevice('mic-headset');
    await env.call.hangup();
    await env.delegate.waitFor('disconnected');
    gate.resolve();
    expect(await code(switching)).toBe('invalid_call_state');
    expect(env.call.inputDeviceId).toBeNull();
    expect(env.media.inputDevices).toEqual([]);
  });

  it('a media session without device support reports unsupported_environment', async () => {
    const env = new EngineEnvironment({ mediaWithoutDevices: true });
    await env.connect();
    expect(await code(env.call.setInputDevice(null))).toBe('unsupported_environment');
    expect(await code(env.call.setOutputDevice(null))).toBe('audio_output_unsupported');
  });
});

describe('Call.setOutputDevice', () => {
  it('routes the media and, best effort, the tones; null is the default', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    await env.call.setOutputDevice('spk-1');
    expect(env.media.outputDevices).toEqual(['spk-1']);
    expect(env.tones.outputDevices).toEqual(['spk-1']);
    expect(env.call.outputDeviceId).toBe('spk-1');
    await env.call.setOutputDevice(null);
    expect(env.call.outputDeviceId).toBeNull();
    expect(env.media.outputDevices).toEqual(['spk-1', null]);
  });

  it('unsupported output (Safari) rejects with audio_output_unsupported and keeps the choice', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    env.media.outputError = new MediaError('outputUnsupported', 'no setSinkId');
    expect(await code(env.call.setOutputDevice('spk-1'))).toBe('audio_output_unsupported');
    expect(env.call.outputDeviceId).toBeNull();
    expect(env.tones.outputDevices).toEqual([]);
  });

  it('a vanished device rejects with audio_output_unavailable', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    env.media.outputError = new MediaError('outputUnavailable', 'NotFoundError');
    expect(await code(env.call.setOutputDevice('gone'))).toBe('audio_output_unavailable');
  });

  it('a tone player that cannot follow is not an error', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    env.tones.outputError = new Error('AudioContext.setSinkId unsupported');
    await env.call.setOutputDevice('spk-1');
    expect(env.call.outputDeviceId).toBe('spk-1');
  });

  it('after the call ended it rejects with invalid_call_state', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    await env.call.hangup();
    await env.delegate.waitFor('disconnected');
    expect(await code(env.call.setOutputDevice(null))).toBe('invalid_call_state');
  });
});

describe('microphone recovery and callMicrophoneDidEnd', () => {
  it('reopens the default microphone when the capture track ends; the app is not bothered', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    env.media.emit('microphoneEnded');
    await waitUntil(() => env.media.inputDevices.length === 1);
    expect(env.media.inputDevices).toEqual([null]);
    expect(env.call.inputDeviceId).toBeNull();
    expect(env.delegate.count('microphoneEnded')).toBe(0);
    expect(env.engine.state).toBe('connected');
    expect(env.signaling.hangups).toBe(0);
  });

  it('tries the chosen device first, then the default', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    await env.call.setInputDevice('mic-headset');
    env.media.inputError = new MediaError('microphoneUnavailable', 'OverconstrainedError');
    let calls = 0;
    const original = env.media.setInputDevice.bind(env.media);
    env.media.setInputDevice = async (id) => {
      calls += 1;
      if (calls === 2) env.media.inputError = undefined; // the headset is gone, the default opens
      return original(id);
    };
    env.media.emit('microphoneEnded');
    await waitUntil(() => env.call.inputDeviceId === null);
    expect(env.media.inputDevices).toEqual(['mic-headset', null]);
    expect(env.delegate.count('microphoneEnded')).toBe(0);
  });

  it('keeps the mute state on the reopened microphone', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    await env.call.setMuted(true);
    env.media.emit('microphoneEnded');
    await waitUntil(() => env.media.inputDevices.length === 1);
    await waitUntil(() => env.media.mutes.length >= 2);
    expect(env.media.mutes.at(-1)).toBe(true);
  });

  it('tells the app only when no microphone can be reopened, after one delayed retry', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    env.media.inputError = new MediaError('microphoneDenied', 'NotAllowedError');
    env.media.emit('microphoneEnded');
    await new Promise((r) => setTimeout(r, 20));
    expect(env.delegate.count('microphoneEnded')).toBe(0); // waiting for the retry
    await env.clock.advance(1000);
    await env.delegate.waitFor('microphoneEnded');
    expect(env.delegate.count('microphoneEnded')).toBe(1);
    expect(env.engine.state).toBe('connected');
  });

  it('gives up after three recoveries in a call and tells the app', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    for (let i = 1; i <= 3; i += 1) {
      env.media.emit('microphoneEnded');
      await waitUntil(() => env.media.inputDevices.length === i);
    }
    env.media.emit('microphoneEnded');
    await env.delegate.waitFor('microphoneEnded');
    expect(env.media.inputDevices).toHaveLength(3);
  });

  it('is not triggered by mute/unmute from the browser', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    env.media.emit('microphoneMuted');
    env.media.emit('microphoneUnmuted');
    await new Promise((r) => setTimeout(r, 20));
    expect(env.media.inputDevices).toEqual([]);
    expect(env.delegate.count('microphoneEnded')).toBe(0);
  });

  it('a throwing or rejecting callback is logged and never affects the call', async () => {
    const env = new EngineEnvironment({
      delegate: {
        callDidConnect: () => {},
        callMicrophoneDidEnd: () => {
          throw new Error('app bug');
        },
      },
    });
    env.signaling.ring();
    env.signaling.answer();
    await waitUntil(() => env.engine.state === 'connected');
    env.media.emit('microphoneEnded');
    env.media.emit('microphoneEnded');
    await new Promise((r) => setTimeout(r, 20));
    expect(env.engine.state).toBe('connected');
  });
});
