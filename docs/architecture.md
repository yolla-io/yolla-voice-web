# Architecture

For contributors. The user-facing contract is in the [API reference](api.md); this page explains how the code is organized and which
rules keep the SDK compatible with the platform and its SIP gateway.

## Layers

```
src/index.ts  ──exports──▶  src/voice            public API, call engine, platform HTTP API, statistics
                              │  uses
                              ├──▶ src/sip       SIP user agent over WebSocket (internal)
                              ├──▶ src/media     WebRTC session, SDP, tones, quality monitor (internal)
                              └──▶ src/common    clock, event stream, UUID helpers
```

| Directory | Role | Public |
| --- | --- | --- |
| `src/voice` | `VoiceClient`, `Call`, `CallDelegate`, `VoiceError`; the call engine (state machine, reconnect, timers); the platform HTTP client; call-token parsing; device identity; statistics (`stats/`); tone configuration; logging | The only layer exported from the package |
| `src/sip` | A minimal SIP user agent: message parsing and serialization, transactions and timers (RFC 3261), dialogs, REGISTER, INVITE, ACK, BYE, CANCEL, re-INVITE, redirects, Bearer authentication, WebSocket transport | Internal |
| `src/media` | The `RTCPeerConnection` session: full ICE gathering, hold, ICE restart, rollback, DTMF, `getStats`, SDP transformations, the quality monitor, tone synthesis and playback | Internal |
| `src/common` | Clock, event stream, UUID helpers shared by the layers | Internal |

`src/index.ts` re-exports `src/voice` only. Test seams live in `src/voice/internal.ts` and are not exported.

## Data flow of a call

1. **Token and environment.** `connect` parses and validates the token, then checks the environment (secure context and required APIs). Only `jti`,
   `to` and `cli` are read; the signature and expiry are not checked and the token is neither refreshed nor cached. Malformed claims reject with
   `invalid_token` naming the claim. `cli` is the SIP user of the call: a token without a caller number (no `cli`, or `anonymous`) is
   an `invalid_token`. `cli` and `to` must be valid SIP user characters; this is checked before any network request or
   microphone prompt. `jti` is the call id (statistics, logs) and goes to the gateway only inside the bearer token.
2. **Microphone check**, before network activity. Cancellation stops waiting for a browser permission prompt and releases any stream granted later.
3. **Gateway lookup.** `POST {platform}/v1/gateway` (the platform address is fixed when the SDK is built) with the token as a bearer credential: a JSON body with the device id
   (`urn:uuid:<instance>`), device and app descriptions and the SDK name and version. The answer carries the WebSocket URL, the SIP
   domain and URI, and ICE servers. The request has a 15 second timeout and is retried (up to two extra attempts) on 408, 429, 500,
   502, 503, 504 and dropped connections. It is not cached: every call asks again. A platform error envelope becomes
   `VoiceError(code, message)`; without an envelope `401` becomes `invalid_token`, anything else `http_<status>`; a network failure becomes
   `network_error`.
4. **Signalling.** The WebSocket (subprotocol `sip`), then **REGISTER** (`From`/`To` `sip:<cli>@<domain>`, `Contact` with
   `+sip.instance`, `Expires: 600`). The INVITE goes out only after REGISTER succeeds; a refused REGISTER ends the attempt with
   `sip_<status>`.
5. **Offer.** `createOffer`, waiting for full ICE gathering (3 second cap), then the **INVITE** to `sip:<to>@<domain>` (`From`
   `sip:<cli>@<domain>`, the same user as the REGISTER) with the token in
   `Authorization: Bearer`, a `Contact` with `+sip.instance` and an `application/sdp` body.
6. **Answers.** 18x without SDP: ringing, local ringback. 18x with SDP: early media (applied as a provisional answer); silent early media
   falls back to local ringback after 1.5 seconds (polled every 500 ms). 200: the answer is applied, ACK is sent, the call is connected.
   Final errors map to `busy` (486, 600), `noAnswer` (480, 408, 487), `rejected` (603) or `failed`.
7. **During the call.** Hold is a re-INVITE (`sendonly`) with the microphone silenced. Reconnect is an ICE-restart re-INVITE.
   Hold, resume and restart run strictly one after another; an incoming re-INVITE that collides gets `491`.
8. **End.** BYE or CANCEL, media closed, tones, delegate callback, final statistics. One user agent serves one call and its socket is
   closed when the call ends.

## Wire rules

These are easy to break and the platform depends on them.

- **Numbers as written.** The SDK sends the number exactly as written in the token and never rewrites it.
- **Bundle restoration.** A gateway may answer a bundled offer without `a=group:BUNDLE` and `a=mid`. The SDK restores them
  before `setRemoteDescription`.
