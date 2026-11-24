// Globals the tests reach through `window` inside `page.evaluate`.
import type * as Media from '/media.js';
import type { App } from './app/app';

declare global {
  interface Window {
    /** The media bundle (`e2e/entry.ts`), set by the `sdkPage` fixture. */
    sdk: typeof Media;
    /** The far end of the call, in the gateway-peer page. */
    __peer: Media.GatewayPeer;
    /** The page under test (`e2e/app/app.ts`). */
    app: App;
    appReady: boolean;
    /** Scratch values of single tests. */
    __old?: MediaStreamTrack | null | undefined;
    __changes: number;
  }
}
