import { describe, expect, it } from 'vitest';
import { type MediaEvent, makeMediaConfiguration } from '../../src/media/types';
import { WebRTCMediaSession } from '../../src/media/webrtc-media-session';
import { TestClock } from '../sip/support/test-clock';
import type { FakeTransceiver, codec } from './support/fake-webrtc';
import {
  FakeAudioOutput, FakeMediaStream, FakePeerConnection, type FakePeerConnectionOptions, allCodecs, makeSdp,
} from './support/fake-webrtc';

const tick = (): Promise<void> => new Promise((r) => setImmediate(r));

interface SetupOptions extends FakePeerConnectionOptions {
  config?: Parameters<typeof makeMediaConfiguration>[0];
  codecs?: () => ReturnType<typeof codec>[] | undefined;
}

function setup(opts: SetupOptions = {}) {
  const clock = new TestClock();
  const mic = new FakeMediaStream();
  const output = new FakeAudioOutput();
  const logs: string[] = [];
  let pc!: FakePeerConnection;
  const session = new WebRTCMediaSession(makeMediaConfiguration(opts.config), {
    createPeerConnection: (c) => {
      pc = new FakePeerConnection(c as unknown as Record<string, unknown>, opts);
      return pc.asPC;
    },
    microphone: mic.asStream,
    audioOutput: output,
    clock,
    getReceiverCodecs: opts.codecs ? (opts.codecs) : () => allCodecs,
    log: (m) => logs.push(m),
  });
  const events: MediaEvent[] = [];
  void (async () => {
    for await (const e of session.events) events.push(e);
  })();
  const transceiver = (): FakeTransceiver => pc.transceivers[0] as FakeTransceiver;
  return { session, pc, clock, mic, output, events, logs, transceiver, track: mic.tracks[0]! };
}

const offerSdp = (over: Parameters<typeof makeSdp>[0] = { direction: 'sendrecv' }): string => makeSdp({ ufrag: 'remote1', ...over });
const answerSdp = (direction = 'sendrecv', extra: Partial<Parameters<typeof makeSdp>[0]> = {}): string =>
  makeSdp({ direction, ufrag: 'remote1', ...extra });

async function connected(opts: SetupOptions = {}) {
  const s = setup(opts);
  await s.session.createOffer({ hold: false, iceRestart: false });
  await s.session.setRemoteAnswer(answerSdp(), false);
  return s;
}

