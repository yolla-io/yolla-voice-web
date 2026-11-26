// Audio device selection through the public API in real Chrome. Chrome's fake devices
// (`--use-fake-device-for-media-stream`) list a `default` pseudo-device plus "Fake Audio Input 1/2" and
// "Fake Audio Output 1/2", with labels (the fake UI grants permission up front).
import type { Page } from '@playwright/test';
import { expect, farStats, test } from '../support/call-fixtures';

type Env = Parameters<Parameters<typeof test>[2]>[0]['env'];

const listDevices = (page: Page) => page.evaluate(() => window.app.activeClient().listAudioDevices());
const senderState = (page: Page) =>
  page.evaluate(() => {
    const t = window.app.pc().getSenders()[0]!.track as MediaStreamTrack;
    return { id: t.id, enabled: t.enabled, readyState: t.readyState, deviceId: t.getSettings().deviceId };
  });
const packetsSent = (page: Page) => page.evaluate(() => window.app.activeCall().stats().media.packetsSent);

/** Outgoing packets keep growing (stats are sampled once a second). */
async function expectAudioFlowing(page: Page): Promise<void> {
  const before = await packetsSent(page);
  await page.waitForFunction((n) => window.app.activeCall().stats().media.packetsSent > n + 20, before, { timeout: 10_000 });
}

async function connectedCall(env: Env, config: Record<string, unknown> = {}): Promise<void> {
  await env.create(config);
  const { result } = await env.connect();
  expect(result.error).toBeUndefined();
  await env.waitEvent('connected');
  await expectAudioFlowing(env.page);
}

