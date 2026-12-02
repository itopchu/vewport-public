import { defineConfig, devices } from '@playwright/test';

/**
 * Playwright config for the Phase 2 full-stack E2E gate (Session 2.5).
 *
 * Assumes the docker stack (postgres/redis/minio) plus `pnpm dev` are already
 * running — Playwright does not spin up servers here because the three apps
 * (api, web, player) are independent dev-servers the operator launches via
 * turbo. The `pnpm smoke` target (root package.json) chains the two API
 * smoke scripts + this suite.
 *
 * For deterministic offline-flip timing the API should be restarted with
 * `OFFLINE_GRACE_MS=5000 OFFLINE_GRACE_INTERVAL_MS=2000` (see .env.example).
 */
export default defineConfig({
  testDir: './tests',
  testMatch: /.*\.spec\.ts/,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  forbidOnly: Boolean(process.env['CI']),
  retries: 0,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: process.env['WEB_BASE_URL'] ?? 'http://localhost:3000',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    actionTimeout: 10_000,
    navigationTimeout: 15_000,
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
