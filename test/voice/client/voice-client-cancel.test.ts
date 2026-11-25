import { describe, expect, it } from 'vitest';
import type { MediaConfiguration, MediaSession } from '../../../src/media/types';
import { WebRTCMediaFactory } from '../../../src/media/webrtc-media-session';
import type { SIPRequest } from '../../../src/sip/message/message';
import { VoiceError } from '../../../src/voice/error';
import { FakeTransport } from '../../sip/support/fake-transport';
import { FixedRandom } from '../../sip/support/fixed-random';
import { response } from '../../sip/support/test-messages';
import { ClientEnv, RecordingMediaFactory, callToken } from '../support/client-environment';
import { FakeMedia } from '../support/fake-media';
import { FakeMediaStream } from '../../media/support/fake-webrtc';
import { sleepReal, waitUntil } from '../support/wait';

class Gate {
  readonly promise: Promise<void>;
  open!: () => void;
  constructor() {
    this.promise = new Promise((resolve) => (this.open = resolve));
  }
}

async function failure(promise: Promise<unknown>): Promise<VoiceError> {
  try {
    await promise;
  } catch (error) {
    expect(VoiceError.isVoiceError(error)).toBe(true);
    return error as VoiceError;
  }
  throw new Error('connect succeeded');
}

const invites = (transports: FakeTransport[]): SIPRequest[] =>
  transports.flatMap((t) => t.sentRequests.filter((r) => r.method === 'INVITE'));

class GatedFactory extends RecordingMediaFactory {
  preflightGate: Gate | undefined;
  sessionGate: Gate | undefined;
  offerGate: Gate | undefined;
  override async preflight(): Promise<void> {
    await super.preflight();
    await this.preflightGate?.promise;
  }
  override async makeSession(configuration: MediaConfiguration): Promise<MediaSession> {
    await this.sessionGate?.promise;
    const media = new GatedMedia(this.offerGate);
    this.configurations.push(configuration);
    this.sessions.push(media);
    return media;
  }
}

class GatedMedia extends FakeMedia {
  constructor(private readonly gate: Gate | undefined) {
    super();
  }
  override async createOffer(options: { hold: boolean; iceRestart: boolean }): Promise<string> {
    await this.gate?.promise;
    return super.createOffer(options);
  }
}

function gatedEnv(register = false): { env: ClientEnv; factory: GatedFactory } {
  const factory = new GatedFactory();
  const env = new ClientEnv({ register: register ? undefined : false, internals: { mediaFactory: factory } });
  return { env, factory };
}

