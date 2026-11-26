# Examples

The examples are in the [`example`](../../example) directory of the SDK's repository, not in the npm package: clone the repository
to run them. Both pages use the SDK built from that checkout. A call needs a call token, so you need a Yolla account and either a
token server for the demo or a token issued by your backend.

## Run locally

Use Node.js 22.12+ on the 22.x line or Node.js 24.x. If `pnpm` is unavailable, run `corepack enable pnpm` first. Start the examples from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm run example
```

`pnpm run example` builds the SDK, installs its npm archive into the examples and starts Vite. The URLs below use port `5173`. If Vite prints a different port, use that port.

## Minimal call page

1. Open [localhost:5173/minimal/](http://localhost:5173/minimal/).
2. Enter a destination number in international format using digits only and the token server's credential, then click **Get demo token**. The demo issuer must allow the destination. You can also paste a fresh `callToken` from your backend. A call token already contains the destination.
3. Click **Call** and allow microphone access. The page displays the call status, including **Ringing** when reported by the gateway and **Connected** when the other party answers.
4. If the browser blocks playback, click **Resume audio**. Click **Hang up** to cancel the attempt or end the call. Get a new token before trying again.

The complete page source is in [index.html](../../example/minimal/index.html) and [main.ts](../../example/minimal/main.ts). The TypeScript file creates the client, wires the buttons and turns SDK events into status updates.

## Full softphone

Open [localhost:5173/](http://localhost:5173/). In **Settings**, select **Phone number** and enter the token server's **Credential** to call a destination the demo issuer allows, or select **Token** to paste a fresh `callToken`. Use **Audio** to choose devices. During the call you can mute, put the call on hold, send keypad digits and view statistics. **Activity → Copy debug info** includes SDK errors and platform request IDs when available.

## Use the SDK in your app

[Install the SDK](../../README.md#install) in your frontend project. The code below shows the call and hang-up functions used by a browser app.

Serve your browser app over HTTPS. Your backend asks the Yolla platform, with your API key, for a fresh `callToken` for each attempt. The token contains the destination. Keep the API key on the backend.

```ts
import { VoiceClient, VoiceError } from '@yolla-io/yolla-voice-web';

const client = new VoiceClient({ app: { name: 'MyApp', version: '1.0.0' } });

export async function placeCall(callToken: string): Promise<void> {
  try {
    await client.connect(callToken, {
      delegate: {
        callDidStartRinging: () => console.log('Ringing'),
        callDidConnect: () => console.log('Answered'),
        callDidFailToConnect: (_call, error) => console.error('Call failed', error.code),
        callDidDisconnect: (_call, reason) => console.log('Call ended', reason),
      },
    });
  } catch (error) {
    console.error('Call setup failed', VoiceError.isVoiceError(error) ? error.code : 'unknown');
  }
}

export function hangUp(): Promise<void> {
  return client.disconnect();
}
```

Call `placeCall` directly from the **Call** button handler with a fresh token. `connect()` resolves after the call request is sent. Update the UI to **Connected** when `callDidConnect` fires. Call `hangUp` to end the call or cancel setup. For token issuance, playback recovery and cleanup, see [Getting started](../getting-started.md).

## Build or deploy the examples

Run `pnpm run example:check` to type-check and build both pages into `example/dist/`. Serve that directory over HTTPS. The standard SDK build uses `https://platform.yolla.io/api`.

Use a token from your backend on the deployed minimal page. The full softphone also accepts an HTTPS **Custom token URL** in **Phone number** mode. That endpoint receives `{ "to": "…" }`, returns `{ "callToken": "…" }` and needs to allow requests from the page's origin. In this mode the softphone sends the **Credential** you typed in as a bearer header; it is kept only until the page reloads. In your own app, authenticate token requests with the user's session and keep the API key on the backend.
