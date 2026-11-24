import { type Page, expect, test as base } from '@playwright/test';
import type { VoiceClientConfiguration } from '../../src/voice/voice-client';
import type { ConnectResult } from '../app/app';
import { MockGateway } from './mock-gateway';
import { type Platform, installPlatform, makeToken } from './platform';
import { hasOpenSSL } from './tls';

export interface CallEnv {
  /** The page under test (public bundle). */
  page: Page;
  /** The page whose RTCPeerConnection is the gateway's media side. */
  peer: Page;
  gw: MockGateway;
  platform: Platform;
  /** Console errors and uncaught exceptions of both pages; asserted empty after the test unless `allowErrors` matches. */
  errors: string[];
  allowErrors: RegExp[];
  /** Creates the VoiceClient in the page. */
  create(config?: VoiceClientConfiguration): Promise<void>;
  /** `app.connect` with a fresh token; resolves with the result of `connect()`. */
  connect(options?: { token?: ReturnType<typeof makeToken> }): Promise<{ token: ReturnType<typeof makeToken>; result: ConnectResult }>;
  /** Waits until the page's delegate recorded an event. */
  waitEvent(name: string, timeoutMs?: number): Promise<void>;
  names(): Promise<string[]>;
}

export const test = base.extend<{ env: CallEnv; /** Intercept the platform with page.route (default). Off: the test brings its own platform server. */ platformRoute: boolean }>({
  platformRoute: [true, { option: true }],
  env: async ({ page, context, platformRoute }, use) => {
    test.skip(!hasOpenSSL(), 'openssl is not installed: the mock wss gateway needs a self-signed certificate (install the openssl CLI)');
    const errors: string[] = [];
    const watch = (p: Page, name: string): void => {
      p.on('pageerror', (e) => errors.push(`${name} pageerror: ${e.message}`));
      p.on('console', (m) => {
        if (m.type() === 'error') errors.push(`${name} console.error: ${m.text()}`);
      });
    };
    const peer = await context.newPage();
    watch(peer, 'peer');
    await peer.goto('/blank.html');
    await peer.evaluate(async () => {
      const { GatewayPeer } = await import('/media.js');
      window.__peer = new GatewayPeer();
    });
    const gw = await MockGateway.start(peer);
    // page.route makes the browser wait for Playwright on every request: an unloading page's requests would never leave.
    const platform = platformRoute ? await installPlatform(page, gw.wssURL) : { gatewayRequests: [], statsFinal: [], statsInterval: [] };
    watch(page, 'app');
    await page.goto('/app.html');
    await page.waitForFunction(() => window.appReady === true);

    const env: CallEnv = {
      page, peer, gw, platform, errors, allowErrors: [],
      create: (config = {}) => page.evaluate((c) => window.app.create(c), config),
      connect: async (options = {}) => {
        const token = options.token ?? makeToken();
        const result = await page.evaluate((t) => window.app.connect(t), token.token);
        return { token, result };
      },
      waitEvent: async (name, timeoutMs = 15_000) => {
        await page.waitForFunction((n) => window.app.names().includes(n), name, { timeout: timeoutMs });
      },
      names: () => page.evaluate(() => window.app.names()),
    };
    await use(env);

    await page.evaluate(() => window.app.client?.dispose()).catch(() => {});
    await gw.stop();
    expect(errors.filter((e) => !env.allowErrors.some((re) => re.test(e))), 'console errors / unhandled rejections').toEqual([]);
  },
});

/** The far end's media statistics; throws when it has no connection yet. */
export async function farStats(peer: Page): Promise<NonNullable<Awaited<ReturnType<Window['__peer']['stats']>>>> {
  const stats = await peer.evaluate(() => window.__peer.stats());
  if (!stats) throw new Error('the far end has no connection');
  return stats;
}

export { expect };
