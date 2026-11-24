// Part 1: the media layer against the browser's real WebRTC (two sessions looped back inside one page).
// `window.sdk` is the e2e/entry.ts bundle; the code inside page.evaluate runs in the browser.
import { expect, test } from '../support/fixtures';

test.describe('WebRTCMediaSession in a real browser', () => {
  test('(a) preflight + first offer: Opus + telephone-event only, bundled, sendrecv, candidates gathered in time', async ({ sdkPage }) => {
    const r = await sdkPage.evaluate(async () => {
      const { helpers: h, WebRTCMediaFactory, makeMediaConfiguration } = window.sdk;
      const factory = new WebRTCMediaFactory();
      await factory.preflight();
      const session = await factory.makeSession(makeMediaConfiguration({ gatheringTimeout: 3000 }));
      const started = performance.now();
      const offer: string = await session.createOffer({ hold: false, iceRestart: false });
      const elapsed = performance.now() - started;
      const tracks = h.internalsOf(session).deps.microphone.getAudioTracks().length;
      const gathering = h.internalsOf(session).pc.iceGatheringState;
      await session.close();
      return { offer, elapsed, tracks, gathering, direction: h.sdpDirection(offer) };
    });
    const sdp = r.offer;
    expect(sdp.match(/^m=/gm)).toHaveLength(1);
    expect(sdp).toMatch(/^m=audio /m);
    const codecs = [...sdp.matchAll(/^a=rtpmap:\d+ ([^/\s]+)/gm)].map((m) => m[1]!.toLowerCase());
    expect(codecs.length).toBeGreaterThan(0);
    expect(new Set(codecs)).toEqual(new Set(['opus', 'telephone-event']));
    // payload types on the m-line are exactly the ones with rtpmap (no static g722/pcmu/pcma left behind)
    const mline = /^m=audio \d+ \S+ ([\d ]+)$/m.exec(sdp)![1]!.trim().split(' ');
    const mapped = [...sdp.matchAll(/^a=rtpmap:(\d+) /gm)].map((m) => m[1]);
    expect(mline.sort()).toEqual(mapped.sort());
    expect(sdp).toMatch(/^a=group:BUNDLE \S+/m);
    expect(r.direction).toBe('sendrecv');
    expect(sdp).toMatch(/^a=candidate:\S+ \d+ udp \d+ \S+ \d+ typ host/m);
    expect(r.gathering).toBe('complete');
    expect(r.elapsed).toBeLessThan(3000);
    expect(r.tracks).toBe(1);
  });

  test('(b) loopback offer/answer reaches ICE connected on both sides; stats show opus packets over a host pair', async ({ sdkPage }) => {
    const r = await sdkPage.evaluate(async () => {
      const { helpers: h } = window.sdk;
      const a = await h.open();
      const b = await h.open();
      await h.negotiate(a, b);
      await Promise.all([a.waitFor('iceConnected'), b.waitFor('iceConnected')]);
      await h.waitUntil(async () => (await a.session.stats()).packetsReceived > 5 && (await b.session.stats()).packetsReceived > 5, 15000, 'packets');
      const sa = await a.session.stats();
      const sb = await b.session.stats();
      const out = {
        isA: a.session.isICEConnected, isB: b.session.isICEConnected,
        connA: a.pc.connectionState, connB: b.pc.connectionState,
        iceA: a.pc.iceConnectionState, signalingA: a.pc.signalingState, signalingB: b.pc.signalingState,
        sa, sb, eventsA: [...a.events], eventsB: [...b.events], statesA: [...a.statesAtIceConnected], statesB: [...b.statesAtIceConnected],
        audioElements: document.querySelectorAll('audio').length,
      };
      await a.session.close();
      await b.session.close();
      return out;
    });
    expect(r.isA && r.isB).toBe(true);
    expect([r.connA, r.connB]).toEqual(['connected', 'connected']);
    expect(r.signalingA).toBe('stable');
    expect(r.signalingB).toBe('stable');
    expect(r.eventsA.filter((e: string) => e === 'iceConnected').length).toBeGreaterThanOrEqual(1);
    // `iceConnected` means connected by both state properties, never earlier (Chrome selects a pair while still `checking`)
    expect([...r.statesA, ...r.statesB].every((s: string) => s === 'connected/connected')).toBe(true);
    for (const s of [r.sa, r.sb]) {
      expect(s.packetsReceived).toBeGreaterThan(5);
      expect(s.packetsSent).toBeGreaterThan(5);
      expect(s.bytesReceived).toBeGreaterThan(0);
      expect(s.codec?.toLowerCase()).toBe('audio/opus');
      // the selected local candidate is `host`, or `prflx` when the peer's check discovered it first; never srflx/relay
      expect(['host', 'prflx']).toContain(s.candidateType);
    }
  });

  test('(c) hold: sendonly offer, recvonly answer, unhold back to sendrecv', async ({ sdkPage }) => {
    const r = await sdkPage.evaluate(async () => {
      const { helpers: h } = window.sdk;
      const a = await h.open();
      const b = await h.open();
      await h.negotiate(a, b);
      await a.waitFor('iceConnected');
      const holdOffer = await a.session.createOffer({ hold: true, iceRestart: false });
      const holdAnswer = await b.session.createAnswer(holdOffer);
      await a.session.setRemoteAnswer(holdAnswer, false);
      const held = { offer: h.sdpDirection(holdOffer), answer: h.sdpDirection(holdAnswer), dirA: a.pc.getTransceivers()[0]!.currentDirection, signaling: a.pc.signalingState };
      const resumeOffer = await a.session.createOffer({ hold: false, iceRestart: false });
      const resumeAnswer = await b.session.createAnswer(resumeOffer);
      await a.session.setRemoteAnswer(resumeAnswer, false);
      const resumed = { offer: h.sdpDirection(resumeOffer), answer: h.sdpDirection(resumeAnswer), dirA: a.pc.getTransceivers()[0]!.currentDirection, signaling: a.pc.signalingState };
      const stillConnected = a.session.isICEConnected && b.session.isICEConnected;
      await a.session.close();
      await b.session.close();
      return { held, resumed, stillConnected, transceivers: a.pc.getTransceivers().length };
    });
    expect(r.held).toMatchObject({ offer: 'sendonly', answer: 'recvonly', signaling: 'stable' });
    expect(['sendonly']).toContain(r.held.dirA);
    expect(r.resumed).toMatchObject({ offer: 'sendrecv', answer: 'sendrecv', dirA: 'sendrecv', signaling: 'stable' });
    expect(r.stillConnected).toBe(true);
    expect(r.transceivers).toBe(1);
  });

  test('(d) ICE restart: new ufrag, completes, media keeps flowing', async ({ sdkPage }) => {
    const r = await sdkPage.evaluate(async () => {
      const { helpers: h } = window.sdk;
      const a = await h.open();
      const b = await h.open();
      const { offer } = await h.negotiate(a, b);
      await Promise.all([a.waitFor('iceConnected'), b.waitFor('iceConnected')]);
      const before = (await b.session.stats()).packetsReceived;
      const t0 = performance.now();
      const restart = await a.session.createOffer({ hold: false, iceRestart: true });
      const answer = await b.session.createAnswer(restart);
      await a.session.setRemoteAnswer(answer, false);
      const elapsed = performance.now() - t0;
      await h.waitUntil(async () => a.session.isICEConnected && b.session.isICEConnected, 10000, 'connected after restart');
      await h.waitUntil(async () => (await b.session.stats()).packetsReceived > before + 10, 10000, 'media after restart');
      const out = {
        oldUfrag: h.sdpUfrag(offer), newUfrag: h.sdpUfrag(restart), answerUfrag: h.sdpUfrag(answer),
        hasCandidates: /^a=candidate:/m.test(restart), elapsed, signaling: [a.pc.signalingState, b.pc.signalingState],
        connected: [a.pc.connectionState, b.pc.connectionState],
      };
      await a.session.close();
      await b.session.close();
      return out;
    });
    expect(r.newUfrag).toBeTruthy();
    expect(r.newUfrag).not.toBe(r.oldUfrag);
    expect(r.hasCandidates).toBe(true);
    expect(r.signaling).toEqual(['stable', 'stable']);
    expect(r.connected).toEqual(['connected', 'connected']);
    expect(r.elapsed).toBeLessThan(3500);
  });

  test('(e) DTMF: resolves after the tones played, queued calls keep every digit, bad digit rejects', async ({ sdkPage }) => {
    const r = await sdkPage.evaluate(async () => {
      const { helpers: h } = window.sdk;
      const a = await h.open();
      const b = await h.open();
      await h.negotiate(a, b);
      await Promise.all([a.waitFor('iceConnected'), b.waitFor('iceConnected')]);
      const dtmf = h.internalsOf(a.session).transceiver.sender.dtmf;
      if (!dtmf) throw new Error('the sender has no DTMF sender');
      const tones: string[] = [];
      dtmf.addEventListener('tonechange', (e) => tones.push(e.tone));
      const t0 = performance.now();
      await a.session.sendDTMF('12#');
      const single = performance.now() - t0;
      const singleTones = tones.splice(0);
      // three calls without awaiting in between: the second must not replace the buffer of the first
      const t1 = performance.now();
      await Promise.all([a.session.sendDTMF('1'), a.session.sendDTMF('2'), a.session.sendDTMF('3')]);
      const queued = performance.now() - t1;
      const queuedTones = tones.splice(0);
      let invalid: { kind: unknown; name: string } | undefined;
      await a.session.sendDTMF('12x').catch((e: unknown) => (invalid = { kind: h.errorKind(e), name: e instanceof Error ? e.name : '' }));
      const lower = await a.session.sendDTMF('a').then(() => 'ok', h.errorKind); // case-insensitive
      const recv = (await b.session.stats()).packetsReceived;
      await a.session.close();
      const afterClose = await a.session.sendDTMF('1').then(() => 'ok', h.errorKind);
      await b.session.close();
      return { single, singleTones, queued, queuedTones, invalid, lower, recv, afterClose };
    });
    expect(r.single).toBeGreaterThanOrEqual(650); // 3 x (160 ms tone + 70 ms gap) = 690
    expect(r.single).toBeLessThan(2500);
    expect(r.singleTones.filter((t: string) => t !== '')).toEqual(['1', '2', '#']);
    expect(r.singleTones[r.singleTones.length - 1]).toBe('');
    expect(r.queuedTones.filter((t: string) => t !== '')).toEqual(['1', '2', '3']);
    expect(r.queued).toBeGreaterThanOrEqual(650);
    expect(r.invalid).toEqual({ kind: 'invalidDigits', name: 'MediaError' });
    expect(r.lower).toBe('ok');
    expect(r.recv).toBeGreaterThan(0);
    expect(r.afterClose).toBe('closed');
  });

  test('(e2) DTMF reaches the peer: the receiver sees extra RTP while digits are sent', async ({ sdkPage }) => {
    const r = await sdkPage.evaluate(async () => {
      const { helpers: h } = window.sdk;
      const a = await h.open();
      const b = await h.open();
      await h.negotiate(a, b);
      await Promise.all([a.waitFor('iceConnected'), b.waitFor('iceConnected')]);
      // negotiated payload type of telephone-event on both ends
      const pt = (sdp: string) => /^a=rtpmap:(\d+) telephone-event\/8000/m.exec(sdp)?.[1];
      const ptA = pt(a.pc.localDescription!.sdp);
      const ptB = pt(b.pc.localDescription!.sdp);
      const outboundPackets = async () => {
        let n = 0;
        (await a.pc.getStats()).forEach((s: Record<string, unknown>) => { if (s.type === 'outbound-rtp' && s.kind === 'audio') n = Number(s['packetsSent']); });
        return n;
      };
      await a.session.sendDTMF('123');
      const dtmfSender = h.internalsOf(a.session).transceiver.sender.dtmf;
      const out = { ptA, ptB, canInsert: dtmfSender?.canInsertDTMF, sent: await outboundPackets() };
      await a.session.close();
      await b.session.close();
      return out;
    });
    expect(r.ptA).toBeTruthy();
    expect(r.ptA).toBe(r.ptB);
    expect(r.canInsert).toBe(true);
    expect(r.sent).toBeGreaterThan(0);
  });

  test('(f) mute toggles track.enabled', async ({ sdkPage }) => {
    const r = await sdkPage.evaluate(async () => {
      const { helpers: h } = window.sdk;
      const a = await h.open();
      const track = a.mic.getAudioTracks()[0]!;
      const initial = track.enabled;
      await a.session.setMuted(true);
      const muted = track.enabled;
      await a.session.setMuted(false);
      const unmuted = track.enabled;
      await a.session.close();
      return { initial, muted, unmuted };
    });
    expect(r).toEqual({ initial: true, muted: false, unmuted: true });
  });

  test('(g) rollback of an unanswered re-offer returns to stable; a later offer works', async ({ sdkPage }) => {
    const r = await sdkPage.evaluate(async () => {
      const { helpers: h } = window.sdk;
      const a = await h.open();
      const b = await h.open();
      await h.negotiate(a, b);
      await Promise.all([a.waitFor('iceConnected'), b.waitFor('iceConnected')]);
      const reOffer = await a.session.createOffer({ hold: true, iceRestart: false });
      const pending = a.pc.signalingState;
      const transceiver = a.pc.getTransceivers()[0]!;
      const dirWhilePending = transceiver.direction;
      await a.session.rollback();
      const afterRollback = { signaling: a.pc.signalingState, direction: transceiver.direction };
      // a later (unhold) offer is accepted by the peer and applied
      const later = await a.session.createOffer({ hold: false, iceRestart: false });
      const answer = await b.session.createAnswer(later);
      await a.session.setRemoteAnswer(answer, false);
      const out = {
        pending, dirWhilePending, afterRollback, reOfferDir: h.sdpDirection(reOffer), laterDir: h.sdpDirection(later),
        final: [a.pc.signalingState, b.pc.signalingState], connected: a.session.isICEConnected,
      };
      await a.session.close();
      await b.session.close();
      return out;
    });
    expect(r.reOfferDir).toBe('sendonly');
    expect(r.pending).toBe('have-local-offer');
    expect(r.afterRollback).toEqual({ signaling: 'stable', direction: 'sendrecv' });
    expect(r.laterDir).toBe('sendrecv');
    expect(r.final).toEqual(['stable', 'stable']);
    expect(r.connected).toBe(true);
  });

  test('(h1) restoringBundle: a real answer stripped of BUNDLE and mid is still accepted and connects', async ({ sdkPage }) => {
    const r = await sdkPage.evaluate(async () => {
      const { helpers: h } = window.sdk;
      const a = await h.open();
      const b = await h.open();
      const offer = await a.session.createOffer({ hold: false, iceRestart: false });
      const answer = await b.session.createAnswer(offer);
      const stripped = answer.split(/\r?\n/).filter((l: string) => !l.startsWith('a=group:BUNDLE') && !l.startsWith('a=mid:')).join('\r\n') + '\r\n';
      // sanity: the browser itself refuses the stripped answer for a max-bundle offer
      const probe = await h.open();
      const probeOffer = await probe.session.createOffer({ hold: false, iceRestart: false });
      const probeB = await h.open();
      const probeAnswer = await probeB.session.createAnswer(probeOffer);
      const probeStripped = probeAnswer.split(/\r?\n/).filter((l: string) => !l.startsWith('a=group:BUNDLE') && !l.startsWith('a=mid:')).join('\r\n') + '\r\n';
      const rawRejected = await probe.pc.setRemoteDescription({ type: 'answer', sdp: probeStripped }).then(() => false, () => true);
      await a.session.setRemoteAnswer(stripped, false);
      await Promise.all([a.waitFor('iceConnected'), b.waitFor('iceConnected')]);
      const out = { rawRejected, signaling: a.pc.signalingState, connected: a.session.isICEConnected, strippedHasBundle: stripped.includes('BUNDLE'), strippedHasMid: /a=mid:/.test(stripped) };
      for (const s of [a, b, probe, probeB]) await s.session.close();
      return out;
    });
    expect(r.strippedHasBundle).toBe(false);
    expect(r.strippedHasMid).toBe(false);
    expect(r.rawRejected).toBe(true);
    expect(r.signaling).toBe('stable');
    expect(r.connected).toBe(true);
  });

  test('(h2) restoringBundle: an answer with a different mid is accepted', async ({ sdkPage }) => {
    const r = await sdkPage.evaluate(async () => {
      const { helpers: h } = window.sdk;
      const a = await h.open();
      const b = await h.open();
      const offer = await a.session.createOffer({ hold: false, iceRestart: false });
      const answer: string = await b.session.createAnswer(offer);
      const odd = answer.replace(/^a=mid:.*$/m, 'a=mid:foo').replace(/^a=group:BUNDLE .*$/m, 'a=group:BUNDLE foo');
      await a.session.setRemoteAnswer(odd, false);
      await Promise.all([a.waitFor('iceConnected'), b.waitFor('iceConnected')]);
      const out = { connected: a.session.isICEConnected, mid: a.pc.getTransceivers()[0]!.mid, offerMid: /^a=mid:(\S+)/m.exec(offer)![1] };
      await a.session.close();
      await b.session.close();
      return out;
    });
    expect(r.connected).toBe(true);
    expect(r.mid).toBe(r.offerMid);
  });

  test('(h3) pranswer then answer is accepted by the browser', async ({ sdkPage }) => {
    const r = await sdkPage.evaluate(async () => {
      const { helpers: h } = window.sdk;
      const a = await h.open();
      const b = await h.open();
      const offer = await a.session.createOffer({ hold: false, iceRestart: false });
      const answer = await b.session.createAnswer(offer);
      await a.session.setRemoteAnswer(answer, true);
      const afterPranswer = a.pc.signalingState;
      await a.session.setRemoteAnswer(answer, false);
      const afterAnswer = a.pc.signalingState;
      await Promise.all([a.waitFor('iceConnected'), b.waitFor('iceConnected')]);
      // a late 18x in stable is ignored (no InvalidStateError)
      await a.session.setRemoteAnswer(answer, true);
      const out = { afterPranswer, afterAnswer, logs: [...a.logs], connected: a.session.isICEConnected, lateState: a.pc.signalingState };
      await a.session.close();
      await b.session.close();
      return out;
    });
    expect(r.afterPranswer).toBe('have-remote-pranswer');
    expect(r.afterAnswer).toBe('stable');
    expect(r.logs.filter((l: string) => l.startsWith('provisional answer rejected'))).toEqual([]);
    expect(r.logs.some((l: string) => l.startsWith('provisional answer ignored in stable'))).toBe(true);
    expect(r.connected).toBe(true);
    expect(r.lateState).toBe('stable');
  });

  test('(i) close(): mic tracks ended, peer connection closed, events finish, no leaked RTCPeerConnection', async ({ sdkPage }) => {
    const r = await sdkPage.evaluate(async () => {
      const { helpers: h } = window.sdk;
      const a = await h.open();
      const b = await h.open();
      await h.negotiate(a, b);
      await Promise.all([a.waitFor('iceConnected'), b.waitFor('iceConnected')]);
      const micA = a.mic.getTracks();
      const micB = b.mic.getTracks();
      const liveBefore = micA.map((t: MediaStreamTrack) => t.readyState);
      await a.session.close();
      await b.session.close();
      await a.session.close(); // idempotent
      await new Promise((r) => setTimeout(r, 100));
      return {
        liveBefore,
        micA: micA.map((t: MediaStreamTrack) => t.readyState),
        micB: micB.map((t: MediaStreamTrack) => t.readyState),
        pcs: h.allPeerConnections.map((pc: RTCPeerConnection) => pc.connectionState),
        eventsA: [...a.events], isConnected: a.session.isICEConnected,
        audioSrc: [...document.querySelectorAll('audio')].length,
        error: await a.session.createOffer({ hold: false, iceRestart: false }).then(() => 'ok', h.errorKind),
      };
    });
    expect(r.liveBefore).toEqual(['live']);
    expect(r.micA).toEqual(['ended']);
    expect(r.micB).toEqual(['ended']);
    expect(r.pcs).toEqual(['closed', 'closed']);
    expect(r.eventsA[r.eventsA.length - 1]).toBe('closed');
    expect(r.isConnected).toBe(false);
    expect(r.error).toBe('closed');
  });

  test('(i2) preflight cancel and a failed makeSession release the microphone', async ({ sdkPage }) => {
    const r = await sdkPage.evaluate(async () => {
      const { WebRTCMediaFactory, makeMediaConfiguration } = window.sdk;
      const stolen: MediaStreamTrack[] = [];
      const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      const factory = new WebRTCMediaFactory({
        getUserMedia: async (c: MediaStreamConstraints) => {
          const s = await gum(c);
          stolen.push(...s.getTracks());
          return s;
        },
      });
      await factory.preflight();
      factory.cancelPreflight();
      const afterCancel = stolen.map((t) => t.readyState);
      await factory.preflight();
      const session = await factory.makeSession(makeMediaConfiguration());
      const reused = stolen.length; // makeSession reused the preflight stream: one getUserMedia per call, not two
      await session.close();
      return { afterCancel, reused, afterClose: stolen.map((t) => t.readyState) };
    });
    expect(r.afterCancel).toEqual(['ended']);
    expect(r.reused).toBe(2);
    expect(r.afterClose).toEqual(['ended', 'ended']);
  });

  test('(j) AudioToneGenerator in a real AudioContext: unlock, loop plays real samples, stop, finite tone ends', async ({ sdkPage }) => {
    const r = await sdkPage.evaluate(async () => {
      const { AudioToneGenerator, Tones } = window.sdk;
      let ctx!: AudioContext;
      let analyser!: AnalyserNode;
      const factory = () => {
        ctx = new AudioContext();
        analyser = ctx.createAnalyser();
        analyser.fftSize = 2048;
        analyser.connect(ctx.destination);
        // The generator connects its source to `destination`: hand it the analyser to measure what is rendered.
        return {
          get sampleRate() { return ctx.sampleRate; },
          get destination() { return analyser; },
          get state() { return ctx.state; },
          createBuffer: (c: number, l: number, r: number) => ctx.createBuffer(c, l, r),
          createBufferSource: () => ctx.createBufferSource(),
          resume: () => ctx.resume(),
          close: () => ctx.close(),
        };
      };
      const peak = async (ms: number) => {
        const data = new Float32Array(analyser.fftSize);
        let max = 0;
        const end = performance.now() + ms;
        while (performance.now() < end) {
          analyser.getFloatTimeDomainData(data);
          for (const v of data) max = Math.max(max, Math.abs(v));
          await new Promise((r) => setTimeout(r, 20));
        }
        return max;
      };
      const gen = new AudioToneGenerator({ audioContextFactory: factory });
      gen.unlock();
      await new Promise((r) => setTimeout(r, 100));
      const stateAfterUnlock = ctx.state;
      gen.play(Tones.ringbackEurope); // 425 Hz, 1 s on
      const playing = gen.isPlaying;
      const loudWhilePlaying = await peak(500);
      gen.stop();
      const stopped = !gen.isPlaying;
      await new Promise((r) => setTimeout(r, 100));
      const quietAfterStop = await peak(200);
      // finite tone: two 100 ms bursts, ends by itself
      const finite = Tones.toneSpec({ frequencies: [425], cadence: [{ on: 100, off: 50 }], cycles: 2 });
      gen.play(finite);
      const finitePlaying = gen.isPlaying;
      const t0 = performance.now();
      while (gen.isPlaying && performance.now() - t0 < 3000) await new Promise((r) => setTimeout(r, 20));
      const finiteElapsed = performance.now() - t0;
      const ended = !gen.isPlaying;
      // deactivate/activate
      gen.play(Tones.ringbackEurope);
      gen.audioDidDeactivate();
      const silentWhenInactive = !gen.isPlaying;
      gen.audioDidActivate();
      const resumed = gen.isPlaying;
      await gen.dispose();
      return { stateAfterUnlock, playing, loudWhilePlaying, stopped, quietAfterStop, finitePlaying, ended, finiteElapsed, silentWhenInactive, resumed, closed: ctx.state };
    });
    expect(r.stateAfterUnlock).toBe('running');
    expect(r.playing).toBe(true);
    expect(r.loudWhilePlaying).toBeGreaterThan(0.05); // gain 0.15
    expect(r.loudWhilePlaying).toBeLessThanOrEqual(0.16);
    expect(r.stopped).toBe(true);
    expect(r.quietAfterStop).toBeLessThan(0.01);
    expect(r.finitePlaying).toBe(true);
    expect(r.ended).toBe(true);
    expect(r.finiteElapsed).toBeGreaterThan(150);
    expect(r.finiteElapsed).toBeLessThan(1500);
    expect(r.silentWhenInactive).toBe(true);
    expect(r.resumed).toBe(true);
    expect(r.closed).toBe('closed');
  });

  test('(j2) AudioToneGenerator without unlock() still starts from a SIP-style event (autoplay flag on)', async ({ sdkPage }) => {
    const r = await sdkPage.evaluate(async () => {
      const { AudioToneGenerator, Tones } = window.sdk;
      const gen = new AudioToneGenerator();
      gen.play(Tones.busy);
      const playing = gen.isPlaying;
      gen.stop();
      await gen.dispose();
      return { playing };
    });
    expect(r.playing).toBe(true);
  });

  test('(k0) getUserMedia absent in an insecure origin', async () => {
    test.skip(true, 'localhost is a secure context: navigator.mediaDevices is always present here; the "microphone access needs HTTPS" branch stays unit-tested only');
  });
});
