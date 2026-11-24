# Browser support

## What the SDK needs

`RTCPeerConnection` (with `RTCRtpTransceiver.setCodecPreferences`), `navigator.mediaDevices.getUserMedia`, `WebSocket`, `fetch` and
Web Audio, in a secure context (`https://` or `http://localhost`). If a piece is missing, `connect` rejects with
`unsupported_environment` before anything is sent; on an insecure page it rejects with `insecure_context`. These are available in
current Chrome, Edge, Firefox and Safari.

## How features behave per browser

| Feature | Chromium (Chrome, Edge) | Firefox | Safari (macOS, iOS) |
| --- | --- | --- | --- |
| Microphone selection | yes | yes | yes |
| Speaker selection (`HTMLMediaElement.setSinkId`) | yes | 116 and later | no: `setOutputDevice` rejects with `audio_output_unsupported` and `listAudioDevices()` returns no outputs |
| Tones on the chosen speaker (`AudioContext.setSinkId`) | yes, where the browser has it | no: tones use the default output | no: tones use the default output |
| Network type in statistics (`navigator.connection`) | yes | omitted | omitted |
| Autoplay policy | a page with a live microphone capture is normally allowed to play | blocks audio without a user gesture: be ready for `callAudioPlaybackBlocked` | blocks audio without a user gesture: start `connect()` from a click and be ready for `callAudioPlaybackBlocked` |

## Notes

- **Codec.** The SDK offers Opus (and telephone-event for DTMF); there is no fallback codec.
- **Microphone labels.** `listAudioDevices()` returns empty labels until the microphone permission was granted once on the origin, in
  every browser. List again after the first call to show names.
- **Speaker picker.** Hide it when `VoiceClient.supportsOutputDeviceSelection()` is `false`.
- **Autoplay.** Starting `connect()` from a click normally avoids it. When it still happens, show a control that calls
  `call.resumeAudio()` from its click handler.
- **Background tabs.** The SDK's timers keep running in a hidden tab, but browsers may throttle timers and suspend tabs, especially on
  mobile and when the screen is locked. Keep the call tab in the foreground where you can.
- **Page close.** On `pagehide` the SDK sends a best-effort BYE (or CANCEL) and the final statistics (a `fetch` with `keepalive: true`, so the browser may finish it after the page is gone; delivery is not guaranteed).
