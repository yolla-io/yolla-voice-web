# API reference

This page describes the package's public API. For a first call and a complete integration example, see [Getting started](getting-started.md).
`pnpm run build` generates the public TypeScript declarations in `dist/index.d.ts`.

```ts
import {
  VoiceClient, VoiceError, resetDeviceIdentity, SDK_VERSION,
  type Call, type CallDelegate, type CallState, type CallEndReason, type CallQualityWarning, type CallerID, type CallStats,
  type AudioDevice, type ConnectOptions, type VoiceClientConfiguration, type VoiceErrorCode,
  type KeyValueStorage,
} from '@yolla-io/yolla-voice-web';
```

Requirements (secure context, user gesture, a browser with WebRTC) are listed in [Getting started](getting-started.md#requirements).

- [`VoiceClient`](#voiceclient)
- [`Call`](#call)
- [`CallDelegate`](#calldelegate)
- [`VoiceError`](#voiceerror)
- [Other exports](#other-exports)
- [Privacy](#privacy)

## `VoiceClient`

Reuse one client per page or component. Each client supports one call at a time. The platform supplies the gateway and ICE servers, and the call token supplies the call and caller IDs.

```ts
const client = new VoiceClient({ app: { name: 'MyApp', version: '1.0.0' } });
```

The constructor also accepts no arguments. It opens nothing and sends nothing; the SDK always talks to the Yolla platform
(`https://platform.yolla.io/api`), which an app cannot change.

### `VoiceClientConfiguration`

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `app` | `{ name?, version?, build?, bundleId? }` | host name (`WebApp` if unknown), version `0` | Describes your app in the SIP `User-Agent` and in the platform's device record (`bundleId` defaults to the host name) |
| `audio` | `{ inputDeviceId?, outputDeviceId? }` | system defaults | Devices for the next calls. A microphone that no longer exists is replaced by the system default (`call.inputDeviceId` is then `null`). An output device the browser cannot select is logged and ignored |
| `uploadLogs` | `boolean` | `true` | Send the SDK's diagnostic log to the platform after a call when the platform asks for it (see [Privacy](#privacy)); `false` never sends it |
| `onAudioDevicesChanged` | `() => void` | none | A device was plugged in or removed (`devicechange`); refresh your pickers. Removed by `dispose()`. An exception thrown here is logged |

### `connect(callToken, options?) → Promise<Call>`

```ts
connect(callToken: string, options?: ConnectOptions): Promise<Call>;
```

`callToken` is the JWT your backend obtained for this call. The destination (`to`), the caller id (`cli`) and the call id (`jti`) are
read from its payload (the signature is not verified); the token goes to the platform and the gateway as a bearer credential.

| `ConnectOptions` field | Meaning |
| --- | --- |
| `delegate` | A [`CallDelegate`](#calldelegate) that receives the call's events |
| `signal` | `AbortSignal`. Aborting while `connect` is pending cancels the attempt: before the INVITE is built nothing is sent; afterwards a CANCEL goes out. `connect` rejects with `cancelled`. No effect once `connect` has resolved: use `call.hangup()` |

If the browser's microphone permission prompt is still open, cancellation completes without waiting for it. The browser controls the prompt and may leave it visible; if permission is granted later, the SDK releases the microphone immediately. No gateway request is made after cancellation in this phase.

`connect` resolves when the call's SIP session exists: the gateway connection and REGISTER succeeded and the
INVITE was created and sent. Use `callDidConnect` to detect the answer. Each callback receives the same `Call` as its first argument and may use it before `connect` settles.

Order inside `connect`: token parsing and validation, environment check, microphone check, `POST /v1/gateway`, WebSocket, REGISTER,
INVITE. A failure at any step rejects with a `VoiceError` and releases everything that was opened. Call it from a user gesture.

It rejects with a `VoiceError`: `call_token_required` or `invalid_token`, `insecure_context` or
`unsupported_environment` (checked before any network or prompt), `call_in_progress`, `microphone_denied`, `cancelled`, or the
platform's or gateway's refusal. See [Errors](guides/errors.md).

### Other members

| Member | Meaning |
| --- | --- |
| `activeCall: Call \| undefined` | The call in progress. An ended call's `callDidDisconnect` may arrive after this has turned `undefined` |
| `disconnect(): Promise<void>` | Ends the active call and drops the signalling connection. A pending `connect` is cancelled and awaited first (its error is swallowed), so `connect` may be called again as soon as this resolves. Ringback stops at once; the end tone after a connected call plays to its end |
| `dispose(): Promise<void>` | `disconnect()` plus releasing the tone player's audio context and the page listeners. Call it on teardown |
| `listAudioDevices(): Promise<{ inputs: AudioDevice[]; outputs: AudioDevice[] }>` | The microphones and speakers the browser lists. Never throws: without `enumerateDevices` both lists are empty. See [Audio devices](guides/audio-devices.md) |
| `VoiceClient.supportsOutputDeviceSelection(): boolean` | Whether `Call.setOutputDevice` can work in this browser (`HTMLMediaElement.setSinkId`) |

### `AudioDevice`

| Field | Meaning |
| --- | --- |
| `deviceId` | Browser-provided device ID for this origin. Pass it to `audio`, `setInputDevice` or `setOutputDevice` |
| `label` | A browser-provided device name, which may be empty before the user grants microphone access |
| `kind` | `'input'` or `'output'` |
| `isDefault` | The `default` pseudo-device where the browser lists one (Chromium), otherwise the first device of its kind |

## `Call`

A `Call` is created by `VoiceClient.connect`; applications cannot construct one. It holds no credentials: `JSON.stringify` and
`console.log` show only its public fields.

Read-only state, readable at any time:

| Property | Type | Meaning |
| --- | --- | --- |
| `callID` | `string \| undefined` | Platform call id (`jti` of the token): the `{callId}` of the platform's `/v1/calls/{callId}/…` |
| `to` | `string` | Destination as written in the token |
| `from` | `CallerID` | `{ kind: 'anonymous' }`, `{ kind: 'verified', number }` or `{ kind: 'identity' }` |
| `state` | `CallState` | `connecting`, `ringing`, `connected`, `reconnecting`, `disconnected` |
| `endReason` | `CallEndReason \| undefined` | After the end: `localHangup`, `remoteHangup`, `busy`, `noAnswer`, `rejected`, `failed`, `cancelled` |
| `isMuted`, `isOnHold` | `boolean` | Current mute and hold state |
| `inputDeviceId`, `outputDeviceId` | `string \| null` | Devices in use for this call (`null` = system default) |

Actions return promises; failures are `VoiceError`s.

| Method | Meaning |
| --- | --- |
| `setMuted(muted)` | Closes or opens the microphone |
| `setOnHold(hold)` | Hold and resume through a re-INVITE; the microphone is silent while held. Rejects with `invalid_call_state` or the gateway's refusal |
| `sendDigits(digits)` | DTMF `0-9 A-D # * ,`. Queued; resolves when the browser plays the tones. `dtmf_unavailable` when the browser cannot send telephone-event, including while media is coming up. `invalid_argument` for other characters |
| `hangup()` | Requests the end of this call, including cancellation before the answer. Use `callDidDisconnect` to update the UI when the call ends |
| `stats(): CallStats` | The last quality snapshot, see below |
| `setInputDevice(id \| null)` | Switches the microphone without renegotiation; mute, hold and DTMF carry over. On failure the old device stays live and it rejects with `microphone_unavailable`, `microphone_denied` or `media_failed`; `invalid_call_state` once the call ended |
| `setOutputDevice(id \| null)` | Plays the remote audio (and, best effort, the tones) through another speaker; the choice holds for the rest of the call. `audio_output_unsupported` where `setSinkId` does not exist, `audio_output_unavailable` when the device is refused |
| `resumeAudio()` | Retries playback after `callAudioPlaybackBlocked`; call it from a click or key handler |

### `CallStats`

| Field | Meaning |
| --- | --- |
| `media.rttMs`, `media.jitterMs` | Round-trip time and jitter, when known |
| `media.packetsSent`, `packetsReceived`, `packetsLost`, `bytesReceived` | Counters of the audio stream |
| `media.audioLevelIn` | Level of the received audio, when known |
| `media.codec`, `media.candidateType` | Negotiated codec and the selected ICE candidate type, when known |
| `sample.rttMs`, `jitterMs`, `lossPercent`, `mos` | Quality over the last statistics interval |
| `warnings` | `ReadonlySet<CallQualityWarning>`: `high_rtt`, `high_jitter`, `high_packet_loss`, `low_mos` |

### Types

```ts
type CallState = 'connecting' | 'ringing' | 'connected' | 'reconnecting' | 'disconnected';
type CallEndReason = 'localHangup' | 'remoteHangup' | 'busy' | 'noAnswer' | 'rejected' | 'failed' | 'cancelled';
type CallQualityWarning = 'high_rtt' | 'high_jitter' | 'high_packet_loss' | 'low_mos';
type CallerID = { kind: 'anonymous' } | { kind: 'verified'; number: string } | { kind: 'identity' };
```

## `CallDelegate`

Every method is optional and receives the `Call`. Callbacks run on the main thread. A callback may return a promise; an exception or
a rejection is logged and never affects the call.

| Callback | When |
| --- | --- |
| `callDidStartRinging(call, earlyMedia)` | The gateway signalled ringing (`earlyMedia`: the remote sends audio before the answer) |
| `callDidConnect(call)` | The call was answered |
| `callIsReconnecting(call, error)` | Network or ICE trouble; the SDK restarts ICE (`error.code` says why) |
| `callDidReconnect(call)` | Media is back |
| `callDidFailToConnect(call, error)` | The call attempt failed before the answer, for example because the line was busy |
| `callDidDisconnect(call, reason, error)` | A call that was connected, or was cancelled by you, ended. `reason` is a `CallEndReason`; `error` is a `VoiceError` or `undefined` |
| `callDidReceiveQualityWarnings(call, current, previous)` | The set of warnings changed; both are `ReadonlySet<CallQualityWarning>` |
| `callAudioPlaybackBlocked(call)` | The browser refused to play the remote audio (autoplay policy): the call is connected but silent. Show a control that calls `call.resumeAudio()` |
| `callMicrophoneDidEnd(call)` | The microphone stopped and the SDK could not reopen it (it first tries the same device, then the system default). The call is not ended; let the user pick another microphone |

Typical order: `callDidStartRinging` → `callDidConnect` → (`callIsReconnecting` → `callDidReconnect`)* → `callDidDisconnect`.
The delegate receives `callDidFailToConnect` for a refusal or failure before the answer. A local cancellation after the INVITE reports `callDidDisconnect` with `cancelled`. A setup failure before a `Call` exists rejects `connect()`. See [Call lifecycle](guides/call-lifecycle.md).

## `VoiceError`

`VoiceError` extends `Error`. Use `code` in application logic and `message` for diagnostics. Use `sipStatus` and `requestId` for more detail when present.

```ts
class VoiceError extends Error {
  readonly code: VoiceErrorCode;          // an open string: the SDK's codes plus whatever the platform sends
  readonly sipStatus: number | undefined;   // final SIP status when the gateway refused the call
  readonly requestId: string | undefined; // platform HTTP correlation ID when provided
  constructor(code: VoiceErrorCode, message: string, sipStatus?: number, requestId?: string);
  static isVoiceError(error: unknown): error is VoiceError;
}
```

Use `VoiceError.isVoiceError(e)` so the check also works if ESM and CJS copies of the SDK are both loaded. Keep a fallback branch for new codes and codes passed through from the platform. See [Errors](guides/errors.md).

## Other exports

| Export | Meaning |
| --- | --- |
| `resetDeviceIdentity(storage?)` | `storage` is an optional `KeyValueStorage` (`getItem`, `setItem`, and optionally `removeItem`) for environments without `localStorage`. Deletes the stored per-browser id (`localStorage` key `yolla.voice.instance-id`) so the next `VoiceClient` gets a new one. Offer it to users who ask to be forgotten. Call it while no call is active |
| `SDK_VERSION` | The SDK version string reported to the platform and in the SIP `User-Agent` |
| `VoiceErrorCode` | The type of `VoiceError.code` |

## Privacy

What the SDK stores and sends, and nothing else:

| Data | Where it goes |
| --- | --- |
| A random UUID, kept in `localStorage` (`yolla.voice.instance-id`) | The platform (device id) and the SIP `Contact` (`+sip.instance`). `resetDeviceIdentity()` forgets it |
| Browser name and major version, OS name and version, the browser language (`en-US` gives language `en` and country `US`), time zone, the network type when the browser reports it (`wifi`, `cellular`, …) | The platform, in the gateway request (`POST /v1/gateway`) |
| `app.bundleId`, `app.version`, `app.build` from your configuration; without `bundleId`, the page's host name | The platform, in the gateway request |
| `app.name` (without it, the page's host name), `app.version`, `app.build`, the browser and the SDK version | The SIP `User-Agent` header, sent to the gateway |
| Call statistics (packets, jitter, round-trip time, codec, quality warnings, end reason) | The platform, during and after the call |
| The call's diagnostic log | The platform, only when it asks for it (below) |

The call token is sent only as a bearer credential, over HTTPS and the secure WebSocket; it never appears in a URL or in the log.
Requests use `credentials: 'omit'`: no cookies.

The SDK's diagnostic log is kept in memory only (this page session; about 250 000 characters), with tokens, credentials and
other secrets masked, and the application cannot read it. Each call starts a fresh log. When the platform asks for it
(`sendLogsAfterCall` in the gateway answer), the SDK sends that call's log after the call, as one zip with the call token as bearer
and the device id, to `POST /v1/logs`. It contains the dialled number, network addresses and the browser model. A failed upload is
not retried. Pass `uploadLogs: false` in the configuration to never send it.
