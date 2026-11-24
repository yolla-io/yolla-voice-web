// Part 2: the public API (dist/index.js) in real Chrome against a mock platform (page.route) and a mock SIP gateway
// (wss, the SDK's own SIP codec) whose media side is a real RTCPeerConnection in a second page.
import { expect, farStats, test } from '../support/call-fixtures';
import { sdpOf } from '../support/mock-gateway';

const sdpCodecs = (sdp: string): string[] => [...sdp.matchAll(/^a=rtpmap:\d+ ([^/\s]+)/gm)].map((m) => m[1]!.toLowerCase());
const direction = (sdp: string): string | undefined => /^a=(sendrecv|sendonly|recvonly|inactive)\s*$/m.exec(sdp)?.[1];

test.describe('a call through the public API', () => {
  test('ringing then connected; REGISTER precedes INVITE; INVITE shape; remote audio plays; media flows', async ({ env }) => {
    const { page, gw, platform, peer } = env;
    await env.create();
    const { token, result } = await env.connect();
    expect(result.error).toBeUndefined();
    expect(result.call).toMatchObject({ callID: token.jti, to: token.to });
    await env.waitEvent('connected');
    expect(await env.names()).toEqual(['ringing', 'connected']);

    // Platform: one /v1/gateway request with the token as bearer
    expect(platform.gatewayRequests).toHaveLength(1);
    expect(platform.gatewayRequests[0]!.authorization).toBe(`Bearer ${token.token}`);
    expect(platform.gatewayRequests[0]!.body.deviceId).toMatch(/^urn:uuid:/);

    // Gateway: REGISTER first, answered before the INVITE; subprotocol sip
    expect(gw.offeredProtocols[0]).toContain('sip');
    const ins = gw.log.flatMap((l) => (l.dir === 'in' && l.kind === 'request' ? [l.msg.method] : []));
    expect(ins[0]).toBe('REGISTER');
    expect(ins.indexOf('INVITE')).toBeGreaterThan(ins.indexOf('REGISTER'));
    const registerOk = gw.log.findIndex((l) => l.dir === 'out' && l.kind === 'response' && l.msg.statusCode === 200 && l.msg.cseq?.method === 'REGISTER');
    const inviteAt = gw.log.findIndex((l) => l.dir === 'in' && l.kind === 'request' && l.msg.method === 'INVITE');
    expect(registerOk).toBeGreaterThanOrEqual(0);
    expect(registerOk).toBeLessThan(inviteAt);
    const register = gw.request('REGISTER');
    expect(register.from?.uri.user).toBe(token.jti);
    expect(register.to?.uri.user).toBe(token.jti);
    expect(register.uri.host).toBe('sip.test');
    expect(register.headers.get('Authorization')).toBe(`Bearer ${token.token}`);

    const invite = gw.request('INVITE');
    expect(invite.uri.user).toBe(token.to);
    expect(invite.uri.host).toBe('sip.test');
    expect(invite.from?.uri.user).toBe(token.jti);
    expect(invite.headers.get('X-Client-Call-ID')).toBeUndefined(); // the platform has no clientCallId, as on iOS
    expect(invite.headers.get('Authorization')).toBe(`Bearer ${token.token}`);
    expect(invite.contentType).toMatch(/application\/sdp/);
    expect(sdpOf(invite).match(/^m=/gm)).toHaveLength(1);
    expect(new Set(sdpCodecs(sdpOf(invite)))).toEqual(new Set(['opus', 'telephone-event']));
    expect(direction(sdpOf(invite))).toBe('sendrecv');
    expect(sdpOf(invite)).toMatch(/^a=group:BUNDLE/m);

    // Remote audio is attached and playing
    const audio = await page.evaluate(async () => {
      const a = window.app.audios[0] as HTMLAudioElement;
      await new Promise((r) => setTimeout(r, 1500));
      const stream = a.srcObject as MediaStream;
      return {
        count: window.app.audios.length, hasStream: stream instanceof MediaStream, active: stream.active,
        tracks: stream.getAudioTracks().map((t) => t.readyState), paused: a.paused, autoplay: a.autoplay, currentTime: a.currentTime,
      };
    });
    expect(audio).toMatchObject({ count: 1, hasStream: true, active: true, tracks: ['live'], paused: false });
    expect(audio.currentTime).toBeGreaterThan(0);

    // Media flows both ways: client-side stats (sampled every second) and the gateway peer
    await page.waitForFunction(() => window.app.activeCall().stats().media.packetsReceived > 10, undefined, { timeout: 10_000 });
    const stats = await page.evaluate(() => window.app.activeCall().stats());
    expect(stats.media.packetsSent).toBeGreaterThan(10);
    expect(stats.media.codec?.toLowerCase()).toBe('audio/opus');
    expect(['host', 'prflx']).toContain(stats.media.candidateType);
    const far = await farStats(peer);
    expect(far.packetsReceived).toBeGreaterThan(10);
    expect(far.codec?.toLowerCase()).toBe('audio/opus');
    expect(await peer.evaluate(() => window.__peer.state())).toMatchObject({ connection: 'connected', signaling: 'stable' });
    // a clean loopback call raises no quality warning
    expect((await env.names()).includes('quality')).toBe(false);
  });

  test('mute, hold/unhold (re-INVITE directions answered by a real peer) and DTMF', async ({ env }) => {
    const { page, gw, peer } = env;
    await env.create();
    await env.connect();
    await env.waitEvent('connected');

    // mute: the microphone track is disabled, unmute enables it again
    const mic = () => page.evaluate(() => window.app.mics.map((m: MediaStream) => m.getAudioTracks()[0]!.enabled));
    expect(await mic()).toEqual([true]);
    await page.evaluate(() => window.app.activeCall().setMuted(true));
    expect(await page.evaluate(() => window.app.activeCall().isMuted)).toBe(true);
    expect(await mic()).toEqual([false]);
    await page.evaluate(() => window.app.activeCall().setMuted(false));
    expect(await mic()).toEqual([true]);

    // hold
    const hold = await page.evaluate(() => window.app.catching(() => window.app.activeCall().setOnHold(true)));
    expect(hold.error).toBeUndefined();
    expect(await page.evaluate(() => window.app.activeCall().isOnHold)).toBe(true);
    let reinvites = gw.reinvites();
    expect(reinvites).toHaveLength(1);
    expect(direction(sdpOf(reinvites[0]!))).toBe('sendonly');
    expect(await peer.evaluate(() => window.__peer.state())).toMatchObject({ signaling: 'stable' });
    const heldAnswer = gw.responses().filter((r) => r.statusCode === 200 && r.cseq?.method === 'INVITE').at(-1)!;
    expect(direction(sdpOf(heldAnswer))).toBe('recvonly');

    // unhold
    await page.evaluate(() => window.app.activeCall().setOnHold(false));
    expect(await page.evaluate(() => window.app.activeCall().isOnHold)).toBe(false);
    reinvites = gw.reinvites();
    expect(reinvites).toHaveLength(2);
    expect(direction(sdpOf(reinvites[1]!))).toBe('sendrecv');
    expect(await env.names()).toEqual(['ringing', 'connected']); // hold does not look like a reconnect
    const stateAfter = await page.evaluate(() => window.app.activeCall().state);
    expect(stateAfter).toBe('connected');

    // DTMF: resolves after the tones were played, goes through the sender, invalid digits are rejected
    const dtmf = await page.evaluate(async () => {
      const t0 = performance.now();
      await window.app.activeCall().sendDigits('12#');
      const elapsed = performance.now() - t0;
      const bad = await window.app.catching(() => window.app.activeCall().sendDigits('12x'));
      return { elapsed, inserted: window.app.dtmfInserted.map((d) => d.tones), bad };
    });
    expect(dtmf.elapsed).toBeGreaterThanOrEqual(650);
    expect(dtmf.inserted).toEqual(['12#']);
    expect(dtmf.bad.error?.code).toBe('invalid_argument');
    // concurrent calls queue: no digit is dropped, the order is kept
    const queued = await page.evaluate(async () => {
      await Promise.all([window.app.activeCall().sendDigits('4'), window.app.activeCall().sendDigits('5'), window.app.activeCall().sendDigits('6')]);
      return window.app.dtmfInserted.map((d) => d.tones);
    });
    expect(queued).toEqual(['12#', '4', '5', '6']);
    // media survived hold + unhold + DTMF
    const before = (await farStats(peer)).packetsReceived;
    await page.waitForTimeout(600);
    expect((await farStats(peer)).packetsReceived).toBeGreaterThan(before);
  });

  test('local hangup: BYE, callDidDisconnect(localHangup), mic released, final stats report', async ({ env }) => {
    const { page, gw, platform } = env;
    await env.create();
    const { token } = await env.connect();
    await env.waitEvent('connected');
    await page.waitForTimeout(1200);
    await page.evaluate(() => window.app.activeCall().hangup());
    await env.waitEvent('disconnected');
    const events = await page.evaluate(() => window.app.events);
    expect(events.map((e) => e.name)).toEqual(['ringing', 'connected', 'disconnected']);
    expect(events[2]).toMatchObject({ reason: 'localHangup' });
    expect(events[2]?.error).toBeUndefined();
    await gw.waitForRequest('BYE');
    const bye = gw.request('BYE');
    expect(bye.callID).toBe(gw.request('INVITE').callID);
    expect(gw.responses().some((r) => r.statusCode === 200 && r.cseq?.method === 'BYE')).toBe(true);
    // microphone released
    await page.waitForFunction(() => window.app.mics.every((m: MediaStream) => m.getTracks().every((t) => t.readyState === 'ended')));
    // final stats
    await expect.poll(() => platform.statsFinal.length, { timeout: 10_000 }).toBe(1);
    const final = platform.statsFinal[0]!;
    expect(final.path).toBe(`/v1/calls/${token.jti}/stats`);
    expect(final.authorization).toBe(`Bearer ${token.token}`);
    expect(final.body).toMatchObject({ endReason: 'local_hangup', sipCallId: gw.request('INVITE').callID });
    expect(final.body.deviceId).toMatch(/^urn:uuid:/);
    expect(final.body.duration).toBeGreaterThanOrEqual(1);
    expect(final.body.audio?.packetsSent).toBeGreaterThan(0);
    expect(final.body.codec).toBe('opus'); // the wire form drops the `audio/` prefix
    // the client left the gateway: no live call state
    expect(await page.evaluate(() => window.app.activeClient().activeCall)).toBeUndefined();
  });

  test('remote BYE: callDidDisconnect(remoteHangup) and the final report says remote_hangup', async ({ env }) => {
    const { page, gw, platform } = env;
    await env.create();
    await env.connect();
    await env.waitEvent('connected');
    await page.waitForTimeout(500);
    await gw.hangupRemote({ 'X-End-Reason': 'callee_hangup', Reason: 'SIP;cause=200;text="callee_hangup"' });
    await env.waitEvent('disconnected');
    const events = await page.evaluate(() => window.app.events);
    expect(events.map((e) => e.name)).toEqual(['ringing', 'connected', 'disconnected']);
    expect(events[2]).toMatchObject({ reason: 'remoteHangup' });
    await expect.poll(() => platform.statsFinal.length, { timeout: 10_000 }).toBe(1);
    expect(platform.statsFinal[0]!.body.endReason).toBe('remote_hangup');
    await page.waitForFunction(() => window.app.mics.every((m: MediaStream) => m.getTracks().every((t) => t.readyState === 'ended')));
  });

  const rejections = [
    { status: 486, reason: 'Busy Here', errorCode: 'insufficient_balance', endReason: 'busy', code: 'insufficient_balance' },
    { status: 486, reason: 'Busy Here', errorCode: undefined, endReason: 'busy', code: 'sip_486' },
    { status: 402, reason: 'Payment Required', errorCode: 'insufficient_balance', endReason: 'failed', code: 'insufficient_balance' },
    { status: 480, reason: 'Temporarily Unavailable', errorCode: undefined, endReason: 'noAnswer', code: 'sip_480' },
    { status: 603, reason: 'Decline', errorCode: undefined, endReason: 'rejected', code: 'sip_603' },
    { status: 503, reason: 'Service Unavailable', errorCode: 'service_unavailable', endReason: 'failed', code: 'service_unavailable' },
  ];
  for (const r of rejections) {
    test(`INVITE rejected with ${r.status}${r.errorCode ? ` + X-Error-Code ${r.errorCode}` : ''} -> callDidFailToConnect, ${r.endReason}`, async ({ env }) => {
      const { page, gw, platform } = env;
      gw.config.reject = { status: r.status, reason: r.reason, errorCode: r.errorCode };
      await env.create();
      await env.connect();
      await env.waitEvent('failedToConnect');
      const events = await page.evaluate(() => window.app.events);
      const failed = events.find((e) => e.name === 'failedToConnect');
      expect(failed?.error).toMatchObject({ code: r.code, sipStatus: r.status });
      expect(failed?.endReason).toBe(r.endReason);
      expect(events.some((e) => e.name === 'connected')).toBe(false);
      // the microphone is released and a final report goes out
      await page.waitForFunction(() => window.app.mics.every((m: MediaStream) => m.getTracks().every((t) => t.readyState === 'ended')));
      await expect.poll(() => platform.statsFinal.length, { timeout: 10_000 }).toBe(1);
      expect(platform.statsFinal[0]!.body).toMatchObject({ sipCode: r.status });
      // and a new call can be placed right after
      gw.config.reject = undefined;
      const second = await env.connect();
      expect(second.result.error).toBeUndefined();
      await env.waitEvent('connected');
    });
  }

  test('disconnect() while ringing sends CANCEL; the gateway answers 487', async ({ env }) => {
    const { page, gw, platform } = env;
    gw.config.autoAnswer = false;
    await env.create();
    await env.connect();
    await env.waitEvent('ringing');
    await page.evaluate(() => window.app.activeClient().disconnect());
    await gw.waitForRequest('CANCEL');
    expect(gw.request('CANCEL').callID).toBe(gw.request('INVITE').callID);
    expect(gw.requests('BYE')).toHaveLength(0);
    await env.waitEvent('disconnected');
    const events = await page.evaluate(() => window.app.events);
    expect(events.map((e) => e.name)).toEqual(['ringing', 'disconnected']);
    expect(events[1]?.reason).toBe('cancelled');
    await expect.poll(() => platform.statsFinal.length, { timeout: 10_000 }).toBe(1);
    expect(platform.statsFinal[0]!.body.endReason).toBe('cancelled');
    await page.waitForFunction(() => window.app.mics.every((m: MediaStream) => m.getTracks().every((t) => t.readyState === 'ended')));
  });

  test('an abort signal that fires before the INVITE is built sends no INVITE', async ({ env }) => {
    const { page, gw } = env;
    await env.create();
    const { result } = await (async () => {
      const token = (await import('../support/platform')).makeToken();
      const result = await page.evaluate(async (t) => {
        const ac = new AbortController();
        const promise = window.app.connect(t, { signal: ac.signal });
        ac.abort();
        return promise;
      }, token.token);
      return { result };
    })();
    expect(result.error?.code).toBe('cancelled');
    await page.waitForTimeout(1500);
    expect(gw.requests('INVITE')).toHaveLength(0);
    expect(gw.requests('CANCEL')).toHaveLength(0);
    await page.waitForFunction(() => window.app.mics.every((m: MediaStream) => m.getTracks().every((t) => t.readyState === 'ended')));
    expect(await env.names()).toEqual([]);
  });

  for (const first of ['183', '180+183']) {
    test(`early media (${first}): the SDP of the 183 is applied as a pranswer, media flows before the 200, the 200 completes the call`, async ({ env }) => {
      const { page, gw, peer } = env;
      gw.config.earlyMedia = true;
      gw.config.ringing = first === '180+183';
      gw.config.answerDelay = 2500;
      await env.create();
      await env.connect();
      await env.waitEvent('ringing');
      // ICE connects on the provisional answer, before the call is answered
      await expect.poll(async () => (await peer.evaluate(() => window.__peer.state()))?.connection, { timeout: 5000 }).toBe('connected');
      expect(await env.names()).toEqual(['ringing']);
      await env.waitEvent('connected');
      const events = await page.evaluate(() => window.app.events);
      expect(events.map((e) => e.name)).toEqual(['ringing', 'connected']);
      expect(events[0]?.early).toBe(first === '183'); // the first provisional response decides what `ringing` reports
      expect(gw.responses().some((r) => r.statusCode === 183)).toBe(true);
      await page.waitForFunction(() => window.app.activeCall().stats().media.packetsReceived > 5, undefined, { timeout: 10_000 });
      expect((await farStats(peer)).packetsReceived).toBeGreaterThan(5);
    });
  }

  test('a lost signalling connection: the WebSocket reconnects and the call restarts ICE with a re-INVITE', async ({ env }) => {
    const { page, gw, peer } = env;
    env.allowErrors.push(/WebSocket|ERR_/i); // Chrome logs the dropped socket
    await env.create();
    await env.connect();
    await env.waitEvent('connected');
    await page.waitForTimeout(800);
    const ufragBefore = /^a=ice-ufrag:(\S+)/m.exec(sdpOf(gw.request('INVITE')))![1];
    gw.dropSignalling();
    await gw.waitFor('a re-INVITE after the reconnect', () => gw.reinvites().length >= 1, 25_000);
    const restart = gw.reinvites()[0]!;
    expect(/^a=ice-ufrag:(\S+)/m.exec(sdpOf(restart))![1]).not.toBe(ufragBefore);
    expect(gw.connectionCount).toBeGreaterThanOrEqual(2);
    await expect.poll(async () => (await env.names()).includes('reconnected'), { timeout: 20_000 }).toBe(true);
    expect(await page.evaluate(() => window.app.activeCall().state)).toBe('connected');
    const before = (await farStats(peer)).packetsReceived;
    await page.waitForTimeout(800);
    expect((await farStats(peer)).packetsReceived).toBeGreaterThan(before);
  });

  test('platformURL option: a custom https platform base is used for the gateway request and the reports', async ({ env }) => {
    const { page, gw } = env;
    const { installPlatform } = await import('../support/platform');
    const custom = await installPlatform(page, gw.wssURL, 'https://platform.e2e.test/v9');
    await env.create({ platformURL: 'https://platform.e2e.test/v9' });
    await env.connect();
    await env.waitEvent('connected');
    await page.evaluate(() => window.app.activeCall().hangup());
    await expect.poll(() => custom.statsFinal.length, { timeout: 10_000 }).toBe(1);
    expect(custom.gatewayRequests).toHaveLength(1);
    expect(env.platform.gatewayRequests).toHaveLength(0);
  });

  test('interval statistics are posted while connected (short window through the internal seam)', async ({ env }) => {
    const { page, platform } = env;
    await page.evaluate(() => window.app.createInternal({ platformURL: 'https://platform.yolla.io/api' }, { statsWindow: 1500 }));
    const { token } = await env.connect();
    await env.waitEvent('connected');
    await expect.poll(() => platform.statsInterval.length, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
    const first = platform.statsInterval[0]!;
    expect(first.path).toBe(`/v1/calls/${token.jti}/stats/interval`);
    expect(first.authorization).toBe(`Bearer ${token.token}`);
    expect(first.body).toMatchObject({ seq: 1, warnings: [] });
    expect(first.body.audio?.packetsReceived).toBeGreaterThan(0);
    await page.evaluate(() => window.app.activeCall().hangup());
    await expect.poll(() => platform.statsFinal.length, { timeout: 10_000 }).toBe(1);
    expect(platform.statsFinal[0]!.body.intervalsSent).toBeGreaterThanOrEqual(1);
  });
});

// The platform here is a real https server and the page has no page.route: with interception on, the browser waits for
// Playwright on every request and a request of an unloading document never leaves.
test.describe('the page goes away mid-call', () => {
  test.use({ platformRoute: false });

  for (const phase of ['connected', 'ringing']) {
    test(`pagehide while ${phase} ends the call (BYE/CANCEL) and still delivers the final report`, async ({ env }) => {
      const { page, gw } = env;
      env.allowErrors.push(/./); // the page is torn down on purpose; its own console is not under test here
      const { startHttpsPlatform } = await import('../support/platform');
      const real = await startHttpsPlatform(gw.wssURL);
      try {
        gw.config.autoAnswer = phase === 'connected';
        await env.create({ platformURL: real.baseURL });
        const { token } = await env.connect();
        await env.waitEvent(phase === 'connected' ? 'connected' : 'ringing');
        if (phase === 'connected') await page.waitForTimeout(500);
        await page.goto('about:blank');
        const method = phase === 'connected' ? 'BYE' : 'CANCEL';
        await gw.waitForRequest(method, 1, 5000);
        expect(gw.request(method).callID).toBe(gw.request('INVITE').callID);
        // the final report is a keepalive fetch started inside the pagehide handler
        await expect.poll(() => real.platform.statsFinal.length, { timeout: 8000 }).toBe(1);
        expect(real.platform.statsFinal[0]!.path).toBe(`/v1/calls/${token.jti}/stats`);
        expect(real.platform.statsFinal[0]!.body.endReason).toBe(phase === 'connected' ? 'local_hangup' : 'cancelled');
        expect(real.platform.statsFinal[0]!.body.sipCallId).toBe(gw.request('INVITE').callID);
      } finally {
        await real.stop();
      }
    });
  }
});
