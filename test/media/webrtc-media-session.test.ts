import { describe, expect, it } from 'vitest';
import { MediaError, type MediaEvent, makeMediaConfiguration } from '../../src/media/types';
import { WebRTCMediaSession } from '../../src/media/webrtc-media-session';
import { TestClock } from '../sip/support/test-clock';
import type { FakeTransceiver, codec} from './support/fake-webrtc';
import {
  FakeAudioOutput, FakeMediaStream, FakePeerConnection, type FakePeerConnectionOptions, allCodecs, makeSdp,
} from './support/fake-webrtc';

const tick = (): Promise<void> => new Promise((r) => setImmediate(r));

function setup(opts: FakePeerConnectionOptions & { config?: Parameters<typeof makeMediaConfiguration>[0]; codecs?: ReturnType<typeof codec>[] | undefined } = {}) {
  const clock = new TestClock();
  const mic = new FakeMediaStream();
  const output = new FakeAudioOutput();
  const configs: RTCConfiguration[] = [];
  let pc!: FakePeerConnection;
  const session = new WebRTCMediaSession(makeMediaConfiguration(opts.config), {
    createPeerConnection: (c) => {
      configs.push(c);
      pc = new FakePeerConnection(c as unknown as Record<string, unknown>, opts);
      return pc.asPC;
    },
    microphone: mic.asStream,
    audioOutput: output,
    clock,
    getReceiverCodecs: () => ('codecs' in opts ? (opts.codecs) : (allCodecs)),
  });
  const events: MediaEvent[] = [];
  void (async () => {
    for await (const e of session.events) events.push(e);
  })();
  const transceiver = (): FakeTransceiver => pc.transceivers[0] as FakeTransceiver;
  return { session, pc, clock, mic, output, configs, events, transceiver, track: mic.tracks[0]! };
}

/** Answer from a remote peer for a local offer. */
const answerSdp = (direction = 'sendrecv', extra: Parameters<typeof makeSdp>[0] extends infer T ? Partial<T> : never = {}): string =>
  makeSdp({ direction, ufrag: 'remote1', ...extra });

async function connected(opts: Parameters<typeof setup>[0] = {}) {
  const s = setup(opts);
  await s.session.createOffer({ hold: false, iceRestart: false });
  await s.session.setRemoteAnswer(answerSdp(), false);
  return s;
}