describe('H2: selected candidate pair watcher', () => {
  it('is not installable at construction (sender.transport is null) and is installed after createOffer', async () => {
    const { session, transceiver, pc, events } = setup();
    expect(transceiver().sender.transport).toBeNull();
    expect(transceiver().iceTransport.onselectedcandidatepairchange).toBeNull();
    await session.createOffer({ hold: false, iceRestart: false });
    expect(transceiver().sender.transport).not.toBeNull();
    pc.setIce('connected');
    await tick();
    events.length = 0;
    transceiver().iceTransport.onselectedcandidatepairchange?.();
    await tick();
    expect(events).toEqual(['iceConnected']);
  });

  // Real Chrome (e2e): the first pair is selected while iceConnectionState is still `checking`.
  it('ignores a pair change while the link is not connected yet (checking), the state event reports it later', async () => {
    const s = await connected();
    s.pc.setIce('checking');
    await tick();
    s.transceiver().iceTransport.onselectedcandidatepairchange?.();
    await tick();
    expect(s.events).toEqual([]);
    expect(s.session.isICEConnected).toBe(false);
    s.pc.setIce('connected');
    await tick();
    expect(s.events).toEqual(['iceConnected']);
  });

  it('is installed after createAnswer', async () => {
    const { session, transceiver } = setup();
    await session.createAnswer(offerSdp());
    expect(transceiver().iceTransport.onselectedcandidatepairchange).toBeTypeOf('function');
  });

  it('is installed after setRemoteAnswer when the transport only appears then', async () => {
    const { session, transceiver } = setup();
    transceiver().hasTransport = false;
    await session.createOffer({ hold: false, iceRestart: false });
    expect(transceiver().iceTransport.onselectedcandidatepairchange).toBeNull();
    transceiver().hasTransport = true;
    await session.setRemoteAnswer(answerSdp(), false);
    expect(transceiver().iceTransport.onselectedcandidatepairchange).toBeTypeOf('function');
  });

  it('is idempotent: later descriptions keep the same handler', async () => {
    const s = await connected();
    const handler = s.transceiver().iceTransport.onselectedcandidatepairchange;
    expect(handler).toBeTypeOf('function');
    await s.session.createOffer({ hold: true, iceRestart: false });
    await s.session.setRemoteAnswer(answerSdp('recvonly', { ufrag: 'remote2' }), false);
    expect(s.transceiver().iceTransport.onselectedcandidatepairchange).toBe(handler);
  });

  it('is installed on the adopted transceiver', async () => {
    const { session, pc } = setup({ orphanOnRemoteOffer: true });
    await session.createAnswer(offerSdp());
    expect(pc.transceivers[1]?.iceTransport.onselectedcandidatepairchange).toBeTypeOf('function');
  });

  it('is cleared on close', async () => {
    const s = await connected();
    await s.session.close();
    expect(s.transceiver().iceTransport.onselectedcandidatepairchange).toBeNull();
  });

  it('works without sender.transport (Firefox): no crash, state events still report iceConnected', async () => {
    const { session, pc, events } = setup({ withTransport: false });
    await session.createOffer({ hold: false, iceRestart: false });
    await session.setRemoteAnswer(answerSdp(), false);
    pc.setIce('connected');
    await tick();
    expect(events).toEqual(['iceConnected']);
  });

  it('reports iceConnected after an ICE restart that passes through checking', async () => {
    const { pc, events } = setup();
    pc.setIce('connected');
    pc.setIce('checking');
    pc.setIce('connected');
    await tick();
    expect(events).toEqual(['iceConnected', 'iceConnected']);
  });

  it('the pair event is emitted even when the state already said connected', async () => {
    const s = await connected();
    s.pc.setIce('connected');
    s.transceiver().iceTransport.onselectedcandidatepairchange?.();
    await tick();
    expect(s.events).toEqual(['iceConnected', 'iceConnected']);
  });
});

describe('H3: DTMF', () => {
  it('waits for the tone buffer to drain before resolving', async () => {
    const { session, transceiver } = setup();
    transceiver().dtmf!.autoDrain = false;
    let done = false;
    void session.sendDTMF('12').then(() => (done = true));
    await tick();
    expect(transceiver().dtmf?.inserted).toEqual([{ tones: '12', duration: 160, gap: 70 }]);
    expect(done).toBe(false);
    transceiver().dtmf!.drain();
    await tick();
    expect(done).toBe(true);
  });

  it('serialises calls: the second insert waits for the first to drain (nothing is lost)', async () => {
    const { session, transceiver } = setup();
    const dtmf = transceiver().dtmf!;
    dtmf.autoDrain = false;
    const first = session.sendDTMF('1');
    const second = session.sendDTMF('2');
    await tick();
    expect(dtmf.inserted.map((i) => i.tones)).toEqual(['1']);
    dtmf.drain();
    await first;
    await tick();
    expect(dtmf.inserted.map((i) => i.tones)).toEqual(['1', '2']);
    dtmf.drain();
    await second;
  });

  it('a failed call does not block the next one', async () => {
    const { session, transceiver } = setup();
    const dtmf = transceiver().dtmf!;
    dtmf.throwOnInsert = true;
    await expect(session.sendDTMF('1')).rejects.toMatchObject({ kind: 'dtmfUnavailable' });
    dtmf.throwOnInsert = false;
    await session.sendDTMF('2');
    expect(dtmf.inserted.map((i) => i.tones)).toEqual(['2']);
  });

  it('resolves after a timeout derived from the digits when no tonechange arrives', async () => {
    const { session, transceiver, clock } = setup();
    transceiver().dtmf!.autoDrain = false;
    let done = false;
    void session.sendDTMF('123').then(() => (done = true));
    await clock.advance(3 * 230 + 400); // 690 ms of tones + less than the 500 ms margin
    expect(done).toBe(false);
    await clock.advance(200);
    expect(done).toBe(true);
  });

  it('counts a comma as a 2 s pause in the timeout', async () => {
    const { session, transceiver, clock } = setup();
    transceiver().dtmf!.autoDrain = false;
    let done = false;
    void session.sendDTMF('1,2').then(() => (done = true));
    await clock.advance(230 + 2000 + 230);
    expect(done).toBe(false);
    await clock.advance(600);
    expect(done).toBe(true);
  });

  it('accepts 0-9 A-D # * , case-insensitively and inserts upper case', async () => {
    const { session, transceiver } = setup();
    await session.sendDTMF('09aBcD#*,');
    expect(transceiver().dtmf?.inserted[0]?.tones).toBe('09ABCD#*,');
  });

  it.each(['x', '1 2', 'e', '', '12e', '+', '١'])('rejects %j with invalidDigits before touching the sender', async (digits) => {
    const { session, transceiver } = setup();
    await expect(session.sendDTMF(digits)).rejects.toMatchObject({ kind: 'invalidDigits' });
    expect(transceiver().dtmf?.inserted).toHaveLength(0);
  });

  it('invalid digits are not reported as dtmfUnavailable even without a sender', async () => {
    const { session } = setup({ withDtmf: false });
    await expect(session.sendDTMF('x')).rejects.toMatchObject({ kind: 'invalidDigits' });
    await expect(session.sendDTMF('1')).rejects.toMatchObject({ kind: 'dtmfUnavailable' });
  });

  it('closing the session rejects a pending call with closed', async () => {
    const { session, transceiver } = setup();
    transceiver().dtmf!.autoDrain = false;
    const pending = session.sendDTMF('1');
    await tick();
    await session.close();
    await expect(pending).rejects.toMatchObject({ kind: 'closed' });
  });
});

