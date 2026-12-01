# Getting started

Use this guide to add a **Call** button to your app. To try a call first, run the [examples](guides/examples.md).

## Requirements

- Serve the page over HTTPS and allow microphone access. The browser needs WebRTC, WebSocket and `fetch`. See [Browser support](browser-support.md).
- Make sure the browser can reach the Yolla platform (`https://platform.yolla.io`) and the gateway and media servers it names.
- Obtain a fresh `callToken` from your backend for every outgoing call attempt.

## 1. Install the SDK

Install the package in your frontend project.

```sh
pnpm add @yolla-io/yolla-voice-web
# or: npm install @yolla-io/yolla-voice-web
```

The package includes ESM, CommonJS and TypeScript declarations and has zero runtime dependencies.

## 2. Get a call token from your backend

1. The browser submits the destination to an authenticated endpoint on your backend.
2. Your backend verifies that the user may call the destination and asks the Yolla platform, with your API key, for a `callToken`.
   The API key lives on your backend only; never ship it in the page. API access and keys come with your agreement with Yolla.
3. Your backend returns the `callToken` to the browser. The token is short-lived and contains the destination, caller ID and call ID. A token is valid for one call: request a new one even when retrying the same number. Follow your backend's number format. The gateway expects the destination in the token as digits without a leading `+`.

For example, if your backend implements `POST /api/call-token`, the browser can request a token like this. The endpoint is part of your application.

```ts
async function fetchCallToken(to: string): Promise<string> {
  const response = await fetch('/api/call-token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ to }),
  });

  if (!response.ok) throw new Error(`Token request failed (${response.status})`);
  const data: unknown = await response.json();
  if (typeof data !== 'object' || data === null || !('callToken' in data)
    || typeof data.callToken !== 'string' || !data.callToken.trim()) {
    throw new Error('The backend did not return a call token');
  }
  return data.callToken;
}
```

## Your first call

Use one `VoiceClient` for the lifetime of the page or component. Fetch the token shortly before the user starts the call. The minimal example uses separate **Get demo token** and **Call** buttons so `connect()` runs directly in a user gesture for microphone access and audio playback. You can use the same approach with your backend.

```ts
import { VoiceClient, VoiceError } from '@yolla-io/yolla-voice-web';

const client = new VoiceClient({ app: { name: 'MyApp', version: '1.0.0' } });

async function startCall(
  callToken: string,
  setStatus: (text: string) => void,
  showResumeAudio: (resume: () => Promise<void>) => void,
): Promise<void> {
  setStatus('Calling');
  try {
    await client.connect(callToken, {
      delegate: {
        callDidStartRinging: () => setStatus('Ringing'),
        callDidConnect: () => setStatus('Connected'),
        callDidFailToConnect: (_call, error) => setStatus(`Call failed (${error.code})`),
        callDidDisconnect: (_call, reason) => setStatus(`Call ended (${reason})`),
        callAudioPlaybackBlocked: (call) => showResumeAudio(() => call.resumeAudio()),
      },
    });
  } catch (error) {
    const code = VoiceError.isVoiceError(error) ? error.code : 'unknown';
    setStatus(code === 'cancelled' ? 'Call cancelled' : `Could not start the call (${code})`);
  }
}
```

- Call `startCall` from the **Call** click handler with the token you just fetched. Have `setStatus` update the screen. When `showResumeAudio` runs, wire its callback to a **Resume audio** button and handle a rejected retry.
- `connect()` resolves once the SDK sends the SIP INVITE, the request to start the call. Show **Connected** when `callDidConnect` fires. Setup failures reject `connect()`. Failures after call setup are reported through the delegate.
- Use `await client.disconnect()` from **Hang up** to end the call or cancel a pending `connect()`. Call `await client.dispose()` when your application or component stops using the client.

See the [minimal example](../example/minimal/main.ts) for the complete page wiring and [Call lifecycle](guides/call-lifecycle.md) for controls and callback order.

## Platform requests from the browser

The SDK calls `https://platform.yolla.io/api` in the standard build. It uses the SIP WebSocket URL returned by the gateway lookup.

| Method and path | Purpose |
| --- | --- |
| `POST /v1/gateway` | Look up the SIP gateway and ICE servers for the call |
| `POST /v1/calls/{callId}/stats/interval` | Send periodic call statistics |
| `POST /v1/calls/{callId}/stats` | Send final call statistics |
| `POST /v1/logs` | Upload the call's diagnostic log when the platform asks for it |

These calls use `Authorization: Bearer <callToken>` and `credentials: 'omit'`. The platform allows cross-origin requests with the `Authorization`, `Content-Type` and `X-Request-Id` headers and exposes the response `X-Request-Id`. The platform echoes a client-supplied request ID in the response header and error body. The SDK includes the response ID in `VoiceError.requestId` when available.

Statistics and logs may use the original token after it expires. The log upload uses `FormData` with a `deviceId` field and a ZIP in `logs`. The browser generates the multipart boundary. The platform rejects uploads over 10 MB with `413 payload_too_large`.

The platform answers preflight requests with `204` and `Access-Control-Max-Age: 86400`. Browsers may cap the preflight cache lifetime.

Requests made with your API key (issuing call tokens and any account requests) belong on your backend, never in the page.

## If the first call fails

| Symptom | What to check |
| --- | --- |
| `invalid_token` | Request a fresh `callToken`. Check that your backend issued it for the number you want to call. |
| `insecure_context` | Open the app over HTTPS. |
| `microphone_denied` | Allow microphone access in the browser's site settings. |
| `call_in_progress` | Wait for the previous call to end, or call `await client.disconnect()` before retrying. |
| The call connects but you hear nothing | Watch for `callAudioPlaybackBlocked`, check the selected speaker, and follow the audio troubleshooting steps. |

See [Troubleshooting](guides/troubleshooting.md), [Errors](guides/errors.md), and the [API reference](api.md).
