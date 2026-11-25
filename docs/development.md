# Development

Build, test and maintain the SDK. See [Architecture](architecture.md) for the internal design.

## Cross-SDK validation

Use iOS as the reference for client HTTP behaviour. Compare request paths, JSON fields, bearer auth, multipart fields,
error mapping and retry policies. Verify the browser's CORS and teardown behaviour separately.

| SDK | Environment selection | Validation |
| --- | --- | --- |
| iOS reference | `YOLLA_PLATFORM_API_URL` is read by `Package.swift` when building. The default comes from `YollaPlatformAddress.c`. | On macOS, run the repository's `swift test` and Xcode SDK and simulator checks. |
| Android | The base is fixed in `sdk/src/main/kotlin/com/yollacalls/android/voice/network/Platform.kt`. There is currently no equivalent build override for dev. | Run the Android CI tasks for `sip`, `media`, `sdk` and `example` with JDK 21 and Android SDK API 37. Device tests require an emulator or connected phone. |
| Web | Set `YOLLA_PLATFORM_API_URL` when building a fixed package or provide a trusted `platformURL` to the standard SDK. The example uses the address from its installed SDK. | Run typecheck, lint, unit tests, package checks and Chrome E2E. |

Android and iOS include the server request ID in gateway and statistics error logs when the JSON response provides it.
Web also reads the exposed response header and includes the ID in the public HTTP error. The Web SDK reads
`Retry-After` when the browser exposes it. When it is unavailable, gateway retries use the SDK's local backoff.

## Setup

Use Node.js 22.12+ on the Node 22 line or Node.js 24. Corepack selects the pnpm version pinned in `package.json`.

```sh
corepack enable pnpm
pnpm install --frozen-lockfile
pnpm run check        # typecheck, lint, unit tests, build
```

TypeScript is pinned to 6.x because `typescript-eslint` and the declaration bundler do not support 7.x yet. The published package has
no runtime dependencies.

## Scripts

| Script | What it does |
| --- | --- |
| `pnpm run build` | Builds `dist/` (ESM, CJS and type declarations) with `tsup` |
| `pnpm run build:dev` | Builds the SDK with the dev Client API base embedded |
| `pnpm run typecheck` | `tsc --noEmit` for `src`, for the unit tests and config files, and for `e2e` (the example has its own, see `example:check`) |
| `pnpm run lint` | ESLint over `src`, `test` and `e2e` |
| `pnpm test` | Unit tests (Vitest) |
| `pnpm run test:watch` | Unit tests in watch mode |
| `pnpm run coverage` | Unit tests with V8 coverage; enforces the thresholds in `vitest.config.ts` |
| `pnpm run check` | `typecheck`, `lint`, `test` and `build` |
| `pnpm run api:update` | Builds and rewrites the API report; run it when you change the public API on purpose, and commit the result |
| `pnpm run check:package` | Builds, then runs the package checks: the public declarations must not name internal layers (`scripts/check-types.mjs`), the minified and gzipped bundle must stay within the budget (`scripts/check-size.mjs`), the public API must match the committed report `etc/voice-web-sdk.api.md` (API Extractor), `publint` and Are the Types Wrong |
| `pnpm run test:e2e` | Builds `dist/` and the e2e bundles, then runs the Playwright suite in real Chrome |
| `pnpm run example` | Builds the SDK, packs it and installs the tarball into the example (`example:install`), starts the example app's Vite dev server on `http://localhost:5173/` |
| `pnpm run example:install` | Builds nothing: packs the already built SDK (`pnpm pack`) and reinstalls the tarball into `example/node_modules`; run it after changing the SDK |
| `pnpm run example:check` | Builds the SDK, then type-checks and builds the example app against it (CI job `example`) |