test.describe('audio devices', () => {
  test('listAudioDevices lists fake inputs and outputs and marks the default', async ({ env }) => {
    await env.create();
    const { inputs, outputs } = await listDevices(env.page);
    expect(inputs.map((d) => d.label)).toEqual(['Fake Default Audio Input', 'Fake Audio Input 1', 'Fake Audio Input 2']);
    expect(outputs.map((d) => d.label)).toEqual(['Fake Default Audio Output', 'Fake Audio Output 1', 'Fake Audio Output 2']);
    expect(inputs.map((d) => d.isDefault)).toEqual([true, false, false]);
    expect(outputs.map((d) => d.isDefault)).toEqual([true, false, false]);
    expect(inputs[0]).toMatchObject({ deviceId: 'default', kind: 'input' });
    expect(outputs[1]!.kind).toBe('output');
  });

  test('switching the microphone during a call: new live track on the sender, old one ended, audio keeps flowing', async ({ env }) => {
    const { page, peer } = env;
    await connectedCall(env);
    const { inputs } = await listDevices(page);
    const target = inputs[1]!.deviceId;
    const before = await senderState(page);
    expect(before.deviceId).toBe('default');
    await page.evaluate(() => { window.__old = window.app.pc().getSenders()[0]!.track; });

    const result = await page.evaluate((id) => window.app.catching(() => window.app.activeCall().setInputDevice(id)), target);
    expect(result.error).toBeUndefined();
    const after = await senderState(page);
    expect(after.id).not.toBe(before.id);
    expect(after.readyState).toBe('live');
    expect(after.deviceId).toBe(target);
    expect(await page.evaluate(() => window.__old?.readyState)).toBe('ended');
    expect(await page.evaluate(() => window.app.activeCall().inputDeviceId)).toBe(target);

    await expectAudioFlowing(page);
    const far0 = await farStats(peer);
    await peer.waitForFunction((n) => window.__peer.stats().then((s) => (s?.packetsReceived ?? 0) > n + 20), far0.packetsReceived);

    // back to the system default
    await page.evaluate(() => window.app.activeCall().setInputDevice(null));
    const def = await senderState(page);
    expect(def.deviceId).toBe('default');
    expect(def.id).not.toBe(after.id);
    expect(await page.evaluate(() => window.app.activeCall().inputDeviceId)).toBeNull();
    await expectAudioFlowing(page);
    expect(await env.names()).toEqual(['ringing', 'connected']); // no renegotiation, no reconnect
    expect(env.gw.reinvites()).toHaveLength(0);
  });

  test('the switch keeps the mute state, and the hold state (silent while held)', async ({ env }) => {
    const { page } = env;
    await connectedCall(env);
    const { inputs } = await listDevices(page);

    await page.evaluate(() => window.app.activeCall().setMuted(true));
    await page.evaluate((id) => window.app.activeCall().setInputDevice(id), inputs[1]!.deviceId);
    expect((await senderState(page)).enabled).toBe(false);
    await page.evaluate(() => window.app.activeCall().setMuted(false));
    expect((await senderState(page)).enabled).toBe(true);

    const hold = await page.evaluate(() => window.app.catching(() => window.app.activeCall().setOnHold(true)));
    expect(hold.error).toBeUndefined();
    await page.evaluate((id) => window.app.activeCall().setInputDevice(id), inputs[2]!.deviceId);
    const held = await senderState(page);
    expect(held.deviceId).toBe(inputs[2]!.deviceId);
    expect(held.enabled).toBe(false);
    await page.evaluate(() => window.app.activeCall().setOnHold(false));
    expect((await senderState(page)).enabled).toBe(true);
    await expectAudioFlowing(page);
  });

  test('DTMF still works after the switch', async ({ env }) => {
    const { page } = env;
    await connectedCall(env);
    const { inputs } = await listDevices(page);
    await page.evaluate((id) => window.app.activeCall().setInputDevice(id), inputs[1]!.deviceId);
    const r = await page.evaluate(() => window.app.catching(() => window.app.activeCall().sendDigits('5')));
    expect(r.error).toBeUndefined();
    expect(await page.evaluate(() => window.app.dtmfInserted.map((d) => d.tones))).toEqual(['5']);
  });

  test('a device that does not exist is refused with microphone_unavailable and the old track stays live', async ({ env }) => {
    const { page } = env;
    await connectedCall(env);
    const before = await senderState(page);
    const r = await page.evaluate(() => window.app.catching(() => window.app.activeCall().setInputDevice('no-such-device')));
    expect(r.error?.code).toBe('microphone_unavailable');
    expect(await senderState(page)).toEqual(before);
    expect(await page.evaluate(() => window.app.activeCall().inputDeviceId)).toBeNull();
    expect(await page.evaluate(() => window.app.activeCall().state)).toBe('connected');
    await expectAudioFlowing(page);
  });

  test('a capture track that ends is replaced by the default microphone automatically; the app is not asked', async ({ env }) => {
    const { page } = env;
    await connectedCall(env);
    await page.evaluate(() => window.app.activeCall().setMuted(true));
    // `track.stop()` does not fire `ended` (by spec), and the fake device cannot be unplugged: stop the track and raise
    // the event the browser raises when a device disappears. The SDK listens with `track.onended`.
    const oldId = await page.evaluate(() => {
      const t = window.app.pc().getSenders()[0]!.track as MediaStreamTrack;
      t.stop();
      t.dispatchEvent(new Event('ended'));
      return t.id;
    });
    await page.waitForFunction((id) => {
      const t = window.app.pc().getSenders()[0]!.track;
      return t !== null && t.id !== id && t.readyState === 'live';
    }, oldId);
    expect(await senderState(page)).toMatchObject({ readyState: 'live', enabled: false }); // still muted
    expect(await page.evaluate(() => window.app.activeCall().inputDeviceId)).toBeNull();
    expect(await page.evaluate(() => window.app.activeCall().state)).toBe('connected');
    await page.evaluate(() => window.app.activeCall().setMuted(false));
    await expectAudioFlowing(page);
    expect(await env.names()).not.toContain('microphoneEnded');
  });

  test('setOutputDevice routes the remote audio element (setSinkId on the default sink and a named one) and null resets', async ({ env }) => {
    const { page } = env;
    await connectedCall(env);
    const { outputs } = await listDevices(page);
    const sink = () => page.evaluate(() => window.app.audio().sinkId);
    expect(await sink()).toBe('');
    const named = outputs[1]!.deviceId;
    const r = await page.evaluate((id) => window.app.catching(() => window.app.activeCall().setOutputDevice(id)), named);
    expect(r.error).toBeUndefined();
    expect(await sink()).toBe(named);
    expect(await page.evaluate(() => window.app.activeCall().outputDeviceId)).toBe(named);
    await page.evaluate(() => window.app.activeCall().setOutputDevice('default'));
    expect(await sink()).toBe('default');
    await page.evaluate(() => window.app.activeCall().setOutputDevice(null));
    expect(await sink()).toBe('');
    expect(await page.evaluate(() => window.app.activeCall().outputDeviceId)).toBeNull();
    // remote audio still plays
    expect(await page.evaluate(() => window.app.audio().paused)).toBe(false);
    const bad = await page.evaluate(() => window.app.catching(() => window.app.activeCall().setOutputDevice('no-such-sink')));
    expect(bad.error?.code).toBe('audio_output_unavailable');
    expect(await page.evaluate(() => window.app.activeCall().outputDeviceId)).toBeNull();
    expect(await page.evaluate(() => window.app.supportsOutput)).toBe(true);
  });

  test('configured devices are used from the start (getUserMedia exact, sink on the audio element)', async ({ env }) => {
    const { page } = env;
    await env.create();
    const { inputs, outputs } = await listDevices(page);
    await connectedCall(env, { audio: { inputDeviceId: inputs[2]!.deviceId, outputDeviceId: outputs[2]!.deviceId } });
    expect((await senderState(page)).deviceId).toBe(inputs[2]!.deviceId);
    await page.waitForFunction((id) => window.app.audios[0]?.sinkId === id, outputs[2]!.deviceId);
    expect(await page.evaluate(() => ({ i: window.app.activeCall().inputDeviceId, o: window.app.activeCall().outputDeviceId }))).toEqual({
      i: inputs[2]!.deviceId, o: outputs[2]!.deviceId,
    });
  });

  test('a configured microphone that does not exist is replaced by the default; the call connects', async ({ env }) => {
    const { page } = env;
    await connectedCall(env, { audio: { inputDeviceId: 'unplugged-device' } });
    expect(await page.evaluate(() => window.app.activeCall().inputDeviceId)).toBeNull();
    expect((await senderState(page)).readyState).toBe('live');
    await expectAudioFlowing(page);
  });

  test('onAudioDevicesChanged follows the real devicechange event and stops after dispose', async ({ env }) => {
    const { page } = env;
    await env.create({});
    await page.evaluate(() => {
      window.__changes = 0;
      window.app.create({ onAudioDevicesChanged: () => { window.__changes += 1; } });
    });
    const fire = () => page.evaluate(() => navigator.mediaDevices.dispatchEvent(new Event('devicechange')));
    await fire();
    await fire();
    expect(await page.evaluate(() => window.__changes)).toBe(2);
    await page.evaluate(() => window.app.activeClient().dispose());
    await fire();
    expect(await page.evaluate(() => window.__changes)).toBe(2);
  });
});
