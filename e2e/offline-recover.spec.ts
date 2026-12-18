import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { atRest } from './sheetRest';
import { touchTap } from './touch';

/**
 * OFFLINE-O7/O8 (the 12-07 phone recording): back on the network, the offline strip went away by itself and the photo
 * tiles that failed offline came back without reopening the Photos sheet. The browser context's offline switch drives it;
 * the photos are on the public image address, answered here (refused while offline), never from the network. While
 * offline the case still shows the figures (nothing changes but the strip). Shots land in the test's output folder.
 */

test.use({ hasTouch: true, isMobile: true, serviceWorkers: 'block', viewport: { width: 412, height: 915 } });

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'runs in the chromium project');
});

const PICTURE = readFileSync(new URL('../src/dev-fixtures/synthetic/clean/dark-angel.png', import.meta.url));

async function openFigure(page: Page) {
  const frame = (await page.locator('.cabinet-scene').boundingBox())!;
  const figures = page.locator('button.cab-figure');
  for (let i = 0; i < (await figures.count()); i++) {
    const b = await figures.nth(i).boundingBox();
    if (b && b.y >= frame.y && b.y + b.height <= frame.y + frame.height && b.x >= frame.x && b.x + b.width <= frame.x + frame.width) {
      await touchTap(page, b.x + b.width / 2, b.y + b.height / 2);
      return;
    }
  }
  throw new Error('no figure stands whole in the frame');
}

const tileStates = (page: Page) => page.locator('.photos-sheet__tile').evaluateAll((tiles) => tiles.map((t) => (t as HTMLElement).dataset.state));

test('back on the network: the offline strip goes by itself within 5 s, and the failed photo tiles load without reopening the sheet', async ({ page, context }, testInfo) => {
  const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
  let offline = false;
  const asked = new Map<string, number>();
  await page.addInitScript(() => {
    localStorage.setItem('onboarding_complete', '1');
    localStorage.setItem('fc-fixture-mode', 'on');
  });
  await page.route(/^https:\/\/images\.figurecollecting\.com\//, (route) => {
    const url = route.request().url();
    asked.set(url, (asked.get(url) ?? 0) + 1);
    if (offline) return route.abort('internetdisconnected');
    return route.fulfill({ status: 200, contentType: 'image/png', body: PICTURE, headers: { 'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin' } });
  });
  await page.goto('/?layout=case&fxphotos=1&fxphotocount=6');
  await page.waitForSelector('button.cab-figure');
  await expect(page.locator('#pre-splash')).toHaveCount(0, { timeout: 15_000 });
  const figures = await page.locator('button.cab-figure').count();

  // offline: the strip says so, the case still shows every figure
  offline = true;
  await context.setOffline(true);
  const strip = page.locator('.offline-banner');
  await expect(strip).toHaveText("You're offline — showing what's on this device");
  await expect(page.locator('.offline-banner, .sync-status-line')).toHaveCount(1);
  await expect(page.locator('button.cab-figure')).toHaveCount(figures);

  // the Photos sheet opened offline: its tiles say they couldn't load
  await openFigure(page);
  const viewer = page.locator('.figure-viewer-sheet');
  await expect(viewer).toBeVisible();
  await atRest(viewer);
  const photosTab = page.getByRole('navigation', { name: 'Figure sections' }).getByRole('button', { name: 'Photos' });
  const b = (await photosTab.boundingBox())!;
  await touchTap(page, b.x + b.width / 2, b.y + b.height / 2);
  const sheet = page.getByRole('dialog', { name: 'Photos' });
  await expect(sheet).toBeVisible();
  await atRest(sheet);
  await expect.poll(async () => (await tileStates(page)).filter((s) => s === 'failed').length).toBeGreaterThan(0);
  const failedOffline = (await tileStates(page)).filter((s) => s === 'failed').length;
  await page.waitForTimeout(5_200); // past the strip's steady time, as on the phone (19 minutes offline)
  await shot('offline-strip-412x915');
  const askedOffline = new Map(asked);

  // back: no tap, no reopen
  offline = false;
  const back = Date.now();
  await context.setOffline(false);
  await expect(strip).toHaveCount(0, { timeout: 5_000 });
  expect(Date.now() - back, 'the strip went within 5 s').toBeLessThanOrEqual(5_000);
  const count = (await tileStates(page)).length;
  await expect.poll(() => tileStates(page), { timeout: 5_000 }).toEqual(Array.from({ length: count }, () => 'loaded'));
  await shot('back-online-412x915');

  // no retry storm: each photo that failed was asked for once more, no more
  await page.waitForTimeout(1_000);
  const again = [...asked].filter(([url, n]) => n > (askedOffline.get(url) ?? 0)).map(([, n]) => n);
  expect(again.length).toBeGreaterThanOrEqual(failedOffline);
  for (const [url, n] of asked) expect(n - (askedOffline.get(url) ?? 0), `${url} asked again at most once`).toBeLessThanOrEqual(1);
});
