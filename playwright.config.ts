import { defineConfig, devices } from '@playwright/test';
import { STORAGE_STATE } from './e2e/helpers';

export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.ts',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  reporter: 'html',
  use: {
    baseURL: process.env.BASE_URL || 'http://localhost:3000',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  projects: [
    // Signs in ONCE and saves the browser state. `auth.setup.ts` is not a
    // `.spec.ts`, so the default testMatch never picks it up as an ordinary
    // test — only this project runs it.
    { name: 'setup', testMatch: /auth\.setup\.ts/ },
    {
      name: 'chromium',
      // Every spec starts already authenticated. Signing in per-spec blew
      // through the 10-per-15-minutes limit in lib/auth/credentials.ts after
      // the tenth test and failed the rest of the run — see e2e/auth.setup.ts.
      use: { ...devices['Desktop Chrome'], storageState: STORAGE_STATE },
      dependencies: ['setup'],
    },
  ],
});
