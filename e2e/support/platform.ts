// Mock of the platform's Client HTTP API through page.route (the SDK talks to https://platform.yolla.io/api by default).
import { createServer } from 'node:https';
import type { Page, Route } from '@playwright/test';
import type { DeviceInfo } from '../../src/voice/network/device-info';
import type { FinalStatsBody, IntervalStatsBody } from '../../src/voice/network/requests';
import { selfSignedCertificate } from './tls';

/** A request the mock platform recorded; `Body` is the SDK's own type of that endpoint's JSON body. */
export interface PlatformRequest<Body> {
  path: string;
  authorization: string | undefined;
  body: Body;
}

export interface Platform {
  gatewayRequests: Array<PlatformRequest<DeviceInfo>>;
  statsFinal: Array<PlatformRequest<FinalStatsBody>>;
  statsInterval: Array<PlatformRequest<IntervalStatsBody>>;
  /** Replaces the `/v1/gateway` answer (status + JSON). */
  gatewayOverride?: { status: number; body: unknown } | undefined;
}

const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type',
  'access-control-allow-methods': 'POST, OPTIONS',
};

interface Reply {
  status: number;
  headers: Record<string, string>;
  body?: string;
}

function handle(platform: Platform, wssURL: string, method: string, path: string, authorization: string | undefined, bodyText: string | null): Reply {
  if (method === 'OPTIONS') return { status: 204, headers: cors };
  // The bodies are what the SDK sent, so they have the SDK's own types; a test that sends something else fails on content.
  const record = { path, authorization, body: (bodyText ? JSON.parse(bodyText) : undefined) as unknown };
  if (path === '/v1/gateway') {
    platform.gatewayRequests.push({ ...record, body: record.body as DeviceInfo });
    const override = platform.gatewayOverride;
    const json = override?.body ?? {
      ttl: 300,
      sip: { wssUrl: wssURL, domain: 'sip.test', uri: 'sip:call@sip.test' },
      iceServers: [],
      sendLogsAfterCall: false,
    };
    return { status: override?.status ?? 200, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(json) };
  }
  if (/^\/v1\/calls\/[^/]+\/stats\/interval$/.test(path)) platform.statsInterval.push({ ...record, body: record.body as IntervalStatsBody });
  else if (/^\/v1\/calls\/[^/]+\/stats$/.test(path)) platform.statsFinal.push({ ...record, body: record.body as FinalStatsBody });
  else return { status: 404, headers: cors, body: '{}' };
  return { status: 204, headers: cors };
}

/** Through page.route: no real server, but Playwright cannot see requests an unloading document sends (see `startHttpsPlatform`). */
export async function installPlatform(page: Page, wssURL: string, base = 'https://platform.yolla.io/api'): Promise<Platform> {
  const platform: Platform = { gatewayRequests: [], statsFinal: [], statsInterval: [] };
  await page.route(`${base}/**`, async (route: Route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.slice(new URL(base).pathname.length);
    const reply = handle(platform, wssURL, request.method(), path, request.headers()['authorization'], request.postData());
    return route.fulfill({ status: reply.status, headers: reply.headers, ...(reply.body !== undefined ? { body: reply.body } : {}) });
  });
  return platform;
}

/**
 * A real https platform server (self-signed, Chrome ignores the certificate): the only way to observe what a page that
 * is being unloaded manages to send (`keepalive` fetches), since Playwright's route interception is gone with the page.
 */
export async function startHttpsPlatform(wssURL: string): Promise<{ platform: Platform; baseURL: string; stop(): Promise<void> }> {
  const platform: Platform = { gatewayRequests: [], statsFinal: [], statsInterval: [] };
  const server = createServer(selfSignedCertificate(), (req, res) => {
    if (process.env.E2E_DEBUG) console.log('platform req', req.method, req.url);
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      if (process.env.E2E_DEBUG) console.log('platform <-', req.method, req.url);
      const reply = handle(platform, wssURL, req.method ?? 'GET', new URL(req.url ?? '/', 'https://x').pathname.replace(/^\/api/, ''), req.headers['authorization'], Buffer.concat(chunks).toString('utf8') || null);
      res.writeHead(reply.status, reply.headers).end(reply.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return { platform, baseURL: `https://localhost:${port}/api`, stop: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

let counter = 0;
const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url');

/** A call token the SDK accepts (it reads `jti`, `to`, `cli`; the signature is the gateway's business). */
export function makeToken(overrides: { jti?: string; to?: string; cli?: string } = {}): { token: string; jti: string; to: string; cli: string } {
  counter += 1;
  const jti = overrides.jti ?? `call_01E2E${Date.now().toString(36).toUpperCase()}${counter}`;
  const to = overrides.to ?? '4915112345678';
  const cli = overrides.cli ?? '4917612345678';
  const token = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ jti, to, cli, exp: Math.floor(Date.now() / 1000) + 90 })}.sig`;
  return { token, jti, to, cli };
}