The GitLab pipeline graph shows separate stages for type checking, linting, unit tests, the SDK build, package validation, the example build and browser E2E.
Type checking, linting, unit tests and the SDK build can start in parallel. The unit stage has separate jobs for Node 22 and 24, with coverage thresholds enforced on Node 22.
Package validation, the example build and browser E2E can start as soon as the shared production `dist/` artifact is ready. The package job keeps the validated npm tarball for release.
GitLab displays unit and browser test results from JUnit reports. `prepublishOnly` runs `check` and `check:package`.

## Unit tests

`test/` mirrors `src/`: `test/sip`, `test/media`, `test/voice`. Tests run in Node against fakes (a fake WebSocket transport, fake media
session, a test clock). SIP messages and SDP samples live in fixture files next to the tests. A change that fixes a bug should come with a regression test.

## End-to-end tests

`e2e/` runs the built public bundle in real Chrome with real WebRTC against a mock gateway. Requirements: system Google Chrome
(Playwright's bundled browsers are not used) and the `openssl` command for the mock gateway's self-signed certificate.

```sh
pnpm run test:e2e
pnpm exec playwright test -g "hold"      # a subset; rebuild first: pnpm run build && node e2e/build.mjs
```

Details, layout and what is not covered: [End-to-end tests](../e2e/README.md).

## Lint rules

ESLint runs `typescript-eslint` with type-aware checks. The rules that matter most in practice:

- `no-floating-promises` and `no-misused-promises` are errors: an unawaited promise must be handled on purpose (`await`, `void`, or
  `.catch`).
- `no-explicit-any` and `consistent-type-imports` are errors.
- The `no-unsafe-*` family, `require-await`, `restrict-template-expressions` and `unbound-method` are switched off.
- Tests and config files relax the promise rules because fakes throw and reject whatever a test configures.

`tsconfig.json` is strict, including `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`.

## Project layout

| Path | Role |
| --- | --- |
| `src/voice` | Public API and the call engine; the only layer exported |
| `src/sip` | SIP user agent (internal) |
| `src/media` | WebRTC session, SDP, tones, quality monitor (internal) |
| `src/common` | Shared clock, event stream, UUID helpers |
| `test` | Unit tests |
| `e2e` | Real-browser tests |
| `example` | Example softphone app: its own Vite + TypeScript project that uses the package by name |
| `scripts` | Package checks (`check-types`, `check-size`) and the example packer |
| `etc` | The committed public API report |
| `docs` | Documentation |

## Example app

`pnpm run example`, then open `http://localhost:5173/`. It needs no configuration: the demo credential is a public constant in
`example/src/demo-credential.ts`. See the [example's README](../example/README.md) for the interface and token settings.

The standard build uses `https://platform.yolla.io/api`. To embed another Client API base in both package formats, set
`YOLLA_PLATFORM_API_URL` when running `pnpm run build`. The same environment variable works with `pnpm run example`, which builds
and installs an SDK archive before launching the app.

## Release

1. Confirm the distribution terms and enable publication in `package.json` by removing `private: true`.
2. Set the release version in `package.json` and update [CHANGELOG.md](../CHANGELOG.md). Both SDK formats use the manifest version.
3. Configure `NPM_TOKEN` as a masked, protected GitLab CI/CD variable with permission to publish the package.
4. Push a protected tag matching the manifest version, such as `v0.0.1`.

The [GitLab release job](../.gitlab-ci.yml) runs after CI checks and publishes the production tarball from the package job
to the npm registry with pnpm. To save a validated archive locally, pass a filename to `pnpm run check:package`.

## Contribution notes

- Keep the wire rules in [Architecture](architecture.md#wire-rules) intact; if you must change one, say why in the change.
- Public API changes: update the doc comments, run `pnpm run api:update`, update [API reference](api.md) and [CHANGELOG.md](../CHANGELOG.md).
- Never log or store tokens, ICE credentials or `Authorization` headers; new log lines go through the SDK's redacting logger.
- Do not put secrets, tokens or private hostnames in code, tests, fixtures or docs.
- Add the Chrome end-to-end test when a bug only shows in a real browser.
