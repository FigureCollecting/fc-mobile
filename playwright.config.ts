import { defineConfig, devices } from '@playwright/test';
import { SHOT_VIEWPORTS } from './e2e/caseViewports';
import { HANDS_OFF_BFCACHE_LAUNCH_OPTIONS, HANDS_OFF_LAUNCH_OPTIONS } from './e2e/handsOff';
import { e2eServers } from './e2e/e2eServers';

// Each seat on a shared host serves its own ports (E2E_PORT, E2E_PROD_PORT) and never reuses a server it did not start.
const servers = e2eServers();

/**
 * E2E config: runs tests from ./e2e against a production build served by
 * `vite preview` (not the dev server), so what's tested matches what ships.
 * 'chromium' runs in CI today; 'mobile-chromium' and 'webkit' are defined
 * for later units (viewport/gesture work) but are not yet wired into
 * build.yml. Each SHOT_VIEWPORTS size is a project of its own that runs only
 * the sign-off shot specs (e2e/*.shots.spec.ts): `npm run test:e2e:shots`.
 */
export default defineConfig({
  testDir: './e2e',
  // Image-level PWA acceptance has its own config (playwright.pwa.config.ts).
  // e2e/auth, e2e/sync and e2e/screens need the local full stack; they run from playwright.stack.config.ts.
  testIgnore: ['pwa/**', 'auth/**', 'sync/**', 'screens/**', '**/*.shots.spec.ts'],
  timeout: 30_000,
  retries: 0,
  forbidOnly: !!process.env.CI,
  fullyParallel: false,
  // In CI also the HTML report, which build.yml uploads for a shard that failed.
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: servers.appUrl,
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], channel: 'chromium-headless-shell', launchOptions: HANDS_OFF_LAUNCH_OPTIONS },
    },
    {
      // ACCT-SWITCH: the back-forward cache on. Full Chromium (the headless shell never restores a page) with
      // Playwright's --disable-back-forward-cache default taken off: the one ignoreDefaultArgs e2e/handsOff.ts allows.
      name: 'chromium-bfcache',
      testMatch: '**/account-switch.spec.ts',
      use: { ...devices['Desktop Chrome'], channel: 'chromium', launchOptions: HANDS_OFF_BFCACHE_LAUNCH_OPTIONS },
    },
    {
      name: 'mobile-chromium',
      use: { ...devices['Pixel 7'], launchOptions: HANDS_OFF_LAUNCH_OPTIONS },
    },
    {
      // The route guard only (e2e/fixtures.ts): --host-resolver-rules is a Chromium switch. Not in CI.
      name: 'webkit',
      use: { ...devices['iPhone 15'] },
    },
    ...SHOT_VIEWPORTS.map((v) => ({
      name: v.name,
      testMatch: '**/*.shots.spec.ts',
      testIgnore: ['pwa/**', 'auth/**', 'sync/**', 'screens/**'],
      use: {
        ...devices['Desktop Chrome'],
        channel: 'chromium-headless-shell',
        viewport: { width: v.width, height: v.height },
        deviceScaleFactor: v.deviceScaleFactor,
        isMobile: v.mobile,
        hasTouch: v.mobile,
        launchOptions: HANDS_OFF_LAUNCH_OPTIONS,
      },
    })),
  ],
  webServer: [
    {
      // --mode test loads .env.test: local image hosts, fixture mode allowed
      // (VITE_ALLOW_FIXTURE_OVERRIDE) and the synthetic fixture art, none of
      // which .env.production has.
      command: `npm run build -- --mode test && npm run preview -- --mode test --port ${servers.appPort} --strictPort`,
      url: servers.appUrl,
      reuseExistingServer: servers.reuseExistingServer,
      timeout: 120_000,
    },
    {
      // A genuine `vite build` (no --mode: defaults to production, loading
      // .env.production) on its own port and outDir, for the one check in
      // e2e/dead-screens.spec.ts that needs the REAL production config —
      // specifically, that .env.production never sets VITE_ALLOW_FIXTURE_OVERRIDE
      // (see src/dev-fixtures/fixtures.ts), unlike the --mode test build above.
      command: `npm run build -- --outDir dist-prod-e2e && npm run preview -- --outDir dist-prod-e2e --port ${servers.prodPort} --strictPort`,
      url: servers.prodUrl,
      reuseExistingServer: servers.reuseExistingServer,
      timeout: 120_000,
    },
  ],
});
