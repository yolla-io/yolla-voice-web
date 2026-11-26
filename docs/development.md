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

Use the TypeScript version in the lockfile so linting and declaration generation match CI. The SDK package has zero runtime dependencies.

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
| `pnpm run example` | Builds and installs the SDK archive, then starts Vite for both example pages |
| `pnpm run example:install` | Builds nothing: packs the already built SDK (`pnpm pack`) and reinstalls the tarball into `example/node_modules`; run it after changing the SDK |
| `pnpm run example:check` | Builds the SDK, then type-checks and builds both example pages against it (part of the CI job `check`) |

GitLab CI runs on merge requests and on `main`: `typecheck`, `lint` and `unit` start at once, `build` makes the production
`dist/`, then `package` (package checks and the example build) and `e2e` use it. On `main`, after all of them pass, `github`
copies the branch to GitHub. Unit and browser results appear in the merge request (JUnit reports). `prepublishOnly` runs `check` and `check:package`.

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
| `example` | Minimal calling page and full softphone in one Vite and TypeScript project that imports the SDK package |
| `scripts` | Package checks (`check-types`, `check-size`) and the example packer |
| `etc` | The committed public API report |
| `docs` | Documentation |

## Example pages

Run `pnpm run example`. Open `/minimal/` for the first-call example or `/` for the full softphone. In local development, both pages can request tokens from the demo issuer. The public demo credential is in `example/src/demo-credential.ts`. See [example setup and token options](../example/README.md).

The standard build uses `https://platform.yolla.io/api`. To embed another Client API base in both package formats, set
`YOLLA_PLATFORM_API_URL` when running `pnpm run build`. The same environment variable works with `pnpm run example`, which builds
and installs an SDK archive before launching the app.

## Release

Development happens in GitLab. After the pipeline passes on `main`, the GitLab CI job `github` copies `main` to GitHub
(`yolla-io/yolla-voice-web`). There the [release workflow](../.github/workflows/release.yml) checks whether the `version` in
`package.json` already has a tag. If not, it runs the full checks, publishes the npm package (with provenance once the GitHub repository is public), and creates the tag
`vX.Y.Z` and a GitHub release with the CHANGELOG notes and the package attached.

To release:

1. Set `version` in `package.json` ([semantic versioning](https://semver.org/)) and move the `[Unreleased]` entries of
   [CHANGELOG.md](../CHANGELOG.md) under a new `## [X.Y.Z] - YYYY-MM-DD` heading; add the version link at the bottom.
   Check the notes with `node scripts/release-notes.mjs X.Y.Z`.
2. Merge to `main`. No tag is needed: the release workflow creates it. A version such as `1.1.0-beta.1` is published as a
   pre-release to the npm `next` dist-tag.
3. Watch the **Release** workflow in GitHub Actions. Re-running it skips what already exists.

To save a validated archive locally, pass a file name to `pnpm run check:package`.

### One-time setup

| Where | What |
| --- | --- |
| GitHub | The repository `yolla-io/yolla-voice-web`. A fine-grained token for it with **Contents** and **Workflows**: read and write |
| GitLab | **Settings → CI/CD → Variables**: `GITHUB_MIRROR_TOKEN` = the GitHub token, masked and protected |
| npm, first version | A granular access token with read and write access to `@yolla-io`, stored as the GitHub repository secret `NPM_TOKEN` (**Settings → Secrets and variables → Actions**). npm lets a token only stage a version: after the workflow ran, approve it on npmjs.com (package → **Staged packages → Approve**, with 2FA) |
| npm, then | Trusted publishing: package **Settings → Trusted publishing → GitHub Actions**: owner `yolla-io`, repository `yolla-voice-web`, workflow `release.yml`. Delete the `NPM_TOKEN` secret. Later versions are published directly, with no approval step |

Do not commit in GitHub: the `github` job force-pushes `main` and replaces it. `package.json` (`repository`) and
[CHANGELOG.md](../CHANGELOG.md) name the GitHub repository; npm provenance requires `repository.url` to match it.

## Contribution notes

- Keep the wire rules in [Architecture](architecture.md#wire-rules) intact; if you must change one, say why in the change.
- Public API changes: update the doc comments, run `pnpm run api:update`, update [API reference](api.md) and [CHANGELOG.md](../CHANGELOG.md).
- Never log or store tokens, ICE credentials or `Authorization` headers; new log lines go through the SDK's redacting logger.
- Do not put secrets, tokens or private hostnames in code, tests, fixtures or docs.
- Add the Chrome end-to-end test when a bug only shows in a real browser.
