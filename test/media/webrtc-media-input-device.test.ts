import { describe, expect, it } from 'vitest';
import { MediaError, type MediaEvent, makeMediaConfiguration } from '../../src/media/types';
import { WebRTCMediaFactory, WebRTCMediaSession } from '../../src/media/webrtc-media-session';
import { TestClock } from '../sip/support/test-clock';
import { FakeMediaDevices } from './support/fake-media-devices';
import {
  FakeAudioOutput, FakeMediaStream, FakePeerConnection, type FakeTrack, type FakeTransceiver, allCodecs, makeSdp,
} from './support/fake-webrtc';

const tick = (): Promise<void> => new Promise((r) => setImmediate(r));

function deferred<T = void>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void } {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** A session whose `acquireMicrophone` is backed by `FakeMediaDevices`. */
async function setup(opts: { acquire?: boolean | ((id: string | null) => Promise<MediaStream>); output?: FakeAudioOutput; outputDeviceId?: string | null; log?: (m: string, e?: unknown) => void } = {}) {
  const devices = new FakeMediaDevices();
  const mic = devices.getUserMedia({ audio: true }).then((s) => s as unknown as FakeMediaStream);
  const first = await mic;
  const output = opts.output ?? new FakeAudioOutput();
  let pc!: FakePeerConnection;
  const acquired: Array<string | null> = [];
  const session = new WebRTCMediaSession(makeMediaConfiguration(), {
    createPeerConnection: (c) => {
      pc = new FakePeerConnection(c as unknown as Record<string, unknown>);
      return pc.asPC;
    },
    microphone: first.asStream,
    audioOutput: output,
    clock: new TestClock(),
    getReceiverCodecs: () => allCodecs,
    ...(opts.acquire === false
      ? {}
      : {
          acquireMicrophone: (id: string | null) => {
            acquired.push(id);
            if (typeof opts.acquire === 'function') return opts.acquire(id);
            return devices.getUserMedia({ audio: id ? { deviceId: { exact: id } } : true });
          },
        }),
    ...(opts.outputDeviceId !== undefined ? { outputDeviceId: opts.outputDeviceId } : {}),
    log: opts.log,
  });
  const events: MediaEvent[] = [];
  void (async () => {
    for await (const e of session.events) events.push(e);
  })();
  await session.createOffer({ hold: false, iceRestart: false });
  await session.setRemoteAnswer(makeSdp({ direction: 'sendrecv', ufrag: 'r1' }), false);
  const transceiver = pc.transceivers[0] as FakeTransceiver;
  const oldTrack = first.tracks[0] as FakeTrack;
  return { session, pc, devices, output, events, transceiver, oldTrack, first, acquired };
}

describe('WebRTCMediaSession.setInputDevice', () => {
  it('replaces the sender track, stops the old one and renegotiates nothing', async () => {
    const { session, pc, devices, transceiver, oldTrack } = await setup();
    const localBefore = pc.appliedLocal.length;
    await session.setInputDevice('mic-headset');
    const next = devices.streams[1]!.tracks[0]!;
    expect(next.deviceId).toBe('mic-headset');
    expect(transceiver.sender.track).toBe(next);
    expect(transceiver.replacedTracks).toEqual([next]);
    expect(next.readyState).toBe('live');
    expect(oldTrack.stopped).toBe(true);
    expect(pc.appliedLocal.length).toBe(localBefore);
    expect(pc.offerOptions).toHaveLength(1);
  });

  it('asks for the same processing constraints, with the exact device id; null means the default', async () => {
    const { session, devices } = await setup();
    await session.setInputDevice('mic-headset');
    await session.setInputDevice(null);
    expect(devices.requests[1]).toEqual({ audio: { deviceId: { exact: 'mic-headset' } } });
    expect(devices.requests[2]).toEqual({ audio: true });
  });

  it('re-installs the ended/mute/unmute handlers on the new track and drops them from the old one', async () => {
    const { session, devices, events, oldTrack } = await setup();
    await session.setInputDevice('mic-headset');
    const next = devices.streams[1]!.tracks[0]!;
    expect(oldTrack.onended).toBeNull();
    expect(oldTrack.onmute).toBeNull();
    expect(oldTrack.onunmute).toBeNull();
    next.onmute?.();
    next.onunmute?.();
    next.endByDevice();
    await tick();
    expect(events).toEqual(['microphoneMuted', 'microphoneUnmuted', 'microphoneEnded']);
  });

  it('keeps the DTMF sender working after the switch', async () => {
    const { session, transceiver } = await setup();
    await session.setInputDevice('mic-headset');
    await session.sendDTMF('12');
    expect(transceiver.dtmf?.inserted.map((i) => i.tones)).toEqual(['12']);
  });

  it('a switch while muted leaves the new track disabled; unmute enables it', async () => {
    const { session, devices } = await setup();
    await session.setMuted(true);
    await session.setInputDevice('mic-headset');
    const next = devices.streams[1]!.tracks[0]!;
    expect(next.enabled).toBe(false);
    await session.setMuted(false);
    expect(next.enabled).toBe(true);
  });

  it('a mute that arrives while the switch is in flight reaches the new track', async () => {
    const { session, devices, transceiver } = await setup();
    const gate = deferred();
    transceiver.replaceTrackGate = gate.promise;
    const switching = session.setInputDevice('mic-headset');
    await tick();
    await session.setMuted(true); // lands on the old track (still the sender's)
    gate.resolve();
    await switching;
    expect(devices.streams[1]!.tracks[0]!.enabled).toBe(false);
    await session.setMuted(false);
    expect(devices.streams[1]!.tracks[0]!.enabled).toBe(true);
  });

  it('an unmute that arrives while the switch is in flight reaches the new track too', async () => {
    const { session, devices, transceiver } = await setup();
    await session.setMuted(true);
    const gate = deferred();
    transceiver.replaceTrackGate = gate.promise;
    const switching = session.setInputDevice(null);
    await tick();
    await session.setMuted(false);
    gate.resolve();
    await switching;
    expect(devices.streams[1]!.tracks[0]!.enabled).toBe(true);
  });

  it('a device that cannot be opened rejects and leaves the old track live and in place', async () => {
    const { session, devices, transceiver, oldTrack } = await setup();
    await expect(session.setInputDevice('gone')).rejects.toBeInstanceOf(Error);
    expect(devices.streams).toHaveLength(1);
    expect(transceiver.sender.track).toBe(oldTrack);
    expect(oldTrack.readyState).toBe('live');
    expect(oldTrack.stopped).toBe(false);
    oldTrack.endByDevice(); // its handlers still work
  });

  it('a refused acquisition surfaces the media error unchanged and leaves the old track', async () => {
    const error = new MediaError('microphoneDenied', 'NotAllowedError');
    const { session, oldTrack, transceiver } = await setup({ acquire: () => Promise.reject(error) });
    await expect(session.setInputDevice('x')).rejects.toBe(error);
    expect(transceiver.sender.track).toBe(oldTrack);
    expect(oldTrack.readyState).toBe('live');
  });

  it('a failed replaceTrack stops the new stream, keeps the old track and rejects with inputSwitchFailed', async () => {
    const { session, devices, transceiver, oldTrack } = await setup();
    transceiver.failReplaceTrack = true;
    await expect(session.setInputDevice('mic-headset')).rejects.toMatchObject({ kind: 'inputSwitchFailed' });
    expect(devices.streams[1]!.tracks[0]!.stopped).toBe(true);
    expect(transceiver.sender.track).toBe(oldTrack);
    expect(oldTrack.readyState).toBe('live');
    // the session still works afterwards
    transceiver.failReplaceTrack = false;
    await session.setInputDevice('mic-headset');
    expect(transceiver.sender.track).toBe(devices.streams[2]!.tracks[0]);
  });

  it('a stream without an audio track is refused and the old track stays', async () => {
    const empty = new FakeMediaStream([]);
    const { session, oldTrack, transceiver } = await setup({ acquire: () => Promise.resolve(empty.asStream) });
    await expect(session.setInputDevice(null)).rejects.toMatchObject({ kind: 'microphoneUnavailable' });
    expect(oldTrack.readyState).toBe('live');
    expect(transceiver.sender.track).toBe(oldTrack);
  });

  it('rejects with microphoneUnavailable when the session cannot acquire a microphone', async () => {
    const { session } = await setup({ acquire: false });
    await expect(session.setInputDevice('x')).rejects.toMatchObject({ kind: 'microphoneUnavailable' });
  });

  it('close while the new microphone is being acquired stops the late stream and rejects closed', async () => {
    const gate = deferred<MediaStream>();
    const { session, transceiver, oldTrack } = await setup({ acquire: () => gate.promise });
    const switching = session.setInputDevice('mic-headset');
    await tick();
    await session.close();
    const late = FakeMediaStream.forDevice('mic-headset');
    gate.resolve(late.asStream);
    await expect(switching).rejects.toMatchObject({ kind: 'closed' });
    expect(late.tracks[0]!.stopped).toBe(true);
    expect(transceiver.replacedTracks).toEqual([]);
    expect(oldTrack.stopped).toBe(true);
  });

  it('close while replaceTrack is in flight stops the new stream and rejects closed', async () => {
    const { session, devices, transceiver } = await setup();
    const gate = deferred();
    transceiver.replaceTrackGate = gate.promise;
    const switching = session.setInputDevice('mic-headset');
    await tick();
    await session.close();
    gate.resolve();
    await expect(switching).rejects.toMatchObject({ kind: 'closed' });
    expect(devices.streams[1]!.tracks[0]!.stopped).toBe(true);
  });

  it('after close the switch rejects closed, and close stops the tracks of the switched-to stream', async () => {
    const { session, devices } = await setup();
    await session.setInputDevice('mic-headset');
    await session.close();
    expect(devices.streams[1]!.tracks[0]!.stopped).toBe(true);
    await expect(session.setInputDevice(null)).rejects.toMatchObject({ kind: 'closed' });
  });

  it('serialises switches: one acquisition after the other, the last request wins', async () => {
    const { session, devices, transceiver, acquired } = await setup();
    const gate = deferred();
    transceiver.replaceTrackGate = gate.promise;
    const a = session.setInputDevice('mic-builtin');
    const b = session.setInputDevice('mic-headset');
    await tick();
    expect(acquired).toEqual(['mic-builtin']); // the second waits for the first
    gate.resolve();
    await Promise.all([a, b]);
    expect(acquired).toEqual(['mic-builtin', 'mic-headset']);
    expect(transceiver.sender.track).toBe(devices.streams[2]!.tracks[0]);
    expect(devices.streams[1]!.tracks[0]!.stopped).toBe(true); // the intermediate one was retired
  });

  it('a failed switch does not block the next one', async () => {
    const { session, devices, transceiver } = await setup();
    const bad = session.setInputDevice('gone');
    const good = session.setInputDevice('mic-headset');
    await expect(bad).rejects.toBeDefined();
    await good;
    expect(transceiver.sender.track).toBe(devices.streams[1]!.tracks[0]);
  });

  it('the old track ending after the switch does not raise microphoneEnded', async () => {
    const { session, events, oldTrack } = await setup();
    await session.setInputDevice('mic-headset');
    oldTrack.onended?.(); // handler was removed: a stale event would be ignored
    oldTrack.endByDevice();
    await tick();
    expect(events).toEqual([]);
  });

  it('on an adopted transceiver the switch replaces the track on the transceiver in use', async () => {
    const devices = new FakeMediaDevices();
    const first = (await devices.getUserMedia({ audio: true })) as unknown as FakeMediaStream;
    let pc!: FakePeerConnection;
    const session = new WebRTCMediaSession(makeMediaConfiguration(), {
      createPeerConnection: (c) => {
        pc = new FakePeerConnection(c as unknown as Record<string, unknown>, { orphanOnRemoteOffer: true });
        return pc.asPC;
      },
      microphone: first.asStream,
      audioOutput: new FakeAudioOutput(),
      clock: new TestClock(),
      getReceiverCodecs: () => allCodecs,
      acquireMicrophone: (id) => devices.getUserMedia({ audio: id ? { deviceId: { exact: id } } : true }),
    });
    await session.createAnswer(makeSdp({ direction: 'sendrecv', ufrag: 'remote' }));
    const used = pc.transceivers[1] as FakeTransceiver;
    await session.setInputDevice('mic-headset');
    expect(used.sender.track).toBe(devices.streams[1]!.tracks[0]);
  });
});

describe('WebRTCMediaSession.setOutputDevice', () => {
  it('routes the remote audio through the output', async () => {
    const { session, output } = await setup();
    await session.setOutputDevice('spk-builtin');
    await session.setOutputDevice(null);
    expect(output.sinkIds).toEqual(['spk-builtin', null]);
  });

  it('rejects with outputUnsupported where the output cannot be redirected', async () => {
    const { session } = await setup({ output: new FakeAudioOutput(false) });
    await expect(session.setOutputDevice('spk-builtin')).rejects.toMatchObject({ kind: 'outputUnsupported' });
  });

  it('rejects with outputUnavailable when the browser refuses the device', async () => {
    const output = new FakeAudioOutput();
    output.sinkError = new Error('NotFoundError');
    const { session } = await setup({ output });
    await expect(session.setOutputDevice('gone')).rejects.toMatchObject({ kind: 'outputUnavailable' });
  });

  it('rejects closed after close', async () => {
    const { session } = await setup();
    await session.close();
    await expect(session.setOutputDevice(null)).rejects.toMatchObject({ kind: 'closed' });
  });

  it('applies a configured output device from the start; an unsupported one is logged, not fatal', async () => {
    const ok = await setup({ outputDeviceId: 'spk-builtin' });
    await tick();
    expect(ok.output.sinkIds).toEqual(['spk-builtin']);
    const logs: string[] = [];
    const bad = await setup({ output: new FakeAudioOutput(false), outputDeviceId: 'spk-builtin', log: (m) => logs.push(m) });
    await tick();
    expect(logs).toEqual(['the configured output device was not applied']);
    expect(bad.session.isICEConnected).toBe(false); // alive
  });
});

describe('WebRTCMediaFactory with devices', () => {
  function make(over: ConstructorParameters<typeof WebRTCMediaFactory>[0] = {}) {
    const devices = new FakeMediaDevices();
    const outputs: FakeAudioOutput[] = [];
    const pcs: FakePeerConnection[] = [];
    const f = new WebRTCMediaFactory({
      getUserMedia: (c) => devices.getUserMedia(c),
      createPeerConnection: (c) => {
        const pc = new FakePeerConnection(c as unknown as Record<string, unknown>);
        pcs.push(pc);
        return pc.asPC;
      },
      audioOutput: () => {
        const o = new FakeAudioOutput();
        outputs.push(o);
        return o;
      },
      clock: new TestClock(),
      getReceiverCodecs: () => allCodecs,
      ...over,
    });
    return { f, devices, outputs, pcs };
  }
  const processing = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };

  it('opens the configured microphone with deviceId exact at preflight and reuses it for the session', async () => {
    const { f, devices } = make({ inputDeviceId: 'mic-headset' });
    await f.preflight();
    await f.makeSession(makeMediaConfiguration());
    expect(devices.requests).toEqual([{ audio: { ...processing, deviceId: { exact: 'mic-headset' } } }]);
    expect(devices.streams[0]!.tracks[0]!.deviceId).toBe('mic-headset');
  });

  it('without a configured device it asks for the default, no deviceId', async () => {
    const { f, devices } = make();
    await f.makeSession(makeMediaConfiguration());
    expect(devices.requests).toEqual([{ audio: processing }]);
  });

  it('a configured microphone that is gone falls back to the system default, and the session reports the default', async () => {
    const logs: string[] = [];
    const { f, devices } = make({ inputDeviceId: 'unplugged', log: (m) => logs.push(m) });
    await f.preflight();
    const session = await f.makeSession(makeMediaConfiguration());
    expect(devices.requests).toEqual([{ audio: { ...processing, deviceId: { exact: 'unplugged' } } }, { audio: processing }]);
    expect(session.inputDeviceId).toBeNull();
    expect(logs.some((l) => l.includes('system default'))).toBe(true);
  });

  it('OverconstrainedError for the configured device falls back to the default too', async () => {
    const requests: MediaStreamConstraints[] = [];
    const { f } = make({
      inputDeviceId: 'x',
      getUserMedia: (c) => {
        requests.push(c);
        if (JSON.stringify(c).includes('exact')) return Promise.reject(Object.assign(new Error('c'), { name: 'OverconstrainedError' }));
        return Promise.resolve(new FakeMediaStream().asStream);
      },
    });
    await f.preflight();
    expect(requests).toHaveLength(2);
  });

  it('a refused or busy configured microphone is not replaced by another one', async () => {
    for (const [name, kind] of [['NotAllowedError', 'microphoneDenied'], ['NotReadableError', 'microphoneUnavailable']] as const) {
      const requests: MediaStreamConstraints[] = [];
      const { f } = make({
        inputDeviceId: 'x',
        getUserMedia: (c) => {
          requests.push(c);
          return Promise.reject(Object.assign(new Error('c'), { name }));
        },
      });
      await expect(f.preflight()).rejects.toMatchObject({ kind });
      expect(requests).toHaveLength(1);
    }
  });

  it('a session on the configured device reports it', async () => {
    const { f } = make({ inputDeviceId: 'mic-headset' });
    const session = await f.makeSession(makeMediaConfiguration());
    expect(session.inputDeviceId).toBe('mic-headset');
    await session.setInputDevice?.(null);
    expect(session.inputDeviceId).toBeNull();
  });

  it('a session from the factory switches microphone with the same processing constraints', async () => {
    const { f, devices } = make({ inputDeviceId: 'mic-builtin' });
    const session = await f.makeSession(makeMediaConfiguration());
    await session.setInputDevice?.('mic-headset');
    await session.setInputDevice?.(null);
    expect(devices.requests[1]).toEqual({ audio: { ...processing, deviceId: { exact: 'mic-headset' } } });
    expect(devices.requests[2]).toEqual({ audio: processing }); // null: the system default, not the configured one
    await session.close();
    expect(devices.streams.every((s) => s.tracks[0]!.stopped)).toBe(true);
  });

  it('passes the configured output device to the session', async () => {
    const { f, outputs } = make({ outputDeviceId: 'spk-builtin' });
    await f.makeSession(makeMediaConfiguration());
    await tick();
    expect(outputs[0]?.sinkIds).toEqual(['spk-builtin']);
  });
});
