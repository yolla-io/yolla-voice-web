import { describe, expect, it } from 'vitest';
import { SIPError } from '../../../src/sip/error';
import { ringbackNorthAmerica } from '../../../src/media/tones/tone-spec';
import { VoiceError } from '../../../src/voice/error';
import { SDK_NAME } from '../../../src/voice/network/device-info';
import { FakeTransport } from '../../sip/support/fake-transport';
import { response } from '../../sip/support/test-messages';
import { ClientEnv, DEFAULT_CLI, DEFAULT_JTI, INSTANCE_ID, callToken, makeGateway, turn } from '../support/client-environment';
import { mediaStats } from '../support/fake-media';
import { waitUntil } from '../support/wait';
import { RingBufferLogger } from '../../../src/voice/logging';
import type { LogsNetwork } from '../../../src/voice/network/requests';
import * as Errors from '../../../src/voice/error-mapping';

const DOMAIN = 'sip-fra.example.com';

async function rejection(promise: Promise<unknown>): Promise<VoiceError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(VoiceError);
    return error as VoiceError;
  }
  throw new Error('connect succeeded');
}

describe('VoiceClient token calls', () => {
  it('uses the token everywhere', async () => {
    const env = new ClientEnv();
    const token = callToken();
    const call = await env.client.connect(token, { delegate: env.delegate });
    const invite = await env.nextRequest(0, 'INVITE');
    expect(invite.uri.user).toBe('4915112345678');
    expect(invite.uri.host).toBe(DOMAIN);
    expect(invite.headers.get('To')).toBe(`<sip:4915112345678@${DOMAIN}>`);
    // From is the caller's number, the token's `cli`; To is the dialed number. The call id is only in the token.
    expect(invite.headers.get('From')?.startsWith(`<sip:${DEFAULT_CLI}@${DOMAIN}>;tag=`)).toBe(true);
    expect(invite.headers.get('Privacy')).toBeUndefined();
    expect(invite.headers.get('Authorization')).toBe(`Bearer ${token}`);
    expect(invite.headers.get('X-Client-Call-ID')).toBeUndefined(); // no client call id is sent
    expect(invite.headers.get('X-Custom-Params')).toBeUndefined();
    expect(invite.body).toBe('offer-1');
    expect(invite.headers.get('Contact')).toContain(`+sip.instance="<urn:uuid:${INSTANCE_ID}>"`);
    expect(env.gateway.bearers).toEqual([token]);
    expect(env.gateway.devices[0]?.device.network).toBe('wifi');
    expect(env.media.configurations[0]?.iceServers).toEqual([turn, { urls: ['stun:app.example.com'] }]);
    expect(call.callID).toBe(DEFAULT_JTI);
    expect(call.to).toBe('4915112345678');
    expect(call.from).toEqual({ kind: 'verified', number: DEFAULT_CLI });
  });

  it('a Call has no uuid and connect accepts only delegate and signal', async () => {
    const env = new ClientEnv();
    const call = await env.client.connect(callToken(), { delegate: env.delegate });
    expect('uuid' in call).toBe(false);
    expect(Object.keys(call).sort()).toEqual(['callID', 'from', 'to']);
  });

  it('From is the cli exactly as the token has it', async () => {
    const env = new ClientEnv();
    const call = await env.client.connect(callToken({ cli: '4917612345678' }), { delegate: env.delegate });
    const invite = await env.nextRequest(0, 'INVITE');
    expect(invite.headers.get('From')?.startsWith(`<sip:4917612345678@${DOMAIN}>;tag=`)).toBe(true);
    expect(invite.contacts[0]?.uri.user).toBe('4917612345678');
    expect(invite.headers.get('Privacy')).toBeUndefined();
    expect(call.from).toEqual({ kind: 'verified', number: '4917612345678' });
  });

  it('a plus sign in cli is sent as written', async () => {
    const env = new ClientEnv();
    await env.client.connect(callToken({ cli: '+4930123456' }), { delegate: env.delegate });
    const invite = await env.nextRequest(0, 'INVITE');
    expect(invite.headers.get('From')?.startsWith(`<sip:+4930123456@${DOMAIN}>;tag=`)).toBe(true);
  });

  it('a token without a caller number is an invalid token, before any network activity', async () => {
    const env = new ClientEnv();
    for (const cli of [null, 'anonymous']) {
      const error = await rejection(env.client.connect(callToken({ cli }), { delegate: env.delegate }));
      expect(error.code).toBe('invalid_token');
      expect(error.message).toBe('Call token: missing cli');
    }
    expect(env.transports).toEqual([]);
    expect(env.media.preflights).toBe(0);
    expect(env.gateway.devices).toEqual([]);
  });

  it('the call id is not checked as a SIP user', async () => {
    const env = new ClientEnv();
    const call = await env.client.connect(callToken({ jti: 'call_>>>???' }), { delegate: env.delegate });
    const invite = await env.nextRequest(0, 'INVITE');
    expect(invite.headers.get('From')?.startsWith(`<sip:${DEFAULT_CLI}@${DOMAIN}>;tag=`)).toBe(true);
    expect(call.callID).toBe('call_>>>???');
  });

  it('a cli that cannot be a SIP user is an invalid token', async () => {
    const env = new ClientEnv();
    const error = await rejection(env.client.connect(callToken({ cli: '49 30>123' }), { delegate: env.delegate }));
    expect(error.code).toBe('invalid_token');
    expect(error.message).toBe('Call token: cli cannot be a SIP user');
    expect(env.transports).toEqual([]);
    expect(env.media.configurations).toEqual([]);
    expect(env.media.preflights).toBe(0); // validated before the microphone prompt
    expect(env.gateway.devices).toEqual([]);
  });

  it('a malformed token fails before any network activity', async () => {
    const env = new ClientEnv();
    for (const bad of [callToken({ to: null }), 'not-a-jwt', 'a.b.c', callToken({ jti: '' })]) {
      expect((await rejection(env.client.connect(bad, { delegate: env.delegate }))).code).toBe('invalid_token');
    }
    expect(env.gateway.devices).toEqual([]);
    expect(env.transports).toEqual([]);
    expect(env.media.preflights).toBe(0);
    expect(env.monitors).toEqual([]);
  });

  it('microphone refusal fails before the gateway request and any SIP traffic', async () => {
    const env = new ClientEnv();
    env.media.preflightError = Errors.microphoneDenied();
    const error = await rejection(env.client.connect(callToken(), { delegate: env.delegate }));
    expect(error.code).toBe('microphone_denied');
    expect(env.gateway.devices).toEqual([]);
    expect(env.transports).toEqual([]);
    expect(env.media.configurations).toEqual([]);
    expect(env.client.activeCall).toBeUndefined();
    // the client is usable again
    env.media.preflightError = undefined;
    await env.client.connect(callToken(), { delegate: env.delegate });
    await env.nextRequest(0, 'INVITE');
  });

  it('a MediaError microphone denial maps to microphone_denied', async () => {
    const { MediaError } = await import('../../../src/media/types');
    const env = new ClientEnv();
    env.media.preflightError = new MediaError('microphoneDenied');
    expect((await rejection(env.client.connect(callToken(), {}))).code).toBe('microphone_denied');
    expect(env.gateway.devices).toEqual([]);
  });

  it('preflights the microphone before the gateway request', async () => {
    const env = new ClientEnv();
    await env.client.connect(callToken(), { delegate: env.delegate });
    expect(env.media.preflights).toBe(1);
  });

  it('gateway failures fail connect before any signalling', async () => {
    for (const code of ['sdk_unsupported', 'invalid_token', 'network_error']) {
      const env = new ClientEnv();
      env.gateway.result = { error: new VoiceError(code, 'gateway said no') };
      const error = await rejection(env.client.connect(callToken(), { delegate: env.delegate }));
      expect(error.code).toBe(code);
      expect(env.transports).toEqual([]);
      expect(env.media.configurations).toEqual([]);
      expect(env.client.activeCall).toBeUndefined();
    }
  });

  it('every call fetches the gateway, even with the same token; one user agent per call', async () => {
    const env = new ClientEnv();
    await env.placeAndEndCall();
    await env.placeAndEndCall();
    expect(env.gateway.devices).toHaveLength(2);
    expect(env.gateway.bearers).toEqual([callToken(), callToken()]);
    expect(env.transports).toHaveLength(2);
    expect(env.media.configurations).toHaveLength(2);
  });

  it('every call gets its own user agent and its own bearer', async () => {
    const env = new ClientEnv();
    const t1 = callToken({ jti: 'call_1' });
    const t2 = callToken({ jti: 'call_2' });
    const first = await env.placeAndEndCall(t1);
    const second = await env.placeAndEndCall(t2);
    expect(first.headers.get('Authorization')).toBe(`Bearer ${t1}`);
    expect(second.headers.get('Authorization')).toBe(`Bearer ${t2}`);
    expect(env.transports).toHaveLength(2);
    expect(env.transports.every((t) => t.sentAtDisconnect !== undefined)).toBe(true);
    expect(env.gateway.bearers).toEqual([t1, t2]);
  });

  it('the gateway request carries the DeviceInfo of this install', async () => {
    const env = new ClientEnv({ configuration: { app: { version: '2.1.0', build: '77', bundleId: 'com.example.app' } } });
    await env.client.connect(callToken(), { delegate: env.delegate });
    const device = env.gateway.devices[0]!;
    expect(device.deviceId).toBe(`urn:uuid:${INSTANCE_ID}`);
    expect(device.device.platform).toBe('web');
    expect(device.device.network).toBe('wifi');
    expect(device.app).toEqual({ bundleId: 'com.example.app', version: '2.1.0', build: '77' });
    expect(device.sdk.name).toBe(SDK_NAME);
    expect(env.monitors[0]?.started).toBe(1);
    expect(env.monitors[0]?.stopped).toBe(1);
  });

  it('the network is omitted when the path is not satisfied', async () => {
    const env = new ClientEnv();
    env.path = { isSatisfied: false, interfaces: new Set(), isExpensive: false };
    await env.client.connect(callToken(), { delegate: env.delegate });
    expect(env.gateway.devices[0]?.device.network).toBeUndefined();
  });

  it('REGISTER comes first and the INVITE only after its 200 OK', async () => {
    const env = new ClientEnv({ register: undefined });
    const connect = env.client.connect(callToken(), { delegate: env.delegate });
    const transport = await env.transportAt(0);
    const register = await transport.nextSentRequest();
    expect(register.method).toBe('REGISTER');
    expect(register.uri.host).toBe(DOMAIN);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(transport.sent).toHaveLength(1); // the INVITE waits for the REGISTER's answer
    transport.receive(response(200, register));
    expect((await transport.nextSentRequest()).method).toBe('INVITE');
    await connect;
  });

  it('a rejected REGISTER fails the call without an INVITE', async () => {
    const env = new ClientEnv({ register: undefined });
    const connect = env.client.connect(callToken(), { delegate: env.delegate });
    const transport = await env.transportAt(0);
    const register = await transport.nextSentRequest();
    transport.receive(response(403, register));
    expect((await rejection(connect)).code).toBe('sip_403');
    expect(transport.sent).toHaveLength(1);
    expect(env.client.activeCall).toBeUndefined();
    await waitUntil(() => env.media.sessions[0]?.closed === true, 'media not closed'); // offer made, never sent
    await env.waitForDisconnect(0);
  });

  it('register off sends the INVITE straight away', async () => {
    const env = new ClientEnv({ register: false });
    await env.client.connect(callToken(), { delegate: env.delegate });
    expect((await (await env.transportAt(0)).nextSentRequest()).method).toBe('INVITE');
  });

  it('the SIP user is the cli in REGISTER and INVITE; the call id is only in the bearer token', async () => {
    const env = new ClientEnv({ register: undefined });
    const connect = env.client.connect(callToken({ sub: 'r_0aa56aaa731ce515ea6c5052' }), { delegate: env.delegate });
    const transport = await env.transportAt(0);
    const register = await transport.nextSentRequest();
    expect(register.method).toBe('REGISTER');
    expect(register.to?.uri.toString()).toBe(`sip:${DEFAULT_CLI}@${DOMAIN}`);
    expect(register.from?.uri.toString()).toBe(`sip:${DEFAULT_CLI}@${DOMAIN}`);
    expect(register.contacts[0]?.uri.user).toBe(DEFAULT_CLI);
    expect(register.headers.items.filter((h) => h.name !== 'Authorization' && h.value.includes(DEFAULT_JTI))).toEqual([]);
    transport.receive(response(200, register));
    const invite = await transport.nextSentRequest();
    expect(invite.uri.toString()).toBe(`sip:4915112345678@${DOMAIN}`);
    expect(invite.to?.uri.toString()).toBe(`sip:4915112345678@${DOMAIN}`);
    expect(invite.from?.uri.toString()).toBe(`sip:${DEFAULT_CLI}@${DOMAIN}`);
    expect(invite.contacts[0]?.uri.user).toBe(DEFAULT_CLI);
    expect(invite.headers.items.filter((h) => h.name !== 'Authorization' && h.value.includes(DEFAULT_JTI))).toEqual([]);
    await connect;
  });

  it('ICE servers are the gateway ones then the configured ones; preferRelay is passed on', async () => {
    const env = new ClientEnv({ configuration: { preferRelay: true, iceServers: [{ urls: ['stun:one.example.com'] }, { urls: ['stun:two.example.com'] }] } });
    await env.client.connect(callToken(), { delegate: env.delegate });
    const configuration = env.media.configurations[0]!;
    expect(configuration.iceServers).toEqual([turn, { urls: ['stun:one.example.com'] }, { urls: ['stun:two.example.com'] }]);
    expect(configuration.preferRelay).toBe(true);
  });

  it('preferRelay defaults to false', async () => {
    const env = new ClientEnv();
    await env.client.connect(callToken(), { delegate: env.delegate });
    expect(env.media.configurations[0]?.preferRelay).toBe(false);
  });

});

