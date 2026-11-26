# Changelog

All notable changes to this package are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and
versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.0.0] - 2026-11-26

First release.

### Added

- Outgoing calls from a web page with a per-call token: `VoiceClient.connect`, `Call` and `CallDelegate`. The SDK registers, sends the
  INVITE, handles early media and ringback, and reports the call through the delegate.
- Call control: mute, hold and resume, DTMF, hang up, and cancel while ringing with `call.hangup()`. An `AbortSignal` can cancel a pending `connect`.
- Automatic reconnect with an ICE restart after network changes, with `callIsReconnecting` and `callDidReconnect`.
- Call tones synthesized in the browser: ringback, busy, reorder, no answer, end and reconnecting.
- Audio devices: `VoiceClient.listAudioDevices()`, `VoiceClient.supportsOutputDeviceSelection()`, the `audio` configuration,
  `onAudioDevicesChanged`, `Call.setInputDevice()`, `Call.setOutputDevice()`, `callMicrophoneDidEnd` and the `AudioDevice` type.
  A configured microphone that no longer exists is replaced by the system default; a microphone that stops during a call is reopened
  automatically (same device, else the default), and `callMicrophoneDidEnd` fires only when that fails.
- Audio playback recovery: `callAudioPlaybackBlocked` and `Call.resumeAudio()`.
- Call quality: `Call.stats()`, quality warnings (`high_rtt`, `high_jitter`, `high_packet_loss`, `low_mos`) and statistics reported to the
  platform during and after the call. The SDK attempts to send a final report when the page closes.
- Diagnostic log kept in memory with secrets masked; sent to the platform after a call when the platform asks for it. The `uploadLogs`
  option (default `true`) turns this off.
- `platformURL` and `app` options, `VoiceClient.dispose()` and `resetDeviceIdentity()`.
- Typed `VoiceError` with stable codes, platform request IDs when available and `VoiceError.isVoiceError()`.
- ESM and CJS builds with type declarations, no runtime dependencies, about 36 KB gzipped.
- An example softphone app (`example/`) and documentation under `docs/`.

### Fixed

- DTMF sent right after the answer waits (up to 5 s) for the media connection to finish coming up instead of failing with
  `dtmf_unavailable`.
- Cancelling a pending connection no longer waits for the browser's microphone permission prompt. A microphone granted after cancellation is released.

### Security

- The call token is not reachable from public objects (`#private` fields); it does not appear in `JSON.stringify` or `console.log` output.
- CR and LF are rejected when serializing and parsing SIP messages.
- `to`, `jti` and the gateway URL are validated before any network request.
- JWTs, ICE passwords and `Authorization` headers are redacted in the SDK's log.

[Unreleased]: https://github.com/yolla-io/yolla-voice-web/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/yolla-io/yolla-voice-web/releases/tag/v1.0.0
