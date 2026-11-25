# Yolla Voice example

A browser softphone built with `@yolla-io/voice-web-sdk`. Place calls, switch audio devices, mute, hold, send DTMF and inspect call statistics.

## Run locally

From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm run example
```

Open the URL printed by Vite. The command builds the SDK, installs its npm archive into the example and starts the local server. The standard SDK build connects to `https://platform.yolla.io/api`.

## Minimal example

Open <http://localhost:5173/minimal/>. Paste a fresh `callToken` and click **Call**. In the local dev server you can also enter a destination number, click **Get demo token**, then click **Call**. Allow microphone access when prompted.

The SDK calls and delegate callbacks are in [minimal/main.ts](minimal/main.ts). `pnpm run example:check` from the repository root checks and builds both pages. For the built minimal page, supply a token issued by your backend.

## Place a call

- **Phone number:** Enter a destination and click **Call**. The local server forwards the token request to the demo token issuer. A destination can be called if the issuer allows it.
- **Token:** In **Settings**, select **Token**, paste a fresh `callToken` from your backend and click **Call**. The destination comes from the token.

Allow microphone access when prompted. Use **Audio** to choose a microphone or speaker. **Activity → Copy debug info** includes SDK errors and platform request IDs when available.

For a static deployment, use **Token** or configure an HTTPS **Custom token URL** that accepts requests from the page's origin. The token endpoint receives a JSON object with `to` and returns a JSON object with `callToken`. The example sends its demo credential as a bearer header in **Phone number** mode. For your own application, protect token issuance with your user session and keep the reseller API key on your backend.

See the [SDK guide](../docs/getting-started.md) to integrate the package into your application.
