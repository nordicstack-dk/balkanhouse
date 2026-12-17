import { defineConfig, devices } from '@playwright/test'

import { applyTestDatabaseEnv } from './tests/helpers/test-env'

// Dedicated test database only, never DATABASE_URL from .env (audit item 18).
// Sets DATABASE_URL and PAYLOAD_DISABLE_DB_PUSH for this process and the dev
// server below, or throws.
applyTestDatabaseEnv()

/**
 * See https://playwright.dev/docs/test-configuration.
 */
export default defineConfig({
  testDir: './tests/e2e',
  /* Fail the build on CI if you accidentally left test.only in the source code. */
  forbidOnly: !!process.env.CI,
  /* Retry on CI only */
  retries: process.env.CI ? 2 : 0,
  /* Opt out of parallel tests on CI. */
  workers: process.env.CI ? 1 : undefined,
  /* Reporter to use. See https://playwright.dev/docs/test-reporters */
  reporter: 'html',
  /* Shared settings for all the projects below. See https://playwright.dev/docs/api/class-testoptions. */
  use: {
    /* Base URL to use in actions like `await page.goto('/')`. */
    // baseURL: 'http://localhost:3000',

    /* Collect trace when retrying the failed test. See https://playwright.dev/docs/trace-viewer */
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      // PLAYWRIGHT_CHANNEL=chrome uses the installed Google Chrome, for machines where
      // Playwright's own Chromium build will not start.
      use: { ...devices['Desktop Chrome'], channel: process.env.PLAYWRIGHT_CHANNEL || 'chromium' },
    },
  ],
  webServer: [
    {
      // Local stand-in for the Frisbii payment API (tests/helpers/frisbii-mock.mjs).
      command: 'node tests/helpers/frisbii-mock.mjs',
      reuseExistingServer: false,
      url: 'http://127.0.0.1:3999/health',
    },
    {
      command: 'pnpm dev',
      // Never reuse a server someone started against another database.
      reuseExistingServer: false,
      url: 'http://localhost:3000',
      env: {
        DATABASE_URL: process.env.DATABASE_URL ?? '',
        PAYLOAD_DISABLE_DB_PUSH: process.env.PAYLOAD_DISABLE_DB_PUSH ?? 'true',
        // Payments go to the local stand-in above, never to Frisbii, whatever
        // keys the developer's .env holds. The key is a dummy.
        FLATPAY_API_KEY: 'e2e-dummy-key',
        FLATPAY_API_BASE_URL: 'http://127.0.0.1:3999/api',
        FLATPAY_CHECKOUT_API_BASE_URL: 'http://127.0.0.1:3999/checkout',
        // No real emails from e2e runs, whatever the developer's .env holds.
        RESEND_API_KEY: '',
      },
    },
  ],
})
