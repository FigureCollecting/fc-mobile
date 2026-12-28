import type { Locator, Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { openPhotos, pictureServer, tapAt } from './photoSizes';
import { expectPicked, recordPicks } from './pickRecord';
import { atRest } from './sheetRest';
import { touchTap } from './touch';

/**
 * The full-screen viewer on the Fold8 cover, in a real browser.
 * VIEWER-EARLY-PICK: PhotoSwipe's code comes after the viewer is on the screen. Here it is held back until a photo is picked in the
 * Photos sheet: the photo is the large picture once the gallery opens, and the sheet goes on working.
 * ZOOM-23X: one tap on the zoom control takes a photo of any shape to 2.5 times the whole picture.
 */
test.use({ viewport: { width: 444, height: 701 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2.8125, serviceWorkers: 'allow' });
test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'runs in the chromium project');
});

const photo = (c: string) => `https://images.figurecollecting.com/d/${c.repeat(64)}`;
const LARGE = '.pswp__item[aria-hidden="false"] img.pswp__img:not(.pswp__img--placeholder)';

/** The app with a figure tapped open and its Photos sheet at the strip, PhotoSwipe's code not there yet. */
async function openBeforeTheGallery(page: Page): Promise<{ tiles: Locator; sheet: Locator; arrives: () => void }> {
  let arrives!: () => void;
  const gate = new Promise<void>((resolve) => (arrives = resolve));
  let held = 0;
  await page.context().route(/\/assets\/photoswipe[^/]*\.js$/, async (route) => {
    held += 1;
    await gate;
    await route.fallback();
  });
  await recordPicks(page);
  await page.addInitScript(() => {
    localStorage.setItem('onboarding_complete', '1');
    localStorage.setItem('fc-fixture-mode', 'on');
  });
  await page.goto('/?layout=case&fxphotos=1&fxphotocount=5');
  await page.waitForSelector('button.cab-figure');
  await expect(page.locator('#pre-splash')).toHaveCount(0, { timeout: 15_000 });
  const frame = (await page.locator('.cabinet-scene').boundingBox())!;
  for (const figure of await page.locator('button.cab-figure').all()) {
    const b = await figure.boundingBox();
    if (b && b.y >= frame.y && b.y + b.height <= frame.y + frame.height && b.x >= frame.x && b.x + b.width <= frame.x + frame.width) {
      await touchTap(page, b.x + b.width / 2, b.y + b.height / 2);
      break;
    }
  }
  await atRest(page.locator('.figure-viewer-sheet'));
  await tapAt(page, page.getByRole('button', { name: '5 photos', exact: true }));
  const sheet = page.getByRole('dialog', { name: 'Photos' });
  await atRest(sheet);
  expect(held, 'the gallery\'s code was asked for and is held').toBeGreaterThan(0);
  await expect(page.locator('.pswp')).toHaveCount(0);
  return { tiles: sheet.getByRole('button', { name: /^Photo \d/ }), sheet, arrives };
}

test.describe('a photo picked before the gallery is there', () => {
  // a worker would answer the held code from its own cache
  test.use({ serviceWorkers: 'block' });

  test('is the large picture once it opens, the last pick; then the same tile and another work as ever', async ({ page, context }) => {
    await pictureServer(context, { width: 1500, height: 2000 }, false);
    const { tiles, arrives } = await openBeforeTheGallery(page);
    await tapAt(page, tiles.nth(1));
    await tapAt(page, tiles.nth(2));
    await expect(tiles.nth(2)).toHaveAttribute('aria-pressed', 'true');
    arrives();
    const large = page.locator(LARGE);
    await large.waitFor({ timeout: 15_000 });
    await expectPicked(page, large, photo('c'));
    await tapAt(page, tiles.nth(2));
    await expectPicked(page, large, photo('c'));
    await tapAt(page, tiles.nth(3));
    await expectPicked(page, large, photo('0'));
  });

  test('and the sheet closed again before it opens: the figure\'s own picture', async ({ page, context }) => {
    await pictureServer(context, { width: 1500, height: 2000 }, false);
    const { tiles, arrives } = await openBeforeTheGallery(page);
    await tapAt(page, tiles.nth(2));
    await tapAt(page, page.getByRole('button', { name: 'Close photos' }));
    arrives();
    const large = page.locator(LARGE);
    await large.waitFor({ timeout: 15_000 });
    await expect(large).toHaveAttribute('src', /^\/assets\//);
  });
});

for (const size of [{ width: 3000, height: 4000 }, { width: 4000, height: 3000 }, { width: 4000, height: 6400 }]) {
  test(`one tap on the zoom control: 2.5 times the whole picture, a photo of ${size.width}x${size.height}`, async ({ page, context }) => {
    await pictureServer(context, size, false);
    const { tiles, picture } = await openPhotos(page, size);
    await tapAt(page, tiles.nth(2));
    await expect.poll(() => picture.evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(size.width);
    await atRest(picture);
    const whole = (await picture.boundingBox())!.width;
    await tapAt(page, page.locator('.pswp__button--zoom'));
    await atRest(picture);
    expect((await picture.boundingBox())!.width / whole).toBeCloseTo(2.5, 1);
  });
}
