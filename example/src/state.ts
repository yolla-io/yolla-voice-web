import type { Call, VoiceClient, VoiceClientConfiguration } from '@yolla-io/yolla-voice-web';

/** The demo backend's token endpoint: `POST` `{ "to": "<digits>" }`, answer `{ "callToken": "…" }`. */
export const DEMO_BACKEND_TOKEN_URL = 'https://demo.yolla.io/api/calls';
export const DEFAULT_TOKEN_URL = import.meta.env.DEV
  ? new URL('/demo-token', location.origin).href
  : '';

export type CallStatus = 'idle' | 'connecting' | 'ringing' | 'connected' | 'reconnecting' | 'ended';
/** Where the call token comes from: a token URL (by phone number) or pasted by the user. */
export type TokenMode = 'number' | 'paste';

/** All mutable page state lives here. */
export const state: {
  /** Client options shared by every client (app info). */
  base: VoiceClientConfiguration;
  tokenMode: TokenMode;
  /** The active call and the client that made it; both are let go once the call has ended (the end tone may still play). */
  call: Call | undefined;
  callClient: VoiceClient | undefined;
  /** How the last call ended, for the debug info (the `Call` itself is released). */
  lastEnd: string | null;
  status: CallStatus;
  statusDetail: string;
  /** ms timestamp of callDidConnect. */
  connectedAt: number;
  elapsedMs: number;
  keypadOpen: boolean;
  /** Codes only, for the debug info. */
  lastErrors: string[];
  /** Between the click and connect() resolving. */
  busy: boolean;
} = {
  base: {},
  tokenMode: 'number',
  call: undefined,
  callClient: undefined,
  lastEnd: null,
  status: 'idle',
  statusDetail: '',
  connectedAt: 0,
  elapsedMs: 0,
  keypadOpen: false,
  lastErrors: [],
  busy: false,
};

export const isLive = (): boolean => ['connecting', 'ringing', 'connected', 'reconnecting'].includes(state.status);
export const isConnected = (): boolean => state.status === 'connected' || state.status === 'reconnecting';
