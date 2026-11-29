import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page, TestInfo } from '@playwright/test';
import { AxeBuilder } from '@axe-core/playwright';
import { test, expect } from './fixtures';
import { touchTap } from './touch';

/**
 * PRC-1 (STORES-TAB v1): the figure card's Stores tab on the built app, at a phone (412 px, Info as the viewer's pull-up
 * sheet) and the desktop window (Info as the pane beside the case). The fixtures (?fxphotos=1 gives every figure a local
 * item; ?fxstores=showcase answers its Compare) stand in for the coordinator: no session, no network. The rail's Stores
 * opens the sheet; every store is a block with its native price; the stale HLJ price says so; the deposit is a deposit;
 * MFC is a list price; the edition stands apart; the same-barcode group starts collapsed and opens. Its PNGs land in
 * STORES_SHOTS_DIR when set, else in the test's output folder.
 */

test.use({ serviceWorkers: 'block' });

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'runs in the chromium project');
});

async function openCase(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('onboarding_complete', '1');
    localStorage.setItem('fc-fixture-mode', 'on');
  });
  await page.goto('/?layout=case&fxphotos=1&fxstores=showcase');
  await page.waitForSelector('button.cab-figure');
  await expect(page.locator('#pre-splash')).toHaveCount(0, { timeout: 15_000 });
}

/** The centre of a figure the frame shows whole. */
async function wholeFigure(page: Page): Promise<{ x: number; y: number }> {
  const frame = (await page.locator('.cabinet-scene').boundingBox())!;
  const figures = page.locator('button.cab-figure');
  for (let i = 0; i < (await figures.count()); i++) {
    const b = await figures.nth(i).boundingBox();
    if (b && b.y >= frame.y && b.y + b.height <= frame.y + frame.height && b.x >= frame.x && b.x + b.width <= frame.x + frame.width) return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  }
  throw new Error('no figure stands whole in the frame');
}

function shotPath(testInfo: TestInfo, name: string): string {
  const dir = process.env.STORES_SHOTS_DIR;
  if (dir === undefined || dir === '') return testInfo.outputPath(name);
  mkdirSync(dir, { recursive: true });
  return join(dir, name);
}

async function checkSheet(page: Page) {
  const sheet = page.getByRole('dialog', { name: 'Stores' });
  await expect(sheet).toBeVisible();
  const own = sheet.getByRole('group', { name: 'This figure' });
  await expect(own.getByRole('region')).toHaveText([/^AmiAmi/, /^HobbySearch/, /^Solaris Japan/, /^HLJ/, /^MyFigureCollection/]);
  await expect(own.getByRole('region', { name: 'AmiAmi' })).toContainText('Deposit ¥3,000, full price unknown');
  // the ended early bird, as the spine sends it (UNKNOWN + order_window_ended): ended, and not a "Preorder"
  const ended = own.getByRole('region', { name: 'AmiAmi' }).getByRole('listitem').filter({ hasText: '¥11,000' });
  await expect(ended).toContainText('Order window ended');
  await expect(ended).toContainText('Early bird');
  await expect(ended).not.toContainText('Preorder');
  await expect(own.getByRole('region', { name: 'AmiAmi' })).toContainText('May be another edition');
  await expect(own.getByRole('region', { name: 'HLJ' })).toContainText('Not seen recently');
  await expect(own.getByRole('region', { name: 'MyFigureCollection list price' })).toContainText('List price ¥14,300');
  await expect(sheet.getByRole('group', { name: 'Edition: Limited edition' })).toContainText('¥18,000');
  const same = sheet.locator('.stores-sheet__same details');
  await expect(same).not.toHaveAttribute('open', '');
  await expect(sheet.getByText('Suruga-ya')).toBeHidden();
  const axe = await new AxeBuilder({ page }).include('.stores-sheet').analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  // an aria-label where it is prohibited is only "incomplete" to axe, and screen readers may skip it
  expect(axe.incomplete.filter((v) => v.id === 'aria-prohibited-attr').map((v) => v.nodes.map((n) => n.html))).toEqual([]);
  return { sheet, same };
}

test.describe('phone, 412 px', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 412, height: 915 } });

  test('the Stores tab opens every store\'s prices over the viewer; the same-barcode group starts collapsed', async ({ page }, testInfo) => {
    await openCase(page);
    const at = await wholeFigure(page);
    await touchTap(page, at.x, at.y);
    const rail = page.locator('.figure-viewer-sheet .side-rail');
    await expect(rail).toBeVisible();
    await page.waitForTimeout(700);
    await rail.getByRole('button', { name: 'Stores' }).tap();
    const { sheet, same } = await checkSheet(page);
    const box = (await sheet.boundingBox())!;
    expect(box.x, 'the sheet spans the phone').toBeLessThanOrEqual(1);
    expect(box.y + box.height).toBeLessThanOrEqual(915 + 0.5);
    await page.screenshot({ path: shotPath(testInfo, 'stores-phone-412.png') });
    await sheet.getByText(/^Same barcode, not yet linked/).tap();
    await expect(same).toHaveAttribute('open', '');
    await expect(sheet.getByRole('region', { name: 'Suruga-ya' })).toContainText('¥7,480');
    await sheet.getByRole('region', { name: 'Suruga-ya' }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: shotPath(testInfo, 'stores-phone-412-same-barcode-open.png') });
    await sheet.getByRole('button', { name: 'Close stores' }).tap();
    await expect(sheet).toHaveCount(0);
  });
});

test.describe('desktop', () => {
  test.use({ viewport: { width: 1536, height: 730 } });

  test('the Stores tab opens every store\'s prices over the pane; the same-barcode group starts collapsed', async ({ page }, testInfo) => {
    await openCase(page);
    const at = await wholeFigure(page);
    await page.mouse.click(at.x, at.y);
    const pane = page.locator('.detail-pane');
    await expect(pane).toBeVisible();
    await pane.locator('.side-rail').getByRole('button', { name: 'Stores' }).click();
    const { sheet, same } = await checkSheet(page);
    const box = (await sheet.boundingBox())!;
    expect(box.width, 'a readable column on a wide window').toBeLessThanOrEqual(720 + 0.5);
    await page.screenshot({ path: shotPath(testInfo, 'stores-desktop.png') });
    await sheet.getByText(/^Same barcode, not yet linked/).click();
    await expect(same).toHaveAttribute('open', '');
    await sheet.getByRole('region', { name: 'Suruga-ya' }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: shotPath(testInfo, 'stores-desktop-same-barcode-open.png') });
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
  });
});
