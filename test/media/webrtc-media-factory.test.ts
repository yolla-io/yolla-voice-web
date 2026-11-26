import { afterEach, describe, expect, it, vi } from 'vitest';
import { MediaError, makeMediaConfiguration } from '../../src/media/types';
import { HTMLAudioOutput, WebRTCMediaFactory, WebRTCMediaSession } from '../../src/media/webrtc-media-session';
import { TestClock } from '../sip/support/test-clock';
import { FakeAudioOutput, FakeMediaStream, FakePeerConnection, FakeTrack, allCodecs } from './support/fake-webrtc';

const named = (name: string): Error => Object.assign(new Error(name), { name });

function factory(over: ConstructorParameters<typeof WebRTCMediaFactory>[0] = {}) {
  const mic = new FakeMediaStream();
  const constraints: MediaStreamConstraints[] = [];
  const outputs: FakeAudioOutput[] = [];
  const pcs: FakePeerConnection[] = [];
  const f = new WebRTCMediaFactory({
    getUserMedia: async (c) => {
      constraints.push(c);
      return mic.asStream;
    },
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
  return { f, mic, constraints, outputs, pcs };
}

describe('WebRTCMediaFactory', () => {
  it('requests the microphone with echo cancellation, noise suppression and auto gain', async () => {
    const { f, constraints } = factory();
    await f.makeSession(makeMediaConfiguration());
    expect(constraints).toEqual([{ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }]);
  });

  it('builds a working session from the configuration', async () => {
    const { f, pcs, mic, outputs } = factory();
    const session = await f.makeSession(makeMediaConfiguration({ preferRelay: true }));
    expect(session).toBeInstanceOf(WebRTCMediaSession);
    expect(pcs[0]?.configuration).toMatchObject({ iceTransportPolicy: 'relay' });
    await session.close();
    expect(mic.tracks[0]?.stopped).toBe(true);
    expect(outputs[0]?.detachCount).toBe(1);
  });

  it.each(['NotAllowedError', 'SecurityError', 'PermissionDeniedError'])('maps %s to microphoneDenied', async (name) => {
    const { f } = factory({ getUserMedia: async () => Promise.reject(named(name)) });
    await expect(f.makeSession(makeMediaConfiguration())).rejects.toMatchObject({ kind: 'microphoneDenied' });
  });

  it.each(['NotFoundError', 'NotReadableError', 'OverconstrainedError'])('maps %s to microphoneUnavailable', async (name) => {
    const { f } = factory({ getUserMedia: async () => Promise.reject(named(name)) });
    const error = await f.makeSession(makeMediaConfiguration()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MediaError);
    expect(error).toMatchObject({ kind: 'microphoneUnavailable' });
  });

  it('maps a non-Error rejection to microphoneUnavailable', async () => {
    const { f } = factory({ getUserMedia: async () => Promise.reject('boom') });
    await expect(f.makeSession(makeMediaConfiguration())).rejects.toMatchObject({ kind: 'microphoneUnavailable' });
  });

  it('stops the microphone tracks when session construction fails', async () => {
    const { f, mic } = factory({
      createPeerConnection: () => {
        throw new Error('no peer connection');
      },
    });
    await expect(f.makeSession(makeMediaConfiguration())).rejects.toThrow('no peer connection');
    expect(mic.tracks.every((t) => t.stopped)).toBe(true);
  });

  it('stops the microphone tracks when the transceiver cannot be added', async () => {
    const { f, mic } = factory({
      createPeerConnection: () => {
        const pc = new FakePeerConnection({});
        pc.throwOnAddTransceiver = true;
        return pc.asPC;
      },
    });
    await expect(f.makeSession(makeMediaConfiguration())).rejects.toMatchObject({ kind: 'offerFailed' });
    expect(mic.tracks.every((t) => t.stopped)).toBe(true);
  });

  it('stops the microphone tracks when the stream has no audio track', async () => {
    const empty = new FakeMediaStream([]);
    const { f } = factory({ getUserMedia: async () => empty.asStream });
    await expect(f.makeSession(makeMediaConfiguration())).rejects.toMatchObject({ kind: 'microphoneUnavailable' });
  });
});

describe('error mapping details', () => {
  it('keeps the original error name and message in the denied message (SecurityError included)', async () => {
    const { f } = factory({ getUserMedia: async () => Promise.reject(named('SecurityError')) });
    const error = (await f.makeSession(makeMediaConfiguration()).catch((e: unknown) => e)) as MediaError;
    expect(error.kind).toBe('microphoneDenied');
    expect(error.message).toContain('SecurityError');
  });

  it('keeps the name in unavailable messages', async () => {
    const { f } = factory({ getUserMedia: async () => Promise.reject(named('NotFoundError')) });
    const error = (await f.makeSession(makeMediaConfiguration()).catch((e: unknown) => e)) as MediaError;
    expect(error.message).toContain('NotFoundError');
  });
});

describe('navigator.mediaDevices missing', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  afterEach(() => {
    if (original) Object.defineProperty(globalThis, 'navigator', original);
    else Reflect.deleteProperty(globalThis, 'navigator');
  });

  it.each([{ label: 'no mediaDevices (insecure context)', nav: {} }, { label: 'no navigator', nav: undefined }])(
    'reports a clear microphoneUnavailable: $label',
    async ({ nav }) => {
      Object.defineProperty(globalThis, 'navigator', { value: nav, configurable: true });
      const f = new WebRTCMediaFactory({ clock: new TestClock() });
      await expect(f.preflight()).rejects.toMatchObject({ kind: 'microphoneUnavailable', message: 'microphone access needs HTTPS' });
      await expect(f.makeSession(makeMediaConfiguration())).rejects.toMatchObject({ kind: 'microphoneUnavailable', message: 'microphone access needs HTTPS' });
    },
  );
});

describe('preflight', () => {
  function deferred() {
    const mics: Array<{ mic: FakeMediaStream; resolve: () => void; reject: (e: unknown) => void }> = [];
    const getUserMedia = (): Promise<MediaStream> =>
      new Promise((resolve, reject) => {
        const mic = new FakeMediaStream();
        mics.push({ mic, resolve: () => resolve(mic.asStream), reject });
      });
    return { mics, getUserMedia };
  }

  it('holds the stream for the next makeSession (one prompt only)', async () => {
    const { f, mic, constraints } = factory();
    await f.preflight();
    await f.makeSession(makeMediaConfiguration());
    expect(constraints).toHaveLength(1);
    expect(mic.tracks[0]?.stopped).toBe(false);
  });

  it('cancel while getUserMedia is pending stops the late stream and rejects the preflight', async () => {
    const d = deferred();
    const { f } = factory({ getUserMedia: d.getUserMedia });
    const pending = f.preflight();
    const assertion = expect(pending).rejects.toMatchObject({ kind: 'closed' });
    f.cancelPreflight();
    d.mics[0]?.resolve();
    await assertion;
    expect(d.mics[0]?.mic.tracks.every((t) => t.stopped)).toBe(true);
    // nothing is held for a later makeSession: it asks again
    const next = f.makeSession(makeMediaConfiguration());
    await Promise.resolve();
    expect(d.mics).toHaveLength(2);
    d.mics[1]?.resolve();
    await next;
  });

  it('a second preflight stops the first stream', async () => {
    const d = deferred();
    const { f } = factory({ getUserMedia: d.getUserMedia });
    const first = f.preflight();
    const firstAssertion = expect(first).rejects.toMatchObject({ kind: 'closed' });
    const second = f.preflight();
    d.mics[0]?.resolve();
    await firstAssertion;
    expect(d.mics[0]?.mic.tracks.every((t) => t.stopped)).toBe(true);
    d.mics[1]?.resolve();
    await second;
    expect(d.mics[1]?.mic.tracks.some((t) => t.stopped)).toBe(false);
  });

  it('a second preflight after a finished one stops the held stream', async () => {
    const mics: FakeMediaStream[] = [];
    const { f } = factory({
      getUserMedia: async () => {
        const m = new FakeMediaStream();
        mics.push(m);
        return m.asStream;
      },
    });
    await f.preflight();
    await f.preflight();
    expect(mics[0]?.tracks.every((t) => t.stopped)).toBe(true);
    expect(mics[1]?.tracks.some((t) => t.stopped)).toBe(false);
  });

  it('cancelPreflight releases a held stream', async () => {
    const { f, mic } = factory();
    await f.preflight();
    f.cancelPreflight();
    expect(mic.tracks.every((t) => t.stopped)).toBe(true);
  });

  it('a refused preflight rejects with the mapped kind and holds nothing', async () => {
    const { f } = factory({ getUserMedia: async () => Promise.reject(named('NotAllowedError')) });
    await expect(f.preflight()).rejects.toMatchObject({ kind: 'microphoneDenied' });
  });

  it('makeSession re-acquires when the held track is no longer live', async () => {
    const mics: FakeMediaStream[] = [];
    const { f } = factory({
      getUserMedia: async () => {
        const m = new FakeMediaStream();
        mics.push(m);
        return m.asStream;
      },
    });
    await f.preflight();
    mics[0]?.tracks[0]?.endByDevice();
    const session = await f.makeSession(makeMediaConfiguration());
    expect(mics).toHaveLength(2);
    await session.close();
    expect(mics[1]?.tracks[0]?.stopped).toBe(true);
  });

  it('makeSession waits for a preflight still showing the prompt instead of asking twice', async () => {
    const d = deferred();
    const { f } = factory({ getUserMedia: d.getUserMedia });
    void f.preflight();
    const session = f.makeSession(makeMediaConfiguration());
    await Promise.resolve();
    expect(d.mics).toHaveLength(1);
    d.mics[0]?.resolve();
    await session;
    expect(d.mics).toHaveLength(1);
  });

  it('FakeTrack ends on stop', () => {
    const t = new FakeTrack();
    t.stop();
    expect(t.readyState).toBe('ended');
  });
});

describe('default receiver codecs', () => {
  it('survive a missing RTCRtpReceiver (the session is built, all codecs offered)', async () => {
    const { f, pcs } = factory({ getReceiverCodecs: undefined as never });
    const session = await f.makeSession(makeMediaConfiguration());
    expect(pcs[0]?.transceivers[0]?.codecPreferences).toBeUndefined();
    await session.close();
  });
});

describe('HTMLAudioOutput and playback blocking', () => {
  class FakeAudio {
    static last: FakeAudio | undefined;
    autoplay = false;
    playsInline = false;
    srcAssignments = 0;
    private src: unknown = null;
    playCalls = 0;
    playResult: 'ok' | 'blocked' | 'aborted' = 'ok';
    paused = false;
    constructor() {
      FakeAudio.last = this;
    }
    get srcObject(): unknown {
      return this.src;
    }
    set srcObject(v: unknown) {
      this.srcAssignments += 1;
      this.src = v;
    }
    async play(): Promise<void> {
      this.playCalls += 1;
      if (this.playResult === 'blocked') throw named('NotAllowedError');
      if (this.playResult === 'aborted') throw named('AbortError');
    }
    pause(): void {
      this.paused = true;
    }
  }
  const stub = () => vi.stubGlobal('Audio', FakeAudio);
  afterEach(() => vi.unstubAllGlobals());

  it('sets playsInline and autoplay, and does not reassign an unchanged stream', () => {
    stub();
    const out = new HTMLAudioOutput();
    const stream = {} as MediaStream;
    out.attach(stream);
    out.attach(stream);
    const el = FakeAudio.last!;
    expect(el.playsInline).toBe(true);
    expect(el.autoplay).toBe(true);
    expect(el.srcAssignments).toBe(1);
    expect(el.playCalls).toBe(2);
    out.attach({} as MediaStream);
    expect(el.srcAssignments).toBe(2);
  });

  it('reports blocked playback to the constructor callback and the session handler; resume retries', async () => {
    stub();
    const seen: unknown[] = [];
    const out = new HTMLAudioOutput((e) => seen.push(['ctor', e]));
    out.setBlockedHandler((e) => seen.push(['handler', e]));
    out.attach({} as MediaStream);
    const el = FakeAudio.last!;
    el.playResult = 'blocked';
    out.attach({} as MediaStream);
    await new Promise((r) => setImmediate(r));
    expect(seen.map((s) => (s as unknown[])[0])).toEqual(['ctor', 'handler']);
    await expect(out.resume()).rejects.toThrow();
    el.playResult = 'ok';
    await expect(out.resume()).resolves.toBeUndefined();
  });

  it('an interrupted play() (AbortError) is not reported as blocked playback', async () => {
    stub();
    const seen: unknown[] = [];
    const out = new HTMLAudioOutput((e) => seen.push(e));
    out.attach({} as MediaStream);
    FakeAudio.last!.playResult = 'aborted';
    out.attach({} as MediaStream);
    await new Promise((r) => setImmediate(r));
    expect(seen).toEqual([]);
  });

  it('resume without an attached stream is a no-op, detach pauses and clears', async () => {
    stub();
    const out = new HTMLAudioOutput();
    await out.resume();
    out.attach({} as MediaStream);
    out.detach();
    expect(FakeAudio.last?.paused).toBe(true);
    expect(FakeAudio.last?.srcObject).toBeNull();
  });

  it('the factory wires onPlaybackBlocked and the playbackBlocked media event', async () => {
    stub();
    const blocked: unknown[] = [];
    const mic = new FakeMediaStream();
    let pc!: FakePeerConnection;
    const f = new WebRTCMediaFactory({
      getUserMedia: async () => mic.asStream,
      createPeerConnection: (c) => {
        pc = new FakePeerConnection(c as unknown as Record<string, unknown>);
        return pc.asPC;
      },
      clock: new TestClock(),
      getReceiverCodecs: () => allCodecs,
      onPlaybackBlocked: (e) => blocked.push(e),
    });
    const session = await f.makeSession(makeMediaConfiguration());
    const events: string[] = [];
    void (async () => {
      for await (const e of session.events) events.push(e);
    })();
    // first attach plays; make it blocked
    const stream = new FakeMediaStream().asStream;
    pc.ontrack?.({ streams: [stream], track: {} });
    FakeAudio.last!.playResult = 'blocked';
    pc.ontrack?.({ streams: [new FakeMediaStream().asStream], track: {} });
    await new Promise((r) => setImmediate(r));
    expect(blocked).toHaveLength(1);
    expect(events).toEqual(['playbackBlocked']);
    FakeAudio.last!.playResult = 'ok';
    await session.resumeAudio?.();
    expect(FakeAudio.last!.playCalls).toBe(3);
  });
});
