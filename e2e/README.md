# End-to-end tests

A Playwright suite that runs the SDK in real Google Chrome: real `RTCPeerConnection`, `getUserMedia` with a fake device,
`AudioContext`, `WebSocket` and `fetch`. The unit tests in `test/` run in Node against fakes; this suite checks those fakes against a
browser.

The suite has two parts:

- **Part 1** tests the internal media layer against real WebRTC.
- **Part 2** loads the **built public bundle** (`dist/index.js`) in a page and runs full calls through `VoiceClient` against a mock
  gateway and a mock platform API.

## Run

```sh
pnpm run test:e2e                  # builds dist/ and e2e/.build first, then runs Playwright
pnpm exec playwright test -g "hold"     # a subset; after changing src/ run: pnpm run build && node e2e/build.mjs
```

Requirements:

- **Google Chrome** (`channel: 'chrome'`). Use the system installation or install Chrome with `pnpm exec playwright install chrome`. CI uses `pnpm exec playwright install --with-deps chrome`.
- **`openssl`** on the path, for the self-signed certificate of the mock `wss://` gateway. Without it the Part 2 specs are skipped with a
  message; Part 1 does not need it.
- **Node.js 22.12+ on the Node 22 line or Node.js 24.** `esbuild` bundles the test entry points and the local WebSocket server lives in
  (`e2e/support/ws-server.ts`).

Chrome starts headless with `--use-fake-ui-for-media-stream`, `--use-fake-device-for-media-stream`,
`--autoplay-policy=no-user-gesture-required` and `--ignore-certificate-errors` (see `playwright.config.ts`).

## Layout

| Path | Contents |
| --- | --- |
| `entry.ts`, `page-helpers.ts`, `gateway-peer.ts` | Bundled into `e2e/.build/media.js`: the internal media layer, `createVoiceClientWithInternals`, and helpers that run inside the page |
| `sip-entry.ts` | Bundled for Node: the SDK's own `parseSIP` and `serializeSIP`, used by the mock gateway |
| `app/app.ts` | The page under test for Part 2, typed against the public API and bundled into `e2e/.build/app.js` |
| `tsconfig.json`, `window.d.ts` | `e2e` is type-checked and linted with the rest of the project: `/media.js` and `/dist/index.js` resolve to their sources through `paths`, and `window.d.ts` types the globals the tests reach through `window` |
| `support/mock-gateway.ts` | A `wss://` SIP gateway: REGISTER, INVITE with 100/180/183/200, re-INVITE, ACK, BYE in both directions, CANCEL with 487, and rejections with `X-Error-Code`. Its media side is a real `RTCPeerConnection` in a second page (`GatewayPeer`) |
| `support/platform.ts` | A mock of the platform HTTP API (through `page.route`, or a real https server for the page-close tests) |
| `tests/media.spec.ts`, `tests/media-permissions.spec.ts` | Part 1: the media layer against real WebRTC |
| `tests/call.spec.ts` | Part 2: full calls through `VoiceClient` |
| `tests/audio-devices.spec.ts` | Part 2: device listing, live microphone and speaker switching, `callMicrophoneDidEnd`, `devicechange` (Chrome's fake devices: a `default` pseudo-device plus two named inputs and outputs) |

## Other browsers

The current configuration runs Chrome. Running Firefox or WebKit requires adding a Playwright project and configuring a test microphone for that browser. See [Browser support](../docs/browser-support.md) for the runtime features your app should detect.

## Limits of the suite

| Area | Reason |
| --- | --- |
| `getUserMedia` missing in an insecure origin | `localhost` is always a secure context. Covered by unit tests |
| `callAudioPlaybackBlocked` and `resumeAudio()` | Chrome exempts a page with a live microphone capture from the autoplay policy, so the blocked path cannot be provoked during a call. Covered by unit tests |
| Quality warnings (`high_rtt`, `high_packet_loss`, ...) | Loopback UDP cannot be degraded from Playwright; the suite only asserts that a clean call raises none. The thresholds are covered by unit tests |
| Microphone unplugged, DTLS failure mid-call | The fake device cannot be unplugged. `callMicrophoneDidEnd` is tested by dispatching `ended` on the live capture track (`track.stop()` fires no event by specification); `connectionState === 'failed'` is not reproducible |
| Output selection in Firefox and Safari, real `devicechange` events | Not testable here; `devicechange` is dispatched by the test |
| Requests of an unloading page | Not visible to `page.route`, so the page-close tests use a real https platform server |
| The live platform | The suite uses mocks only |
