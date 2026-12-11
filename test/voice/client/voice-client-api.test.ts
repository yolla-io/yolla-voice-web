import { inspect } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Call } from '../../../src/voice/call';
import { DeviceIdentity } from '../../../src/voice/device-identity';
import { VoiceError } from '../../../src/voice/error';
import { type EnvironmentProbe, createVoiceClientWithInternals } from '../../../src/voice/internal';
import { VoiceClient } from '../../../src/voice/voice-client';
import { response } from '../../sip/support/test-messages';
import { ClientEnv, callToken, fullEnvironment, makeGateway } from '../support/client-environment';
import type { FakeMedia } from '../support/fake-media';
import { waitUntil } from '../support/wait';

afterEach(() => {
  vi.unstubAllGlobals();
  DeviceIdentity.discardShared();
});

async function failure(promise: Promise<unknown>): Promise<VoiceError> {
  try {
    await promise;
  } catch (error) {
    expect(VoiceError.isVoiceError(error)).toBe(true);
    return error as VoiceError;
  }
  throw new Error('connect succeeded');
}

async function connected(env: ClientEnv, token = callToken()): Promise<Call> {
  const call = await env.client.connect(token, { delegate: env.delegate });
  const invite = await env.nextRequest(0, 'INVITE');
  env.transport.receive(response(200, invite, { sdp: 'v=0\r\n' }));
  await env.delegate.waitFor('connected');
  return call;
}

describe('encapsulation (M1, M2)', () => {
  it('no token in the call or the client, however they are inspected', async () => {
    const env = new ClientEnv();
    const token = callToken();
    const payload = token.split('.')[1] as string;
    const call = await connected(env, token);
    const dumps = [
      JSON.stringify(call),
      inspect(call, { depth: 6, showHidden: true }),
      inspect(env.client, { depth: 6, showHidden: true }),
      JSON.stringify(env.client),
      Object.getOwnPropertyNames(call).join(),
      Object.getOwnPropertyNames(env.client).join(),
    ];
    for (const dump of dumps) {
      expect(dump).not.toContain(token);
      expect(dump).not.toContain(payload);
      expect(dump).not.toContain('Bearer');
    }
  });

  it('the engine is unreachable from the call', async () => {
    const env = new ClientEnv();
    const call = await connected(env);
    expect('engine' in call).toBe(false);
    expect((call as unknown as Record<string, unknown>)['engine']).toBeUndefined();
    expect(Reflect.ownKeys(call).map(String).filter((k) => /engine|stats|sink/i.test(k))).toEqual([]);
  });

  it('a Call cannot be constructed by the app', () => {
    const Ctor = Call as unknown as new (init: object) => Call;
    expect(() => new Ctor({ callID: 'x', to: 't', from: { kind: 'anonymous' }, engine: {} })).toThrow();
  });

  it('the public constructor takes only the configuration', () => {
    expect(VoiceClient.length).toBe(0); // `configuration = {}` is the one, defaulted parameter
    const client = createVoiceClientWithInternals({}, { environment: fullEnvironment });
    expect(client).toBeInstanceOf(VoiceClient);
  });

  it('the internals hand-off does not leak into the next plain constructor', async () => {
    const env = new ClientEnv();
    expect(env.client).toBeInstanceOf(VoiceClient);
    const plain = new VoiceClient();
    const error = await failure(plain.connect(callToken(), {})); // real globals: no WebRTC in node
    expect(error.code).toBe('unsupported_environment');
  });
});

describe('delegate gets the real Call (M3)', () => {
  it('callbacks receive the Call returned by connect', async () => {
    const env = new ClientEnv();
    const seen: unknown[] = [];
    const call = await env.client.connect(callToken(), {
      delegate: { callDidConnect: (c) => void seen.push(c), callDidStartRinging: (c) => void seen.push(c) },
    });
    const invite = await env.nextRequest(0, 'INVITE');
    env.transport.receive(response(200, invite, { sdp: 'v=0\r\n' }));
    await waitUntil(() => seen.length > 0);
    expect(seen[0]).toBe(call);
    expect(typeof (seen[0] as Call).hangup).toBe('function');
  });

  it('a rejecting async callback is logged, not an unhandled rejection', async () => {
    const unhandled: unknown[] = [];
    const listener = (reason: unknown): void => void unhandled.push(reason);
    process.on('unhandledRejection', listener);
    try {
      const env = new ClientEnv();
      let called = false;
      await env.client.connect(callToken(), {
        delegate: {
          callDidConnect: async () => {
            called = true;
            throw new Error('app bug');
          },
        },
      });
      const invite = await env.nextRequest(0, 'INVITE');
      env.transport.receive(response(200, invite, { sdp: 'v=0\r\n' }));
      await waitUntil(() => called);
      await waitUntil(() => env.logger.lines.some((l) => l.message.includes('delegate callback rejected: Error')), 'rejection not logged');
      expect(env.logger.lines.some((l) => l.message.includes('app bug'))).toBe(false); // the app's own text never reaches the SDK log
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', listener);
    }
  });
});