describe('M13: rollback from have-remote-offer', () => {
  it('a createAnswer failure rolls back so later offers still work', async () => {
    const { session, pc } = await connected();
    pc.failNextCreateAnswer = true;
    await expect(session.createAnswer(offerSdp({ direction: 'sendonly' }))).rejects.toMatchObject({ kind: 'answerFailed' });
    expect(pc.signalingState).toBe('stable');
    await session.createOffer({ hold: true, iceRestart: false });
  });

  it('a setLocalDescription(answer) failure rolls back as well', async () => {
    const { session, pc } = await connected();
    pc.failNextSetLocalAnswer = true;
    await expect(session.createAnswer(offerSdp({ direction: 'sendonly' }))).rejects.toMatchObject({ kind: 'answerFailed' });
    expect(pc.signalingState).toBe('stable');
    expect(pc.appliedLocal.some((d) => d.type === 'rollback')).toBe(true);
  });

  it('a failed setRemoteDescription(offer) in have-local-offer leaves our pending offer alone', async () => {
    const { session, pc } = await connected();
    await session.createOffer({ hold: true, iceRestart: false });
    pc.failNextSetRemote = 'offer';
    await expect(session.createAnswer(offerSdp())).rejects.toMatchObject({ kind: 'answerFailed' });
    expect(pc.signalingState).toBe('have-local-offer');
  });

  it('rollback() also rolls back have-remote-offer', async () => {
    const { session, pc } = await connected();
    await pc.setRemoteDescription({ type: 'offer', sdp: offerSdp() });
    expect(pc.signalingState).toBe('have-remote-offer');
    await session.rollback();
    expect(pc.signalingState).toBe('stable');
  });

  it('rollback() never rolls back have-remote-pranswer or stable', async () => {
    const { session, pc } = setup();
    await session.createOffer({ hold: false, iceRestart: false });
    await session.setRemoteAnswer(answerSdp(), true);
    expect(pc.signalingState).toBe('have-remote-pranswer');
    await session.rollback();
    expect(pc.signalingState).toBe('have-remote-pranswer');
    expect(pc.appliedLocal.filter((d) => d.type === 'rollback')).toHaveLength(0);
    const stable = await connected();
    await stable.session.rollback();
    expect(stable.pc.appliedLocal.filter((d) => d.type === 'rollback')).toHaveLength(0);
  });

  it('a remote offer that implicitly rolls back our offer restores the stale direction', async () => {
    const { session, transceiver } = await connected({ implicitRollback: true });
    await session.createOffer({ hold: true, iceRestart: false });
    expect(transceiver().direction).toBe('sendonly');
    await session.createAnswer(offerSdp());
    expect(transceiver().direction).toBe('sendrecv');
  });

  it('two offers in a row remember the original direction, and a failing offer restores it', async () => {
    const { session, pc, transceiver } = await connected();
    await session.createOffer({ hold: true, iceRestart: false });
    await session.createOffer({ hold: true, iceRestart: false });
    await session.rollback();
    expect(transceiver().direction).toBe('sendrecv');
    pc.failNextCreateOffer = true;
    await expect(session.createOffer({ hold: true, iceRestart: false })).rejects.toMatchObject({ kind: 'offerFailed' });
    expect(transceiver().direction).toBe('sendrecv');
  });
});

