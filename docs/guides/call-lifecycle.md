# Call lifecycle

What happens to a call from `connect()` to the end, and what your code sees. Types and signatures are in the
[API reference](../api.md).

## States

`call.state` is one of:

| State | Meaning |
| --- | --- |
| `connecting` | The SIP session exists (INVITE sent); no ringing yet |
| `ringing` | The gateway signalled ringing |
| `connected` | The call was answered |
| `reconnecting` | The SDK is restoring media after network or ICE trouble |
| `disconnected` | The call ended; `call.endReason` is set |

## Event order

```
  callDidStartRinging(call, earlyMedia)
  callDidConnect(call)
  ( callIsReconnecting(call, error)  →  callDidReconnect(call) )*      zero or more times
  callDidDisconnect(call, reason, error)
```

Ringing is optional. Once a `Call` exists, it ends with one terminal callback. A refusal or failure before the answer triggers `callDidFailToConnect`. A local cancellation or the end of an answered call triggers `callDidDisconnect`.

| How the call ends | Callback | `endReason` |
| --- | --- | --- |
| The callee hangs up after answering | `callDidDisconnect` | `remoteHangup` |
| You call `hangup()` after the answer | `callDidDisconnect` | `localHangup` |
| You call `hangup()` while it rings | `callDidDisconnect` | `cancelled` |
| Reconnect gave up, or the token was rejected mid-call | `callDidDisconnect` with an `error` | `failed` |
| Busy (SIP 486, 600) | `callDidFailToConnect` | `busy` |
| The gateway reports no answer (SIP 480, 408, 487 without a local cancellation) | `callDidFailToConnect` | `noAnswer` |
| The gateway never responds within the SIP timer | `callDidFailToConnect` with `error.code === 'timeout'` | `failed` |
| The callee rejected it (SIP 603) | `callDidFailToConnect` | `rejected` |
| Any other refusal or failure | `callDidFailToConnect` | `failed` |

`connect()` itself rejects (and the delegate is not involved) when the failure comes before a SIP session exists: bad token, no
microphone, network error, a REGISTER refusal and so on. See [Errors](errors.md).

Callbacks may fire before `connect()` settles, because the `Call` is already usable by the delegate. Every callback receives the
`Call`; an exception or rejected promise inside one is logged and does not affect the call.
The abort signal only applies while `connect()` is pending. Once it resolves, use `call.hangup()` to cancel a ringing call.
An outstanding browser microphone permission prompt cannot be dismissed by the SDK. Aborting or calling `disconnect()` while it is open completes without waiting for the prompt. If permission is granted later, the SDK releases the microphone immediately.

## Early media and ringback

When the gateway sends audio before the answer (a 18x response with SDP), `callDidStartRinging` reports `earlyMedia: true` and you hear
the remote ringback. If that early media stays silent for 1.5 seconds, the SDK falls back to its own local ringback. Without early
media it plays local ringback straight away. Ringback follows the number (`+1` North America, `+44` UK, otherwise Europe).

## Mute

`await call.setMuted(true)` closes the microphone; `false` opens it. State is in `call.isMuted`. Muting does not touch the signalling.

## Hold

`await call.setOnHold(true)` sends a re-INVITE and silences the microphone while held; `false` resumes. It rejects with
`invalid_call_state` when the call is not in a state that allows it, or with the gateway's refusal. Hold, resume and ICE restart run
one at a time. State is in `call.isOnHold`.

## DTMF

`await call.sendDigits('1#')` accepts `0-9 A-D # * ,`. Calls are queued and the promise resolves when the browser plays the
tones. The remote endpoint must confirm receipt separately. The browser can return `dtmf_unavailable` while media is still
coming up just after `connected`, or when the call cannot carry telephone-event. If the call just connected, wait until
audio is available and try again. Unsupported characters return `invalid_argument`.

## Reconnecting

When the network changes, the signalling connection drops or comes back, or ICE fails, the SDK moves the call to `reconnecting`,
restarts ICE with a re-INVITE and plays the reconnecting tone (if enabled). In user terms:

| Timing | Value |
| --- | --- |
| Grace before a disconnected ICE state is treated as trouble | 5 seconds |
| Deadline for one whole reconnect (new offer, re-INVITE, waiting for signalling to return, ICE) | 20 seconds |
| Time for ICE to come up after the answer before an ICE restart is tried | 20 seconds |

- `callIsReconnecting(call, error)` gives the reason in `error.code`: `network_changed`, `signaling_reconnected` or `ice_failed`.
- Success: `callDidReconnect(call)`, state back to `connected`.
- Failure at the deadline: the call ends with `callDidDisconnect(call, 'failed', error)` where `error.code` is `media_timeout`, and the
  SDK sends a BYE.
- If the gateway answers a request inside the call with `401`, the call ends as `invalid_token`.

Show a "reconnecting" indicator between the two callbacks and do not start a new call meanwhile.

## Quality warnings and statistics

Once a second the SDK samples round-trip time, jitter, packet loss and an estimated MOS. When a value crosses its threshold, the set of
warnings changes and `callDidReceiveQualityWarnings(call, current, previous)` fires:

| Warning | Raised when |
| --- | --- |
| `high_rtt` | RTT is 400 ms or more |
| `high_jitter` | Jitter is 30 ms or more |
| `high_packet_loss` | Loss over the interval is 3 % or more |
| `low_mos` | Estimated MOS is below 3.5 |

A warning clears after two consecutive good intervals. `call.stats()` returns the latest `media` counters, the last `sample` and the
current `warnings` at any time.

The SDK also reports the call's quality to the platform: an interval report every 30 seconds of connected time and a final report when
the call ends (retried in the background on transient failures). They are not under your control.

## Tones

Local tones: ringback while ringing, busy, reorder (failed or rejected calls), no answer, an end tone after a connected call, and a
looped reconnecting tone. They are not configurable. A tone started after a hang-up of a connected call plays
to its end even if you call `disconnect()`.

## Audio playback

If the browser refuses to play the remote audio (autoplay policy), the call is connected but silent and `callAudioPlaybackBlocked`
fires. Show a control and call `call.resumeAudio()` from its click handler. Starting `connect()` from a click normally avoids this.

## Ending a call

| You want to | Use | Notes |
| --- | --- | --- |
| End a specific call | `call.hangup()` | Cancels an unanswered call or hangs up an answered call. Use `callDidDisconnect` to detect the end |
| End whatever the client is doing | `client.disconnect()` | Ends the active call, cancels and awaits a pending `connect`, closes the signalling connection. `connect` can be called again once it resolves |
| Tear down the page or component | `client.dispose()` | `disconnect()` plus releasing the tone player and the page listeners |
| Cancel before the INVITE | abort the `signal` given to `connect` | `connect` rejects with `cancelled` |

## Page close

On `pagehide` the SDK writes a BYE (or CANCEL, while ringing) to the signalling socket and sends the final statistics with a
`keepalive` request. This is best effort: a browser may not manage to send them when a page is torn down abruptly (a crash, a
killed process). A cross-origin request with the bearer header can require a CORS preflight during teardown. Offer a visible
hang-up button when delivery matters. `navigator.sendBeacon` provides no way to set the bearer header.