describe('connect cancellation (H1, M8)', () => {
  it('abort before preflight: nothing at all happens', async () => {
    const { env, factory } = gatedEnv();
    const abort = new AbortController();
    abort.abort();
    expect((await failure(env.client.connect(callToken(), { signal: abort.signal }))).code).toBe('cancelled');
    expect(factory.preflights).toBe(0);
    expect(env.gateway.devices).toEqual([]);
    expect(env.transports).toEqual([]);
  });

  it('abort during preflight stops before the gateway', async () => {
    const { env, factory } = gatedEnv();
    factory.preflightGate = new Gate();
    const abort = new AbortController();
    const connect = failure(env.client.connect(callToken(), { signal: abort.signal }));
    await waitUntil(() => factory.preflights === 1);
    abort.abort();
    expect((await connect).code).toBe('cancelled');
    expect(env.gateway.devices).toEqual([]);
    expect(factory.preflightCancels).toBeGreaterThan(0);
    expect(env.client.activeCall).toBeUndefined();
    factory.preflightGate.open();
  });

  it('disconnect settles before the permission prompt, and a late grant releases its tracks', async () => {
    let grant!: (stream: MediaStream) => void;
    const factory = new WebRTCMediaFactory({
      getUserMedia: () => new Promise((resolve) => { grant = resolve; }),
    });
    const env = new ClientEnv({ internals: { mediaFactory: factory } });
    const connect = failure(env.client.connect(callToken()));
    await waitUntil(() => grant !== undefined);
    await env.client.disconnect();
    expect((await connect).code).toBe('cancelled');
    expect(env.gateway.devices).toEqual([]);
    const stream = new FakeMediaStream();
    grant(stream.asStream);
    await waitUntil(() => stream.tracks.every((track) => track.stopped));
  });

  it('a late permission denial after cancellation does not change the result', async () => {
    let deny!: (reason: unknown) => void;
    const factory = new WebRTCMediaFactory({
      getUserMedia: () => new Promise((_resolve, reject) => { deny = reject; }),
    });
    const env = new ClientEnv({ internals: { mediaFactory: factory } });
    const abort = new AbortController();
    const connect = failure(env.client.connect(callToken(), { signal: abort.signal }));
    await waitUntil(() => deny !== undefined);
    abort.abort();
    expect((await connect).code).toBe('cancelled');
    deny(Object.assign(new Error('denied'), { name: 'NotAllowedError' }));
    await sleepReal(0);
    expect(env.gateway.devices).toEqual([]);
  });

  it('a new attempt can start while a cancelled permission prompt is still pending', async () => {
    const grants: Array<(stream: MediaStream) => void> = [];
    const factory = new WebRTCMediaFactory({
      getUserMedia: () => new Promise((resolve) => { grants.push(resolve); }),
    });
    const env = new ClientEnv({ internals: { mediaFactory: factory } });
    const firstAbort = new AbortController();
    const first = failure(env.client.connect(callToken(), { signal: firstAbort.signal }));
    await waitUntil(() => grants.length === 1);
    firstAbort.abort();
    expect((await first).code).toBe('cancelled');
    const secondAbort = new AbortController();
    const second = failure(env.client.connect(callToken(), { signal: secondAbort.signal }));
    await waitUntil(() => grants.length === 2);
    const firstStream = new FakeMediaStream();
    grants[0]!(firstStream.asStream);
    await waitUntil(() => firstStream.tracks.every((track) => track.stopped));
    secondAbort.abort();
    expect((await second).code).toBe('cancelled');
    const secondStream = new FakeMediaStream();
    grants[1]!(secondStream.asStream);
    await waitUntil(() => secondStream.tracks.every((track) => track.stopped));
    expect(env.gateway.devices).toEqual([]);
  });

  it('abort during the gateway request stops before the user agent', async () => {
    const { env } = gatedEnv();
    env.gateway.delay = 200;
    const abort = new AbortController();
    const connect = failure(env.client.connect(callToken(), { signal: abort.signal }));
    await waitUntil(() => env.gateway.devices.length === 1);
    abort.abort();
    expect((await connect).code).toBe('cancelled');
    expect(env.transports).toEqual([]);
  });

  it('abort while the user agent starts: the user agent is stopped, no INVITE, no media', async () => {
    const factory = new GatedFactory();
    const transports: FakeTransport[] = [];
    const gate = new Gate();
    class SlowTransport extends FakeTransport {
      override async connect(): Promise<void> {
        await gate.promise;
        return super.connect();
      }
    }
    const env = new ClientEnv({
      internals: {
        mediaFactory: factory,
        sipTransportFactory: () => {
          const t = new SlowTransport();
          transports.push(t);
          return t;
        },
      },
    });
    const abort = new AbortController();
    const connect = failure(env.client.connect(callToken(), { signal: abort.signal }));
    await waitUntil(() => transports.length === 1);
    abort.abort();
    gate.open();
    expect((await connect).code).toBe('cancelled');
    expect(invites(transports)).toEqual([]);
    expect(factory.sessions).toEqual([]);
    await waitUntil(() => transports[0]?.sentAtDisconnect !== undefined, 'user agent not stopped');
  });

  it('abort while the media session is created closes it and sends no INVITE', async () => {
    const { env, factory } = gatedEnv();
    factory.sessionGate = new Gate();
    const abort = new AbortController();
    const connect = failure(env.client.connect(callToken(), { signal: abort.signal }));
    await waitUntil(() => env.transports.length === 1);
    await sleepReal(30);
    abort.abort();
    factory.sessionGate.open();
    expect((await connect).code).toBe('cancelled');
    expect(factory.sessions[0]?.closed).toBe(true);
    expect(invites(env.transports)).toEqual([]);
    await env.waitForDisconnect(0);
  });

  it('abort while the offer is created closes the media and sends no INVITE', async () => {
    const { env, factory } = gatedEnv();
    factory.offerGate = new Gate();
    const abort = new AbortController();
    const connect = failure(env.client.connect(callToken(), { signal: abort.signal }));
    await waitUntil(() => factory.sessions.length === 1);
    abort.abort();
    factory.offerGate.open();
    expect((await connect).code).toBe('cancelled');
    expect(factory.sessions[0]?.closed).toBe(true);
    expect(invites(env.transports)).toEqual([]);
    await env.waitForDisconnect(0);
    expect(env.client.activeCall).toBeUndefined();
  });

  it('abort while REGISTER is pending (inside invite) cancels without an INVITE', async () => {
    const { env, factory } = gatedEnv(true);
    const abort = new AbortController();
    const connect = failure(env.client.connect(callToken(), { signal: abort.signal }));
    const transport = await env.transportAt(0);
    await transport.nextSentRequest(); // REGISTER, never answered
    abort.abort();
    expect((await connect).code).toBe('cancelled');
    expect(invites(env.transports)).toEqual([]);
    expect(factory.sessions[0]?.closed).toBe(true);
  });

  it('abort while the INVITE is built (after createOffer) cancels the session and closes the media', async () => {
    const abort = new AbortController();
    let armed = false;
    class AbortingRandom extends FixedRandom {
      override token(): string {
        if (armed) abort.abort(); // fires inside ua.invite, which then still returns its session
        return super.token();
      }
    }
    class ArmingMedia extends FakeMedia {
      override async createOffer(options: { hold: boolean; iceRestart: boolean }): Promise<string> {
        const offer = await super.createOffer(options);
        armed = true;
        return offer;
      }
    }
    const factory = new RecordingMediaFactory();
    factory.makeSession = async (configuration) => {
      const media = new ArmingMedia();
      factory.configurations.push(configuration);
      factory.sessions.push(media);
      return media;
    };
    const env = new ClientEnv({ internals: { mediaFactory: factory, random: new AbortingRandom() } });
    const connect = failure(env.client.connect(callToken(), { signal: abort.signal }));
    // The gateway: the INVITE went out, so a CANCEL follows; it answers the CANCEL (200) and the INVITE (487).
    const transport = await env.transportAt(0);
    const invite = await transport.nextSentRequest();
    expect(invite.method).toBe('INVITE');
    transport.receive(response(100, invite)); // a CANCEL may only follow a provisional response (RFC 3261 §9.1)
    const cancel = await transport.nextSentRequest();
    expect(cancel.method).toBe('CANCEL');
    transport.receive(response(200, cancel));
    transport.receive(response(487, invite));
    const error = await connect;
    expect(error.code).toBe('cancelled');
    expect(env.client.activeCall).toBeUndefined();
    expect(factory.sessions[0]?.closed).toBe(true);
  });

  it('disconnect() during connect cancels it and awaits it; connect() then works at once', async () => {
    const { env, factory } = gatedEnv();
    env.gateway.delay = 200;
    const first = env.client.connect(callToken(), { delegate: env.delegate }).then(
      () => 'connected',
      (error: unknown) => (error as VoiceError).code,
    );
    await waitUntil(() => env.gateway.devices.length === 1);
    await env.client.disconnect();
    expect(await first).toBe('cancelled');
    env.gateway.delay = undefined;
    const call = await env.client.connect(callToken(), { delegate: env.delegate }); // no call_in_progress
    expect(call.state).toBe('connecting');
    expect(factory.preflights).toBe(2);
    const invite = await env.nextRequest(env.transports.length - 1, 'INVITE');
    expect(invite.method).toBe('INVITE');
  });

  it('disconnect() during media setup sends no INVITE and the next connect works', async () => {
    const { env, factory } = gatedEnv();
    factory.offerGate = new Gate();
    const first = failure(env.client.connect(callToken(), { delegate: env.delegate }));
    await waitUntil(() => factory.sessions.length === 1);
    const stopped = env.client.disconnect();
    factory.offerGate.open();
    await stopped;
    expect((await first).code).toBe('cancelled');
    expect(invites(env.transports)).toEqual([]);
    factory.offerGate = undefined;
    await env.client.connect(callToken(), { delegate: env.delegate });
    await env.nextRequest(1, 'INVITE');
  });

  it('a second connect while one is pending is call_in_progress', async () => {
    const { env } = gatedEnv();
    env.gateway.delay = 100;
    const first = env.client.connect(callToken(), {});
    first.catch(() => {});
    await waitUntil(() => env.gateway.devices.length === 1);
    expect((await failure(env.client.connect(callToken(), {}))).code).toBe('call_in_progress');
    await first;
  });
});