describe('M14: codec preferences', () => {
  it('whitelists opus and telephone-event: unknown and listed-before codecs are dropped', () => {
    const { transceiver } = setup({
      codecs: () => [...allCodecs, { mimeType: 'audio/FUTURE', clockRate: 1 }, { mimeType: 'audio/ISAC', clockRate: 1 }],
    });
    expect(transceiver().codecPreferences?.map((c) => c.mimeType)).toEqual(['audio/opus', 'audio/telephone-event']);
  });

  it('applies the same preferences to an adopted transceiver', async () => {
    const { session, pc } = setup({ orphanOnRemoteOffer: true });
    await session.createAnswer(offerSdp());
    expect(pc.transceivers[1]?.codecPreferences?.map((c) => c.mimeType)).toEqual(['audio/opus', 'audio/telephone-event']);
  });

  it('does not prefer a list without opus', () => {
    const { transceiver } = setup({ codecs: () => [{ mimeType: 'audio/telephone-event', clockRate: 8000 }, { mimeType: 'audio/PCMU', clockRate: 8000 }] });
    expect(transceiver().codecPreferences).toBeUndefined();
  });

  it('degrades gracefully when getCapabilities throws', async () => {
    const { session, transceiver, logs } = setup({
      codecs: () => {
        throw new Error('no capabilities');
      },
    });
    expect(transceiver().codecPreferences).toBeUndefined();
    expect(logs.some((l) => l.includes('codec'))).toBe(true);
    await session.createOffer({ hold: false, iceRestart: false }); // still works
  });

  it('degrades gracefully when setCodecPreferences throws', async () => {
    let throwing: FakeTransceiver | undefined;
    const clock = new TestClock();
    const pcs: FakePeerConnection[] = [];
    const session = new WebRTCMediaSession(makeMediaConfiguration(), {
      createPeerConnection: (c) => {
        const pc = new FakePeerConnection(c as unknown as Record<string, unknown>);
        const add = pc.addTransceiver.bind(pc);
        pc.addTransceiver = (track, init) => {
          const t = add(track, init);
          t.throwOnCodecPreferences = true;
          throwing = t;
          return t;
        };
        pcs.push(pc);
        return pc.asPC;
      },
      microphone: new FakeMediaStream().asStream,
      audioOutput: new FakeAudioOutput(),
      clock,
      getReceiverCodecs: () => allCodecs,
    });
    expect(throwing?.codecPreferences).toBeUndefined();
    await expect(session.createOffer({ hold: false, iceRestart: false })).resolves.toContain('m=audio');
  });

  it('degrades gracefully when setCodecPreferences is missing', async () => {
    const clock = new TestClock();
    const session = new WebRTCMediaSession(makeMediaConfiguration(), {
      createPeerConnection: (c) => {
        const pc = new FakePeerConnection(c as unknown as Record<string, unknown>);
        const add = pc.addTransceiver.bind(pc);
        pc.addTransceiver = (track, init) => {
          const t = add(track, init);
          (t as unknown as { setCodecPreferences: unknown }).setCodecPreferences = undefined;
          return t;
        };
        return pc.asPC;
      },
      microphone: new FakeMediaStream().asStream,
      audioOutput: new FakeAudioOutput(),
      clock,
      getReceiverCodecs: () => allCodecs,
    });
    await expect(session.createOffer({ hold: false, iceRestart: false })).resolves.toContain('m=audio');
  });

  it('awaits replaceTrack: a failure is logged and reported as answerFailed, our transceiver stays alive', async () => {
    const { session, pc, logs } = setup({ orphanOnRemoteOffer: true });
    // the orphan transceiver is created by the remote offer; make its replaceTrack fail
    const original = pc.setRemoteDescription.bind(pc);
    pc.setRemoteDescription = async (d) => {
      await original(d);
      const orphan = pc.transceivers[1];
      if (orphan) orphan.failReplaceTrack = true;
    };
    await expect(session.createAnswer(offerSdp())).rejects.toMatchObject({ kind: 'answerFailed' });
    expect(logs.some((l) => l.includes('replaceTrack'))).toBe(true);
    expect(pc.transceivers[0]?.stopped).toBe(false);
    expect(pc.signalingState).toBe('stable');
  });

  it('the track is on the adopted transceiver before the answer is created (awaited)', async () => {
    const { session, pc, track } = setup({ orphanOnRemoteOffer: true });
    await session.createAnswer(offerSdp());
    expect(pc.transceivers[1]?.replacedTracks).toEqual([track]);
    expect(pc.transceivers[0]?.stopped).toBe(true);
  });
});

