//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

/** The codes the SDK itself produces; the platform and the gateway may send others, hence the open `string` arm. */
export type VoiceErrorCode =
  | 'microphone_denied'
  /** No usable microphone: none present, the chosen device is gone (`NotFoundError`/`OverconstrainedError`) or busy. */
  | 'microphone_unavailable'
  /** `Call.setOutputDevice` in a browser without `HTMLMediaElement.setSinkId` (Safari, Firefox before 116). */
  | 'audio_output_unsupported'
  /** The chosen output device is gone or may not be used. */
  | 'audio_output_unavailable'
  | 'call_in_progress'
  | 'media_timeout'
  | 'media_failed'
  | 'dtmf_unavailable'
  | 'invalid_call_state'
  | 'network_changed'
  | 'ice_failed'
  | 'signaling_reconnected'
  | 'cancelled'
  | 'network_error'
  | 'protocol_error'
  | 'call_token_required'
  | 'invalid_token'
  | 'unsupported_environment'
  | 'insecure_context'
  | 'invalid_argument'
  | 'timeout'
  | 'connection_lost'
  | 'redirected'
  | 'failed'
  | 'unknown'
  | (string & {});

const BRAND = Symbol.for('yolla.voice.VoiceError');

/**
 * Every failure the SDK reports. `code` is stable and machine-readable; `message` is for humans and logs. Use
 * `VoiceError.isVoiceError(e)` rather than `instanceof` when the SDK may be loaded twice (ESM and CJS copies).
 */
export class VoiceError extends Error {
  /** Stable, machine-readable reason; see `VoiceErrorCode`. */
  readonly code: VoiceErrorCode;
  /** Final SIP status when the gateway refused the call. */
  readonly sipStatus: number | undefined;
  /** Correlation identifier returned by the platform HTTP API, when available. */
  declare readonly requestId: string | undefined;

  constructor(code: VoiceErrorCode, message: string, sipStatus?: number, requestId?: string) {
    super(printable(message, 300));
    this.name = 'VoiceError';
    this.code = code;
    this.sipStatus = sipStatus;
    if (requestId !== undefined) this.requestId = requestId;
    Object.defineProperty(this, BRAND, { value: true, enumerable: false });
  }

  /** Whether `error` is a `VoiceError` of this or another copy of the SDK. */
  static isVoiceError(error: unknown): error is VoiceError {
    return (
      error instanceof VoiceError ||
      (typeof error === 'object' && error !== null && (error as Record<symbol, unknown>)[BRAND] === true && typeof (error as { code?: unknown }).code === 'string')
    );
  }
}

/** Server text (SIP reason, platform message) shown to apps: no control characters, bounded length. */
function printable(text: string, limit: number): string {
  const clean = String(text).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  return clean.length <= limit ? clean : `${clean.slice(0, limit - 1)}…`;
}
