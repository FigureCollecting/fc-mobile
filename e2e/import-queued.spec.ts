import { AxeBuilder } from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { seedSignedIn, stubOffMachine } from './signedIn';
import { CARDED, OWN_ENTRY, QUEUED, QUEUED_NAMES, routeQueuedCoordinator } from './queuedCoordinator';

/**
 * IMPORT-FILL U6a in the built app, signed in, the coordinator answered by a route (e2e/queuedCoordinator.ts): an
 * imported MFC row the catalogue has no card for yet (a placeholder head) is shown as queued for lookup on its tile
 * and on its page, never as the member's own entry; Profile and the import summary say how many are being looked up;
 * an own entry keeps its wording. The new states pass axe in light and dark.
 */

test.use({ viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'runs in the chromium project');
});

/**
 * axe in each theme. The theme is drawn from html[data-theme] (stores/theme.ts); it is set here on the page, not through
 * the fc-theme setting, which is an account setting this device would then wait to sync (and the import waits for that).
 */
async function axeClean(page: Page, include: string): Promise<void> {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.evaluate((theme) => document.documentElement.setAttribute('data-theme', theme), colorScheme);
    const result = await new AxeBuilder({ page }).include(include).analyze();
    expect(result.violations.map((v) => `${colorScheme} ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
  }
}

test('a placeholder is queued for lookup on its tile, its page and Profile; an own entry keeps its wording', async ({ page, context }) => {
  test.setTimeout(120_000);
  const offMachine = await stubOffMachine(context);
  const coordinator = await routeQueuedCoordinator(context, { imported: true });
  await seedSignedIn(page);
  await page.goto('/');
  // the Owned tab: the carded figure, the own entry and two placeholders (the third is Ordered)
  await expect(page.getByText('Collection (4)')).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Tiles, Compact' }).click();

  const tile = page.getByRole('button', { name: QUEUED_NAMES[0] });
  await expect(tile).toBeVisible({ timeout: 15_000 });
  await expect(tile).toContainText('Queued for lookup on MFC');
  await expect(tile).toHaveAccessibleDescription(/Queued for lookup on MFC/);
  await expect(page.locator('.jrows__item .queued-badge')).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Yor Forger (my repaint)' })).not.toContainText('Queued');
  await axeClean(page, '.jrows__item');

  await page.goto(`/figure/${QUEUED[0]}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(QUEUED_NAMES[0], { timeout: 15_000 });
  await expect(page.getByText('Queued for lookup on MFC; details fill in when it arrives.')).toBeVisible();
  await expect(page.getByText(/your own entry/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Move…' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remove copy' })).toBeVisible();
  await axeClean(page, '.figure-detail__as-of--queued');

  await page.goto(`/figure/${OWN_ENTRY}`);
  await expect(page.getByText('Not in the catalogue: your own entry.')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/Queued for lookup/)).toHaveCount(0);

  await page.goto('/profile');
  const importItem = page.getByRole('button', { name: /Import your MFC export/ });
  await expect(importItem).toContainText('3 queued for lookup on MFC', { timeout: 15_000 });
  await axeClean(page, '.profile__item-text');

  // every placeholder was asked about; the carded head was answered with its card
  expect(coordinator.productAsks.flat()).toEqual(expect.arrayContaining([...QUEUED, CARDED]));
  expect(offMachine).toEqual([]);
});

test('the import summary says how many rows are queued for lookup on MFC', async ({ page, context }) => {
  test.setTimeout(120_000);
  const offMachine = await stubOffMachine(context);
  const coordinator = await routeQueuedCoordinator(context, { imported: false });
  await seedSignedIn(page);
  await page.goto('/import');
  await page.getByLabel('MFC export (CSV)').setInputFiles({ name: 'mfc-export.csv', mimeType: 'text/csv', buffer: Buffer.from('ID,Status,Count\n1,Owned,1\n61092,Owned,1\n1234567,Ordered,1\n999999999,Wished,1\n') });
  await page.getByRole('button', { name: 'Import' }).click();
  const result = page.getByRole('region', { name: 'Import result' });
  await expect(result.getByText('3 queued for lookup on MFC. They fill in by themselves.')).toBeVisible({ timeout: 20_000 });
  await axeClean(page, '.page-import__queued');
  expect(coordinator.imports).toBe(1);
  expect(offMachine).toEqual([]);
});