describe('page lifecycle and dispose (M10, low)', () => {
  it('pagehide stops the user agent of an active call without awaiting', async () => {
    const env = new ClientEnv();
    await env.client.connect(callToken(), { delegate: env.delegate });
    const invite = await env.nextRequest(0, 'INVITE');
    env.transport.receive(response(200, invite, { sdp: 'v=0\r\n' }));
    await env.delegate.waitFor('connected');
    env.pageEvents.dispatchEvent(new Event('pagehide'));
    const bye = await env.transport.nextSentRequest(); // ACK
    expect(['ACK', 'BYE']).toContain(bye.method);
    await waitUntil(() => env.transport.sentRequests.some((r) => r.method === 'BYE'), 'no BYE');
  });

  // Found by the real-browser e2e: after pagehide nothing asynchronous runs, so the final report must be sent synchronously.
  it('pagehide posts the final report at once (before the BYE is answered), once', async () => {
    const env = new ClientEnv();
    await env.client.connect(callToken(), { delegate: env.delegate });
    const invite = await env.nextRequest(0, 'INVITE');
    env.transport.receive(response(200, invite, { sdp: 'v=0\r\n' }));
    await env.delegate.waitFor('connected');
    expect(env.stats.finals).toHaveLength(0);
    env.pageEvents.dispatchEvent(new Event('pagehide'));
    expect(env.stats.finals).toHaveLength(1); // synchronously, in the event handler
    expect(env.stats.finals[0]?.body.endReason).toBe('local_hangup');
    await waitUntil(() => env.transport.sentRequests.some((r) => r.method === 'BYE'), 'no BYE');
    const bye = env.transport.sentRequests.find((r) => r.method === 'BYE') as SIPRequest;
    env.transport.receive(response(200, bye));
    await env.delegate.waitFor('disconnected');
    expect(env.stats.finals).toHaveLength(1);
  });

  it('pagehide while ringing reports the attempt as cancelled', async () => {
    const env = new ClientEnv();
    await env.client.connect(callToken(), { delegate: env.delegate });
    const invite = await env.nextRequest(0, 'INVITE');
    env.transport.receive(response(180, invite));
    await env.delegate.waitFor('ringing:false');
    env.pageEvents.dispatchEvent(new Event('pagehide'));
    expect(env.stats.finals.map((f) => f.body.endReason)).toEqual(['cancelled']);
  });

  it('the pagehide listener is removed when the call ends', async () => {
    const env = new ClientEnv();
    const added: string[] = [];
    const removed: string[] = [];
    const add = env.pageEvents.addEventListener.bind(env.pageEvents);
    env.pageEvents.addEventListener = ((type: string, l: EventListenerOrEventListenerObject) => {
      added.push(type);
      add(type, l);
    });
    const remove = env.pageEvents.removeEventListener.bind(env.pageEvents);
    env.pageEvents.removeEventListener = ((type: string, l: EventListenerOrEventListenerObject) => {
      removed.push(type);
      remove(type, l);
    });
    await env.placeAndEndCall();
    expect(added).toEqual(['pagehide']);
    await waitUntil(() => removed.length === 1, 'listener not removed');
  });

  it('connect() unlocks the tone player synchronously, before anything is awaited', async () => {
    const order: string[] = [];
    const tones = Object.assign(new (await import('../support/fake-tone-player')).FakeTonePlayer(), {
      unlock: () => order.push('unlock'),
    });
    const factory = new RecordingMediaFactory();
    const originalPreflight = factory.preflight.bind(factory);
    factory.preflight = async () => {
      order.push('preflight');
      await originalPreflight();
    };
    const env = new ClientEnv({ internals: { tonePlayer: tones, mediaFactory: factory } });
    const promise = env.client.connect(callToken(), {});
    expect(order[0]).toBe('unlock'); // first thing, synchronously, inside the caller's gesture
    await promise;
    expect(order).toEqual(['unlock', 'preflight']);
  });

  it('dispose() ends the call and disposes the tone player', async () => {
    let disposed = 0;
    const tones = Object.assign(new (await import('../support/fake-tone-player')).FakeTonePlayer(), {
      dispose: async () => {
        disposed += 1;
      },
    });
    const env = new ClientEnv({ internals: { tonePlayer: tones } });
    await env.client.connect(callToken(), { delegate: env.delegate });
    const invite = await env.nextRequest(0, 'INVITE');
    env.transport.receive(response(200, invite, { sdp: 'v=0\r\n' }));
    await env.delegate.waitFor('connected');
    const done = env.client.dispose();
    const transport = env.transport;
    await waitUntil(() => transport.sentRequests.some((r) => r.method === 'BYE'), 'no BYE');
    const bye = transport.sentRequests.find((r) => r.method === 'BYE') as SIPRequest;
    transport.receive(response(200, bye, { contact: null }));
    await done;
    expect(disposed).toBe(1);
    expect(env.client.activeCall).toBeUndefined();
  });
});
