import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeviceIdentity } from '../../../src/voice/device-identity';
import { type EnvironmentProbe } from '../../../src/voice/internal';
import { VoiceClient } from '../../../src/voice/voice-client';
import { response } from '../../sip/support/test-messages';
import { FakeMediaDevices } from '../../media/support/fake-media-devices';
import { ClientEnv, callToken, fullEnvironment } from '../support/client-environment';
import { waitUntil } from '../support/wait';
import * as Errors from '../../../src/voice/error-mapping';

afterEach(() => {
  vi.unstubAllGlobals();
  DeviceIdentity.discardShared();
});

const withDevices = (mediaDevices: unknown): EnvironmentProbe => ({
  ...fullEnvironment,
  navigator: { mediaDevices: mediaDevices as never },
});

describe('VoiceClient.listAudioDevices', () => {
  it('lists microphones and speakers, marks the default pseudo-device, ignores cameras', async () => {
    const devices = new FakeMediaDevices();
    const env = new ClientEnv({ internals: { environment: withDevices(devices) } });
    const { inputs, outputs } = await env.client.listAudioDevices();
    expect(inputs).toEqual([
      { deviceId: 'default', label: 'Default - Built-in mic', kind: 'input', isDefault: true },
      { deviceId: 'mic-builtin', label: 'Built-in mic', kind: 'input', isDefault: false },
      { deviceId: 'mic-headset', label: 'USB headset', kind: 'input', isDefault: false },
    ]);
    expect(outputs).toEqual([
      { deviceId: 'default', label: 'Default - Speakers', kind: 'output', isDefault: true },
      { deviceId: 'spk-builtin', label: 'Speakers', kind: 'output', isDefault: false },
    ]);
  });

  it('without a default pseudo-device the first entry of each kind is the default (Firefox, Safari)', async () => {
    const devices = new FakeMediaDevices();
    devices.devices = [
      { deviceId: 'b', label: '', kind: 'audioinput' },
      { deviceId: 'a', label: '', kind: 'audioinput' },
      { deviceId: 'o', label: '', kind: 'audiooutput' },
    ];
    const env = new ClientEnv({ internals: { environment: withDevices(devices) } });
    const { inputs, outputs } = await env.client.listAudioDevices();
    expect(inputs.map((d) => [d.deviceId, d.isDefault, d.label])).toEqual([['b', true, ''], ['a', false, '']]); // labels stay empty before permission
    expect(outputs.map((d) => [d.deviceId, d.isDefault])).toEqual([['o', true]]);
  });

  it('a browser without output devices (Safari) lists only inputs', async () => {
    const devices = new FakeMediaDevices();
    devices.devices = devices.devices.filter((d) => d.kind === 'audioinput');
    const env = new ClientEnv({ internals: { environment: withDevices(devices) } });
    expect((await env.client.listAudioDevices()).outputs).toEqual([]);
  });

  it('never throws: no mediaDevices, no enumerateDevices, or a failing one gives empty lists', async () => {
    const empty = { inputs: [], outputs: [] };
    for (const environment of [
      { ...fullEnvironment, navigator: undefined },
      withDevices(undefined),
      withDevices({ getUserMedia: () => undefined }),
    ]) {
      const env = new ClientEnv({ internals: { environment } });
      expect(await env.client.listAudioDevices()).toEqual(empty);
    }
    const failing = new FakeMediaDevices();
    failing.enumerateError = new Error('NotAllowedError');
    const env = new ClientEnv({ internals: { environment: withDevices(failing) } });
    expect(await env.client.listAudioDevices()).toEqual(empty);
  });

  it('works on a client built without test seams in an environment with nothing (node)', async () => {
    expect(await new VoiceClient().listAudioDevices()).toEqual({ inputs: [], outputs: [] });
  });
});

describe('onAudioDevicesChanged', () => {
  it('fires on devicechange and stops after dispose', async () => {
    const devices = new FakeMediaDevices();
    const seen: number[] = [];
    const env = new ClientEnv({ configuration: { onAudioDevicesChanged: () => seen.push(1) }, internals: { environment: withDevices(devices) } });
    devices.changed();
    devices.changed();
    expect(seen).toHaveLength(2);
    await env.client.dispose();
    devices.changed();
    expect(seen).toHaveLength(2);
  });

  it('removes the very listener it added (no leak)', async () => {
    const added: unknown[] = [];
    const removed: unknown[] = [];
    const target = {
      getUserMedia: () => undefined,
      addEventListener: (type: string, l: () => void) => void (type === 'devicechange' && added.push(l)),
      removeEventListener: (type: string, l: () => void) => void (type === 'devicechange' && removed.push(l)),
    };
    const env = new ClientEnv({ configuration: { onAudioDevicesChanged: () => {} }, internals: { environment: withDevices(target) } });
    expect(added).toHaveLength(1);
    await env.client.dispose();
    expect(removed).toEqual(added);
  });

  it('adds no listener when the app does not ask for the event', () => {
    const devices = new FakeMediaDevices();
    const spy = vi.spyOn(devices, 'addEventListener');
    new ClientEnv({ internals: { environment: withDevices(devices) } });
    expect(spy).not.toHaveBeenCalled();
  });

  it('an exception in the callback is logged, never thrown into the browser event', () => {
    const devices = new FakeMediaDevices();
    const env = new ClientEnv({
      configuration: {
        onAudioDevicesChanged: () => {
          throw new Error('app bug');
        },
      },
      internals: { environment: withDevices(devices) },
    });
    expect(() => devices.changed()).not.toThrow();
    expect(env.logger.lines.some((l) => l.message.includes('onAudioDevicesChanged threw: Error: app bug'))).toBe(true);
  });

  it('a missing addEventListener is tolerated', () => {
    expect(() => new ClientEnv({ configuration: { onAudioDevicesChanged: () => {} }, internals: { environment: withDevices({ getUserMedia: () => undefined }) } })).not.toThrow();
  });
});

