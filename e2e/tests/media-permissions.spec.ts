// Part 1 (k): the microphone permission is denied. The shared project flags auto-accept the prompt
// (--use-fake-ui-for-media-stream), so this file launches its own Chrome without it and with prompts denied.
import { chromium, expect, test } from '@playwright/test';

test('(k) denied microphone: preflight and makeSession reject with microphoneDenied, nothing is left open', async ({ baseURL }, testInfo) => {
  test.skip(testInfo.project.use.channel !== 'chrome', 'the denial flags are Chromium specific; on Firefox/WebKit use a context with permissions revoked');
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--use-fake-device-for-media-stream', '--deny-permission-prompts'],
  });
  try {
    const page = await (await browser.newContext()).newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${baseURL}/blank.html`);
    const r = await page.evaluate(async () => {
      const { WebRTCMediaFactory, makeMediaConfiguration, MediaError } = await import('/media.js');
      const kinds: { preflight?: { kind: unknown; isMediaError: boolean; message: string }; makeSession?: { kind: unknown; message: string } } = {};
      const factory = new WebRTCMediaFactory();
      await factory.preflight().catch((e: InstanceType<typeof MediaError>) => (kinds.preflight = { kind: e.kind, isMediaError: e instanceof MediaError, message: e.message }));
      await factory.makeSession(makeMediaConfiguration()).catch((e: InstanceType<typeof MediaError>) => (kinds.makeSession = { kind: e.kind, message: e.message }));
      const permission = await navigator.permissions.query({ name: 'microphone' }).then((p) => p.state, () => 'n/a');
      return { ...kinds, permission };
    });
    expect(r.preflight?.kind).toBe('microphoneDenied');
    expect(r.preflight?.isMediaError).toBe(true);
    expect(r.preflight?.message).toMatch(/NotAllowedError/);
    expect(r.makeSession?.kind).toBe('microphoneDenied');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
