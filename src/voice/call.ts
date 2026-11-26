//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

import type { CallEngine } from './call-engine';
import type { CallEndReason, CallerID, CallState, CallStats } from './types';

interface CallInit {
  callID: string | undefined;
  to: string;
  from: CallerID;
  engine: CallEngine;
}

let allowConstruct = false;
let construct: ((init: CallInit) => Call) | undefined;

/**
 * One call. State is readable at any time; actions return promises. Calls are created by `VoiceClient.connect`; the
 * constructor is not available to apps. A `Call` holds no credentials: `JSON.stringify` and `console.log` show only its
 * public fields.
 */
export class Call {
  /** Platform call id (`jti` of the call token): the `{callId}` of `/v1/calls/{callId}/…`. */
  readonly callID: string | undefined;
  /** The dialled number. */
  readonly to: string;
  /** The caller ID the call is placed with. */
  readonly from: CallerID;
  readonly #engine: CallEngine;

  private constructor(init: CallInit) {
    if (!allowConstruct) throw new TypeError('A Call is created by VoiceClient.connect, not by the app');
    this.callID = init.callID;
    this.to = init.to;
    this.from = init.from;
    this.#engine = init.engine;
  }

  static {
    construct = (init) => {
      allowConstruct = true;
      try {
        return new Call(init);
      } finally {
        allowConstruct = false;
      }
    };
  }

  /** Current lifecycle state. */
  get state(): CallState {
    return this.#engine.state;
  }
  /** Why the call ended; `undefined` while it is active. */
  get endReason(): CallEndReason | undefined {
    return this.#engine.endReason;
  }
  /** Whether the microphone is muted. */
  get isMuted(): boolean {
    return this.#engine.isMuted;
  }
  /** Whether the call is on hold. */
  get isOnHold(): boolean {
    return this.#engine.isOnHold;
  }

  /** The capture device in use: its id, or `null` for the system default. */
  get inputDeviceId(): string | null {
    return this.#engine.inputDeviceId;
  }
  /** The output device chosen for this call: its id, or `null` for the system default. */
  get outputDeviceId(): string | null {
    return this.#engine.outputDeviceId;
  }

  /** Mutes or unmutes the microphone. */
  setMuted(muted: boolean): Promise<void> {
    return this.#engine.setMuted(muted);
  }
  /** Rejects with a `VoiceError` (`invalid_call_state`, or the gateway's refusal). */
  setOnHold(hold: boolean): Promise<void> {
    return this.#engine.setOnHold(hold);
  }
  /**
   * Switches the microphone during the call (`null` = system default) without renegotiation. Mute and hold stay as they
   * are; DTMF keeps working. If the new device cannot be opened the old one stays live and this rejects with a
   * `VoiceError` (`microphone_unavailable`, `microphone_denied`, `media_failed`); `invalid_call_state` once the call ended.
   */
  setInputDevice(deviceId: string | null): Promise<void> {
    return this.#engine.setInputDevice(deviceId);
  }
  /**
   * Plays the remote audio (and, best effort, the call tones) through another output device (`null` = default). Rejects
   * with `audio_output_unsupported` where the browser has no `setSinkId` (see `VoiceClient.supportsOutputDeviceSelection`)
   * and `audio_output_unavailable` when the device is refused. The choice
   * holds for the rest of the call.
   */
  setOutputDevice(deviceId: string | null): Promise<void> {
    return this.#engine.setOutputDevice(deviceId);
  }
  /** Sends DTMF tones; rejects with `dtmf_unavailable` when telephone-event was not negotiated. */
  sendDigits(digits: string): Promise<void> {
    return this.#engine.sendDigits(digits);
  }
  /** Requests hang-up or cancellation before the answer. Use the delegate to detect the end of the call. */
  hangup(): Promise<void> {
    return this.#engine.hangup();
  }
  /** A snapshot of the current call statistics. */
  stats(): CallStats {
    return this.#engine.stats();
  }
  /**
   * Retries playback of the remote audio. Browsers may refuse to start audio without a user gesture (autoplay policy);
   * the delegate's `callAudioPlaybackBlocked` says when that happened. Call this from a click or key handler.
   */
  resumeAudio(): Promise<void> {
    return this.#engine.resumeAudio();
  }
}

/** The only way to make a `Call`; used by the client and the tests. Not re-exported from the package entry point. */
export function createCall(init: CallInit): Call {
  if (!construct) throw new Error('Call is not initialised');
  return construct(init);
}
