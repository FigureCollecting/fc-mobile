// PHOTO-USABLE in a real browser: the frame of a photo with a cut-out is seen in light and dark, the head keeps its one row on a
// narrow phone, the switch is kept over a reload and worked by the keyboard, and a photo chosen before without a cut-out stays.
import type { Locator, Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { openPhotos, pictureServer, tapAt } from './photoSizes';
import { atRest } from './sheetRest';
import { touchTap } from './touch';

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
  for (const [n, middle] of [[0, sheet.getByRole('button', { name: 'Use for me' })], [1, sheet.locator('.photos-sheet__why[role="status"]')]] as const) {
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

for (const [name, size, text] of [
  ['a narrow phone', { width: 321, height: 823 }, '100%'],
  ['the cover', { width: 444, height: 701 }, '100%'],
  ['the cover, text at 130 %', { width: 444, height: 701 }, '130%'],
  ['the cover, text doubled', { width: 444, height: 701 }, '200%'],
  ['a desktop', { width: 1536, height: 730 }, '100%'],
] as const) {
  test(`a photo without a cut-out chosen before, the first looked at, then Next tapped at one point: it stays in use: ${name}`, async ({ page, context }) => {
    await page.setViewportSize(size);
    await pictureServer(context, PHOTO, false);
    const KEY = 'fc-photo-choices-v1:fixture-user';
    const choice = () => page.evaluate((k) => localStorage.getItem(k), KEY);
    // the third photo used, for the figure's own key; then the fourth, which has no cut-out, as if chosen before there was a rule
    let { sheet, tiles } = await openPhotos(page, PHOTO, 5);
    await tapAt(page, tiles.nth(2));
    await tapAt(page, sheet.getByRole('button', { name: 'Use for me' }));
    await expect(sheet).toHaveCount(0);
    await page.evaluate(([k, u]) => {
      const kept = JSON.parse(localStorage.getItem(k!)!) as Record<string, string>;
      localStorage.setItem(k!, JSON.stringify(Object.fromEntries(Object.keys(kept).map((head) => [head, u]))));
    }, [KEY, `https://images.figurecollecting.com/d/${'0'.repeat(64)}`]);
    const before = await choice();
    ({ sheet, tiles } = await openPhotos(page, PHOTO, 5));
    await page.evaluate((t) => void (document.documentElement.style.fontSize = t), text);
    const at = sheet.locator('.photos-sheet__slot > :not(.photos-sheet__width)');
    await expect(at).toHaveText('In use, no cut-out');
    // the grown text moves the sheet: until its next frame the page gives the button a place that is never painted
    await atRest(sheet);
    const next = async () => (await sheet.getByRole('button', { name: 'Next photo' }).boundingBox())!;
    const stood = await next();
    for (const [n, words] of [[0, 'Back to default'], [1, 'No cut-out: view only'], [2, 'Use for me'], [3, 'In use, no cut-out'], [4, 'No cut-out: view only']] as const) {
      if (n === 0) await tapAt(page, tiles.first());
      else await touchTap(page, stood.x + stood.width / 2, stood.y + stood.height / 2);
      await expect(tiles.nth(n)).toHaveAttribute('aria-pressed', 'true');
      await expect(at).toHaveText(words);
      const now = await next();
      expect(now.x, words).toBeCloseTo(stood.x, 0);
      expect(now.y, words).toBeCloseTo(stood.y, 0);
      // its text whole, inside the place it has, the X at its full width
      expect(await at.evaluate((e) => e.scrollWidth - e.clientWidth), words).toBeLessThanOrEqual(1);
      expect((await sheet.getByRole('button', { name: 'Close photos' }).boundingBox())!.width).toBeCloseTo(36, 0);
    }
    await expect(tiles.nth(3)).toHaveAttribute('aria-label', /, in use/);
    expect(await choice()).toBe(before);
  });

  test(`one point tapped again and again steps through photos with and without a cut-out, and uses none: ${name}`, async ({ page, context }) => {
    await page.setViewportSize(size);
    await pictureServer(context, PHOTO, false);
    const { sheet, tiles } = await openPhotos(page, PHOTO, 5);
    // a CSSOM write (the CSP refuses style attributes)
    await page.evaluate((t) => void (document.documentElement.style.fontSize = t), text);
    // at rest before a point is read, as above
    await atRest(sheet);
    const shown = () => tiles.evaluateAll((l) => l.findIndex((t) => t.getAttribute('aria-pressed') === 'true') + 1);
    for (const [arrow, way] of [['Next photo', [2, 3, 4, 5]], ['Previous photo', [4, 3, 2, 1]]] as const) {
      // where the button stands once, and never looked for again, as a finger
      const b = (await sheet.getByRole('button', { name: arrow }).boundingBox())!;
      for (const to of way) {
        await touchTap(page, b.x + b.width / 2, b.y + b.height / 2);
        await expect.poll(shown).toBe(to);
      }
      const now = (await sheet.getByRole('button', { name: arrow }).boundingBox())!;
      expect(now.x).toBeCloseTo(b.x, 0);
      expect(now.y).toBeCloseTo(b.y, 0);
    }
    await expect(sheet).toBeVisible();
    await expect(tiles.first()).toHaveAttribute('aria-label', /, in use/);
    expect(await page.evaluate(() => localStorage.getItem('fc-photo-choices-v1:fixture-user'))).toBeNull();
  });
}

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
