import { type MediaConfiguration, type MediaSession, type MediaSessionFactory, type ICEServer } from '../../../src/media/types';
import type { SIPRequest } from '../../../src/sip/message/message';
import type { VoiceClient, VoiceClientConfiguration } from '../../../src/voice/voice-client';
import { type EnvironmentProbe, type VoiceClientInternals, createVoiceClientWithInternals } from '../../../src/voice/internal';
import { DeviceIdentity, type KeyValueStorage } from '../../../src/voice/device-identity';
import type { NetworkPath } from '../../../src/voice/network-monitor';
import type { DeviceInfo } from '../../../src/voice/network/device-info';
import type { Gateway, GatewayNetwork } from '../../../src/voice/network/requests';
import { FakeTransport } from '../../sip/support/fake-transport';
import { FixedRandom } from '../../sip/support/fixed-random';
import { TestClock } from '../../sip/support/test-clock';
import { response } from '../../sip/support/test-messages';
import { FakeMedia } from './fake-media';
import { FakeNetworkMonitor, wifi } from './fake-network-monitor';
import { FakeStatsNetwork, RecordingStatsLogger } from './fake-stats-network';
import { FakeTonePlayer } from './fake-tone-player';
import { RecordingCallDelegate } from './recording-call-delegate';
import { waitUntil } from './wait';
import * as Errors from '../../../src/voice/error-mapping';

export const DEFAULT_JTI = 'call_01J9ZK3V6H2M8Q4R5S6T7U8V9W';
export const DEFAULT_CLI = '4930123456';
export const INSTANCE_ID = '2b1a7c3e-9f4d-4e0a-8b6c-1d2e3f4a5b6c';

const b64url = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');

/** A call token as the platform issues it; the signature is never examined by the SDK. */
export function callToken(o: { jti?: string; to?: string | null; cli?: string | null; sub?: string } = {}): string {
  const claims: Record<string, unknown> = { jti: o.jti ?? DEFAULT_JTI, sub: o.sub ?? 'r_0aa56aaa731ce515ea6c5052' };
  if (o.to !== null) claims['to'] = o.to ?? '4915112345678';
  if (o.cli !== null) claims['cli'] = o.cli ?? DEFAULT_CLI;
  return `${b64url({ alg: 'ES256', typ: 'JWT' })}.${b64url(claims)}.c2ln`;
}

export const turn: ICEServer = { urls: ['turn:turn-fra.example.com:3478'], username: '1760433600:user-12345', credential: 'hmac' };

export function makeGateway(o: { ttl?: number; wss?: string; sendLogsAfterCall?: boolean } = {}): Gateway {
  return {
    ttl: o.ttl ?? 3600,
    sip: { wssURL: o.wss ?? 'wss://sip-fra.example.com/sip', domain: 'sip-fra.example.com', uri: `sip:user-12345@sip-fra.example.com` },
    iceServers: [turn],
    sendLogsAfterCall: o.sendLogsAfterCall ?? false,
  };
}

export class FakeGatewayNetwork implements GatewayNetwork {
  readonly devices: DeviceInfo[] = [];
  readonly bearers: string[] = [];
  readonly signals: Array<AbortSignal | undefined> = [];
  result: { gateway: Gateway } | { error: unknown };
  /** Real-time delay of the answer in ms; an abort of the request's signal ends it with `cancelled`. */
  delay: number | undefined;

  constructor(gateway: Gateway) {
    this.result = { gateway };
  }

  async gateway(device: DeviceInfo, bearer: string, signal?: AbortSignal): Promise<Gateway> {
    this.devices.push(device);
    this.bearers.push(bearer);
    this.signals.push(signal);
    if (this.delay !== undefined) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, this.delay);
        signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(Errors.cancelled());
        });
      });
    }
    if ('error' in this.result) throw this.result.error;
    return this.result.gateway;
  }
}

export class RecordingMediaFactory implements MediaSessionFactory {
  readonly configurations: MediaConfiguration[] = [];
  readonly sessions: FakeMedia[] = [];
  preflights = 0;
  preflightCancels = 0;
  preflightError: unknown;

  async preflight(): Promise<void> {
    this.preflights += 1;
    if (this.preflightError !== undefined) throw this.preflightError;
  }
  cancelPreflight(): void {
    this.preflightCancels += 1;
  }
  async makeSession(configuration: MediaConfiguration): Promise<MediaSession> {
    const media = new FakeMedia();
    this.configurations.push(configuration);
    this.sessions.push(media);
    return media;
  }
}

