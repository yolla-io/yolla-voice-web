# Browser support

## What the SDK needs

`RTCPeerConnection`, `navigator.mediaDevices.getUserMedia`, `WebSocket` and `fetch`, in a secure context (`https://` or `http://localhost`). If one of these APIs is missing, `connect` rejects with
`unsupported_environment` before anything is sent; on an insecure page it rejects with `insecure_context`. Web Audio is used for local tones when available. The SDK uses `RTCRtpTransceiver.setCodecPreferences` when available, but does not require it.

## Optional features

| Feature | How to handle it |
| --- | --- |
| Microphone selection | Use the inputs returned by `listAudioDevices()`. Refresh the list after the user grants microphone access. |
| Speaker selection | Check `VoiceClient.supportsOutputDeviceSelection()` and the available `outputs` before showing a picker. Let the browser use its default output when it cannot switch. |
| Local tones on the selected speaker | The SDK tries to route tones through `AudioContext.setSinkId()` when the browser exposes it. Otherwise tones use the default output. |
| Network type in statistics | Treat the value as optional. It depends on the browser's `navigator.connection` API. |
| Playback after the call connects | Start `connect()` from a click or key press. Handle `callAudioPlaybackBlocked` by showing a button that calls `call.resumeAudio()`. |

Speaker selection depends on the browser version, operating system and device permissions. Safari added speaker enumeration and `setSinkId()` on macOS in version 18.4. Firefox enabled speaker selection APIs by default in version 116. Detect the capability at runtime and handle any error from `setOutputDevice()`. See the [WebKit release notes](https://webkit.org/blog/16574/webkit-features-in-safari-18-4/#media) and [Firefox release notes](https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/116#apis).

## Notes

- **Codec.** The SDK prefers Opus (and telephone-event for DTMF). If codec preferences cannot be set, the browser's default offer is used.
- **Background tabs.** The SDK's timers keep running in a hidden tab, but browsers may throttle timers and suspend tabs, especially on
  mobile and when the screen is locked. Keep the call tab in the foreground where you can.
- **Page close.** On `pagehide` the SDK sends a best-effort BYE (or CANCEL) and the final statistics (a `fetch` with `keepalive: true`, so the browser may finish it after the page is gone; delivery is not guaranteed).
