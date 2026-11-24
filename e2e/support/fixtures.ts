import { type Page, test as base, expect } from '@playwright/test';

/** `window.sdk` is the media bundle (`e2e/entry.ts`); the page's errors are collected and asserted empty after each test. */
export const test = base.extend<{ sdkPage: Page; pageErrors: string[] }>({
  pageErrors: async ({}, use) => {
    const errors: string[] = [];
    await use(errors);
  },
  sdkPage: async ({ page, pageErrors }, use) => {
    page.on('pageerror', (error) => pageErrors.push(`pageerror: ${error.message}`));
    page.on('console', (message) => {
      if (message.type() === 'error') pageErrors.push(`console.error: ${message.text()}`);
    });
    await page.goto('/blank.html');
    await page.evaluate(async () => {
      (window as unknown as { sdk: unknown }).sdk = await import('/media.js');
    });
    await use(page);
    expect(pageErrors, 'console errors / unhandled rejections in the page').toEqual([]);
  },
});

export { expect };