describe('configuration', () => {
  it('uses max-bundle, require rtcp-mux and all transports by default', () => {
    const { configs } = setup();
    expect(configs[0]).toMatchObject({ bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require', iceTransportPolicy: 'all', iceServers: [] });
  });

  it('uses relay transport when preferRelay', () => {
    expect(setup({ config: { preferRelay: true } }).configs[0]?.iceTransportPolicy).toBe('relay');
  });

  it('maps ice servers and omits undefined credentials', () => {
    const { configs } = setup({
      config: {
        iceServers: [
          { urls: ['stun:a'] },
          { urls: ['turn:b', 'turns:b'], username: 'u', credential: 'c' },
          { urls: ['turn:c'], username: 'only-user', credential: undefined },
        ],
      },
    });
    const servers = configs[0]?.iceServers ?? [];
    expect(servers[0]).toStrictEqual({ urls: ['stun:a'] });
    expect(servers[1]).toStrictEqual({ urls: ['turn:b', 'turns:b'], username: 'u', credential: 'c' });
    expect(servers[2]).toStrictEqual({ urls: ['turn:c'], username: 'only-user' });
    expect('credential' in (servers[2] as object)).toBe(false);
  });

  it('adds one sendrecv audio transceiver carrying the microphone track and stream', () => {
    const { pc, mic, track } = setup();
    expect(pc.addTransceiverCalls).toHaveLength(1);
    expect(pc.addTransceiverCalls[0]?.track).toBe(track);
    expect(pc.addTransceiverCalls[0]?.init).toMatchObject({ direction: 'sendrecv', streams: [mic] });
  });

  it('throws microphoneUnavailable when the stream has no audio track', () => {
    expect(
      () =>
        new WebRTCMediaSession(makeMediaConfiguration(), {
          createPeerConnection: () => new FakePeerConnection({}).asPC,
          microphone: new FakeMediaStream([]).asStream,
          audioOutput: new FakeAudioOutput(),
          clock: new TestClock(),
          getReceiverCodecs: () => undefined,
        }),
    ).toThrowError(expect.objectContaining({ kind: 'microphoneUnavailable' }));
  });

  it('closes the peer connection and throws offerFailed when the transceiver cannot be added', () => {
    let pc!: FakePeerConnection;
    try {
      new WebRTCMediaSession(makeMediaConfiguration(), {
        createPeerConnection: () => {
          pc = new FakePeerConnection({});
          pc.throwOnAddTransceiver = true;
          return pc.asPC;
        },
        microphone: new FakeMediaStream().asStream,
        audioOutput: new FakeAudioOutput(),
        clock: new TestClock(),
        getReceiverCodecs: () => undefined,
      });
      expect.unreachable();
    } catch (e) {
      expect(e).toMatchObject({ kind: 'offerFailed' });
    }
    expect(pc.closeCount).toBe(1);
  });
});

describe('codec preferences', () => {
  it('keeps Opus and telephone-event and drops g722/pcmu/pcma/cn/red', () => {
    const { transceiver } = setup();
    expect(transceiver().codecPreferences?.map((c) => c.mimeType)).toEqual(['audio/opus', 'audio/telephone-event']);
  });

  it('does not set preferences when the platform reports no codecs', () => {
    expect(setup({ codecs: undefined }).transceiver().codecPreferences).toBeUndefined();
    expect(setup({ codecs: [] }).transceiver().codecPreferences).toBeUndefined();
  });
});

describe('createOffer', () => {
  it('creates a sendrecv offer with candidates and no ICE restart flag', async () => {
    const { session, pc } = setup();
    const offer = await session.createOffer({ hold: false, iceRestart: false });
    expect(offer).toContain('a=sendrecv');
    expect(offer).toContain('a=candidate:');
    expect(pc.offerOptions[0]).toBeUndefined();
    expect(pc.signalingState).toBe('have-local-offer');
  });

  it('offers sendonly for hold', async () => {
    const { session, transceiver } = await connected();
    const hold = await session.createOffer({ hold: true, iceRestart: false });
    expect(hold).toContain('a=sendonly');
    expect(transceiver().direction).toBe('sendonly');
  });

  it('passes the ICE restart flag and the restart offer has a new ufrag and candidates', async () => {
    const { session, pc } = await connected();
    const first = pc.localDescription?.sdp ?? '';
    const restart = await session.createOffer({ hold: false, iceRestart: true });
    expect(pc.offerOptions[1]).toEqual({ iceRestart: true });
    expect(restart).toContain('a=candidate:');
    expect(restart).toContain('a=sendrecv');
    expect(/ice-ufrag:(\S+)/.exec(restart)?.[1]).not.toBe(/ice-ufrag:(\S+)/.exec(first)?.[1]);
  });

  it('waits for gathering to complete before returning the first offer', async () => {
    const { session, pc, clock } = setup({ gathering: 'manual' });
    let result: string | undefined;
    void session.createOffer({ hold: false, iceRestart: false }).then((s) => (result = s));
    await clock.advance(200);
    expect(result).toBeUndefined();
    pc.beginGathering();
    await clock.advance(100);
    expect(result).toBeUndefined();
    pc.finishGathering();
    await clock.advance(20);
    expect(result).toContain('a=candidate:');
  });

  it('does not accept a stale complete state from the previous round for the first offer', async () => {
    const { session, pc, clock } = setup({ gathering: 'manual' });
    pc.iceGatheringState = 'complete';
    let result: string | undefined;
    void session.createOffer({ hold: false, iceRestart: false }).then((s) => (result = s));
    await clock.advance(500);
    expect(result).toBeUndefined();
    pc.beginGathering();
    pc.finishGathering();
    await clock.advance(20);
    expect(result).toContain('a=candidate:');
  });

  it('waits for a new gathering round on ICE restart even when the state still reads complete', async () => {
    const s = await connected(); // first round ran in auto mode; then switch to manual
    const roundsStart = s.pc.iceGatheringState;
    expect(roundsStart).toBe('complete');
    (s.pc.options as { gathering: string }).gathering = 'manual';
    expect(s.pc.iceGatheringState).toBe('complete');
    let result: string | undefined;
    void s.session.createOffer({ hold: false, iceRestart: true }).then((x) => (result = x));
    await s.clock.advance(400); // inside the 500 ms restart grace: a stale `complete` is still not accepted
    expect(result).toBeUndefined();
    s.pc.beginGathering();
    await s.clock.advance(100);
    expect(result).toBeUndefined();
    s.pc.finishGathering();
    await s.clock.advance(20);
    expect(result).toContain('a=candidate:');
  });

  it('returns immediately for a plain re-offer (no new gathering round needed)', async () => {
    const s = await connected();
    (s.pc.options as { gathering: string }).gathering = 'manual';
    const offer = await s.session.createOffer({ hold: true, iceRestart: false });
    expect(offer).toContain('a=sendonly');
    expect(offer).toContain('a=candidate:');
  });

  it('returns the SDP anyway when gathering times out', async () => {
    const { session, clock } = setup({ gathering: 'manual', config: { gatheringTimeout: 1000 } });
    let result: string | undefined;
    void session.createOffer({ hold: false, iceRestart: false }).then((s) => (result = s));
    await clock.advance(900);
    expect(result).toBeUndefined();
    await clock.advance(200);
    expect(result).toBeDefined();
    expect(result).not.toContain('a=candidate:');
  });

  it('maps createOffer failures to offerFailed', async () => {
    const { session, pc } = setup();
    pc.failNextCreateOffer = true;
    await expect(session.createOffer({ hold: false, iceRestart: false })).rejects.toMatchObject({ kind: 'offerFailed' });
  });
});

describe('setRemoteAnswer', () => {
  it('applies a final answer as answer and reaches stable', async () => {
    const { session, pc } = setup();
    await session.createOffer({ hold: false, iceRestart: false });
    await session.setRemoteAnswer(answerSdp(), false);
    expect(pc.appliedRemote.at(-1)?.type).toBe('answer');
    expect(pc.signalingState).toBe('stable');
  });

  it('applies a provisional answer as pranswer', async () => {
    const { session, pc } = setup();
    await session.createOffer({ hold: false, iceRestart: false });
    await session.setRemoteAnswer(answerSdp(), true);
    expect(pc.appliedRemote.at(-1)?.type).toBe('pranswer');
    expect(pc.signalingState).toBe('have-remote-pranswer');
  });

  it('applies the same SDP as final after a provisional answer and reaches stable', async () => {
    const { session, pc } = setup();
    await session.createOffer({ hold: false, iceRestart: false });
    const sdp = answerSdp();
    await session.setRemoteAnswer(sdp, true);
    await session.setRemoteAnswer(sdp, false);
    expect(pc.signalingState).toBe('stable');
    await session.createOffer({ hold: true, iceRestart: false }); // would throw in have-remote-pranswer
  });

  it('ignores a duplicate final answer', async () => {
    const { session, pc } = setup();
    await session.createOffer({ hold: false, iceRestart: false });
    const sdp = answerSdp();
    await session.setRemoteAnswer(sdp, false);
    await session.setRemoteAnswer(sdp, false);
    expect(pc.appliedRemote).toHaveLength(1);
  });

  it('rejects an answer without audio as invalidRemoteSDP', async () => {
    const { session, pc } = setup();
    await session.createOffer({ hold: false, iceRestart: false });
    await expect(session.setRemoteAnswer(answerSdp('sendrecv', { media: 'video' }), false)).rejects.toMatchObject({ kind: 'invalidRemoteSDP' });
    expect(pc.appliedRemote).toHaveLength(0);
  });

  it('maps setRemoteDescription failures to invalidRemoteSDP', async () => {
    const { session } = setup();
    // no local offer: answer in stable is a state error
    await expect(session.setRemoteAnswer(answerSdp(), false)).rejects.toMatchObject({ kind: 'invalidRemoteSDP' });
  });

  it('restores BUNDLE group and mid for an answer that lacks them before applying it', async () => {
    const { session, pc } = setup();
    await session.createOffer({ hold: false, iceRestart: false });
    const stripped = answerSdp('sendrecv', { bundle: false, mid: false });
    expect(stripped).not.toContain('BUNDLE');
    await session.setRemoteAnswer(stripped, false);
    const applied = pc.appliedRemote.at(-1)?.sdp ?? '';
    expect(applied).toContain('a=group:BUNDLE 0');
    expect(applied).toContain('a=mid:0');
    expect(pc.signalingState).toBe('stable');
  });

  it('leaves an answer that already has the BUNDLE group untouched', async () => {
    const { session, pc } = setup();
    await session.createOffer({ hold: false, iceRestart: false });
    const sdp = answerSdp();
    await session.setRemoteAnswer(sdp, false);
    expect(pc.appliedRemote.at(-1)?.sdp).toBe(sdp);
  });
});

describe('rollback', () => {
  it('rolls back a local offer, restores the direction and allows a remote offer', async () => {
    const { session, pc, transceiver } = await connected();
    const hold = await session.createOffer({ hold: true, iceRestart: false });
    expect(hold).toContain('a=sendonly');
    expect(pc.signalingState).toBe('have-local-offer');
    await session.rollback();
    expect(pc.signalingState).toBe('stable');
    expect(transceiver().direction).toBe('sendrecv');
    const answer = await session.createAnswer(makeSdp({ direction: 'sendrecv', ufrag: 'remote1' }));
    expect(answer).toContain('a=sendrecv');
  });

  it('restores the local offer state of the previous description', async () => {
    const { session, pc } = await connected();
    const before = pc.localDescription?.sdp;
    await session.createOffer({ hold: true, iceRestart: false });
    await session.rollback();
    expect(pc.localDescription?.sdp).toBe(before);
  });

  it('only restores the direction when the offer was already answered', async () => {
    const { session, pc, transceiver } = await connected();
    await session.createOffer({ hold: true, iceRestart: false });
    await session.setRemoteAnswer(answerSdp('recvonly', { ufrag: 'remote2' }), false);
    await session.rollback(); // direction retained: the final answer cleared the saved direction
    expect(pc.appliedLocal.some((d) => d.type === 'rollback')).toBe(false);
    expect(transceiver().direction).toBe('sendonly');
  });

  it('is a no-op after close', async () => {
    const { session } = await connected();
    await session.close();
    await expect(session.rollback()).resolves.toBeUndefined();
  });
});

describe('createAnswer', () => {
  it('answers a remote offer with candidates', async () => {
    const { session, pc } = setup();
    const answer = await session.createAnswer(makeSdp({ direction: 'sendrecv', ufrag: 'r1' }));
    expect(answer).toContain('a=sendrecv');
    expect(answer).toContain('a=candidate:');
    expect(pc.signalingState).toBe('stable');
    expect(pc.appliedRemote[0]?.type).toBe('offer');
  });

  it('answers a sendonly (hold) offer as recvonly', async () => {
    const { session } = await connected();
    const answer = await session.createAnswer(makeSdp({ direction: 'sendonly', ufrag: 'remote1' }));
    expect(answer).toContain('a=recvonly');
  });

  it('rejects an offer without audio as invalidRemoteSDP', async () => {
    const { session, pc } = setup();
    await expect(session.createAnswer(makeSdp({ direction: 'sendrecv', media: 'video' }))).rejects.toMatchObject({ kind: 'invalidRemoteSDP' });
    expect(pc.appliedRemote).toHaveLength(0);
  });

  it('maps failures to answerFailed (remote offer in have-local-offer)', async () => {
    const { session } = setup();
    await session.createOffer({ hold: false, iceRestart: false });
    await expect(session.createAnswer(makeSdp({ direction: 'sendrecv' }))).rejects.toMatchObject({ kind: 'answerFailed' });
  });

  it('adopts the associated transceiver when answering before offering', async () => {
    const { session, pc, track } = setup({ orphanOnRemoteOffer: true });
    const own = pc.transceivers[0]!;
    const answer = await session.createAnswer(makeSdp({ direction: 'sendrecv', ufrag: 'r1' }));
    const adopted = pc.transceivers[1]!;
    expect(own.stopped).toBe(true);
    expect(adopted.replacedTracks).toEqual([track]);
    expect(adopted.direction).toBe('sendrecv');
    expect(answer).toContain('a=sendrecv');
    // later operations use the adopted transceiver
    await session.sendDTMF('5');
    expect(adopted.dtmf?.inserted).toHaveLength(1);
    expect(own.dtmf?.inserted).toHaveLength(0);
  });

  it('does not adopt anything when our transceiver was associated', async () => {
    const { session, pc } = setup();
    await session.createAnswer(makeSdp({ direction: 'sendrecv' }));
    expect(pc.transceivers).toHaveLength(1);
    expect(pc.transceivers[0]?.stopped).toBe(false);
  });

  it('moves the selected-pair watcher to the adopted transceiver', async () => {
    const { session, pc, events } = setup({ orphanOnRemoteOffer: true });
    await session.createAnswer(makeSdp({ direction: 'sendrecv' }));
    pc.setIce('connected'); // a pair change only counts on a link that is connected
    await tick();
    events.length = 0;
    pc.transceivers[1]?.iceTransport.onselectedcandidatepairchange?.();
    await tick();
    expect(events).toContain('iceConnected');
  });

  it('waits for a new gathering round when the remote ufrag changed (restart)', async () => {
    const s = await connected();
    (s.pc.options as { gathering: string }).gathering = 'manual';
    let result: string | undefined;
    void s.session.createAnswer(makeSdp({ direction: 'sendrecv', ufrag: 'remote-restarted' })).then((x) => (result = x));
    await s.clock.advance(400); // inside the 500 ms restart grace
    expect(result).toBeUndefined();
    s.pc.beginGathering();
    s.pc.finishGathering();
    await s.clock.advance(20);
    expect(result).toContain('a=candidate:');
  });

  it('answers immediately when the remote ufrag is unchanged', async () => {
    const s = await connected();
    (s.pc.options as { gathering: string }).gathering = 'manual';
    const answer = await s.session.createAnswer(makeSdp({ direction: 'sendonly', ufrag: 'remote1' }));
    expect(answer).toContain('a=recvonly');
  });
});

describe('DTMF', () => {
  it('inserts digits with 160 ms duration and 70 ms gap', async () => {
    const { session, transceiver } = setup();
    await session.sendDTMF('1#');
    expect(transceiver().dtmf?.inserted).toEqual([{ tones: '1#', duration: 160, gap: 70 }]);
  });

  it('is unavailable without a dtmf sender', async () => {
    const { session } = setup({ withDtmf: false });
    await expect(session.sendDTMF('1')).rejects.toMatchObject({ kind: 'dtmfUnavailable' });
  });

  it('is unavailable when canInsertDTMF is false', async () => {
    const { session, transceiver } = setup();
    transceiver().dtmf!.canInsertDTMF = false;
    await expect(session.sendDTMF('1')).rejects.toMatchObject({ kind: 'dtmfUnavailable' });
  });

  it('waits for the connection to come up when DTMF is not ready yet, then sends', async () => {
    const { session, transceiver, pc, clock } = setup({ withConnectionState: true });
    pc.setConnectionState('connecting');
    transceiver().dtmf!.canInsertDTMF = false;
    const sent = session.sendDTMF('5');
    await clock.advance(200);
    expect(transceiver().dtmf?.inserted).toEqual([]);
    pc.setConnectionState('connected');
    transceiver().dtmf!.canInsertDTMF = true;
    await clock.advance(100);
    expect(transceiver().dtmf?.inserted).toEqual([{ tones: '5', duration: 160, gap: 70 }]);
    await expect(sent).resolves.toBeUndefined(); // the fake drains the tone buffer on its own
  });

  it('gives up with dtmfUnavailable when the connection does not come up in time', async () => {
    const { session, transceiver, pc, clock } = setup({ withConnectionState: true });
    pc.setConnectionState('connecting');
    transceiver().dtmf!.canInsertDTMF = false;
    const sent = session.sendDTMF('5').then(() => 'ok', (e: { kind?: string }) => e.kind);
    await clock.advance(5100);
    expect(await sent).toBe('dtmfUnavailable');
  });

  it('is unavailable at once on an established connection that cannot send DTMF', async () => {
    const { session, transceiver, pc } = setup({ withConnectionState: true });
    pc.setConnectionState('connected');
    transceiver().dtmf!.canInsertDTMF = false;
    await expect(session.sendDTMF('1')).rejects.toMatchObject({ kind: 'dtmfUnavailable' });
  });

  it('is unavailable when insertDTMF throws', async () => {
    const { session, transceiver } = setup();
    transceiver().dtmf!.throwOnInsert = true;
    await expect(session.sendDTMF('1')).rejects.toMatchObject({ kind: 'dtmfUnavailable' });
  });

  it('throws closed after close', async () => {
    const { session } = setup();
    await session.close();
    await expect(session.sendDTMF('1')).rejects.toMatchObject({ kind: 'closed' });
  });
});

describe('mute', () => {
  it('toggles the track enabled flag', async () => {
    const { session, track } = setup();
    await session.setMuted(true);
    expect(track.enabled).toBe(false);
    await session.setMuted(false);
    expect(track.enabled).toBe(true);
  });
});

describe('stats', () => {
  it('parses inbound, outbound, remote-inbound, codec and candidate-pair reports', async () => {
    const { session, pc } = setup();
    pc.statsEntries = {
      c1: { type: 'codec', mimeType: 'audio/opus' },
      in1: { type: 'inbound-rtp', kind: 'audio', packetsReceived: 100, packetsLost: 2, bytesReceived: 8000, jitter: 0.012, audioLevel: 0.5, codecId: 'c1' },
      out1: { type: 'outbound-rtp', kind: 'audio', packetsSent: 90 },
      rin: { type: 'remote-inbound-rtp', kind: 'audio', roundTripTime: 0.05 },
      cp: { type: 'candidate-pair', nominated: true, state: 'succeeded', localCandidateId: 'lc', currentRoundTripTime: 0.2 },
      lc: { type: 'local-candidate', candidateType: 'relay' },
    };
    const stats = await session.stats();
    expect(stats).toMatchObject({ packetsReceived: 100, packetsLost: 2, bytesReceived: 8000, audioLevelIn: 0.5, packetsSent: 90, codec: 'audio/opus', candidateType: 'relay' });
    expect(stats.jitterMs).toBeCloseTo(12);
    expect(stats.rttMs).toBeCloseTo(50);
  });

  it('falls back to the candidate pair round trip time when there is no remote-inbound report', async () => {
    const { session, pc } = setup();
    pc.statsEntries = {
      cp: { type: 'candidate-pair', nominated: true, state: 'succeeded', localCandidateId: 'lc', currentRoundTripTime: 0.2 },
      lc: { type: 'local-candidate', candidateType: 'host' },
    };
    const stats = await session.stats();
    expect(stats.rttMs).toBeCloseTo(200);
    expect(stats.candidateType).toBe('host');
  });

  it('ignores non-audio rtp reports and non-nominated pairs', async () => {
    const { session, pc } = setup();
    pc.statsEntries = {
      vin: { type: 'inbound-rtp', kind: 'video', packetsReceived: 5, packetsLost: 1, bytesReceived: 9 },
      vout: { type: 'outbound-rtp', kind: 'video', packetsSent: 7 },
      cp: { type: 'candidate-pair', nominated: false, localCandidateId: 'lc', currentRoundTripTime: 0.2 },
      lc: { type: 'local-candidate', candidateType: 'host' },
    };
    const stats = await session.stats();
    expect(stats).toEqual({ packetsSent: 0, packetsReceived: 0, packetsLost: 0, bytesReceived: 0 });
  });

  it('leaves optional fields unset when absent and codec unresolved for unknown codecId', async () => {
    const { session, pc } = setup();
    pc.statsEntries = { in1: { type: 'inbound-rtp', kind: 'audio', packetsReceived: 3, codecId: 'missing' } };
    const stats = await session.stats();
    expect(stats.packetsReceived).toBe(3);
    expect(stats.packetsLost).toBe(0);
    expect(stats.jitterMs).toBeUndefined();
    expect(stats.audioLevelIn).toBeUndefined();
    expect(stats.codec).toBeUndefined();
    expect(stats.rttMs).toBeUndefined();
  });

  it('is empty after close', async () => {
    const { session, pc } = setup();
    pc.statsEntries = { out1: { type: 'outbound-rtp', kind: 'audio', packetsSent: 90 } };
    await session.close();
    expect(await session.stats()).toEqual({ packetsSent: 0, packetsReceived: 0, packetsLost: 0, bytesReceived: 0 });
  });
});

describe('ICE events', () => {
  it('maps connection states to events', async () => {
    const { pc, events, session } = setup();
    pc.setIce('checking');
    pc.setIce('connected');
    expect(session.isICEConnected).toBe(true);
    pc.setIce('disconnected');
    expect(session.isICEConnected).toBe(false);
    pc.setIce('failed');
    pc.setIce('completed');
    expect(session.isICEConnected).toBe(true);
    await tick();
    expect(events).toEqual(['iceConnected', 'iceDisconnected', 'iceFailed', 'iceConnected']);
  });

  it('emits iceConnected when the selected candidate pair changes', async () => {
    const { transceiver, events, session, pc } = setup();
    await session.createOffer({ hold: false, iceRestart: false }); // sender.transport is null before negotiation
    pc.setIce('connected'); // a pair change only counts on a link that is connected
    await tick();
    events.length = 0;
    transceiver().iceTransport.onselectedcandidatepairchange?.();
    await tick();
    expect(events).toEqual(['iceConnected']);
  });

  it('is not connected after close even if the pc said connected', async () => {
    const { pc, session } = setup();
    pc.setIce('connected');
    await session.close();
    expect(session.isICEConnected).toBe(false);
  });

  it('routes remote tracks to the audio output', () => {
    const { pc, output } = setup();
    const stream = new FakeMediaStream().asStream;
    pc.ontrack?.({ streams: [stream], track: {} });
    expect(output.attached).toEqual([stream]);
  });
});

describe('close', () => {
  it('closes the pc, stops mic tracks, detaches output, emits closed and finishes the stream', async () => {
    const { session, pc, mic, output, events } = setup();
    await session.close();
    await tick();
    expect(pc.closeCount).toBe(1);
    expect(mic.tracks.every((t) => t.stopped)).toBe(true);
    expect(output.detachCount).toBe(1);
    expect(events).toEqual(['closed']);
    expect(session.events.isFinished).toBe(true);
  });

  it('is idempotent', async () => {
    const { session, pc, output, events } = setup();
    await session.close();
    await session.close();
    await tick();
    expect(pc.closeCount).toBe(1);
    expect(output.detachCount).toBe(1);
    expect(events).toEqual(['closed']);
  });

  it('ignores pc events after close', async () => {
    const { session, pc, events } = setup();
    await session.close();
    pc.oniceconnectionstatechange?.();
    await tick();
    expect(events).toEqual(['closed']);
  });

  it('makes later calls throw closed', async () => {
    const { session } = setup();
    await session.close();
    await expect(session.createOffer({ hold: false, iceRestart: false })).rejects.toBeInstanceOf(MediaError);
    await expect(session.createOffer({ hold: false, iceRestart: false })).rejects.toMatchObject({ kind: 'closed' });
    await expect(session.setRemoteAnswer(answerSdp(), false)).rejects.toMatchObject({ kind: 'closed' });
    await expect(session.createAnswer(makeSdp({ direction: 'sendrecv' }))).rejects.toMatchObject({ kind: 'closed' });
  });
});
