# Errors

SDK errors use `VoiceError` with a `code` for your application and a human-readable `message` for diagnostics. SIP refusals can include `sipStatus`. Platform HTTP failures can include `requestId` when the server supplies one.

```ts
import { VoiceError } from '@yolla-io/yolla-voice-web';

try {
  await client.connect(token, { delegate });
} catch (e) {
  if (VoiceError.isVoiceError(e)) {
    console.warn(e.code, e.sipStatus, e.requestId, e.message);
  } else {
    throw e;
  }
}
```

- Use `VoiceError.isVoiceError(e)`, not `instanceof` (the SDK may be loaded twice, as ESM and CJS).
- `code` is an open string. The SDK adds new codes over time and the platform sends its own; always keep a fallback branch.
- `message` is for logs and support, not for matching.
- Errors arrive in three places: `connect()` rejects; `Call` methods reject; the delegate receives them in `callIsReconnecting`,
  `callDidFailToConnect` and `callDidDisconnect`.

## Page and environment

| Code | When it occurs | What to do |
| --- | --- | --- |
| `insecure_context` | The page is not served over `https://`. Checked before any network request or prompt | Serve the page over HTTPS |
| `unsupported_environment` | The browser lacks `RTCPeerConnection`, `getUserMedia`, `WebSocket` or `fetch`. The message names the missing piece | Ask the user to use a current browser, see [Browser support](../browser-support.md) |

## Arguments and token

| Code | When it occurs | What to do |
| --- | --- | --- |
| `call_token_required` | `connect` was called without a token | Fetch a token first |
| `invalid_token` | The token is malformed (the message names the claim), names no caller number (no `cli`, or `anonymous`: `missing cli`), or the platform or gateway rejected it | Fetch a new token and retry once; if it persists, check your backend |
| `invalid_argument` | Invalid input (for example `sendDigits` with an unsupported character) | Fix the call site; this is a programming error |
| `call_in_progress` | `connect` while another call is active on this client | Wait for the first call to end, or `await client.disconnect()` |
| `cancelled` | The `signal` aborted, or `disconnect()` ran while `connect` was pending | Expected when you cancel; no action |

## Audio

| Code | When it occurs | What to do |
| --- | --- | --- |
| `microphone_denied` | The user refused the permission, or the browser blocks it for this site | Explain why the microphone is needed; see [Troubleshooting](troubleshooting.md#microphone-blocked) |
| `microphone_unavailable` | No usable microphone: none present, or it is in use elsewhere (a configured device that is gone is replaced by the default) | Let the user plug in or pick another device, or close the other app |
| `audio_output_unsupported` | `setOutputDevice` where the browser has no `setSinkId` | Use `VoiceClient.supportsOutputDeviceSelection()` to decide whether to show a speaker picker |
| `audio_output_unavailable` | The chosen speaker is gone or the browser refused it | Offer another speaker or the default (`null`) |
| `media_failed` | Media could not be set up (for example the gateway's answer was unusable), or a new microphone track could not be put in place | Retry; if it repeats, collect [support details](troubleshooting.md#what-to-send-to-support) |
| `dtmf_unavailable` | The browser cannot send telephone-event yet, or this call cannot carry it | If the call just connected, wait for audio and try the digit again |

## Network and platform

| Code | When it occurs | What to do |
| --- | --- | --- |
| `network_error` | The platform API could not be reached: offline, DNS, a firewall, an ad blocker or a VPN | Check connectivity; see [Troubleshooting](troubleshooting.md#network_error) |
| `protocol_error` | An answer from the platform that could not be understood | Retry; report it if it repeats |
| `http_<status>` | The platform answered an HTTP error with no error body (for example `http_502`) | Retry later |
| `timeout` | No answer from the gateway within the SIP timers | Retry |
| `connection_lost` | The signalling connection was lost | Retry |
| `redirected` | The gateway tried to redirect the call; the SDK does not follow redirects | Report it; not expected in normal use |
| `sip_<status>` | The gateway refused the call; `sipStatus` is the SIP status. The message carries the gateway's reason, for example `Forbidden: Credit Expired` (`sip_403`) | Show a message by `sipStatus`; see below |
| `sdk_unsupported` | The platform no longer accepts this SDK version (HTTP 426 from the gateway lookup) | Update the package; there is no point in retrying |
| `destination_blocked`, `caller_blocked`, `user_blocked`, `device_blocked` | A blocking rule on the platform matched the call (HTTP 403 from the gateway lookup) | Show that the call is not allowed; do not retry |
| `insufficient_balance`, `reseller_blocked`, `destination_not_allowed`, `service_unavailable`, and others | Codes the platform sends in its `X-Error-Code` header or its error body; the SDK passes them through unchanged | Treat as account or platform conditions; log the code. Yolla provides the full list with your agreement |
| `failed`, `unknown` | A lower-level condition with no better code; `unknown` wraps an unexpected error | Retry; report it if it repeats |

`sip_<status>` examples: `sip_403` (forbidden: for instance credit expired, see [Troubleshooting](troubleshooting.md#403-forbidden-credit-expired)),
`sip_404` (destination not found), `sip_484` (invalid number format).

## During a call

These codes arrive as the `error` argument of delegate callbacks.

| Code | Delivered by | Meaning | What to do |
| --- | --- | --- | --- |
| `network_changed` | `callIsReconnecting` | The network changed; the SDK is restarting ICE | Show a reconnecting indicator |
| `signaling_reconnected` | `callIsReconnecting` | The signalling connection dropped and came back | Same |
| `ice_failed` | `callIsReconnecting` | ICE failed; the SDK is restarting it | Same |
| `media_timeout` | `callDidDisconnect` | Reconnect did not succeed within 20 seconds | Tell the user the call dropped; offer to call again |
| `invalid_call_state` | `Call` methods | The operation is not possible in this state (for example hold after the call ended) | Disable the control in the matching state |

See [Call lifecycle](call-lifecycle.md#reconnecting) for timings.

## Handling pattern

```ts
function describe(e: unknown): string {
  if (!VoiceError.isVoiceError(e)) return 'Something went wrong.';
  switch (e.code) {
    case 'microphone_denied': return 'Allow the microphone to place a call.';
    case 'microphone_unavailable': return 'No working microphone found.';
    case 'network_error': return 'Cannot reach the service. Check your connection.';
    case 'insecure_context': return 'Calls need a secure (HTTPS) page.';
    case 'cancelled': return '';
    default: return e.sipStatus ? `The call was refused (${e.sipStatus}).` : `Call failed (${e.code}).`;
  }
}
```
