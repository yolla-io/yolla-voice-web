# Troubleshooting

If the SDK reports a code, look it up in [Errors](errors.md). For a call with missing audio, start with the checks below.

## No sound

Check in this order:

1. **Is the call connected?** `call.state` must be `connected`. Ringing with no sound is normal if the callee has not answered.
2. **Autoplay.** If `callAudioPlaybackBlocked` fired, the browser refused to play the remote audio. Show a control and call
   `call.resumeAudio()` from its click. Starting `connect()` from a click normally avoids it.
3. **Wrong speaker.** If you set `audio.outputDeviceId` or called `setOutputDevice`, the audio goes there. Try `setOutputDevice(null)`
   (system default) if the browser supports speaker selection. Otherwise change the output in the system settings.
4. **They cannot hear you.** `call.isMuted` and `call.isOnHold` must be `false`. If `callMicrophoneDidEnd` fired, no microphone
   could be reopened: let the user plug one in or pick another one. Check the right microphone is selected in the browser and system.
5. **One-way audio.** `call.stats().media` shows `packetsReceived` and `packetsSent` when available. If received stays at zero after the answer, check the media path. See [Corporate networks](#corporate-networks-and-turn).
6. **Tab or system muted.** Check the browser's tab mute and the system volume.

## Microphone blocked

`microphone_denied` means the user declined the prompt or the browser remembers a block for the origin.

- The user must re-allow the microphone in the browser's site settings (the lock or tune icon next to the address), then retry.
- A page inside an `<iframe>` needs `allow="microphone"` on the frame.
- Some browsers do not prompt twice after a dismissal; explain this in your UI.
- If the permission is granted but `microphone_unavailable` appears, another application may hold the device, or the computer has no
  microphone.

## `network_error`

`network_error` means the platform API (`https://platform.yolla.io/api`) could not be reached from the page.

Open the browser's developer tools and look for `/v1/gateway` in the Network tab. Check whether the browser received an HTTP response or blocked the request. For a custom API base, check that its CORS policy permits the app's origin and request headers.

Common causes and what to do:

- **Offline or flaky connection.** Check connectivity and retry.
- **DNS, firewall or proxy.** Corporate networks may block the host. Ask the network administrator to allow `https://platform.yolla.io`,
  outbound `wss://` to the gateway and UDP/TCP to the TURN servers.
- **Ad blockers and privacy extensions.** Disable them for the page, or allow the platform host.
- **VPN.** Try without it.

## 403 Forbidden: Credit Expired

This SIP response means the gateway refused the call for a credit or billing condition. The SDK can report `sip_403` with `sipStatus` 403 and the message `Forbidden: Credit Expired`. Ask the account owner to check the balance and whether the destination is allowed. The message distinguishes this case from other 403 responses.

## Autoplay and the user gesture

Call `connect()` directly from a click or key press. If fetching a token first causes the browser to lose that gesture, fetch the token shortly before enabling **Call**. When `callAudioPlaybackBlocked` fires, offer a button that invokes `call.resumeAudio()` from its click handler.

## Insecure context

`insecure_context` means the page is not served over `https://` or `http://localhost`. Browsers expose the microphone only in secure
contexts. A `file://` page does not work; serve it over `http://localhost` for development. Note that `http://` on a LAN address or a
hostname is not secure.

## Corporate networks and TURN

Media travels over UDP by default, and a restrictive firewall may block it. Signs: the call connects (it answers) but there is no
audio in one or both directions, or the call drops after about 20 seconds with `media_timeout`.

- The platform returns ICE servers (STUN and TURN) for each call; they are used automatically.
- If the media path stays blocked, the network does not let UDP or TURN through: try another network, or ask the administrator (below).
- Ask the network administrator to allow outbound `wss://` to the gateway and UDP/TCP to the TURN servers.

Whether the platform's TURN servers are reachable from a given corporate network is something this SDK cannot detect up front.

## The SDK's log

The SDK keeps a log in memory only (lost on page reload). It is not readable by the application or exposed through the API. After a
call the SDK sends it to the platform's support tooling when the platform asks for it; `uploadLogs: false` turns that off. In
the demo, the **copy debug info** button collects what the page can know (the SDK version, the browser, the call state, the
statistics) without tokens. For your own app, record the delegate callbacks and `VoiceError` fields yourself.

## What to send to support

Send, without tokens or credentials:

- The SDK version (`SDK_VERSION`) and the browser name and version, and the OS.
- Whether the page was served over HTTPS or localhost.
- The `code`, `sipStatus`, `requestId` and `message` of the `VoiceError` when available, plus the order of delegate callbacks.
- `call.callID` (the platform's call id), with the time and time zone of the attempt.
- `call.stats()` captured near the end for audio problems.
- Whether the problem reproduces on another network (for example a phone hotspot).

Never send the call token itself, API keys or ICE credentials.
