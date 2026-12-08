import { defineConfig } from '@playwright/test';

const port = process.env.PLAYWRIGHT_PORT ?? '5173';
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? `http://127.0.0.1:${port}/annual_festival_card21/`;

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 70_000,
  expect: {
    timeout: 10_000,
  },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL,
    headless: true,
    launchOptions: {
      executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    },
    trace: 'retain-on-failure',
  },
  webServer: process.env.PLAYWRIGHT_SKIP_SERVER ? undefined : {
    command: `npm run dev -- --host 127.0.0.1 --port ${port} --bypass-lock --force`,
    url: baseURL,
    reuseExistingServer: true,
    timeout: 30_000,
  },
});
