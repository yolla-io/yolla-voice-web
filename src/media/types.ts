//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

import type { EventStream } from '../common/event-stream';

/** A STUN or TURN server, as in `RTCIceServer`. */
export interface ICEServer {
  urls: string[];
  username?: string | undefined;
  credential?: string | undefined;
}

export interface MediaConfiguration {
  iceServers: ICEServer[];
  /** Milliseconds to wait for full ICE gathering before the SDP is returned anyway. Default 3000. */
  gatheringTimeout: number;
  preferRelay: boolean;
}

export function makeMediaConfiguration(overrides: Partial<MediaConfiguration> = {}): MediaConfiguration {
  return { iceServers: [], gatheringTimeout: 3000, preferRelay: false, ...overrides };
}

/**
 * - `iceConnected` / `iceDisconnected` / `iceFailed`: link health, from `iceConnectionState` and (where supported)
 *   `connectionState`. `iceConnected` is also emitted when the selected candidate pair changes (best effort: Firefox has
 *   no `sender.transport`, so after an ICE restart on a healthy link only the state events can be relied on).
 * - `microphoneEnded` / `microphoneMuted` / `microphoneUnmuted`: the capture track ended (device unplugged, OS
 *   revoked it) or the browser/OS muted it (e.g. an iOS Safari interruption). The call keeps running silently.
 * - `playbackBlocked`: the autoplay policy refused remote audio; `resumeAudio()` from a user gesture retries.
 */
export type MediaEvent =
  | 'iceConnected'
  | 'iceDisconnected'
  | 'iceFailed'
  | 'closed'
  | 'microphoneEnded'
  | 'microphoneMuted'
  | 'microphoneUnmuted'
  | 'playbackBlocked';

export interface MediaStats {
  rttMs?: number | undefined;
  jitterMs?: number | undefined;
  packetsSent: number;
  packetsReceived: number;
  packetsLost: number;
  /** Inbound audio bytes received (`inbound-rtp.bytesReceived`). */
  bytesReceived: number;
  audioLevelIn?: number | undefined;
  codec?: string | undefined;
  candidateType?: string | undefined;
}

export const emptyMediaStats = (): MediaStats => ({ packetsSent: 0, packetsReceived: 0, packetsLost: 0, bytesReceived: 0 });

export type MediaErrorKind =
  | 'closed'
  | 'offerFailed'
  | 'answerFailed'
  | 'invalidRemoteSDP'
  | 'dtmfUnavailable'
  | 'invalidDigits'
  | 'microphoneDenied'
  /** No usable capture device: none present, the chosen one is gone, or it is in use elsewhere. */
  | 'microphoneUnavailable'
  /** Replacing the capture track on the running call failed (the old track stays in place). */
  | 'inputSwitchFailed'
  /** The browser does not expose `setSinkId` for routing audio to a chosen output device. */
  | 'outputUnsupported'
  /** The chosen output device does not exist any more or may not be used. */
  | 'outputUnavailable';

export class MediaError extends Error {
  constructor(
    readonly kind: MediaErrorKind,
    message: string = kind,
  ) {
    super(message);
    this.name = 'MediaError';
  }
}

export interface MediaSession {
  readonly events: EventStream<MediaEvent>;
  /** Complete SDP offer (all ICE candidates gathered or `gatheringTimeout` elapsed). */
  createOffer(options: { hold: boolean; iceRestart: boolean }): Promise<string>;
  /** `provisional` = early media (SDP from 18x), applied as a pre-answer; the final 2xx answer must follow. */
  setRemoteAnswer(sdp: string, provisional: boolean): Promise<void>;
  /** Answer for an incoming re-INVITE offer; complete SDP as for `createOffer`. */
  createAnswer(remoteOffer: string): Promise<string>;
  /** Undo a local offer whose re-INVITE was rejected or lost, restoring the previous direction. */
  rollback(): Promise<void>;
  /** Current ICE connectivity (after an ICE restart on a healthy link no state event may fire). */
  readonly isICEConnected: boolean;
  setMuted(muted: boolean): Promise<void>;
  /**
   * Sends DTMF (`0-9 A-D # * ,`, case-insensitive). Calls are serialised; resolves when the browser has played the
   * tones. Rejects with `invalidDigits` for any other character and `dtmfUnavailable` when the sender cannot insert.
   */
  sendDTMF(digits: string): Promise<void>;
  stats(): Promise<MediaStats>;
  /** Retries remote audio playback after a `playbackBlocked` event; call from a user gesture. */
  resumeAudio?(): Promise<void>;
  /**
   * Switches the capture device of the running call (`null` = the system default): a new capture stream with the same
   * processing constraints replaces the track on the sender; the mute/hold state carries over. On failure the old
   * track stays in place and this rejects with `microphoneDenied`/`microphoneUnavailable`/`inputSwitchFailed`;
   * `closed` once the session is closed. Calls are serialised.
   */
  setInputDevice?(deviceId: string | null): Promise<void>;
  /** The capture device in use (`null` = system default), where the session knows it. */
  readonly inputDeviceId?: string | null;
  /** Routes the remote audio to an output device (`null` = default). Rejects with `outputUnsupported`/`outputUnavailable`. */
  setOutputDevice?(deviceId: string | null): Promise<void>;
  close(): Promise<void>;
}

export interface MediaSessionFactory {
  /**
   * Asks for the microphone before anything else happens (the browser's permission prompt), so that a refusal fails the
   * call before any signalling. The stream is held for the next `makeSession`; `cancelPreflight` releases it. A
   * preflight cancelled (or superseded by another one) while the prompt is pending stops the late stream and rejects
   * with `MediaError('closed')`.
   */
  preflight?(): Promise<void>;
  cancelPreflight?(): void;
  makeSession(configuration: MediaConfiguration): Promise<MediaSession>;
}
