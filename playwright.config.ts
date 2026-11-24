import { defineConfig } from '@playwright/test';

const PORT = 4173;
const chromeArgs = [
  '--use-fake-ui-for-media-stream',
  '--use-fake-device-for-media-stream',
  '--autoplay-policy=no-user-gesture-required',
  // The mock SIP gateway listens on wss://localhost with a self-signed certificate.
  '--ignore-certificate-errors',
];

export default defineConfig({
  testDir: './e2e/tests',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  webServer: {
    command: 'node e2e/support/static-server.mjs',
    url: `http://localhost:${PORT}/blank.html`,
    reuseExistingServer: false,
    env: { E2E_PORT: String(PORT) },
  },
  use: { baseURL: `http://localhost:${PORT}`, headless: true },
  projects: [
    {
      name: 'chrome',
      use: { channel: 'chrome', launchOptions: { args: chromeArgs } },
    },
    // Firefox and WebKit: the tests are written to run there too, but Playwright's own browsers cannot be installed on
    // this machine (Ubuntu 20.04, `playwright install` unsupported). On a supported host enable them after
    // `npx playwright install firefox webkit`. Firefox needs prefs instead of Chrome flags for the fake microphone:
    //   {
    //     name: 'firefox',
    //     use: { browserName: 'firefox', launchOptions: { firefoxUserPrefs: {
    //       'media.navigator.streams.fake': true, 'media.navigator.permission.disabled': true } } },
    //   },
    //   { name: 'webkit', use: { browserName: 'webkit' } },   // fake media: no flags; getUserMedia may need a headed run
  ],
});
