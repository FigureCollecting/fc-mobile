import { readFileSync } from 'node:fs';
import type { BrowserContext, Locator, Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { atRest } from './sheetRest';
import { signoffShot } from './signoffShots';
import { touchTap } from './touch';
import { seedSignedIn, stubOffMachine } from './signedIn';
import { CARDED, routeQueuedCoordinator } from './queuedCoordinator';

/**
 * PHOTOS-FIT U3 (point 4, 12-19: "the whole picture above the one row"): with the Photos sheet at its strip, the picture picked
 * is whole above the strip: on screen, its bottom at or above the strip's top, its own shape, and its bottom edge SEEN (a hit
 * test 2 px above it lands on the picture, not on the strip, a card or a control). The cover viewer (PhotoSwipe) and the
 * figure page change; the pane already fits and must not move.
 * A portrait of 0.69 (rem, 550 x 800) is the tall photo: the fixtures' own 0.81 is not cut at the cover's full size, so a test
 * with it alone would pass before the fix. Fold8 panels: the -full projects, and the browser-tab sizes set in each test.
 */

test.use({ serviceWorkers: 'block' });

const TALL = readFileSync(new URL('../src/dev-fixtures/synthetic/clean/rem.png', import.meta.url));
const TALL_SIZE = { w: 550, h: 800 };
const OWN = readFileSync(new URL('../src/dev-fixtures/synthetic/clean/dark-angel.png', import.meta.url));
const photoUrl = (c: string) => `https://images.figurecollecting.com/d/${c.repeat(64)}`;
type Box = { x: number; y: number; width: number; height: number };
const box = async (l: Locator): Promise<Box> => (await l.boundingBox())!;
const tapAt = async (page: Page, l: Locator) => {
  const b = await box(l);
  await touchTap(page, b.x + b.width / 2, b.y + b.height / 2);
};
const VIEWER_IMG = '.pswp__item[aria-hidden="false"] img.pswp__img';
const routeImages = (target: Page | BrowserContext, body: Buffer) =>
  target.route(/^https:\/\/images\.figurecollecting\.com\//, (route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body, headers: { 'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin' } }),
  );

/** The picture as drawn (object-fit: contain draws it inside its box), and what a finger 2 px above its bottom touches. */
async function drawn(img: Locator) {
  await atRest(img);
  return img.evaluate((el) => {
    const i = el as HTMLImageElement;
    const r = i.getBoundingClientRect();
    let { left, top, width, height } = r;
    if (getComputedStyle(i).objectFit === 'contain' && i.naturalWidth > 0) {
      const s = Math.min(r.width / i.naturalWidth, r.height / i.naturalHeight);
      width = i.naturalWidth * s;
      height = i.naturalHeight * s;
      left = r.left + (r.width - width) / 2;
      top = r.top + (r.height - height) / 2;
    }
    const hit = (f: number) => {
      const e = document.elementFromPoint(left + width * f, top + height - 2);
      return e === i ? 'picture' : e ? `${e.tagName.toLowerCase()}.${String(e.className).split(' ')[0]}` : 'nothing';
    };
    return { left, top, width, height, bottom: top + height, shape: width / height, natural: i.naturalWidth / i.naturalHeight, vw: window.innerWidth, vh: window.innerHeight, hits: [hit(0.5), hit(0.75)] };
  });
}

/** Acceptance 5's four checks: on screen, above the strip, its own shape, its bottom edge seen. */
async function expectWhole(img: Locator, sheet: Locator, label: string) {
  const d = await drawn(img);
  const stripTop = (await box(sheet)).y;
  expect(d.top, `${label}: its top on screen`).toBeGreaterThanOrEqual(-0.5);
  expect(d.left, `${label}: its left on screen`).toBeGreaterThanOrEqual(-0.5);
  expect(d.left + d.width, `${label}: its right on screen`).toBeLessThanOrEqual(d.vw + 0.5);
  expect(d.bottom, `${label}: its bottom at or above the strip's top (${stripTop})`).toBeLessThanOrEqual(stripTop + 0.5);
  expect(Math.abs(d.shape / d.natural - 1), `${label}: its own shape`).toBeLessThanOrEqual(0.01);
  expect(d.hits, `${label}: its bottom edge is what a finger there touches`).toEqual(['picture', 'picture']);
  return d;
}

const near = (a: { top: number; bottom: number; width: number }, b: { top: number; bottom: number; width: number }, label: string) => {
  expect(Math.abs(a.top - b.top), `${label}: top`).toBeLessThanOrEqual(1);
  expect(Math.abs(a.bottom - b.bottom), `${label}: bottom`).toBeLessThanOrEqual(1);
  expect(Math.abs(a.width - b.width), `${label}: width`).toBeLessThanOrEqual(1);
};

/** The case's fixtures (five photos a figure), a figure tapped open: the viewer on the cover, the pane on the open screen. */
async function openCase(page: Page, photos: Buffer) {
  await page.addInitScript(() => {
    localStorage.setItem('onboarding_complete', '1');
    localStorage.setItem('fc-fixture-mode', 'on');
  });
  await routeImages(page, photos);
  await page.goto('/?layout=case&fxphotos=1&fxphotocount=5');
  await page.waitForSelector('button.cab-figure');
  await expect(page.locator('#pre-splash')).toHaveCount(0, { timeout: 15_000 });
  const frame = await box(page.locator('.cabinet-scene'));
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

/** The sheet at its strip, photo 3 picked: the host's picture is photo 3. */
async function stripOnThird(page: Page, img: Locator, chip = '5 photos') {
  await tapAt(page, page.getByRole('button', { name: chip, exact: true }));
  const sheet = page.getByRole('dialog', { name: 'Photos' });
  await atRest(sheet);
  await expect(sheet).toHaveAttribute('data-detent', 'peek');
  await tapAt(page, sheet.getByRole('button', { name: /^Photo \d/ }).nth(2));
  await expect(img).toHaveAttribute('src', photoUrl('c'));
  await expect.poll(() => img.evaluate((i) => (i as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  return sheet;
}

/** All up, then back to the strip: the picture where it was (acceptance 7). */
async function upAndBack(page: Page, img: Locator, sheet: Locator, at: { top: number; bottom: number; width: number }) {
  await tapAt(page, sheet.getByRole('button', { name: 'Show all photos' }));
  await atRest(sheet);
  await expect(sheet).toHaveAttribute('data-detent', 'all');
  await tapAt(page, sheet.getByRole('button', { name: 'Show the large picture' }));
  await atRest(sheet);
  await expect(sheet).toHaveAttribute('data-detent', 'peek');
  near(await drawn(img), at, 'all up and back');
}

/** Turned on its side (the host kept) and back: whole above the strip both times (acceptance 7). */
async function turnAndBack(page: Page, img: Locator, sheet: Locator) {
  const vp = page.viewportSize()!;
  for (const size of [{ width: vp.height, height: vp.width }, vp]) {
    await page.setViewportSize(size);
    await atRest(sheet);
    await expectWhole(img, sheet, `at ${size.width}x${size.height}`);
  }
}

test.describe('U3 the cover viewer: the picture whole above the strip', () => {
  test('item 5: a 0.69 photo at the full cover size; all up and back; closed, the picture as before', async ({ page }, info) => {
    test.skip(info.project.name !== 'fold8-cover-full', 'the cover at its full size');
    await openCase(page, TALL);
    await atRest(page.locator('.figure-viewer-sheet'));
    const img = page.locator(VIEWER_IMG);
    const before = await drawn(img);
    const sheet = await stripOnThird(page, img);
    expect((await drawn(img)).natural, 'the tall photo').toBeCloseTo(TALL_SIZE.w / TALL_SIZE.h, 2);
    const whole = await expectWhole(img, sheet, 'at the strip');
    await signoffShot(page, info, 'photos-fit-viewer-tall');
    await upAndBack(page, img, sheet, whole);
    await tapAt(page, sheet.getByRole('button', { name: 'Close photos' }));
    await expect(sheet).toHaveCount(0);
    near(await drawn(img), before, 'closed');
  });

  test('item 5: any photo at the cover tab size (443 x 558); turned on its side and back, still whole', async ({ page }, info) => {
    test.skip(info.project.name !== 'fold8-cover-full', 'the cover');
    await page.setViewportSize({ width: 443, height: 558 });
    await openCase(page, OWN);
    await atRest(page.locator('.figure-viewer-sheet'));
    const img = page.locator(VIEWER_IMG);
    const sheet = await stripOnThird(page, img);
    await expectWhole(img, sheet, 'at the strip');
    await turnAndBack(page, img, sheet);
  });
});

/** The figure's page, signed in against the routed coordinator, with five tall photos for the carded figure. */
async function openPage(page: Page, context: BrowserContext, size?: { width: number; height: number }) {
  if (size) await page.setViewportSize(size);
  await stubOffMachine(context);
  await routeQueuedCoordinator(context, { imported: true });
  await context.route('**/api/coordinator.v1.CatalogService/GetProductImages', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ products: [{ headId: CARDED, images: ['a', 'b', 'c', 'd', 'e'].map((c, i) => ({ url: photoUrl(c), width: TALL_SIZE.w, height: TALL_SIZE.h, primary: i === 0 })) }], nextPageToken: '' }),
    }),
  );
  await routeImages(context, TALL);
  await seedSignedIn(page);
  await page.goto(`/figure/${CARDED}`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 20_000 });
  // the splash covers the chip until it goes: a touch there would land on it
  await expect(page.locator('#pre-splash')).toHaveCount(0, { timeout: 15_000 });
  const img = page.locator('.figure-detail__hero .zoomable img');
  await img.waitFor({ state: 'visible', timeout: 15_000 });
  await expect.poll(() => img.evaluate((i) => (i as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  return img;
}

test.describe('U3 the figure page: the picture whole above the strip (and above the card)', () => {
  for (const tab of [
    { name: 'the cover tab size', size: { width: 443, height: 558 } },
    { name: 'the open tab size', size: { width: 870, height: 475 } },
    { name: 'the full cover size', size: undefined },
  ]) {
    test(`item 6: at ${tab.name}; all up and back; closed, the page as before`, async ({ page, context }, info) => {
      test.skip(info.project.name !== 'fold8-cover-full', 'one project; the sizes are set here');
      test.setTimeout(90_000);
      const img = await openPage(page, context, tab.size);
      const before = await drawn(img);
      const sheet = await stripOnThird(page, img);
      const whole = await expectWhole(img, sheet, 'at the strip');
      if (tab.size?.width === 870) await signoffShot(page, info, 'photos-fit-page-open');
      await upAndBack(page, img, sheet, whole);
      if (tab.size?.width === 443) await turnAndBack(page, img, sheet);
      await tapAt(page, sheet.getByRole('button', { name: 'Close photos' }));
      await expect(sheet).toHaveCount(0);
      near(await drawn(img), before, 'closed');
    });
  }
});

test.describe('U3 the pane (item 8): it already fits, and does not move', () => {
  for (const size of [undefined, { width: 870, height: 475 }]) {
    test(`at the strip the pane's picture stands where it stood, above the strip${size ? ' (the open tab size)' : ''}`, async ({ page }, info) => {
      test.skip(info.project.name !== 'fold8-open-full' && info.project.name !== 'fold8-open-rotated-full', 'the open screen');
      test.skip(size !== undefined && info.project.name !== 'fold8-open-full', 'the tab size once');
      if (size) await page.setViewportSize(size);
      await openCase(page, OWN);
      const img = page.locator('.detail-pane .zoomable img');
      await expect.poll(() => img.evaluate((i) => (i as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
      const before = await drawn(img);
      await tapAt(page, page.getByRole('button', { name: '5 photos', exact: true }));
      const sheet = page.getByRole('dialog', { name: 'Photos' });
      await atRest(sheet);
      await expect(sheet).toHaveAttribute('data-detent', 'peek');
      near(await drawn(img), before, 'at the strip');
      await expectWhole(img, sheet, 'at the strip');
    });
  }
});
