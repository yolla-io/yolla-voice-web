import { TestClock } from '../../sip/support/test-clock';
import { type CallTonesConfig, defaultCallTones } from '../../../src/voice/call-tones';
import { type Call, createCall } from '../../../src/voice/call';
import { CallEngine, type CallEngineConfiguration } from '../../../src/voice/call-engine';
import type { CallStatsSink } from '../../../src/voice/stats/stats-sink';
import type { CallDelegate, CallState } from '../../../src/voice/types';
import type { MediaSession } from '../../../src/media/types';
import { NoopLogger } from '../../../src/sip/logger';
import { FakeMedia } from './fake-media';
import { FakeNetworkMonitor } from './fake-network-monitor';
import { FakeSignaling } from './fake-signaling';
import { FakeTonePlayer } from './fake-tone-player';
import { RecordingCallDelegate } from './recording-call-delegate';
import { waitUntil } from './wait';

export interface EngineEnvironmentOptions {
  configuration?: Partial<CallEngineConfiguration>;
  tones?: CallTonesConfig;
  statsSink?: CallStatsSink;
  delegate?: CallDelegate;
  inputDeviceId?: string | null;
  outputDeviceId?: string | null;
  /** The media session without the optional device methods (a custom `MediaSession`). */
  mediaWithoutDevices?: boolean;
}

/** A `CallEngine` on fakes. `connect()` drives the fake signalling to `confirmed`. */
export class EngineEnvironment {
  readonly signaling = new FakeSignaling();
  readonly media = new FakeMedia();
  readonly network = new FakeNetworkMonitor();
  readonly clock = new TestClock();
  readonly tones = new FakeTonePlayer();
  readonly delegate = new RecordingCallDelegate();
  readonly engine: CallEngine;
  readonly call: Call;

  constructor(options: EngineEnvironmentOptions = {}) {
    this.engine = new CallEngine({
      to: '4915112345678',
      signaling: this.signaling,
      media: options.mediaWithoutDevices ? withoutDeviceMethods(this.media) : this.media,
      network: this.network,
      clock: this.clock,
      logger: NoopLogger,
      delegate: options.delegate ?? this.delegate,
      tones: options.tones ?? defaultCallTones,
      tonePlayer: this.tones,
      ...(options.configuration ? { configuration: options.configuration } : {}),
      ...(options.statsSink ? { statsSink: options.statsSink } : {}),
      ...(options.inputDeviceId !== undefined ? { inputDeviceId: options.inputDeviceId } : {}),
      ...(options.outputDeviceId !== undefined ? { outputDeviceId: options.outputDeviceId } : {}),
    });
    this.call = createCall({
      callID: 'fake-call-id',
      to: '4915112345678',
      from: { kind: 'anonymous' },
      engine: this.engine,
    });
    this.engine.attach(this.call);
    this.engine.start();
  }

  async connect(): Promise<void> {
    this.signaling.ring();
    this.signaling.answer();
    await this.delegate.waitFor('connected');
  }

  waitForPlayed(count: number, timeoutMs = 2000): Promise<void> {
    return waitUntil(() => this.tones.played.length >= count, `played ${this.tones.played.length} != ${count}`, timeoutMs);
  }

  waitForStops(count: number, timeoutMs = 2000): Promise<void> {
    return waitUntil(() => this.tones.stops >= count, `stops ${this.tones.stops} != ${count}`, timeoutMs);
  }

  waitForState(state: CallState, timeoutMs = 2000): Promise<void> {
    return waitUntil(() => this.engine.state === state, `state ${this.engine.state} != ${state}`, timeoutMs);
  }
}

/** The same fake with `setInputDevice`/`setOutputDevice` hidden, as a third-party `MediaSession` would be. */
function withoutDeviceMethods(media: FakeMedia): MediaSession {
  return new Proxy(media, {
    get: (target, key) => (key === 'setInputDevice' || key === 'setOutputDevice' ? undefined : Reflect.get(target, key, target) as unknown),
  });
}
