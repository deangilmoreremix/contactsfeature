import { defineConfig } from '@playwright/test';

/**
 * Mocked-network browser audit of the contacts features.
 * Runs against the Vite dev server with a fake Supabase URL; every network
 * call is intercepted inside the spec, so no OpenAI or Supabase access is needed.
 *
 *   pnpm test:e2e:audit
 */
const PORT = 5175;

export default defineConfig({
  testDir: './tests/playwright-audit',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  timeout: 60_000,
  outputDir: './test-results-audit',
  use: {
    baseURL: `http://localhost:${PORT}`,
    headless: true,
    video: 'off',
    trace: 'off',
    screenshot: 'only-on-failure',
    launchOptions: {
      // Local sandbox default. In CI (CI=true) Playwright's own installed Chromium is used unless PLAYWRIGHT_CHROMIUM_PATH is set.
      ...(process.env['CI'] && !process.env['PLAYWRIGHT_CHROMIUM_PATH']
        ? {}
        : { executablePath: process.env['PLAYWRIGHT_CHROMIUM_PATH'] || '/opt/pw-browsers/chromium' }),
      args: ['--no-sandbox']
    }
  },
  projects: [{ name: 'chromium' }],
  webServer: {
    command: `pnpm exec vite --port ${PORT} --host localhost --strictPort`,
    port: PORT,
    reuseExistingServer: true,
    timeout: 120_000,
    env: {
      VITE_SUPABASE_URL: 'http://localhost:54321',
      VITE_SUPABASE_ANON_KEY: 'test-anon-key'
    }
  }
});
