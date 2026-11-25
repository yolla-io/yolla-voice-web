# Getting started

Set up token issuance on your backend, then connect from your browser application. For method signatures and configuration, see the [API reference](api.md).

## Requirements

| Requirement | Why |
| --- | --- |
| Secure context (`https://` or `http://localhost`) | Browsers expose the microphone only there. Otherwise `connect` rejects with `insecure_context` |
| A user gesture around `connect()` (click, key press) | The microphone prompt, audio playback and the call tones are gated on one |
| A browser with WebRTC, `getUserMedia`, `WebSocket` and `fetch` | Checked up front; a missing piece rejects with `unsupported_environment`. Web Audio is used for local tones when available |
| A call token for every call, issued by your backend | The SDK never sees your API key |

## The token flow

```
 Your backend ──(1) request a call token──▶ Yolla platform
      ▲                                          │
      └──────────────(2) call token──────────────┘
      │
      ▼ (3) token over your own authenticated channel
 Your page ──(4) client.connect(token)──▶ SDK ──▶ platform (gateway lookup) ──▶ SIP gateway
```

1. When the user starts a call, the page requests a token from your backend.
2. Your backend obtains a call token from the Yolla platform according to the platform's server API documentation. Authenticate the
   user, decide whether this user may call this number, and keep the platform API key on the server.
3. Return the token to the page.
4. Pass it to `client.connect(token)` immediately. A token is short-lived and single-use; do not cache it or reuse it for a second call.

The token carries the destination (`to`), the caller id (`cli`) and the call id (`jti`). The SDK reads these claims and sends the
token to the platform and the gateway as a bearer credential. Follow your backend's number format when requesting a token.

The endpoint on your backend is yours to design. The page side can be as simple as:

```ts
async function fetchCallToken(to: string): Promise<string> {
  const response = await fetch('/api/call-token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ to }),
  });
  if (!response.ok) throw new Error(`token request failed: ${response.status}`);
  const body = (await response.json()) as { callToken: string };
  return body.callToken;
}
```

## Platform requests from the browser

The Client HTTP API uses `https://platform.yolla.io/api` by default. The SDK appends the paths below and uses the SIP
WebSocket URL returned by the gateway.

| Method and path | Request body |
| --- | --- |
| `POST /v1/gateway` | JSON |
| `POST /v1/calls/{callId}/stats/interval` | JSON |
| `POST /v1/calls/{callId}/stats` | JSON |
| `POST /v1/logs` | `FormData` with `deviceId` and a ZIP in `logs`. Use the browser-generated multipart boundary. The server rejects uploads over 10 MB with `413 payload_too_large`. |

The browser sends `Authorization: Bearer <callToken>` with `credentials: 'omit'`. Preflight allows
`Authorization`, `Content-Type` and `X-Request-Id`. The platform returns `204` with `Access-Control-Max-Age: 86400`.
Browser cache limits apply. Client HTTP responses use `Access-Control-Allow-Origin: *` and expose `X-Request-Id`.
If you set a request ID in your own client, the server echoes it in the response header and in the JSON error envelope.
The Web SDK includes a returned ID in `VoiceError.requestId` and in its HTTP failure log.

The reseller backend obtains the call token. Keep the reseller key and the Server API routes `/v1/calls`, `/v1/balance`
and `/v1/pricing` on the backend. The telemetry contract permits the SDK to send statistics and logs with the original
token after it expires.

## Install

```sh
pnpm add @yolla-io/voice-web-sdk
```

The package ships ESM and CJS builds with type declarations and has no runtime dependencies (about 36 KB gzipped).

## Your first call

```ts
import { VoiceClient, type Call } from '@yolla-io/voice-web-sdk';

const client = new VoiceClient({ app: { name: 'MyApp', version: '1.0.0' } });

export async function startCall(
  to: string,
  setStatus: (status: string) => void,
): Promise<Call> {
  setStatus('Calling');
  const token = await fetchCallToken(to);
  return client.connect(token, {
    delegate: {
      callDidStartRinging: () => setStatus('Ringing'),
      callDidConnect: () => setStatus('Connected'),
      callIsReconnecting: () => setStatus('Reconnecting'),
      callDidReconnect: () => setStatus('Connected'),
      callDidFailToConnect: (_call, error) => setStatus(`Failed: ${error.code}`),
      callDidDisconnect: (_call, reason) => setStatus(`Ended: ${reason}`),
    },
  });
}
```

Call `startCall` from your **Call** action with the entered destination and your UI's status handler. Handle a rejected promise
as a setup error. The promise resolves after the INVITE is sent. Use `callDidConnect` to show that the remote party answered and
`callDidFailToConnect` to show a refusal or no answer.

Fetching a token is asynchronous and may consume the browser's transient user activation before `connect()` runs. If playback is blocked, use the recovery control described below; depending on the browser, a separate user action to start the call after the token arrives may also be needed.

Keep the returned `Call` for actions such as `call.hangup()` and `call.setMuted(true)`. If the browser blocks playback, handle
`callAudioPlaybackBlocked` and offer a button that calls `call.resumeAudio()`. Call `await client.dispose()` when the integration
is torn down.

Next: [Call lifecycle](guides/call-lifecycle.md), [Audio devices](guides/audio-devices.md), [Errors](guides/errors.md).

## Common mistakes

| Mistake | Symptom | Fix |
| --- | --- | --- |
| Calling `connect()` outside a user gesture | The microphone prompt does not appear or the call is silent; `callAudioPlaybackBlocked` fires | Start from a click handler; call `call.resumeAudio()` from a click |
| Serving the page over plain `http://` on a non-localhost host | `insecure_context` | Use `https://` or `http://localhost` |
| Reusing a token | The platform may reject the call (for example `invalid_token`) | Fetch a new token for every call |
| Fetching the token long before the click | An invalid or expired token error | Fetch it right before `connect()` |
| A `+` in the number | The gateway rejects the call | Use digits only; the SDK sends the number as written in the token |
| Putting the platform API key in page code | Credentials leak | Keep it on your backend; the page only ever holds call tokens |
| Starting a second call on the same client | `call_in_progress` | Wait for `callDidDisconnect` or `callDidFailToConnect`, or call `await client.disconnect()` |
| Using `instanceof VoiceError` | Fails when two copies of the SDK are loaded | Use `VoiceError.isVoiceError(e)` |
