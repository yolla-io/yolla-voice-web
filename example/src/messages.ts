import { VoiceError, type CallEndReason } from '@yolla-io/yolla-voice-web';

export const END_REASON: Record<CallEndReason, string> = {
  localHangup: 'You hung up',
  remoteHangup: 'The other side hung up',
  busy: 'Line busy',
  noAnswer: 'No answer',
  rejected: 'Call declined',
  failed: 'Call failed',
  cancelled: 'Cancelled',
};

export const TOKEN_HINT =
  "Expected a JWT: three parts separated by dots, starting with eyJ. A 64-character hex string is the backend's API key, not a call token.";

/** A failure of the app's own token request (not of the SDK). With a `title` it carries its own user text. */
export class DemoTokenError extends Error {
  constructor(readonly code: string, message: string, readonly title?: string, readonly text?: string) {
    super(message);
    this.name = 'DemoTokenError';
  }
}

export interface FriendlyError {
  title: string;
  text: string;
  /** The raw code, always shown: support and logs need it. */
  code: string;
}

/** The code of an SDK or token error, or `error` for anything else thrown. */
export function errorCode(e: unknown): string {
  return VoiceError.isVoiceError(e) || e instanceof DemoTokenError ? e.code : 'error';
}

export const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Turns a VoiceError (or anything thrown) into text for the user. Codes are an open set (see docs/api.md), so the
 * last branch is a generic fallback built from the SDK's own message.
 */
export function humanError(e: unknown): FriendlyError {
  if (e instanceof DemoTokenError && e.title) return { title: e.title, text: e.text ?? e.message, code: e.code };

  const code = errorCode(e);
  const message = errorMessage(e);
  const sip = VoiceError.isVoiceError(e) ? e.sipStatus : undefined;
  let title = 'Something went wrong';
  let text = message;

  if (code === 'sip_403' || /credit expired/i.test(message)) {
    title = 'The account has no credit';
    text = 'The gateway refused the call: "Credit Expired". Top up the balance of the account behind this token, or use another account.';
  } else if (code === 'insufficient_balance') {
    title = 'Insufficient balance';
    text = 'The account does not have enough balance for this call. Top it up and try again.';
  } else if (code === 'microphone_denied') {
    title = 'Microphone access was denied';
    text = 'Allow the microphone for this site in the browser (the lock icon in the address bar), then call again.';
  } else if (code === 'microphone_unavailable') {
    title = 'No usable microphone';
    text = 'No microphone was found, the chosen one is gone, or another app is using it. Pick another one under Audio, or the system default.';
  } else if (code === 'insecure_context' || code === 'unsupported_environment') {
    title = 'This page cannot place calls';
    text = 'Calls need a secure context and WebRTC. Open the page from http://localhost or from https://, in a current browser.';
  } else if (code === 'network_error') {
    title = 'The platform could not be reached';
    text = 'Check your connection. If the browser console says "blocked by CORS policy", the server does not allow this page\'s origin yet (CORS must be enabled on the platform and on the token URL).';
  } else if (code === 'call_in_progress') {
    title = 'A call is already active';
    text = 'Hang up the current call before starting another one.';
  } else if (code === 'invalid_token') {
    title = 'The call token was not accepted';
    text = `${message}. ${TOKEN_HINT}`;
  } else if (code === 'destination_not_allowed' || code === 'reseller_blocked') {
    title = 'The destination is not allowed';
    text = 'The platform does not allow calls to this number from this account.';
  } else if (code === 'service_unavailable' || sip === 503) {
    title = 'Service unavailable';
    text = 'The platform or the gateway is temporarily unavailable. Try again in a moment.';
  } else if (sip === 404) {
    title = 'Number not found';
    text = 'The gateway does not know this destination. Check the number.';
  } else if (sip === 486 || sip === 600) {
    title = 'The line is busy';
    text = 'The other side is busy.';
  } else if (sip === 480 || sip === 408) {
    title = 'No answer';
    text = 'The other side is unavailable or did not answer.';
  } else if (code === 'media_failed' || code === 'media_timeout' || code === 'ice_failed') {
    title = 'Audio could not be established';
    text = 'The audio path failed. A strict firewall that blocks UDP and TURN can cause this: try another network.';
  } else if (code === 'dtmf_unavailable') {
    title = 'Keypad tones are not available';
    text = 'If the call just connected, wait for audio and press the digit again. Some calls cannot carry keypad tones.';
  } else if (code === 'audio_output_unsupported') {
    title = 'This browser cannot choose the speaker';
    text = 'Audio keeps playing on the system default output.';
  } else if (code === 'audio_output_unavailable') {
    title = 'The speaker is not available';
    text = 'The browser refused that output device. Pick another one.';
  } else if (sip) {
    title = `The call was refused (SIP ${sip})`;
  }
  return { title, text, code: sip && code !== `sip_${sip}` ? `${code} / SIP ${sip}` : code };
}
