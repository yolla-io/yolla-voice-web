# Yolla Voice Web SDK

`@yolla-io/voice-web-sdk` lets a web page call phone numbers through Yolla. Your app gets a call token from your backend, hands it to
the SDK, and follows the call through events. The SDK opens the microphone, connects to Yolla and plays the other party's audio. It
also handles ringback and call tones and recovers from network changes.

- Outgoing calls to phone numbers from the browser, with no plugins.
- Mute, hold, keypad digits (DTMF), microphone and speaker selection.
- Reconnects after network changes and recovers a lost microphone.
- Call statistics and quality warnings.
- TypeScript types, ESM and CommonJS builds, no runtime dependencies.

## How it works

```text
 Your backend                      Browser (your page + SDK)                      Yolla
 ────────────                      ─────────────────────────                      ─────
 1. Requests a call token  ──────▶ 2. connect(callToken)
    (Yolla Server API,                │  asks for the microphone
    API key stays here)               ├────────────────────────────────────────▶ 3. Finds the gateway for this call
                                      ├────────────────────────────────────────▶ 4. Places the call to the number
                                      ◀──────────── ringing, answered ──────────
                                   5. Two-way audio  ◀═══════════════════════▶   phone network
                                   6. hangup() or the other side hangs up
```

1. **Your backend** asks the Yolla Server API for a `callToken` for the number the user wants to call. The token is short-lived,
   is valid for one call and already names the destination. Your Yolla API key never reaches the browser.
2. **Your page** passes the token to `client.connect()` from a click. The browser asks for the microphone.
3. The SDK asks Yolla which gateway serves this call.
4. The SDK connects to that gateway and places the call. Your delegate hears `callDidStartRinging`, then `callDidConnect`.
5. Audio flows directly between the browser and Yolla. Mute, hold, DTMF and device changes apply to the live call.
6. The call ends with `call.hangup()` or when the other side hangs up. `callDidDisconnect` tells you why. The microphone and the
   connection are released.

## Install

```sh
npm install @yolla-io/voice-web-sdk
```

## Place a call

```ts
import { VoiceClient, VoiceError, type Call } from '@yolla-io/voice-web-sdk';

// One client for the life of the page.
const client = new VoiceClient({ app: { name: 'MyApp', version: '1.0.0' } });

let call: Call | undefined;

callButton.onclick = async () => {
  // A fresh token for every call attempt, from your backend.
  const callToken = await fetchCallTokenFromYourBackend(numberInput.value);

  try {
    // Start from a click: the browser allows the microphone prompt and audio playback after a user gesture.
    call = await client.connect(callToken, {
      delegate: {
        callDidStartRinging: () => showStatus('Ringing…'),
        callDidConnect: () => showStatus('Connected'),
        callDidFailToConnect: (_call, error) => showStatus(`Call failed (${error.code})`),
        callDidDisconnect: (_call, reason) => showStatus(`Call ended (${reason})`),
        callAudioPlaybackBlocked: (blocked) => showResumeButton(() => blocked.resumeAudio()),
      },
    });
  } catch (error) {
    // Errors before the call starts: no microphone, invalid token, no network…
    showStatus(`Could not start the call (${VoiceError.isVoiceError(error) ? error.code : 'unknown'})`);
  }
};

hangUpButton.onclick = () => client.disconnect(); // ends the call, or cancels one that is still starting
```

`connect()` resolves when the call has been placed, not when it is answered. Use the delegate for everything after that.

## During the call

`call` is the `Call` that `connect()` returned (also `client.activeCall`, and the first argument of every delegate callback).

```ts
await call.setMuted(true);                // mute or unmute the microphone
await call.setOnHold(true);               // hold or resume
await call.sendDigits('1234#');           // keypad digits (DTMF) for voice menus
await call.hangup();                      // hang up, or cancel while ringing

call.state;                               // 'connecting' | 'ringing' | 'connected' | 'reconnecting' | 'disconnected'
call.stats();                             // round-trip time, jitter, packet loss, quality warnings
```

### Microphone and speaker

```ts
const { inputs, outputs } = await client.listAudioDevices();

await call.setInputDevice(inputs[1].deviceId);   // switch the microphone during the call
await call.setOutputDevice(outputs[1].deviceId); // switch the speaker (where the browser supports it)

// Or choose the devices for every call when you create the client:
new VoiceClient({ audio: { inputDeviceId: savedMicId, outputDeviceId: savedSpeakerId } });
```

Device labels are empty until the user has allowed the microphone once.

If a headset is unplugged during a call, the SDK switches to the system default microphone on its own. It reports
`callMicrophoneDidEnd` only if no microphone can be opened.

## Handle errors

Every error is a `VoiceError` with a stable `code`:

| Code | What to tell the user |
| --- | --- |
| `microphone_denied` | Allow the microphone in the browser's site settings |
| `microphone_unavailable` | No working microphone found, or it is used by another app |
| `invalid_token` | Get a new call token and try again |
| `call_in_progress` | Only one call at a time: hang up first |
| `insecure_context` | The page must be served over HTTPS |

See [Errors](docs/guides/errors.md) for the complete list.

## Requirements

- A current browser with WebRTC, `getUserMedia`, WebSocket and `fetch`. Without them `connect()` rejects with
  `unsupported_environment` before anything is sent.
- The page is served over **HTTPS** (or `http://localhost` during development).
- A backend that issues call tokens through the Yolla Server API.
- Speaker selection is optional: not every browser can switch the output device. Check
  `VoiceClient.supportsOutputDeviceSelection()`.

See [Browser support](docs/browser-support.md).

## Documentation

| Topic | |
| --- | --- |
| Step-by-step integration, including the call token | [Getting started](docs/getting-started.md) |
| Runnable examples: a minimal call page and a full softphone | [Examples](docs/guides/examples.md) |
| Every class, method, event and option | [API reference](docs/api.md) |
| Ringing, answer, hold, reconnect and hang-up in order | [Call lifecycle](docs/guides/call-lifecycle.md) |
| Microphone and speaker selection | [Audio devices](docs/guides/audio-devices.md) |
| Error codes and what to do | [Errors](docs/guides/errors.md) |
| No audio, failed calls, corporate networks | [Troubleshooting](docs/guides/troubleshooting.md) |
| Release notes | [Changelog](CHANGELOG.md) |

## License

Copyright © 2026 Yolla Calls International OÜ. All rights reserved. Use of the SDK requires a commercial agreement with Yolla; see [LICENSE](LICENSE).
