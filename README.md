# Yolla Voice Web SDK

Make outbound phone calls from a web application through Yolla Voice. The SDK handles call signalling, WebRTC audio, call controls, audio device selection, reconnection and call statistics.

## Install

```sh
pnpm add @yolla/voice-web-sdk
```

The package ships ESM and CommonJS builds with TypeScript declarations and zero runtime dependencies. Your app needs an HTTPS origin (or `http://localhost` for local development), a browser with WebRTC and Web Audio, and microphone access.

## Quick start

1. Create a call on your backend using the Yolla Server API.
2. Return the fresh `callToken` to your web app. Keep the reseller API key on your backend.
3. Call `placeCall(callToken)` from the user's **Call** action. Use a fresh token for each call.

```ts
import { VoiceClient, VoiceError, type Call } from '@yolla/voice-web-sdk';

const client = new VoiceClient({
  app: { name: 'MyApp', version: '1.0.0' },
});

function reportError(error: VoiceError): void {
  console.warn(error.code, {
    sipStatus: error.sipStatus,
    requestId: error.requestId,
  });
}

export async function placeCall(callToken: string): Promise<Call> {
  try {
    return await client.connect(callToken, {
      delegate: {
        callDidStartRinging: () => console.info('Ringing'),
        callDidConnect: () => console.info('Connected'),
        callDidFailToConnect: (_call, error) => reportError(error),
        callDidDisconnect: (_call, reason) => console.info('Call ended', reason),
      },
    });
  } catch (error) {
    if (VoiceError.isVoiceError(error)) reportError(error);
    throw error;
  }
}
```

`connect()` returns a `Call` after sending the SIP INVITE. Use `callDidConnect` to show that the remote party answered. Wire your **Hang up** button to `call.hangup()`. Enable mute and hold once connected, and send DTMF once audio is available. Call `await client.dispose()` when the integration is torn down.

## Platform connection

The SDK uses **`https://platform.yolla.io/api`** by default. It sends the call token for gateway discovery and opens the SIP WebSocket returned by that gateway. The browser must be able to reach the platform, SIP gateway and media servers.

## Documentation

| Guide | Covers |
| --- | --- |
| [Getting started](docs/getting-started.md) | Backend token issuance and first call |
| [API reference](docs/api.md) | Client options, call methods, events and diagnostics |
| [Call lifecycle](docs/guides/call-lifecycle.md) | Call states, controls, DTMF and reconnection |
| [Audio devices](docs/guides/audio-devices.md) | Device discovery and microphone or speaker selection |
| [Errors](docs/guides/errors.md) | Error codes, SIP status and request IDs |
| [Troubleshooting](docs/guides/troubleshooting.md) | Audio, permissions and connectivity |
| [Browser support](docs/browser-support.md) | Browser requirements and feature availability |
| [Changelog](CHANGELOG.md) | Package changes |

## License

Proprietary software by Yollacalls OÜ. See [package.json](package.json) for the package license designation.