describe('environment (M5)', () => {
  it('new VoiceClient() does not throw without crypto.randomUUID (insecure context)', () => {
    const real = globalThis.crypto;
    vi.stubGlobal('crypto', { getRandomValues: <T extends ArrayBufferView>(a: T) => real.getRandomValues(a as never) });
    DeviceIdentity.discardShared();
    expect(() => new VoiceClient()).not.toThrow();
    const identity = DeviceIdentity.shared;
    expect(identity.instanceID).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('an insecure context is rejected before any network or prompt', async () => {
    const env = new ClientEnv({ internals: { environment: { ...fullEnvironment, isSecureContext: false } } });
    expect((await failure(env.client.connect(callToken()))).code).toBe('insecure_context');
    expect(env.media.preflights).toBe(0);
    expect(env.gateway.devices).toEqual([]);
  });

  it.each<[string, Partial<EnvironmentProbe>]>([
    ['getUserMedia', { navigator: { mediaDevices: {} } }],
    ['mediaDevices', { navigator: {} }],
    ['RTCPeerConnection', { RTCPeerConnection: undefined }],
    ['WebSocket', { WebSocket: undefined }],
    ['fetch', { fetch: undefined }],
  ])('a missing %s is unsupported_environment, before any network or prompt', async (what, patch) => {
    const env = new ClientEnv({ internals: { environment: { ...fullEnvironment, ...patch } } });
    const error = await failure(env.client.connect(callToken()));
    expect(error.code).toBe('unsupported_environment');
    expect(error.message).toContain(what === 'mediaDevices' ? 'getUserMedia' : what);
    expect(env.media.preflights).toBe(0);
    expect(env.gateway.devices).toEqual([]);
    expect(env.transports).toEqual([]);
  });
});

describe('validation before any network or prompt (M4, M6)', () => {
  async function untouched(env: ClientEnv, promise: Promise<unknown>, code: string): Promise<void> {
    expect((await failure(promise)).code).toBe(code);
    expect(env.media.preflights).toBe(0);
    expect(env.gateway.devices).toEqual([]);
    expect(env.transports).toEqual([]);
  }

  it('connect(undefined / null / blank / non-string) rejects with a VoiceError', async () => {
    const env = new ClientEnv();
    await untouched(env, env.client.connect(undefined as unknown as string), 'call_token_required');
    await untouched(env, env.client.connect(null as unknown as string), 'call_token_required');
    await untouched(env, env.client.connect('   '), 'call_token_required');
    await untouched(env, env.client.connect(42 as unknown as string), 'invalid_token');
    await untouched(env, env.client.connect({} as unknown as string), 'invalid_token');
  });

  it('surrounding whitespace of the token is trimmed everywhere', async () => {
    const env = new ClientEnv();
    const token = callToken();
    await env.client.connect(`  ${token}\n`, {});
    const invite = await env.nextRequest(0, 'INVITE');
    expect(invite.headers.get('Authorization')).toBe(`Bearer ${token}`);
    expect(env.gateway.bearers).toEqual([token]);
  });

  it('the cli (the SIP user) is checked before the microphone prompt and the gateway', async () => {
    const env = new ClientEnv();
    for (const cli of ['4930 123', '4930@evil.example', 'a\r\nVia: x', 'x>y', 'anonymous']) {
      await untouched(env, env.client.connect(callToken({ cli })), 'invalid_token');
    }
    await untouched(env, env.client.connect(callToken({ cli: null })), 'invalid_token');
  });

  it('the destination must be a SIP URI user', async () => {
    const env = new ClientEnv();
    for (const to of ['4915 1123', '49151@evil.example', 'a\r\nVia: x', 'x>y', '+49;phone-context=x']) {
      await untouched(env, env.client.connect(callToken({ to })), 'invalid_token');
    }
    await env.client.connect(callToken({ to: '+4915112345678' }), {}); // a plain E.164 number passes
  });

  it.each([
    ['ws:// (clear text)', 'ws://sip.example.com/sip'],
    ['https://', 'https://sip.example.com/sip'],
    ['credentials', 'wss://user:pw@sip.example.com/sip'],
    ['garbage', 'not a url'],
    ['whitespace', 'wss://sip.example.com/s ip'],
  ])('a gateway wssUrl that is %s is a protocol error before any socket opens', async (_name, wss) => {
    const env = new ClientEnv({ gateway: makeGateway({ wss }) });
    // `makeGateway` bypasses `decodeGateway`: use the real decoder through the default network instead.
    const { decodeGateway } = await import('../../../src/voice/network/requests');
    expect(() => decodeGateway({ ttl: 1, sip: { wssUrl: wss, domain: 'd.example.com', uri: 'sip:u@d' } })).toThrow(expect.objectContaining({ code: 'protocol_error' }));
    expect(env.transports).toEqual([]);
  });

  it.each(['sip.example.com\r\nVia: x', 'a b', 'a@b', 'a;b', '', 'a/b', '-a.example.com'])('a gateway domain %j is a protocol error', async (domain) => {
    const { decodeGateway } = await import('../../../src/voice/network/requests');
    expect(() => decodeGateway({ ttl: 1, sip: { wssUrl: 'wss://g.example.com/sip', domain, uri: 'sip:u@d' } })).toThrow(expect.objectContaining({ code: 'protocol_error' }));
  });

  it('ICE servers must be STUN/TURN URLs, at most 10', async () => {
    const { decodeGateway } = await import('../../../src/voice/network/requests');
    const gw = (iceServers: unknown) => decodeGateway({ ttl: 1, sip: { wssUrl: 'wss://g.example.com/sip', domain: 'd.example.com', uri: 'sip:u@d' }, iceServers });
    expect(gw([{ urls: ['stun:s.example.com:3478', 'turns:t.example.com:443?transport=tcp'], username: 'u', credential: 'c' }]).iceServers).toHaveLength(1);
    for (const bad of [[{ urls: ['https://x'] }], [{ urls: ['javascript:alert(1)'] }], [{ urls: [] }], Array.from({ length: 11 }, () => ({ urls: ['stun:s'] }))]) {
      expect(() => gw(bad)).toThrow(expect.objectContaining({ code: 'protocol_error' }));
    }
  });

  it.each(['sip-fra.example.com', 'sip.example.com:5061', '203.0.113.7', '[2001:db8::1]:443'])('a gateway domain %s is accepted', async (domain) => {
    const { decodeGateway } = await import('../../../src/voice/network/requests');
    expect(decodeGateway({ ttl: 1, sip: { wssUrl: 'wss://g.example.com/sip', domain, uri: 'sip:u@d' } }).sip.domain).toBe(domain);
  });
});

describe('platform address', () => {
  it('is fixed: a platformURL passed by the app is ignored', async () => {
    const urls: string[] = [];
    const env = new ClientEnv({
      configuration: { platformURL: 'https://attacker.example.com/api' } as never,
      internals: {
        gatewayNetwork: undefined as never,
        apiURL: undefined as never,
        fetch: async (url) => {
          urls.push(url);
          return new Response(JSON.stringify({ ttl: 1, sip: { wssUrl: 'wss://s.example.com/sip', domain: 's.example.com', uri: 'sip:u@s' } }), { status: 200 });
        },
      },
    });
    await env.client.connect(callToken(), {});
    expect(urls).toEqual(['https://platform.yolla.io/api/v1/gateway']);
  });
});

describe('blocked audio playback (M9)', () => {
  it('a playbackBlocked media event reaches the delegate; resumeAudio retries playback', async () => {
    const env = new ClientEnv();
    let blockedWith: unknown;
    const delegate = { ...env.delegate, callDidConnect: () => env.delegate.callDidConnect(), callAudioPlaybackBlocked: (c: Call) => void (blockedWith = c) };
    const call = await env.client.connect(callToken(), { delegate });
    const invite = await env.nextRequest(0, 'INVITE');
    env.transport.receive(response(200, invite, { sdp: 'v=0\r\n' }));
    await waitUntil(() => call.state === 'connected');
    const media = env.media.sessions[0] as FakeMedia & { resumeAudio?: () => Promise<void> };
    let resumed = 0;
    media.resumeAudio = async () => void (resumed += 1);
    (media as { emit(e: string): void }).emit('playbackBlocked');
    await waitUntil(() => blockedWith !== undefined, 'delegate not told');
    expect(blockedWith).toBe(call);
    await call.resumeAudio();
    expect(resumed).toBe(1);
  });

  it('resumeAudio is a no-op when the media session has no such seam', async () => {
    const env = new ClientEnv();
    const call = await connected(env);
    await expect(call.resumeAudio()).resolves.toBeUndefined();
  });
});
