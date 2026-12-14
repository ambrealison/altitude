import { defineConfig, devices } from '@playwright/test';

// iPhone 15 viewport, run in Chromium (installed in CI). Audio is always muted.
export default defineConfig({
  testDir: 'e2e',
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    ...devices['iPhone 15'],
    browserName: 'chromium',
    baseURL: 'http://localhost:4173/altitude/',
    serviceWorkers: 'allow',
    launchOptions: { args: ['--mute-audio'] },
  },
  webServer: {
    command: 'npx vite preview --port 4173 --strictPort',
    url: 'http://localhost:4173/altitude/',
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
