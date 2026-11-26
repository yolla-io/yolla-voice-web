//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

// Maps lower-layer failures and SDK conditions to `VoiceError`. Internal: it is not exported from the package, so
// the SIP and media types it names never reach the public declarations.
import { SIPError, SIPReason } from '../sip';
import type { SIPHeaders } from '../sip/message/headers';
import { MediaError } from '../media';
import { VoiceError } from './error';

// Each call returns a fresh instance, so its stack points at the place that failed and callers cannot share mutable state.
export function microphoneDenied(): VoiceError {
  return new VoiceError('microphone_denied', 'Microphone permission was not granted');
}
export function microphoneUnavailable(message: string): VoiceError {
  return new VoiceError('microphone_unavailable', message);
}
export function audioOutputUnsupported(message: string): VoiceError {
  return new VoiceError('audio_output_unsupported', message);
}
export function audioOutputUnavailable(message: string): VoiceError {
  return new VoiceError('audio_output_unavailable', message);
}
export function callInProgress(): VoiceError {
  return new VoiceError('call_in_progress', 'Another call is active');
}
export function mediaTimeout(): VoiceError {
  return new VoiceError('media_timeout', 'Media could not be re-established in time');
}
export function mediaFailed(): VoiceError {
  return new VoiceError('media_failed', 'Media session failed');
}
export function dtmfUnavailable(): VoiceError {
  return new VoiceError('dtmf_unavailable', 'DTMF is not negotiated for this call');
}
export function invalidCallState(): VoiceError {
  return new VoiceError('invalid_call_state', 'Operation not allowed in the current call state');
}
export function networkChanged(): VoiceError {
  return new VoiceError('network_changed', 'Network path changed');
}
export function iceFailed(): VoiceError {
  return new VoiceError('ice_failed', 'Media connectivity lost');
}
export function signalingReconnected(): VoiceError {
  return new VoiceError('signaling_reconnected', 'Signalling connection was re-established');
}
export function cancelled(): VoiceError {
  return new VoiceError('cancelled', 'Cancelled');
}
export function networkError(): VoiceError {
  return new VoiceError('network_error', 'The platform HTTP API could not be reached (check CORS and connectivity)');
}
export function protocolError(): VoiceError {
  return new VoiceError('protocol_error', 'Unexpected response from the platform HTTP API');
}
export function callTokenRequired(): VoiceError {
  return new VoiceError('call_token_required', 'A call token (a non-empty string) is required');
}
export function unsupportedEnvironment(missing: string): VoiceError {
  return new VoiceError('unsupported_environment', `This browser cannot place calls: ${missing} is not available`);
}
export function insecureContext(): VoiceError {
  return new VoiceError('insecure_context', 'Calls need a page served over HTTPS (a secure context)');
}

export function invalidToken(reason: string): VoiceError {
  return new VoiceError('invalid_token', `Call token: ${reason}`);
}

/**
 * The reason phrase of a rejection, followed by the text of its `Reason` header (RFC 3326) when the gateway sent one
 * that says more: `Forbidden: Credit Expired`.
 */
function rejectionMessage(phrase: string, headers: SIPHeaders): string {
  const raw = headers.get('Reason');
  let text: string | undefined;
  try {
    text = raw === undefined ? undefined : SIPReason.parse(raw).text?.trim();
  } catch {
    text = undefined;
  }
  if (!text || text.toLowerCase() === phrase.toLowerCase()) return phrase;
  return phrase === '' ? text : `${phrase}: ${text}`;
}

/** A machine code from the server (`X-Error-Code`, the platform's error envelope), or `undefined` when it is not one. */
export function serverCode(value: string | undefined): string | undefined {
  const code = value?.trim();
  return code && /^[a-z0-9_]{1,64}$/.test(code) ? code : undefined;
}

/** Maps a SIP-layer error, reading `X-Error-Code` and the `Reason` text when the gateway sent them. */
export function fromSIP(error: SIPError): VoiceError {
  switch (error.kind) {
    case 'rejected': {
      const status = error.details.status ?? 0;
      const headers = error.details.headers;
      const code = serverCode(headers?.get('X-Error-Code')) ?? `sip_${status}`;
      const phrase = error.details.reason ?? '';
      const message = headers ? rejectionMessage(phrase, headers) : phrase;
      return new VoiceError(code, message, status);
    }
    case 'unauthorized':
      return new VoiceError('invalid_token', 'Authentication failed', 401);
    case 'timeout':
      return new VoiceError('timeout', 'No response from the gateway');
    case 'transport':
      return new VoiceError('connection_lost', 'Signalling connection lost');
    case 'redirected':
      return new VoiceError('redirected', 'Call was redirected');
    case 'parse':
      return new VoiceError('protocol_error', error.message);
    case 'invalidState':
      return new VoiceError('invalid_call_state', error.message);
    case 'cancelled':
      return cancelled();
  }
}

export function fromMedia(error: MediaError): VoiceError {
  switch (error.kind) {
    case 'dtmfUnavailable':
      return dtmfUnavailable();
    case 'closed':
      return invalidCallState();
    case 'microphoneDenied':
      return microphoneDenied();
    case 'microphoneUnavailable':
      return microphoneUnavailable(error.message);
    case 'outputUnsupported':
      return audioOutputUnsupported(error.message);
    case 'outputUnavailable':
      return audioOutputUnavailable(error.message);
    default:
      // `invalidDigits` (rejected DTMF characters) is the caller's mistake; everything else is a media failure.
      if ((error.kind as string) === 'invalidDigits') return new VoiceError('invalid_argument', error.message);
      return new VoiceError('media_failed', error.message);
  }
}

/** Maps whatever a lower layer threw. */
export function toVoiceError(error: unknown): VoiceError {
  if (VoiceError.isVoiceError(error)) return error;
  if (error instanceof SIPError) return fromSIP(error);
  if (error instanceof MediaError) return fromMedia(error);
  return new VoiceError('unknown', 'Internal error'); // the original text may describe SDK internals; it is not passed on
}