- **Codec preference.** The SDK prefers Opus and telephone-event for DTMF. If codec capability discovery or `setCodecPreferences` is unavailable or fails, it leaves the browser's codec preferences unchanged.
- **Full ICE gathering before the INVITE.** No trickle ICE.
- **REGISTER before INVITE**, with the token as Bearer credential. A `401` or `407` is final: the token is never refreshed.
- **Token on requests.** The SDK sends the call token as `Authorization: Bearer` on its SIP requests. The WebSocket upgrade carries no
  `Authorization`, which a browser could not set anyway.
- **`From` must match the authenticated user.** The SIP user is the token's `cli`, sent exactly as written, in `From`, `To` and
  `Contact` of REGISTER and in `From` and `Contact` of INVITE. `jti` is never in a SIP header.
- **One SIP message per WebSocket frame; one user agent per call.**
- **Errors.** The message combines the SIP reason phrase with the `Reason` header text (RFC 3326); `X-Error-Code` from the gateway or the
  platform becomes `VoiceError.code`.
- **Forked 2xx responses** beyond the first are acknowledged and ended, and ignored. An incoming INVITE outside a dialog gets `603`.

## Timers and reconnect

| Item | Value |
| --- | --- |
| SIP T1 / T2 / T4 | 500 ms / 4 s / 5 s |
| Transaction timers B, F, H | 64 x T1 |
| Timer C | 180 s |
| INVITE timeout | 90 s |
| Platform HTTP request timeout | 15 s |
| Full ICE gathering cap | 3 s |
| Early media silence before local ringback | 1.5 s (poll 500 ms) |
| ICE `disconnected` grace | 5 s |
| One reconnect (offer, re-INVITE, signalling, ICE) | 20 s |
| ICE must connect after the answer | 20 s, then an ICE restart is tried |
| WebSocket reconnect backoff | 1, 2, 4, 8, 16 s with 20 % jitter |
| WebSocket keepalive | off (browsers cannot send ping frames; a CRLF ping is implemented but has no public option) |

Reconnect is requested by a network change (`online`/`offline`, `navigator.connection`), a signalling drop or recovery, or ICE failure.
Success fires `callDidReconnect`; hitting the 20 second deadline ends the call with `media_timeout` and a BYE carrying
`Reason: SIP;cause=480;text="Media timeout"`. An in-dialog `401` ends the call as `invalid_token`.

## Statistics

Statistics are sent in token mode only, through the platform HTTP API.

- A sample every second feeds the quality monitor (thresholds: RTT 400 ms, jitter 30 ms, loss 3 %, MOS 3.5; a warning clears after two
  good intervals).
- `POST /v1/calls/{jti}/stats/interval` every 30 seconds of connected time, numbered from 1 (`seq`, `windowSec`). A `409
  invalid_call_state` answer stops the intervals.
- `POST /v1/calls/{jti}/stats` once when any call that sent an INVITE ends. It is retried after 5, 15 and 45 seconds on `503` and network
  failures and outlives the call object. On `pagehide` it is sent immediately as a `keepalive` fetch.
- The final report is sent once, whichever path ends the call.

## Security design

- **The token is not reachable from public objects.** It lives in `#private` fields, `Call` has no engine property, and neither
  `JSON.stringify` nor Node's `util.inspect` shows it (covered by tests).
- **CR/LF rejection.** The SIP parser and serializer reject CR and LF in header and URI values, so a crafted value cannot inject headers.
- **Input validation before the network.** `to`, `cli` and the gateway URL are validated; the gateway WebSocket URL must be `wss:` and its ICE servers `stun:`/`turn:`/`turns:` URLs; SIP frames over 64 KB are dropped.
- **Redaction.** The SDK's log masks JWTs, ICE passwords (`a=ice-pwd`), TURN credentials and `Authorization` headers. The log is a ring buffer in
  memory, not readable by the application. It leaves the page only as the zip sent to the platform after a call when the platform asks for it.
- **Device identity.** One random UUID in `localStorage`, resettable with `resetDeviceIdentity()`.
- **Readable code.** The SIP stack ships as readable JavaScript (minified at most); nothing is obfuscated.
- **Dependencies.** No runtime dependencies, and no Digest or MD5 code: the SDK authenticates with the call token only. The size of
  the bundle is checked against a budget (`pnpm run check:package`).

## Layout of tests

`test/` mirrors `src/` (`test/sip`, `test/media`, `test/voice`) and runs against fakes with a test clock. `e2e/` runs the built public
bundle in real Chrome. See [Development](development.md).
