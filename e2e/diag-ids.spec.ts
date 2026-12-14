import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { CASE_VIEWPORTS } from './caseViewports';
import { e2eServers } from './e2eServers';

/**
 * LGMOB / LG-M1: the Diagnostic ids switch in Settings > Privacy shows only in a build made with VITE_DIAG_IDS=true
 * (src/config/features.ts); the section's link to /privacy shows in every build (P1). .env.production sets it, so
 * the real production build this config makes has the switch. .env.test does not, so the --mode test build is
 * without it unless this run's environment sets it, which its build inherits:
 * `VITE_DIAG_IDS=true npx playwright test e2e/diag-ids.spec.ts` checks that build with ids too.
 * Where the phone's time zone is in the EU or the EEA, the production build starts with ids off and asks once.
 */

const TEST_BUILD_WITH_IDS = process.env['VITE_DIAG_IDS'] === 'true';
const FOLD8 = CASE_VIEWPORTS.filter((v) => v.name === 'fold8-cover' || v.name === 'fold8-open');
const ASK = 'Random ids help us fix sync problems. Turn them on for this device?';

async function openSettings(page: Page, size: { width: number; height: number }) {
  await page.addInitScript(() => localStorage.setItem('onboarding_complete', '1'));
  await page.setViewportSize(size);
  await page.goto('/settings');
  await expect(page.getByRole('heading', { level: 3, name: 'About' })).toBeVisible({ timeout: 15_000 });
}

async function expectPrivacy(page: Page, withIds: boolean) {
  const titles = await page.getByRole('heading', { level: 3 }).allTextContents();
  const privacyLinks = page.locator('a[href="/privacy"]');
  // P1: the section is there for its link to /privacy in every build.
  expect(titles.slice(titles.indexOf('Data & Storage'), titles.indexOf('About') + 1)).toEqual(['Data & Storage', 'Privacy', 'About']);
  if (withIds) {
    await expect(page.getByRole('switch', { name: 'Diagnostic ids' })).toBeVisible();
  } else {
    await expect(page.getByRole('switch', { name: 'Diagnostic ids' })).toHaveCount(0);
    await expect(page.getByText('Diagnostic ids')).toHaveCount(0);
    await expect(page.getByRole('group', { name: ASK })).toHaveCount(0);
  }
  await expect(privacyLinks).toHaveCount(1);
  // Showing Settings writes no choice.
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('fc-diag-ids')))).toEqual([]);
}

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'runs in the chromium project');
});

for (const size of FOLD8) {
  test(`Settings, --mode test build: the Diagnostic ids switch ${TEST_BUILD_WITH_IDS ? 'shows' : 'is absent'}: ${size.name}`, async ({ page }) => {
    await openSettings(page, size);
    await expectPrivacy(page, TEST_BUILD_WITH_IDS);
  });
}

test.describe('real production build', () => {
  test.use({ baseURL: e2eServers().prodUrl });

  test.beforeEach(async ({ page }) => {
    await page.route('https://figurecollecting.com/api/**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }),
    );
  });

  for (const size of FOLD8) {
    test(`Settings: the Diagnostic ids switch shows, one /privacy link: ${size.name}`, async ({ page }) => {
      await openSettings(page, size);
      await expectPrivacy(page, true);
    });
  }

  test.describe('America/Chicago', () => {
    test.use({ timezoneId: 'America/Chicago' });

    test('ids on by default, no ask', async ({ page }) => {
      await openSettings(page, FOLD8[0]!);
      await expect(page.getByRole('switch', { name: 'Diagnostic ids' })).toHaveAttribute('aria-checked', 'true');
      await expect(page.getByRole('group', { name: ASK })).toHaveCount(0);
    });
  });

  test.describe('Europe/Berlin', () => {
    test.use({ timezoneId: 'Europe/Berlin' });

    test('ids off by default with the one-line ask; "Turn on" stores on and survives a reload', async ({ page }) => {
      await openSettings(page, FOLD8[0]!);
      const diagSwitch = page.getByRole('switch', { name: 'Diagnostic ids' });
      const ask = page.getByRole('group', { name: ASK });
      await expect(diagSwitch).toHaveAttribute('aria-checked', 'false');
      await expect(ask).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await ask.getByRole('button', { name: 'Turn on' }).click();
      await expect(diagSwitch).toHaveAttribute('aria-checked', 'true');
      await expect(ask).toHaveCount(0);
      expect(await page.evaluate(() => localStorage.getItem('fc-diag-ids'))).toBe('on');
      await page.reload();
      await expect(page.getByRole('switch', { name: 'Diagnostic ids' })).toHaveAttribute('aria-checked', 'true');
      await expect(page.getByRole('group', { name: ASK })).toHaveCount(0);
    });

    test('"No thanks" stores no choice, keeps ids off, and the ask does not come back', async ({ page }) => {
      await openSettings(page, FOLD8[0]!);
      await page.getByRole('group', { name: ASK }).getByRole('button', { name: 'No thanks' }).click();
      await expect(page.getByRole('switch', { name: 'Diagnostic ids' })).toHaveAttribute('aria-checked', 'false');
      expect(await page.evaluate(() => localStorage.getItem('fc-diag-ids'))).toBeNull();
      await page.reload();
      await expect(page.getByRole('heading', { level: 3, name: 'About' })).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole('group', { name: ASK })).toHaveCount(0);
    });
  });
});
