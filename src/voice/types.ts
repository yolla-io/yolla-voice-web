//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

import type { Call } from './call';
import type { VoiceError } from './error';

/** Lifecycle of a call; `disconnected` is final. */
export type CallState = 'connecting' | 'ringing' | 'connected' | 'reconnecting' | 'disconnected';

/** Why a call ended; reported with `callDidDisconnect` and `Call.endReason`. */
export type CallEndReason = 'localHangup' | 'remoteHangup' | 'busy' | 'noAnswer' | 'rejected' | 'failed' | 'cancelled';

/** Quality problem detected in the last statistics interval. */
export type CallQualityWarning = 'high_rtt' | 'high_jitter' | 'high_packet_loss' | 'low_mos';

/** The caller ID the called party sees, as the call token's `cli` sets it. */
export type CallerID =
  /** The token names no caller number (no `cli`, or `anonymous`). Such a token cannot place a call: `invalid_token`. */
  | { kind: 'anonymous' }
  /** A number verified for the account on the platform, written as the token gives it. It is the SIP user of the call. */
  | { kind: 'verified'; number: string };

/** One audio device as the browser lists it (`navigator.mediaDevices.enumerateDevices`). */
export interface AudioDevice {
  /** Stable per origin (and per browser profile); pass it to the `audio` configuration or `Call.setInputDevice`/`setOutputDevice`. */
  deviceId: string;
  /** Empty until the microphone permission has been granted once on this origin. */
  label: string;
  /** Whether this is a microphone (`input`) or a speaker (`output`). */
  kind: 'input' | 'output';
  /** The `default` pseudo-device where the browser lists one (Chromium), otherwise the first device of its kind. */
  isDefault: boolean;
}

/** Live statistics of a call, from WebRTC. */
export interface CallStats {
  /** Counters and levels of the audio stream, as WebRTC reports them. */
  media: {
    rttMs?: number | undefined;
    jitterMs?: number | undefined;
    packetsSent: number;
    packetsReceived: number;
    packetsLost: number;
    bytesReceived: number;
    audioLevelIn?: number | undefined;
    codec?: string | undefined;
    candidateType?: string | undefined;
  };
  /** Quality over the last statistics interval. */
  sample: {
    rttMs?: number | undefined;
    jitterMs?: number | undefined;
    lossPercent?: number | undefined;
    mos?: number | undefined;
  };
  /** Quality warnings currently active. */
  warnings: ReadonlySet<CallQualityWarning>;
}

/**
 * Call events. Every method is optional: implement the ones you need. Callbacks run on the page's main thread; an
 * exception thrown by one (or a rejected promise it returns) is logged and does not affect the call.
 */
export interface CallDelegate {
  /** The gateway is ringing the callee; `earlyMedia` is true when the network supplies the ringback audio. */
  callDidStartRinging?(call: Call, earlyMedia: boolean): void | Promise<void>;
  /** The callee answered. Audio connectivity and playback can take longer. */
  callDidConnect?(call: Call): void | Promise<void>;
  /** The signalling or media path was lost; the SDK is trying to restore it. */
  callIsReconnecting?(call: Call, error: VoiceError): void | Promise<void>;
  /** The call recovered after `callIsReconnecting`. */
  callDidReconnect?(call: Call): void | Promise<void>;
  /** The call attempt failed before the answer. */
  callDidFailToConnect?(call: Call, error: VoiceError): void | Promise<void>;
  /** The call ended; `error` is set when it ended abnormally. */
  callDidDisconnect?(call: Call, reason: CallEndReason, error: VoiceError | undefined): void | Promise<void>;
  /** The set of active quality warnings changed. */
  callDidReceiveQualityWarnings?(
    call: Call,
    current: ReadonlySet<CallQualityWarning>,
    previous: ReadonlySet<CallQualityWarning>,
  ): void | Promise<void>;
  /**
   * The browser refused to play the remote audio (autoplay policy): the call is connected but silent. Show a control
   * and call `call.resumeAudio()` from its click handler.
   */
  callAudioPlaybackBlocked?(call: Call): void | Promise<void>;
  /**
   * The microphone stopped and the SDK could not reopen it: the call is still up but nobody hears you. When the capture
   * track ends (headset unplugged, Bluetooth dropped) the SDK first reopens the same device, then the system default, on
   * its own; this fires only when that failed (no microphone left, permission revoked) or the device kept failing. Let
   * the user pick another microphone (`call.setInputDevice`) or check the browser's microphone permission.
   */
  callMicrophoneDidEnd?(call: Call): void | Promise<void>;
}

/** The wire name of an end reason in the final stats body. */
export function endReasonWireName(reason: CallEndReason): string {
  switch (reason) {
    case 'localHangup': return 'local_hangup';
    case 'remoteHangup': return 'remote_hangup';
    case 'busy': return 'busy';
    case 'noAnswer': return 'no_answer';
    case 'rejected': return 'rejected';
    case 'failed': return 'failed';
    case 'cancelled': return 'cancelled';
  }
}