describe('M15: gathering', () => {
  it('uses no polling: only the timeout timer is pending while waiting', async () => {
    const { session, clock } = setup({ gathering: 'manual' });
    void session.createOffer({ hold: false, iceRestart: false });
    await clock.settle();
    expect(clock.pendingSleepers).toBe(1);
  });

  it('resolves as soon as the gathering state event arrives', async () => {
    const { session, pc, clock } = setup({ gathering: 'manual' });
    let result: string | undefined;
    void session.createOffer({ hold: false, iceRestart: false }).then((s) => (result = s));
    await clock.settle();
    pc.beginGathering();
    pc.finishGathering();
    await tick();
    expect(result).toContain('a=candidate:');
  });

  it('close() aborts the wait with closed', async () => {
    const { session, clock } = setup({ gathering: 'manual' });
    const pending = session.createOffer({ hold: false, iceRestart: false });
    const assertion = expect(pending).rejects.toMatchObject({ kind: 'closed' });
    await clock.settle();
    await session.close();
    await assertion;
  });

  it('close() aborts createAnswer waiting for gathering with closed', async () => {
    const { session, clock } = setup({ gathering: 'manual' });
    const pending = session.createAnswer(offerSdp());
    const assertion = expect(pending).rejects.toMatchObject({ kind: 'closed' });
    await clock.settle();
    await session.close();
    await assertion;
  });

  it('accepts the current complete state when a restart starts no new round within the grace', async () => {
    const s = await connected();
    (s.pc.options as { gathering: string }).gathering = 'manual';
    let result: string | undefined;
    void s.session.createOffer({ hold: false, iceRestart: true }).then((x) => (result = x));
    await s.clock.advance(450);
    expect(result).toBeUndefined();
    await s.clock.advance(100); // 500 ms grace over, far below the 3 s timeout
    expect(result).toContain('a=candidate:');
  });

  it('does not use the grace when the state is not complete (waits for the timeout)', async () => {
    const s = await connected();
    (s.pc.options as { gathering: string }).gathering = 'manual';
    s.pc.iceGatheringState = 'gathering';
    let result: string | undefined;
    void s.session.createOffer({ hold: false, iceRestart: true }).then((x) => (result = x));
    await s.clock.advance(1000);
    expect(result).toBeUndefined();
    await s.clock.advance(2100);
    expect(result).toBeDefined();
  });

  it('keeps the 3 s default timeout', async () => {
    const { session, clock } = setup({ gathering: 'manual' });
    let result: string | undefined;
    void session.createOffer({ hold: false, iceRestart: false }).then((s) => (result = s));
    await clock.advance(2900);
    expect(result).toBeUndefined();
    await clock.advance(200);
    expect(result).toBeDefined();
  });
});