describe('VoiceClient.supportsOutputDeviceSelection', () => {
  it('reads HTMLMediaElement.prototype.setSinkId', () => {
    expect(VoiceClient.supportsOutputDeviceSelection()).toBe(false); // node
    vi.stubGlobal('HTMLMediaElement', { prototype: { setSinkId: () => Promise.resolve() } });
    expect(VoiceClient.supportsOutputDeviceSelection()).toBe(true);
    vi.stubGlobal('HTMLMediaElement', { prototype: {} });
    expect(VoiceClient.supportsOutputDeviceSelection()).toBe(false);
  });
});

describe('configured audio devices', () => {
  it('the call starts on the configured devices, and the tones go to the configured speaker', async () => {
    const env = new ClientEnv({ configuration: { audio: { inputDeviceId: 'mic-headset', outputDeviceId: 'spk-builtin' } } });
    const call = await env.client.connect(callToken(), { delegate: env.delegate });
    expect(call.inputDeviceId).toBe('mic-headset');
    expect(call.outputDeviceId).toBe('spk-builtin');
    expect(env.tones.outputDevices).toEqual(['spk-builtin']);
  });

  it('without configuration the defaults are used and the tone player is pointed back at the default speaker', async () => {
    const env = new ClientEnv();
    const call = await env.client.connect(callToken(), { delegate: env.delegate });
    expect(call.inputDeviceId).toBeNull();
    expect(call.outputDeviceId).toBeNull();
    expect(env.tones.outputDevices).toEqual([null]);
  });

  it('call.setInputDevice / setOutputDevice go through the client built call', async () => {
    const env = new ClientEnv();
    const call = await env.client.connect(callToken(), { delegate: env.delegate });
    const invite = await env.nextRequest(0, 'INVITE');
    env.transport.receive(response(200, invite, { sdp: 'v=0\r\n' }));
    await env.delegate.waitFor('connected');
    await call.setInputDevice('mic-builtin');
    await call.setOutputDevice('spk-builtin');
    expect(env.media.sessions[0]?.inputDevices).toEqual(['mic-builtin']);
    expect(env.media.sessions[0]?.outputDevices).toEqual(['spk-builtin']);
  });

  it('the default media factory opens the configured microphone with deviceId exact at preflight (before any signalling)', async () => {
    const devices = new FakeMediaDevices();
    vi.stubGlobal('navigator', { mediaDevices: devices });
    const env = new ClientEnv({
      configuration: { audio: { inputDeviceId: 'mic-headset' } },
      internals: { mediaFactory: undefined as never },
    });
    env.gateway.result = { error: Errors.networkError() }; // stop right after the preflight
    await expect(env.client.connect(callToken(), { delegate: env.delegate })).rejects.toMatchObject({ code: 'network_error' });
    expect(devices.requests).toHaveLength(1);
    expect(devices.requests[0]).toEqual({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, deviceId: { exact: 'mic-headset' } },
    });
    expect(devices.streams[0]?.tracks[0]?.stopped).toBe(true); // released again when the call did not go on
  });

  it('a configured microphone that is gone is replaced by the default; with no microphone at all nothing is sent', async () => {
    const devices = new FakeMediaDevices();
    devices.devices = devices.devices.filter((d) => d.kind !== 'audioinput');
    vi.stubGlobal('navigator', { mediaDevices: devices });
    const env = new ClientEnv({
      configuration: { audio: { inputDeviceId: 'unplugged' } },
      internals: { mediaFactory: undefined as never },
    });
    await expect(env.client.connect(callToken(), { delegate: env.delegate })).rejects.toMatchObject({ code: 'microphone_unavailable' });
    expect(devices.requests).toHaveLength(2); // the configured device, then the default
    expect(env.gateway.bearers).toEqual([]);
    await waitUntil(() => env.client.activeCall === undefined);
  });
});
