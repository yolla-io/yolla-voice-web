# Changelog

All notable changes to this package are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and
versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.1.0] - 2026-12-11

### Changed

- The caller's number from the call token (`cli`) is the SIP user of the call, sent exactly as the token has it: `From`, `To` and
  `Contact` of REGISTER, `From` and `Contact` of INVITE. The call id (`jti`) is no longer in any SIP header, only inside the token
  in `Authorization: Bearer`. `To` and the Request-URI of INVITE are still the token's `to`.
- A token without a caller number (no `cli`, or `cli` is `anonymous`) rejects `connect` with `invalid_token` before any network
  request or microphone prompt. The `{ kind: 'anonymous' }` form of `CallerID` stays in the type.
- `connect` checks that `cli`, not `jti`, can be a SIP user; `jti` is not checked any more.

## [1.0.7] - 2026-12-01

### Changed

- Releases are published to npm from GitHub Actions through npm trusted publishing, with provenance; no npm token is stored.

## [1.0.6] - 2026-12-01

### Changed

- The public copy of the repository no longer contains the build pipeline configuration.

## [1.0.5] - 2026-12-01

### Changed

- The README has a Privacy section, as the iOS SDK's README does.
- The getting-started guide says that a call token is valid for one call; the README's example names the callback argument as the
  guide does.

## [1.0.4] - 2026-12-01

Call ending is more robust.

### Fixed

- Hanging up never waits long for the gateway: a BYE or a CANCEL that is not answered in 3 seconds ends the call anyway
  (it was up to 32 seconds).
- A hang-up while the call is already being cancelled because it timed out ends it as the user's cancel.
- A cancelled call that the gateway answers at the same moment keeps its reason (a timeout stays a timeout), and a redirect that
  crosses the cancel is not followed.
- The connection of a call that was hung up before the gateway answered stays open until the INVITE is over, so a late
  provisional answer still gets its CANCEL and a late answer its ACK and BYE instead of leaving a call ringing or billed.
  `disconnect()` and `dispose()` close it at once; the CANCEL not yet sent goes out first.
- Cancelling an attempt while ringing no longer lets a late provisional answer restart the ringback.
- A failed hold request puts the microphone direction back before the error is reported.

### Changed

- Comments and the contributor docs no longer describe other SDKs' code, the gateway software or the release infrastructure.

## [1.0.3] - 2026-11-26

### Changed

- Internal cleanup: SDK internals no longer export helpers that only their own module uses. The public API and behaviour are
  unchanged.

## [1.0.2] - 2026-11-26

### Fixed

- Documentation matches the package: `CallerID` has only the `anonymous` and `verified` forms, no mention of settings the SDK no
  longer has (custom platform address, turning off log upload or tones), and the examples are described as part of the
  repository, not of the npm package.
- `resetDeviceIdentity()` needs no argument; an optional argument must have `removeItem`, the only method it uses.
  `KeyValueStorage` is deprecated.

### Changed

- The README and the getting-started guide say how the call token is obtained (your backend, with the API key from your
  agreement with Yolla), how to report a problem, and how the SDK and the examples are licensed.

## [1.0.1] - 2026-11-26

### Changed

- The published `package.json` lists only what an app needs: no development scripts or development dependencies.
- The examples ask for the token server credential in the page instead of shipping one.
- Every change is released under a new version; merge requests are checked for it.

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
- Diagnostic log kept in memory with secrets masked; sent to the platform after a call when the platform asks for it.
- `app` option, `VoiceClient.dispose()` and `resetDeviceIdentity()`. The platform address is fixed when the SDK is built.
- Typed `VoiceError` with stable codes, platform request IDs when available and `VoiceError.isVoiceError()`.
- ESM and CJS builds with type declarations, no runtime dependencies, about 36 KB minified and gzipped as an app's bundler ships it (the published files are not minified).
- An example softphone app (`example/`) and documentation under `docs/`.

### Fixed

- DTMF sent right after the answer waits (up to 5 s) for the media connection to finish coming up instead of failing with
  `dtmf_unavailable`.
- Cancelling a pending connection no longer waits for the browser's microphone permission prompt. A microphone granted after cancellation is released.

### Security

- The call token is not reachable from public objects (`#private` fields); it does not appear in `JSON.stringify` or `console.log` output.
- CR and LF are rejected when serializing and parsing SIP messages.
- `to`, `jti` and the gateway URL are validated before any network request.
- JWTs, ICE passwords and `Authorization` headers are redacted in the SDK's log, together with other secret-looking values (keys
  containing `token`, `secret`, `password`, `credential` or `auth`, Basic credentials, cookies, `X-…-Token` headers, SDES keys).
- Log lines are capped at 8 KB and SIP frames over 64 KB are dropped; each call uploads only its own log.
- Server-provided error codes and messages are validated and trimmed before they reach the app; unexpected internal errors carry
  no internal text. Exceptions thrown by app callbacks are logged by type only.
- ICE servers from the gateway must be `stun:`/`turn:`/`turns:` URLs (at most 10). The package ships no source maps.

[Unreleased]: https://github.com/yolla-io/yolla-voice-web/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/yolla-io/yolla-voice-web/compare/v1.0.7...v1.1.0
[1.0.7]: https://github.com/yolla-io/yolla-voice-web/compare/v1.0.6...v1.0.7
[1.0.6]: https://github.com/yolla-io/yolla-voice-web/compare/v1.0.5...v1.0.6
[1.0.5]: https://github.com/yolla-io/yolla-voice-web/compare/v1.0.4...v1.0.5
[1.0.4]: https://github.com/yolla-io/yolla-voice-web/compare/v1.0.3...v1.0.4
[1.0.3]: https://github.com/yolla-io/yolla-voice-web/compare/v1.0.2...v1.0.3
[1.0.2]: https://github.com/yolla-io/yolla-voice-web/compare/v1.0.1...v1.0.2
[1.0.1]: https://github.com/yolla-io/yolla-voice-web/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/yolla-io/yolla-voice-web/releases/tag/v1.0.0