describe('M16: connectionState', () => {
  it('connectionState failed raises iceFailed even when ICE says connected', async () => {
    const { pc, events } = setup({ withConnectionState: true });
    pc.setIce('connected');
    pc.setConnectionState('connected');
    pc.setConnectionState('failed');
    await tick();
    expect(events).toEqual(['iceConnected', 'iceFailed']);
  });

  it('connectionState disconnected is handled like ICE disconnected, then recovers', async () => {
    const { pc, events, session } = setup({ withConnectionState: true });
    pc.setIce('connected');
    pc.setConnectionState('connected');
    pc.setConnectionState('disconnected');
    expect(session.isICEConnected).toBe(false);
    pc.setConnectionState('connected');
    await tick();
    expect(events).toEqual(['iceConnected', 'iceDisconnected', 'iceConnected']);
  });

  it('is not connected while DTLS is still connecting', async () => {
    const { pc, events, session } = setup({ withConnectionState: true });
    pc.setConnectionState('connecting');
    pc.setIce('connected');
    expect(session.isICEConnected).toBe(false);
    pc.setConnectionState('connected');
    expect(session.isICEConnected).toBe(true);
    await tick();
    expect(events).toEqual(['iceConnected']);
  });

  it('does not double-fire for connected + completed or for both state properties', async () => {
    const { pc, events } = setup({ withConnectionState: true });
    pc.setConnectionState('connected');
    pc.setIce('connected');
    pc.setIce('completed');
    pc.setConnectionState('connected');
    await tick();
    expect(events).toEqual(['iceConnected']);
  });

  it('works on browsers without connectionState', async () => {
    const { pc, events } = setup();
    expect(pc.connectionState).toBeUndefined();
    pc.setIce('connected');
    pc.setIce('completed');
    await tick();
    expect(events).toEqual(['iceConnected']);
  });

  it('ignores connectionstatechange after close', async () => {
    const { pc, session, events } = setup({ withConnectionState: true });
    await session.close();
    pc.setConnectionState('failed');
    await tick();
    expect(events).toEqual(['closed']);
  });
});

describe('M17: microphone track events', () => {
  it('reports ended, mute and unmute', async () => {
    const { track, events } = setup();
    track.onmute?.();
    track.onunmute?.();
    track.endByDevice();
    await tick();
    expect(events).toEqual(['microphoneMuted', 'microphoneUnmuted', 'microphoneEnded']);
  });

  it('clears the handlers on close and stays quiet afterwards', async () => {
    const { session, track, events } = setup();
    await session.close();
    expect(track.onended).toBeNull();
    expect(track.onmute).toBeNull();
    expect(track.onunmute).toBeNull();
    track.onmute?.();
    await tick();
    expect(events).toEqual(['closed']);
  });
});

describe('M19: stats', () => {
  it('selects the pair of the transport (selectedCandidatePairId) over other nominated pairs', async () => {
    const { session, pc } = setup();
    pc.statsEntries = {
      t: { type: 'transport', selectedCandidatePairId: 'new' },
      old: { type: 'candidate-pair', nominated: true, state: 'succeeded', localCandidateId: 'l-old', currentRoundTripTime: 0.9 },
      new: { type: 'candidate-pair', nominated: true, state: 'succeeded', localCandidateId: 'l-new', currentRoundTripTime: 0.03 },
      'l-old': { type: 'local-candidate', candidateType: 'host' },
      'l-new': { type: 'local-candidate', candidateType: 'relay' },
    };
    const stats = await session.stats();
    expect(stats.candidateType).toBe('relay');
    expect(stats.rttMs).toBeCloseTo(30);
  });

  it('falls back to the selected flag (Firefox)', async () => {
    const { session, pc } = setup();
    pc.statsEntries = {
      a: { type: 'candidate-pair', nominated: true, state: 'succeeded', localCandidateId: 'la' },
      b: { type: 'candidate-pair', selected: true, localCandidateId: 'lb' },
      la: { type: 'local-candidate', candidateType: 'host' },
      lb: { type: 'local-candidate', candidateType: 'srflx' },
    };
    expect((await session.stats()).candidateType).toBe('srflx');
  });

  it('falls back to nominated and succeeded; a nominated pair that is not succeeded is ignored', async () => {
    const { session, pc } = setup();
    pc.statsEntries = {
      a: { type: 'candidate-pair', nominated: true, state: 'failed', localCandidateId: 'la' },
      b: { type: 'candidate-pair', nominated: true, state: 'succeeded', localCandidateId: 'lb' },
      la: { type: 'local-candidate', candidateType: 'host' },
      lb: { type: 'local-candidate', candidateType: 'prflx' },
    };
    expect((await session.stats()).candidateType).toBe('prflx');
    pc.statsEntries = { a: pc.statsEntries['a']!, la: pc.statsEntries['la']! };
    expect((await session.stats()).candidateType).toBeUndefined();
  });

  it('ignores a transport whose pair id is unknown and falls back', async () => {
    const { session, pc } = setup();
    pc.statsEntries = {
      t: { type: 'transport', selectedCandidatePairId: 'gone' },
      b: { type: 'candidate-pair', nominated: true, state: 'succeeded', localCandidateId: 'lb' },
      lb: { type: 'local-candidate', candidateType: 'host' },
    };
    expect((await session.stats()).candidateType).toBe('host');
  });

  it('ignores non-audio remote-inbound-rtp for the round trip time', async () => {
    const { session, pc } = setup();
    pc.statsEntries = {
      v: { type: 'remote-inbound-rtp', kind: 'video', roundTripTime: 0.9 },
      a: { type: 'remote-inbound-rtp', kind: 'audio', roundTripTime: 0.04 },
    };
    expect((await session.stats()).rttMs).toBeCloseTo(40);
    pc.statsEntries = { v: { type: 'remote-inbound-rtp', kind: 'video', roundTripTime: 0.9 } };
    expect((await session.stats()).rttMs).toBeUndefined();
  });

  it('repeats the last stats when getStats fails once (no false loss spike in the next interval)', async () => {
    const { session, pc } = setup();
    pc.statsEntries = { r: { type: 'inbound-rtp', kind: 'audio', packetsReceived: 500, packetsLost: 2, bytesReceived: 9000 } };
    const good = await session.stats();
    expect(good.packetsReceived).toBe(500);
    pc.failGetStats = true;
    expect(await session.stats()).toEqual(good);
  });

  it('returns empty stats when getStats throws (closed peer connection)', async () => {
    const { session, pc } = setup();
    pc.failGetStats = true;
    expect(await session.stats()).toEqual({ packetsSent: 0, packetsReceived: 0, packetsLost: 0, bytesReceived: 0 });
  });
});