class MemoryStorage implements KeyValueStorage {
  private readonly values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

/** A browser that has everything a call needs. */
export const fullEnvironment: EnvironmentProbe = {
  isSecureContext: true,
  navigator: { mediaDevices: { getUserMedia: () => undefined } },
  RTCPeerConnection: function RTCPeerConnection() {},
  WebSocket: function WebSocket() {},
  fetch: () => undefined,
};

export const T0 = 1_793_262_000_000;

/** The public configuration plus the options that only tests may set. */
export type TestConfiguration = VoiceClientConfiguration & Pick<VoiceClientInternals, 'iceServers' | 'preferRelay' | 'tones' | 'register'>;

/** A `VoiceClient` wired to fakes. Every call's user agent gets a fresh `FakeTransport` (see `transports`). */
export class ClientEnv {
  readonly clock = new TestClock();
  readonly transports: FakeTransport[] = [];
  readonly media = new RecordingMediaFactory();
  readonly gateway: FakeGatewayNetwork;
  readonly stats = new FakeStatsNetwork();
  readonly tones = new FakeTonePlayer();
  readonly logger = new RecordingStatsLogger();
  readonly monitors: FakeNetworkMonitor[] = [];
  readonly delegate = new RecordingCallDelegate();
  readonly identity = new DeviceIdentity(new MemoryStorage(), () => INSTANCE_ID);
  /** The path every new network monitor starts with; `undefined` reports none. */
  path: NetworkPath | undefined = wifi;
  readonly client: VoiceClient;
  readonly pageEvents = new EventTarget();

  /** `register` is off unless a test asks, so a test reads the INVITE without answering a REGISTER first. */
  constructor(o: { configuration?: TestConfiguration; register?: boolean | undefined; gateway?: Gateway; internals?: VoiceClientInternals } = {}) {
    this.gateway = new FakeGatewayNetwork(o.gateway ?? makeGateway());
    // The options the SDK does not expose publicly (iceServers, preferRelay, tones, register) are test seams here.
    const { iceServers, preferRelay, tones, register, ...configuration } = o.configuration ?? {};
    const hidden: VoiceClientInternals = { iceServers: iceServers ?? [{ urls: ['stun:app.example.com'] }] };
    if (preferRelay !== undefined) hidden.preferRelay = preferRelay;
    if (tones !== undefined) hidden.tones = tones;
    if ('register' in o) {
      if (o.register !== undefined) hidden.register = o.register;
    } else {
      hidden.register = register ?? false;
    }
    this.client = createVoiceClientWithInternals(configuration, {
      ...hidden,
      environment: fullEnvironment,
      pageEvents: this.pageEvents,
      mediaFactory: this.media,
      tonePlayer: this.tones,
      clock: this.clock,
      random: new FixedRandom(),
      logger: this.logger,
      deviceIdentity: this.identity,
      now: () => T0 + this.clock.now(),
      gatewayNetwork: this.gateway,
      statsNetwork: this.stats,
      sipTransportFactory: () => {
        const transport = new FakeTransport();
        this.transports.push(transport);
        return transport;
      },
      networkMonitorFactory: () => {
        const monitor = new FakeNetworkMonitor();
        if (this.path) monitor.emit(this.path);
        this.monitors.push(monitor);
        return monitor;
      },
      ...o.internals,
    });
  }

  get transport(): FakeTransport {
    const t = this.transports.at(-1);
    if (!t) throw new Error('no transport was created');
    return t;
  }

  /** Waits (real time) until the `index`-th user agent's transport exists. */
  async transportAt(index: number): Promise<FakeTransport> {
    await waitUntil(() => this.transports.length > index, `no transport #${index}`);
    return this.transports[index] as FakeTransport;
  }

  /** The next request of the `index`-th transport that has this method (skips ACKs and the like). */
  async nextRequest(index: number, method: string): Promise<SIPRequest> {
    const transport = await this.transportAt(index);
    for (;;) {
      const request = await transport.nextSentRequest();
      if (request.method === method) return request;
    }
  }

  async waitForDisconnect(index: number): Promise<void> {
    const transport = await this.transportAt(index);
    await waitUntil(() => transport.sentAtDisconnect !== undefined, `transport #${index} never disconnected`);
  }

  /** Places a call with `token` and ends it with a final non-2xx, so the client is idle again. Returns its INVITE. */
  async placeAndEndCall(token = callToken(), status = 486): Promise<SIPRequest> {
    const index = this.transports.length;
    await this.client.connect(token, { delegate: this.delegate });
    const invite = await this.nextRequest(index, 'INVITE');
    const failures = this.delegate.count('failed');
    (await this.transportAt(index)).receive(response(status, invite));
    await waitUntil(() => this.delegate.count('failed') > failures, 'call did not fail');
    await this.waitForDisconnect(index);
    await waitUntil(() => this.client.activeCall === undefined, 'call still active');
    return invite;
  }
}