describe('VoiceClient token call statistics', () => {
  it('a rejected token call posts the final stats', async () => {
    const env = new ClientEnv();
    const token = callToken();
    const invite = await env.placeAndEndCall(token, 403);
    await env.stats.waitForFinals(1);
    const final = env.stats.finals[0]!;
    expect(final.callID).toBe(DEFAULT_JTI);
    expect(final.bearer).toBe(token);
    expect(final.body.deviceId.startsWith('urn:uuid:')).toBe(true);
    expect(final.body.sipCallId).toBe(invite.callID);
    expect(invite.callID).toBeDefined();
    expect(final.body.endReason).toBe('failed');
    expect(final.body.sipCode).toBe(403);
    expect(final.body.duration).toBe(0);
    expect(env.stats.intervals).toEqual([]);
  });

  it('an answered token call posts intervals and the final report', async () => {
    const env = new ClientEnv();
    const token = callToken();
    const call = await env.client.connect(token, { delegate: env.delegate });
    const invite = await env.nextRequest(0, 'INVITE');
    const transport = env.transport;
    // All-zero samples do not count towards a window (an empty window posts nothing): give the media an RTT.
    expect(env.media.sessions).toHaveLength(1);
    env.media.sessions[0]!.statsValue = mediaStats({ rttMs: 42 });
    transport.receive(response(200, invite, { sdp: 'v=0\r\nanswer\r\n' }));
    await env.delegate.waitFor('connected');
    await env.clock.advance(30_000);
    await env.stats.waitForIntervals(1);
    const interval = env.stats.intervals[0]!;
    expect(interval.callID).toBe(DEFAULT_JTI);
    expect(interval.bearer).toBe(token);
    expect(interval.body.seq).toBe(1);
    expect(interval.body.audio?.rttMs).toBe(42);
    expect(interval.body.windowSec).toBe(30);

    const hangup = call.hangup();
    const bye = await env.nextRequest(0, 'BYE');
    transport.receive(response(200, bye, { contact: null }));
    await hangup;
    await env.stats.waitForFinals(1);
    const final = env.stats.finals[0]!;
    await waitUntil(() => env.stats.finals.length === 1);
    expect(final.body.endReason).toBe('local_hangup');
    expect(final.body.sipCallId).toBe(invite.callID);
    expect(final.body.intervalsSent).toBe(1);
  });

  it('the second call reports with its own token', async () => {
    const env = new ClientEnv();
    const t1 = callToken({ jti: 'call_1' });
    const t2 = callToken({ jti: 'call_2' });
    const first = await env.placeAndEndCall(t1);
    await env.stats.waitForFinals(1);
    const second = await env.placeAndEndCall(t2);
    await env.stats.waitForFinals(2);
    const finals = env.stats.finals;
    expect(finals.map((f) => f.bearer)).toEqual([t1, t2]);
    expect(finals.map((f) => f.callID)).toEqual(['call_1', 'call_2']);
    expect(finals.map((f) => f.body.sipCallId)).toEqual([first.callID, second.callID]);
  });
});