describe('provisional answers', () => {
  it('a rejected provisional answer is logged and ignored; the final answer then completes', async () => {
    const { session, pc, logs } = setup();
    await session.createOffer({ hold: false, iceRestart: false });
    pc.failNextSetRemote = 'pranswer';
    await expect(session.setRemoteAnswer(answerSdp(), true)).resolves.toBeUndefined();
    expect(logs.some((l) => l.includes('provisional'))).toBe(true);
    await session.setRemoteAnswer(answerSdp(), false);
    expect(pc.signalingState).toBe('stable');
  });

  it('a final answer failure still rejects', async () => {
    const { session, pc } = setup();
    await session.createOffer({ hold: false, iceRestart: false });
    pc.failNextSetRemote = 'answer';
    await expect(session.setRemoteAnswer(answerSdp(), false)).rejects.toMatchObject({ kind: 'invalidRemoteSDP' });
  });

  it('a late provisional answer in stable is ignored without touching the peer connection', async () => {
    const { session, pc } = await connected();
    const applied = pc.appliedRemote.length;
    await expect(session.setRemoteAnswer(answerSdp(), true)).resolves.toBeUndefined();
    expect(pc.appliedRemote).toHaveLength(applied);
    expect(pc.signalingState).toBe('stable');
  });

  it('a provisional answer in have-remote-pranswer is applied again (updated early media)', async () => {
    const { session, pc } = setup();
    await session.createOffer({ hold: false, iceRestart: false });
    await session.setRemoteAnswer(answerSdp(), true);
    await session.setRemoteAnswer(answerSdp(), true);
    expect(pc.appliedRemote.filter((d) => d.type === 'pranswer')).toHaveLength(2);
  });
});

describe('audio output', () => {
  it('emits playbackBlocked when the output reports blocked playback', async () => {
    const { output, events } = setup();
    output.block();
    await tick();
    expect(events).toEqual(['playbackBlocked']);
  });

  it('does not emit playbackBlocked after close', async () => {
    const { output, events, session } = setup();
    await session.close();
    output.block();
    await tick();
    expect(events).toEqual(['closed']);
  });

  it('resumeAudio retries playback through the output', async () => {
    const { session, output } = setup();
    await session.resumeAudio?.();
    expect(output.resumeCalls).toBe(1);
  });

  it('resumeAudio rejects while playback is still blocked', async () => {
    const { session, output } = setup();
    output.stillBlocked = true;
    await expect(session.resumeAudio?.()).rejects.toThrow();
  });

  it('resumeAudio after close is a no-op', async () => {
    const { session, output } = setup();
    await session.close();
    await session.resumeAudio?.();
    expect(output.resumeCalls).toBe(0);
  });
});
