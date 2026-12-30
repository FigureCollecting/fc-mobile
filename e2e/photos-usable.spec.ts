// PHOTO-USABLE in a real browser: the frame of a photo with a cut-out is seen in light and dark, the head keeps its one row on a
// narrow phone, the switch is kept over a reload and worked by the keyboard, and a photo chosen before without a cut-out stays.
import type { Locator, Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { openPhotos, pictureServer, tapAt } from './photoSizes';
import { atRest } from './sheetRest';

test.use({ hasTouch: true, isMobile: true, serviceWorkers: 'allow' });

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'runs in the chromium project');
});

const PHOTO = { width: 600, height: 800 };
const raise = async (page: Page, sheet: Locator) => {
  await tapAt(page, sheet.getByRole('button', { name: 'Show all photos' }));
  await atRest(sheet);
};

/** The contrast of the frame's colour with the line that parts it from the photo, and with the sheet (WCAG). */
const contrast = (tile: Locator) =>
  tile.evaluate((t) => {
    const rgb = (c: string) => {
      const x = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
      x.fillStyle = c;
      x.fillRect(0, 0, 1, 1);
      return [...x.getImageData(0, 0, 1, 1).data].slice(0, 3);
    };
    const light = (c: string) => {
      const [r, g, b] = rgb(c).map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const ratio = (a: string, b: string) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);
    const mark = t.querySelector('.photos-sheet__cutout')!;
    const frame = getComputedStyle(mark, '::before').borderTopColor;
    return [ratio(frame, getComputedStyle(mark.querySelector('svg')!).backgroundColor), ratio(frame, getComputedStyle(t.closest('.photos-sheet')!).backgroundColor)];
  });

for (const theme of ['dark', 'light'] as const) {
  test(`the frame and its mark are seen: ${theme}`, async ({ page, context }) => {
    await page.setViewportSize({ width: 444, height: 701 });
    await page.addInitScript((t) => localStorage.setItem('fc-theme', t), theme);
    await pictureServer(context, PHOTO, false);
    const { tiles } = await openPhotos(page, PHOTO, 5);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(tiles.locator('.photos-sheet__cutout')).toHaveCount(2);
    for (const r of await contrast(tiles.first())) expect(r).toBeGreaterThanOrEqual(3);
  });
}

test('on a narrow phone the head keeps one row, with the button and with the reason in its place', async ({ page, context }) => {
  const width = 321;
  await page.setViewportSize({ width, height: 823 });
  await pictureServer(context, PHOTO, false);
  const { sheet, tiles } = await openPhotos(page, PHOTO, 5);
  for (const [n, middle] of [[0, sheet.getByRole('button', { name: 'Use for me' })], [1, sheet.locator('.photos-sheet__why')]] as const) {
    await tapAt(page, tiles.nth(n));
    const boxes = [sheet.locator('.photos-sheet__titles'), sheet.getByRole('button', { name: 'Next photo' }), middle, sheet.getByRole('button', { name: 'Close photos' })];
    let right = 0;
    for (const l of boxes) {
      const b = (await l.boundingBox())!;
      expect(b.width).toBeGreaterThan(0);
      expect(b.x, 'after the one before it').toBeGreaterThanOrEqual(right - 0.5);
      right = b.x + b.width;
    }
    expect(right, 'inside the screen').toBeLessThanOrEqual(width + 0.5);
    expect((await sheet.locator('.photos-sheet__head').boundingBox())!.height).toBeLessThanOrEqual(56);
  }
});

test('the switch, worked by the keyboard, is kept over a reload; a photo chosen before without a cut-out stays chosen', async ({ page, context }) => {
  // the pane: over the full-screen viewer PhotoSwipe keeps the keyboard's focus to itself
  await page.setViewportSize({ width: 1536, height: 730 });
  await pictureServer(context, PHOTO, false);
  let { sheet, tiles } = await openPhotos(page, PHOTO, 5);
  // the fixtures' user chose photo 2 of this figure (no cut-out) before the rule: written as the app wrote it then
  await tapAt(page, tiles.nth(2));
  await tapAt(page, sheet.getByRole('button', { name: 'Use for me' }));
  const KEY = 'fc-photo-choices-v1:fixture-user';
  const [head] = await page.evaluate((k) => Object.keys(JSON.parse(localStorage.getItem(k)!)), KEY);
  const old = `https://images.figurecollecting.com/d/${'b'.repeat(64)}`;
  await page.evaluate(([k, h, u]) => localStorage.setItem(k!, JSON.stringify({ [h!]: u })), [KEY, head, old]);
  const chosen = () => page.evaluate(([k, h]) => JSON.parse(localStorage.getItem(k!)!)[h!], [KEY, head]);

  ({ sheet, tiles } = await openPhotos(page, PHOTO, 5));
  await expect(tiles.nth(1)).toHaveAttribute('aria-label', 'Photo 2 of 5, in use');
  await raise(page, sheet);
  const only = sheet.getByRole('switch', { name: 'Only photos with a cut-out' });
  await only.focus();
  await page.keyboard.press('Space');
  await expect(only).toHaveAttribute('aria-checked', 'true');
  await expect(tiles).toHaveCount(2);

  ({ sheet, tiles } = await openPhotos(page, PHOTO, 5));
  await expect(tiles).toHaveCount(2);
  await expect(sheet.getByText('2 of 5', { exact: true })).toBeVisible();
  expect(await chosen()).toBe(old);
  await raise(page, sheet);
  await only.click();
  await expect(tiles.nth(1)).toHaveAttribute('aria-label', 'Photo 2 of 5, in use');
  expect(await chosen()).toBe(old);
});
