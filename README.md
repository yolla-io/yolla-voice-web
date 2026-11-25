# Yolla Voice Web SDK

Add outgoing phone calls to a web app with Yolla Voice. The SDK connects to the Yolla platform and handles SIP signalling, WebRTC audio, call controls, reconnection and call statistics.

## What you need

- A Yolla backend integration that creates a **new call token for each call**. Keep the reseller API key on your server.
- A browser with WebRTC, microphone access, WebSocket and `fetch`.
- An HTTPS page, or `http://localhost` for development.
- Network access to the Yolla platform, its SIP gateway and media servers.

## Install

```sh
pnpm add @yolla-io/voice-web-sdk
# or: npm install @yolla-io/voice-web-sdk
```

The package provides ESM, CommonJS and TypeScript declarations, with no runtime dependencies.

## Place a call

1. Your backend creates a call through the Yolla Server API and returns its `callToken` to the browser over an authenticated connection.
2. Start `connect()` from the user's call action with that fresh token. The token contains the destination; the SDK does not take a number separately.
3. Use the delegate to update the UI, and use `client.activeCall` or the returned `Call` for controls.

```ts
import { VoiceClient, VoiceError } from '@yolla-io/voice-web-sdk';

const client = new VoiceClient({ app: { name: 'MyApp', version: '1.0.0' } });

// Obtain a fresh token from your backend for each call.
export async function startCall(callToken: string): Promise<void> {
  try {
    await client.connect(callToken, {
      delegate: {
        callDidStartRinging: () => console.log('Ringing'),
        callDidConnect: () => console.log('Connected'),
        callDidFailToConnect: (_call, error) => console.error('Call failed:', error.code),
        callDidDisconnect: (_call, reason) => console.log('Call ended:', reason),
        callAudioPlaybackBlocked: (call) => {
          // Show a button that invokes call.resumeAudio() from a user gesture.
          console.log('Playback blocked', call);
        },
      },
    });
  } catch (error) {
    if (VoiceError.isVoiceError(error)) console.error('Could not start call:', error.code);
    else throw error;
  }
}

export async function hangUp(): Promise<void> {
  await client.activeCall?.hangup();
}

// When your app or component is torn down:
// await client.dispose();
```

`connect()` resolves after the SIP INVITE is sent, not when the callee answers. Use `callDidConnect` for the answered state. Delegate callbacks can arrive before `connect()` resolves. For mute, hold, DTMF, device selection and cancellation, see the [API reference](docs/api.md).

Browsers may block playback even when a call connects. Handle `callAudioPlaybackBlocked` and call `resumeAudio()` from a button or another user gesture. Fetching the token asynchronously can consume the original user gesture; a separate call action after the token arrives may be needed.

## Run the example

From the repository, with Node.js and pnpm installed:

```sh
pnpm install --frozen-lockfile
pnpm run example
```

Open `http://localhost:5173/minimal/` for a first call with the SDK, or `http://localhost:5173/` for the softphone with extra call controls and audio device selection. Both pages use the built local SDK package. See the [example guide](example/README.md) for token setup.

## Documentation

| Guide | Covers |
| --- | --- |
| [Getting started](docs/getting-started.md) | Backend token issuance and first call |
| [API reference](docs/api.md) | Client options, call methods, events and diagnostics |
| [Call lifecycle](docs/guides/call-lifecycle.md) | Call states, controls, DTMF and reconnection |
| [Audio devices](docs/guides/audio-devices.md) | Device discovery and microphone or speaker selection |
| [Errors](docs/guides/errors.md) and [troubleshooting](docs/guides/troubleshooting.md) | Failures and common integration problems |
| [Browser support](docs/browser-support.md) | Requirements and feature availability |
| [Development](docs/development.md) | Building and testing the SDK |
| [Changelog](CHANGELOG.md) | Package changes |

## License

Proprietary software by Yollacalls OÜ. See [package.json](package.json) for the package license designation.
