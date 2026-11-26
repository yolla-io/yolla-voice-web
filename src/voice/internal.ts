//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

// Internal module: NOT re-exported from `./index`. Test seams for `VoiceClient`, kept out of the public constructor.
import type { Clock } from '../common/clock';
import type { ICEServer, MediaSessionFactory, TonePlayer } from '../media';
import type { Logger } from '../sip/logger';
import type { RandomSource } from '../sip/random';
import type { SIPTransport } from '../sip';
import type { CallTonesConfig } from './call-tones';
import type { CallEngineConfiguration } from './call-engine';
import type { DeviceIdentity } from './device-identity';
import type { NetworkPathMonitoring } from './network-monitor';
import type { FetchLike } from './network/api-client';
import type { GatewayNetwork, LogsNetwork, StatsNetwork } from './network/requests';
import { provideInternals } from './internals-registry';
import { type VoiceClientConfiguration, VoiceClient } from './voice-client';

/** The slice of `navigator.mediaDevices` the client touches. */
export interface MediaDevicesProbe {
  getUserMedia?: unknown;
  enumerateDevices?: () => Promise<ReadonlyArray<{ deviceId: string; label: string; kind: string }>>;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

/** What the environment must provide for a call; the client reads these from `globalThis` unless a test supplies its own. */
export interface EnvironmentProbe {
  isSecureContext?: boolean | undefined;
  navigator?: { mediaDevices?: MediaDevicesProbe | undefined } | undefined;
  RTCPeerConnection?: unknown;
  WebSocket?: unknown;
  fetch?: unknown;
}

/** Test seams and options the web SDK does not expose (the iOS SDK does not either). Not part of the public API. */
export interface VoiceClientInternals {
  /** REGISTER before the call. Default `true`. */
  register?: boolean;
  /** Extra ICE servers; they follow the ones the platform returns. */
  iceServers?: ICEServer[];
  preferRelay?: boolean;
  /** Call tones; default `defaultCallTones`. */
  tones?: Partial<CallTonesConfig>;
  mediaFactory?: MediaSessionFactory;
  tonePlayer?: TonePlayer;
  clock?: Clock;
  random?: RandomSource;
  networkMonitorFactory?: () => NetworkPathMonitoring;
  sipTransportFactory?: (wssURL: string) => SIPTransport;
  fetch?: FetchLike;
  /** Overrides the platform address (tests only). */
  apiURL?: string;
  logger?: Logger;
  deviceIdentity?: DeviceIdentity;
  now?: () => number;
  engine?: Partial<CallEngineConfiguration>;
  statsWindow?: number;
  gatewayNetwork?: GatewayNetwork;
  statsNetwork?: StatsNetwork;
  logsNetwork?: LogsNetwork;
  /** Replaces `globalThis` in the up-front capability check. */
  environment?: EnvironmentProbe;
  /** Receives the `pagehide` listener instead of `globalThis`. */
  pageEvents?: EventTarget;
}

/** Builds a `VoiceClient` with test seams; the public constructor takes only the configuration. */
export function createVoiceClientWithInternals(configuration: VoiceClientConfiguration | undefined, internals: VoiceClientInternals): VoiceClient {
  const config = configuration ?? {};
  provideInternals(config, internals);
  return new VoiceClient(config);
}
