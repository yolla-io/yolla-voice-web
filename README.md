# Yolla Voice Web SDK

`@yolla-io/voice-web-sdk` lets your web app call phone numbers through Yolla. It handles signalling and WebRTC audio. Use its API to mute, hold, send keypad digits (DTMF), switch audio devices and read call statistics.

[Quick start](#try-a-call-locally) · [Install](#install) · [Complete example](docs/guides/first-call-example.md) · [API reference](docs/api.md)

## Try a call locally

Use Node.js 22.12+ on the 22.x line or Node.js 24.x. If `pnpm` is unavailable, run `corepack enable pnpm` first. Run these commands from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm run example
```

1. Open [localhost:5173/minimal/](http://localhost:5173/minimal/) or use the port Vite prints.
2. Enter a number using digits only and click **Get demo token**, or paste a fresh `callToken` from your backend.
3. Click **Call**, allow microphone access, and use **Hang up** to end the call.

See the [complete example](docs/guides/first-call-example.md) for the source, demo token requirements and full softphone.

## Install

When the package is published to your npm registry, install it in your frontend project.

```sh
npm install @yolla-io/voice-web-sdk
# or: pnpm add @yolla-io/voice-web-sdk
```

To use a build from this checkout, create an npm archive in the SDK repository. Then install the archive in your frontend project.

```sh
pnpm install --frozen-lockfile
pnpm run check:package yolla-io-voice-web-sdk.tgz
```

```sh
npm install /absolute/path/to/yolla-io-voice-web-sdk.tgz
```

The package ships ESM, CommonJS and TypeScript declarations with no runtime dependencies.

## Find the right guide

| I want to… | Guide |
| --- | --- |
| Look up an SDK method or event | [API reference](docs/api.md) |
| Handle ringing, hang-up, mute, hold or DTMF | [Call lifecycle](docs/guides/call-lifecycle.md) |
| Choose a microphone or speaker | [Audio devices](docs/guides/audio-devices.md) |
| Understand an SDK error code | [Errors](docs/guides/errors.md) |
| Fix a failed call or missing audio | [Troubleshooting](docs/guides/troubleshooting.md) |
| Check browser requirements and optional features | [Browser support](docs/browser-support.md) |
| Build, test or release the SDK | [Development](docs/development.md) |
| Understand the SDK internals | [Architecture](docs/architecture.md) |
| See what changed | [Changelog](CHANGELOG.md) |

## License

Copyright © Yollacalls OÜ. The package declares `UNLICENSED`. See the [package metadata](package.json).