describe('VoiceClient call control', () => {
  it('a ringing call plays ringback through the client tone player', async () => {
    const env = new ClientEnv();
    await env.client.connect(callToken({ to: '12129418900' }), { delegate: env.delegate });
    const invite = await env.nextRequest(0, 'INVITE');
    env.transport.receive(response(180, invite));
    await env.delegate.waitFor('ringing:false');
    await waitUntil(() => env.tones.played.length > 0, 'no tone');
    expect(env.tones.played).toEqual([ringbackNorthAmerica]);
  });

  it('connect sends the media offer and applies the answer', async () => {
    const env = new ClientEnv();
    const call = await env.client.connect(callToken(), { delegate: env.delegate });
    const invite = await env.nextRequest(0, 'INVITE');
    expect(invite.body).toBe('offer-1');
    expect(invite.headers.get('Content-Type')).toBe('application/sdp');
    env.transport.receive(response(200, invite, { sdp: 'v=0\r\nanswer\r\n' }));
    await env.delegate.waitFor('connected');
    expect(call.state).toBe('connected');
    expect(env.media.sessions[0]?.remoteAnswers).toEqual(['v=0\r\nanswer\r\n']);
    expect((await env.transport.nextSentRequest()).method).toBe('ACK');
  });

  it('an INVITE rejection closes the media and reports the failure', async () => {
    const env = new ClientEnv();
    const call = await env.client.connect(callToken(), { delegate: env.delegate });
    const invite = await env.nextRequest(0, 'INVITE');
    env.transport.receive(response(486, invite));
    await env.delegate.waitFor('failed');
    expect(call.endReason).toBe('busy');
    expect(env.media.sessions[0]?.closed).toBe(true);
    await waitUntil(() => env.client.activeCall === undefined, 'activeCall still set');
    await env.waitForDisconnect(0);
  });

  it('a second connect while a call is active is rejected', async () => {
    const env = new ClientEnv();
    await env.client.connect(callToken(), { delegate: env.delegate });
    await env.nextRequest(0, 'INVITE');
    expect((await rejection(env.client.connect(callToken({ jti: 'call_2' }), { delegate: env.delegate }))).code).toBe('call_in_progress');
    expect(env.gateway.devices).toHaveLength(1);
    expect(env.transports).toHaveLength(1);
  });

  it('of two concurrent connects only one gets through', async () => {
    const env = new ClientEnv();
    env.gateway.delay = 20;
    const results = await Promise.allSettled([
      env.client.connect(callToken({ jti: 'call_1' }), { delegate: env.delegate }),
      env.client.connect(callToken({ jti: 'call_2' }), { delegate: env.delegate }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect((rejected?.reason as VoiceError).code).toBe('call_in_progress');
    expect(env.gateway.devices).toHaveLength(1);
    expect(env.transports).toHaveLength(1);
  });

  it('after a call ended, concurrent connects let only one through', async () => {
    const env = new ClientEnv();
    await env.client.connect(callToken(), { delegate: env.delegate });
    const invite = await env.nextRequest(0, 'INVITE');
    env.transport.receive(response(486, invite));
    await waitUntil(() => env.media.sessions[0]!.closed, 'media not closed');
    const results = await Promise.allSettled([
      env.client.connect(callToken({ jti: 'call_2' }), { delegate: env.delegate }),
      env.client.connect(callToken({ jti: 'call_3' }), { delegate: env.delegate }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(env.transports).toHaveLength(2);
  });

  it('disconnect hangs up, drops the signalling connection and silences tones', async () => {
    const env = new ClientEnv();
    await env.client.connect(callToken(), { delegate: env.delegate });
    const invite = await env.nextRequest(0, 'INVITE');
    const transport = env.transport;
    transport.receive(response(200, invite, { sdp: 'v=0\r\n' }));
    await env.delegate.waitFor('connected');
    await transport.nextSentRequest(); // ACK
    const stops = env.tones.stops;
    const stop = env.client.disconnect();
    const bye = await transport.nextSentRequest();
    expect(bye.method).toBe('BYE');
    transport.receive(response(200, bye, { contact: null }));
    await stop;
    await env.delegate.waitFor('disconnected');
    expect(env.delegate.endReasons).toEqual(['localHangup']);
    expect(env.tones.stops).toBeGreaterThan(stops);
    expect(transport.sentAtDisconnect).toBeDefined();
    expect(env.client.activeCall).toBeUndefined();
    expect(env.media.preflightCancels).toBeGreaterThan(0);
  });

  it('disconnect with no call is harmless', async () => {
    const env = new ClientEnv();
    await env.client.disconnect();
    expect(env.tones.stops).toBe(1);
  });

  it('disconnect cancels a gateway request in flight', async () => {
    const env = new ClientEnv();
    env.gateway.delay = 5000;
    const connect = env.client.connect(callToken(), { delegate: env.delegate });
    await waitUntil(() => env.gateway.devices.length > 0, 'no gateway request');
    await env.client.disconnect();
    expect((await rejection(connect)).code).toBe('cancelled');
    expect(env.transports).toEqual([]);
  });

  it('an abort signal cancels the attempt before the signalling starts', async () => {
    const env = new ClientEnv();
    env.gateway.delay = 5000;
    const abort = new AbortController();
    const connect = env.client.connect(callToken(), { delegate: env.delegate, signal: abort.signal });
    await waitUntil(() => env.gateway.devices.length > 0, 'no gateway request');
    abort.abort();
    expect((await rejection(connect)).code).toBe('cancelled');
    expect(env.transports).toEqual([]);
    expect(env.client.activeCall).toBeUndefined();
  });

  it('an already aborted signal fails at once', async () => {
    const env = new ClientEnv();
    const abort = new AbortController();
    abort.abort();
    expect((await rejection(env.client.connect(callToken(), { signal: abort.signal }))).code).toBe('cancelled');
    expect(env.transports).toEqual([]);
  });

  it('an abort after connect returned does not end the call', async () => {
    const env = new ClientEnv({ register: undefined });
    const abort = new AbortController();
    const connect = env.client.connect(callToken(), { delegate: env.delegate, signal: abort.signal });
    const transport = await env.transportAt(0);
    const register = await transport.nextSentRequest();
    transport.receive(response(200, register));
    await transport.nextSentRequest(); // INVITE
    await connect; // connect resolves once the INVITE is sent
    abort.abort();
    expect(env.client.activeCall).toBeDefined();
  });

  it('signalling loss and restore during a call triggers an ICE restart', async () => {
    const env = new ClientEnv();
    await env.client.connect(callToken(), { delegate: env.delegate });
    const invite = await env.nextRequest(0, 'INVITE');
    const transport = env.transport;
    transport.receive(response(200, invite, { sdp: 'v=0\r\n' }));
    await env.delegate.waitFor('connected');
    await transport.nextSentRequest(); // ACK
    transport.dropConnection();
    transport.restoreConnection();
    await env.delegate.waitFor('reconnecting');
    const reinvite = await transport.nextSentRequest();
    expect(reinvite.method).toBe('INVITE');
    expect(reinvite.body).toBe('offer-2-restart');
  });
});

describe('VoiceClient default gateway network', () => {
  it('posts to /v1/gateway with the bearer token and the DeviceInfo body', async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const env = new ClientEnv({
      internals: {
        gatewayNetwork: undefined as never,
        apiURL: 'https://api.example.com',
        fetch: async (url, init) => {
          requests.push({ url, init });
          return new Response(
            JSON.stringify({
              ttl: 3600,
              sip: { wssUrl: 'wss://sip-fra.example.com/sip', domain: DOMAIN, uri: `sip:u@${DOMAIN}` },
              iceServers: [{ urls: ['stun:stun.example.com'] }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        },
      },
    });
    const token = callToken();
    await env.client.connect(token, { delegate: env.delegate });
    const invite = await env.nextRequest(0, 'INVITE');
    expect(invite.uri.host).toBe(DOMAIN);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe('https://api.example.com/v1/gateway');
    const headers = new Headers(requests[0]!.init.headers);
    expect(headers.get('Authorization')).toBe(`Bearer ${token}`);
    const body = JSON.parse(requests[0]!.init.body as string) as { deviceId: string; sdk: { name: string }; device: { network: string } };
    expect(body.deviceId).toBe(`urn:uuid:${INSTANCE_ID}`);
    expect(body.sdk.name).toBe(SDK_NAME);
    expect(body.device.network).toBe('wifi');
    expect(env.media.configurations[0]?.iceServers[0]).toEqual({ urls: ['stun:stun.example.com'] });
  });
});

describe('VoiceClient transport errors', () => {
  it('a rejected upgrade is an invalid token', async () => {
    const env = new ClientEnv({
      internals: {
        sipTransportFactory: () => {
          const transport = new FakeTransportWithError();
          return transport;
        },
      },
    });
    const error = await rejection(env.client.connect(callToken(), { delegate: env.delegate }));
    expect(error.code).toBe('invalid_token');
    expect(error.sipStatus).toBe(401);
    expect(env.client.activeCall).toBeUndefined();
  });
});

class FakeTransportWithError extends FakeTransport {
  constructor() {
    super();
    this.connectError = SIPError.unauthorized();
  }
}

class RecordingLogsNetwork implements LogsNetwork {
  readonly uploads: Array<{ zip: Uint8Array; fileName: string; deviceId: string; bearer: string }> = [];
  error: Error | undefined;
  async upload(zip: Uint8Array, fileName: string, deviceId: string, bearer: string): Promise<void> {
    this.uploads.push({ zip, fileName, deviceId, bearer });
    if (this.error) throw this.error;
  }
}

describe('VoiceClient log upload', () => {
  function setup(o: { sendLogsAfterCall?: boolean } = {}) {
    const logs = new RecordingLogsNetwork();
    const logger = new RingBufferLogger();
    const env = new ClientEnv({
      gateway: makeGateway({ sendLogsAfterCall: o.sendLogsAfterCall ?? true }),
      internals: { logger, logsNetwork: logs },
    });
    return { env, logs, logger };
  }

  it('uploads the log as a zip with the call token after the call, then drops the delivered lines', async () => {
    const { env, logs, logger } = setup();
    const token = callToken();
    await env.placeAndEndCall(token);
    await waitUntil(() => logs.uploads.length === 1, 'no upload');
    const upload = logs.uploads[0]!;
    expect(upload.bearer).toBe(token);
    expect(upload.deviceId).toBe(`urn:uuid:${INSTANCE_ID}`);
    expect(upload.fileName).toMatch(/^yolla-voice-web-\d{8}T\d{6}Z\.zip$/);
    expect(new DataView(upload.zip.buffer).getUint32(0, true)).toBe(0x04034b50);
    expect(new TextDecoder().decode(upload.zip)).toContain('call ' + DEFAULT_JTI);
    await waitUntil(() => logger.text().includes('logs uploaded'), 'lines not dropped');
    expect(logger.text()).not.toContain('call ' + DEFAULT_JTI);
  });

  it('does nothing when the platform does not ask', async () => {
    const { env, logs } = setup({ sendLogsAfterCall: false });
    await env.placeAndEndCall();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(logs.uploads).toEqual([]);
  });

  it('cannot be turned off by the app (the platform decides)', async () => {
    const logs = new RecordingLogsNetwork();
    const env = new ClientEnv({
      gateway: makeGateway({ sendLogsAfterCall: true }),
      configuration: { uploadLogs: false } as never,
      internals: { logger: new RingBufferLogger(), logsNetwork: logs },
    });
    await env.placeAndEndCall();
    await waitUntil(() => logs.uploads.length === 1, 'no upload');
  });

  it('keeps the lines when the upload fails, and says so', async () => {
    const { env, logs, logger } = setup();
    logs.error = new VoiceError('payload_too_large', 'max');
    await env.placeAndEndCall();
    await waitUntil(() => logger.text().includes('log upload failed: payload_too_large'), 'failure not logged');
    expect(logger.text()).toContain('call ' + DEFAULT_JTI);
  });

  it('is skipped when the logger cannot export (an app-independent internal seam)', async () => {
    const logs = new RecordingLogsNetwork();
    const env = new ClientEnv({ gateway: makeGateway({ sendLogsAfterCall: true }), internals: { logsNetwork: logs } });
    await env.placeAndEndCall();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(logs.uploads).toEqual([]);
  });
});
