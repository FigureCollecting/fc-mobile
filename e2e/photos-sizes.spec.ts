import type { Locator, Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { blockHandsOff } from './handsOff';
import { figurePageServer, kept, openPagePhotos, openPhotos, pictureServer, tapAt } from './photoSizes';
import { atRest } from './sheetRest';
import { touchPinch } from './touch';

/**
 * IMG-S1-D: the Photos sheet's tiles ask for small copies and the large picture for one that covers it, by the real worker in a
 * real browser: what is asked of the picture server, how sharp what stands on the screen is, and that a server without copies,
 * a phone offline, a withheld photo and the switch off each show what they showed before.
 */

test.use({ hasTouch: true, isMobile: true, serviceWorkers: 'allow', viewport: { width: 444, height: 701 }, deviceScaleFactor: 2.8125 });

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'runs in the chromium project');
});

const PHOTO = { width: 4800, height: 6400 };
/** The letters nine fixture photos are named by. */
const NINE = ['a', 'b', 'c', '0', '1', '2', '3', '4', '5'];

/** Each tile's state, and how sharp it stands: its file's long edge against the px it is drawn over. */
const tilesNow = (tiles: Locator) =>
  tiles.evaluateAll((all) =>
    all.map((t) => {
      const img = t.querySelector('img');
      const [box, w, h] = [t.getBoundingClientRect(), img?.naturalWidth ?? 0, img?.naturalHeight ?? 0];
      const drawn = w === 0 ? 0 : Math.max(w, h) * Math.min(box.width / w, box.height / h) * devicePixelRatio;
      return { state: (t as HTMLElement).dataset.state, enough: Math.max(w, h) >= drawn };
    }),
  );

test('nine photos: nine small copies asked for and no whole photo; every tile is drawn as sharp as the screen', async ({ page, context }) => {
  const server = await pictureServer(context, PHOTO);
  const { sheet, tiles } = await openPhotos(page, PHOTO, 9);
  await tapAt(page, sheet.getByRole('button', { name: 'Show all photos' }));
  await atRest(sheet);
  for (let i = 0; i < 9; i++) await tiles.nth(i).scrollIntoViewIfNeeded();
  await expect.poll(() => tilesNow(tiles)).toEqual(Array(9).fill({ state: 'loaded', enough: true }));
  expect([...server.asked].sort()).toEqual(NINE.map((c) => `${c}/512`).sort());
  await expect.poll(() => kept(page)).toEqual(NINE.map((c) => `${c}/512`).sort());
});

test('a server without copies: one 404 and one whole photo each, and the tiles as they were', async ({ page, context }) => {
  const server = await pictureServer(context, PHOTO);
  server.sizes = false;
  const { tiles } = await openPhotos(page, PHOTO, 3);
  await expect.poll(() => tilesNow(tiles)).toEqual(Array(3).fill({ state: 'loaded', enough: true }));
  expect([...server.asked].sort()).toEqual(['a', 'a/512', 'b', 'b/512', 'c', 'c/512']);
  await expect.poll(() => kept(page)).toEqual(['a', 'b', 'c']);
});

test('the switch off: whole photos only, as before', async ({ page, context }) => {
  const server = await pictureServer(context, PHOTO, false);
  const { tiles } = await openPhotos(page, PHOTO, 3);
  await expect.poll(() => tilesNow(tiles)).toEqual(Array(3).fill({ state: 'loaded', enough: true }));
  expect([...server.asked].sort()).toEqual(['a', 'b', 'c']);
});

/** The large picture: the file it stands from, where it is and how it is zoomed, and whether that file covers what is drawn. */
const pictureNow = (picture: Locator) =>
  picture.evaluate((el) => {
    const img = el as HTMLImageElement;
    const box = img.getBoundingClientRect();
    // PhotoSwipe makes the slide anew for another photo: for a moment the <img> found stands in none
    const wrap = img.closest('.pswp__zoom-wrap');
    const zoomed = img.closest<HTMLElement>('.zoomable')?.dataset.zoom ?? (wrap === null ? 'in no slide' : getComputedStyle(wrap).transform);
    // the picture inside its box (the pane's may have bars)
    const drawn = Math.max(img.naturalWidth, img.naturalHeight) * Math.min(box.width / img.naturalWidth, box.height / img.naturalHeight) * devicePixelRatio;
    return { file: img.currentSrc.replace(/^.*\/d\/(.)\1*/, '$1'), box: [box.x, box.y, box.width, box.height], zoomed, px: Math.max(img.naturalWidth, img.naturalHeight), drawn };
  });
const fileNow = async (picture: Locator) => (await pictureNow(picture)).file;
const OPEN = { width: 870, height: 657 };
const COVER = { width: 444, height: 701 };
/** The host's own: one of the three stands at a time. */
const zoomControl = (page: Page) => page.locator('.pswp__button--zoom, .detail-pane .zoomable__button, .figure-detail__hero .zoomable__button');

test('the big photo on the cover: the tile\'s copy at once, one middle copy that covers it, and the whole photo once, when a zoom asks for it', async ({ page, context }) => {
  const server = await pictureServer(context, PHOTO);
  const { tiles, picture } = await openPhotos(page, PHOTO);
  await expect.poll(() => tilesNow(tiles)).toEqual(Array(5).fill({ state: 'loaded', enough: true }));
  server.asked.length = 0;
  server.hold = /2048/;
  await tapAt(page, tiles.nth(2));
  await expect.poll(() => fileNow(picture)).toBe('c/512');
  await expect.poll(() => server.asked).toEqual(['c/2048']);
  server.release();
  await expect.poll(() => fileNow(picture)).toBe('c/2048');
  const whole = await pictureNow(picture);
  expect(whole.px).toBeGreaterThanOrEqual(Math.floor(whole.drawn));
  await page.waitForTimeout(1000);
  expect(server.asked).toEqual(['c/2048']);
  // held, the whole photo leaves the copy standing at the new zoom; then it stands there, nothing moved
  server.hold = /^c$/;
  await zoomControl(page).evaluate((b: HTMLElement) => b.click());
  await expect.poll(() => server.asked).toEqual(['c/2048', 'c']);
  await atRest(picture);
  const before = await pictureNow(picture);
  expect(before.file).toBe('c/2048');
  expect(before.box[2]).toBeGreaterThan(whole.box[2]! * 1.5);
  server.release();
  await expect.poll(() => fileNow(picture)).toBe('c');
  expect(await pictureNow(picture)).toMatchObject({ box: before.box, zoomed: before.zoomed });
  // whole again: the sharp file stays, nothing more is asked
  await zoomControl(page).evaluate((b: HTMLElement) => b.click());
  await atRest(picture);
  expect(await pictureNow(picture)).toMatchObject({ file: 'c', box: whole.box });
  expect(server.asked).toEqual(['c/2048', 'c']);
});

const SMALL = { width: 450, height: 600 };
const MIDDLE = { width: 1500, height: 1125 };
const TALL = { width: 4000, height: 6400 };
const WIDE = { width: 6400, height: 4267 };
/** Each fit case opens the app twice, some 20 s: a PR runs the extremes, the nightly run every one (EVERY_FIT=1, nightly.yml). */
const EVERY_FIT = process.env['EVERY_FIT'] === '1';
const FITS_IN_A_PR = new Set([
  'the viewer on the cover 450',
  'the viewer on the cover 4000',
  'the viewer on the cover 6400',
  'the figure page on the cover 4000',
  'the pane on a desktop, density 2 450',
  'the pane on a desktop, density 2 6400',
]);
for (const [host, viewport, deviceScaleFactor, sizes] of [
  ['the viewer on the cover', COVER, 2.8125, [SMALL, MIDDLE, TALL, WIDE]],
  ['the pane on the open screen', OPEN, 2.8125, [SMALL, MIDDLE, TALL, WIDE]],
  ['the figure page on the cover', COVER, 2.8125, [SMALL, MIDDLE, TALL, WIDE]],
  ['the figure page on the open screen', OPEN, 2.8125, [SMALL, MIDDLE, TALL, WIDE]],
  ['the pane on a desktop, density 1', { width: 1536, height: 730 }, 1, [WIDE]],
  ['the pane on a desktop, density 2', { width: 1536, height: 730 }, 2, [SMALL, WIDE]],
] as const) {
  for (const size of sizes) {
    if (!EVERY_FIT && !FITS_IN_A_PR.has(`${host} ${size.width}`)) continue;
    test(`fit and zoom stand where they stood before copies, and at rest the file covers the screen: ${host}, a photo of ${size.width}x${size.height}`, async ({ browser }) => {
      // the app opened twice, without copies and with them, and three looks at each
      test.setTimeout(90_000);
      const looks: { box: number[]; zoomed: string }[][] = [];
      for (const switchedOn of [false, true]) {
        const context = await browser.newContext({ viewport, hasTouch: true, isMobile: true, deviceScaleFactor, serviceWorkers: 'allow' });
        await blockHandsOff(context);
        try {
          const onPage = host.includes('page');
          if (onPage) await figurePageServer(context, size);
          await pictureServer(context, size, switchedOn);
          const page = await context.newPage();
          const { tiles, picture } = onPage ? await openPagePhotos(page) : await openPhotos(page, size);
          await tapAt(page, tiles.nth(2));
          const seen = [];
          const long = Math.max(size.width, size.height);
          const settled = async () => {
            await expect.poll(async () => { const p = await pictureNow(picture); return p.px >= Math.min(long, Math.floor(p.drawn)); }, { message: 'a file that covers what is drawn', timeout: 15_000 }).toBe(true);
            await atRest(picture);
            const { box, zoomed } = await pictureNow(picture);
            seen.push({ box, zoomed });
          };
          await expect(picture).toHaveAttribute('src', switchedOn ? /\/c{64}/ : /\/c{64}$/);
          await settled();
          await zoomControl(page).evaluate((b: HTMLElement) => b.click());
          await page.waitForTimeout(500);
          await settled();
          // as far in as it goes: a pinch well past the limit
          const b = (await picture.boundingBox())!;
          const mid = { x: Math.min(viewport.width - 80, Math.max(80, b.x + b.width / 2)), y: Math.min(280, Math.max(80, b.y + b.height / 3)) };
          await touchPinch(page, { x: mid.x - 20, y: mid.y }, { x: mid.x + 20, y: mid.y }, { x: mid.x - 75, y: mid.y }, { x: mid.x + 75, y: mid.y }, 10, 16);
          await page.waitForTimeout(500);
          await settled();
          looks.push(seen);
        } finally {
          await context.close();
        }
      }
      for (const [i, step] of ['whole', 'one step in', 'as far in as it goes'].entries()) {
        const [before, now] = [looks[0]![i]!, looks[1]![i]!];
        expect(now.zoomed, `the zoom, ${step}`).toBe(before.zoomed);
        for (const k of [0, 1, 2, 3]) expect(Math.abs(now.box[k]! - before.box[k]!), `${step}: ${['x', 'y', 'width', 'height'][k]} ${now.box[k]} was ${before.box[k]}`).toBeLessThan(0.5);
      }
    });
  }
}

test('the pane on the open screen: straight in as far as it goes, the largest copy stands first, then the whole photo', async ({ page, context }) => {
  const wide = { width: 6400, height: 4267 };
  const server = await pictureServer(context, wide);
  await page.setViewportSize(OPEN);
  const { tiles, picture } = await openPhotos(page, wide);
  await expect.poll(() => tilesNow(tiles)).toEqual(Array(5).fill({ state: 'loaded', enough: true }));
  server.asked.length = 0;
  await tapAt(page, tiles.nth(2));
  await expect.poll(() => fileNow(picture)).toBe('c/1024');
  const b = (await picture.boundingBox())!;
  const mid = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  await touchPinch(page, { x: mid.x - 20, y: mid.y }, { x: mid.x + 20, y: mid.y }, { x: mid.x - 110, y: mid.y }, { x: mid.x + 110, y: mid.y }, 10, 16);
  await expect.poll(() => fileNow(picture)).toBe('c');
  expect(server.asked).toEqual(['c/1024', 'c/2048', 'c']);
});

test('a server without copies: the big photo adds no request to its tile\'s two', async ({ page, context }) => {
  const server = await pictureServer(context, PHOTO);
  server.sizes = false;
  const { tiles, picture } = await openPhotos(page, PHOTO);
  await tapAt(page, tiles.nth(2));
  await expect.poll(async () => (await pictureNow(picture)).px).toBe(6400);
  await zoomControl(page).evaluate((b: HTMLElement) => b.click());
  await page.waitForTimeout(1000);
  expect(server.asked.filter((a) => a.startsWith('c')).sort()).toEqual(['c', 'c/512']);
});

test('the link drops under a zoom: the picture that stands stays, and is sharp once the link is back', async ({ page, context }) => {
  const server = await pictureServer(context, PHOTO);
  const { tiles, picture } = await openPhotos(page, PHOTO);
  await tapAt(page, tiles.nth(2));
  await expect.poll(() => fileNow(picture)).toBe('c/2048');
  server.up = false;
  await zoomControl(page).evaluate((b: HTMLElement) => b.click());
  await page.waitForTimeout(1500);
  expect(await pictureNow(picture)).toMatchObject({ file: 'c/2048', px: 2048 });
  server.up = true;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(() => fileNow(picture)).toBe('c');
});

test('the whole photo on the phone: tile and big photo stand from it, online with no request and offline', async ({ page, context }) => {
  const server = await pictureServer(context, PHOTO, false);
  const first = await openPhotos(page, PHOTO);
  await tapAt(page, first.tiles.nth(2));
  await expect.poll(() => kept(page)).toContain('c');
  server.switchedOn = true;
  for (const up of [true, false]) {
    server.asked.length = 0;
    const { tiles, picture } = await openPhotos(page, PHOTO);
    server.up = up;
    await tapAt(page, tiles.nth(2));
    await expect.poll(async () => (await pictureNow(picture)).px, `the server ${up ? 'up' : 'gone'}`).toBe(6400);
    expect(server.asked.filter((a) => a.startsWith('c'))).toEqual([]);
  }
});

test('a photo withheld by a sync: its copies are refused, online and offline, and none of it is kept', async ({ page, context }) => {
  const server = await pictureServer(context, PHOTO);
  const first = await openPhotos(page, PHOTO);
  await tapAt(page, first.tiles.nth(2));
  await expect.poll(() => fileNow(first.picture)).toBe('c/2048');
  await expect.poll(() => kept(page)).toContain('c/2048');
  // what a sync does that withholds it (src/media/keptImages.ts): its record, and its shown copies deleted (keptImages.test.ts)
  await page.evaluate(async (url) => {
    await (await caches.open('fc-withheld-v1')).put(`/__fc/withheld/${encodeURIComponent(url)}`, new Response(null));
    for (const shown of [await caches.open('fc-derivatives-v2'), await caches.open('fc-derivative-sizes-v1')]) {
      for (const key of await shown.keys()) if (key.url.includes('cccc')) await shown.delete(key, { ignoreVary: true });
    }
  }, `https://images.figurecollecting.com/d/${'c'.repeat(64)}`);
  for (const up of [true, false]) {
    server.asked.length = 0;
    const { tiles } = await openPhotos(page, PHOTO);
    server.up = up;
    await expect(tiles.nth(2)).toHaveAttribute('data-state', 'failed');
    await tapAt(page, tiles.nth(2));
    await expect(page.locator('.pswp__item[aria-hidden="false"] .pswp__error-msg')).toBeVisible();
    expect(server.asked.filter((a) => a.startsWith('c'))).toEqual([]);
    expect((await kept(page)).filter((a) => a.startsWith('c'))).toEqual([]);
  }
});

test('the switch off: the big photo is the whole file, asked for as before; turned off after use, every picture still comes', async ({ page, context }) => {
  const server = await pictureServer(context, PHOTO, false);
  const { tiles, picture } = await openPhotos(page, PHOTO);
  await expect.poll(() => tilesNow(tiles)).toEqual(Array(5).fill({ state: 'loaded', enough: true }));
  await tapAt(page, tiles.nth(2));
  await expect.poll(() => fileNow(picture)).toBe('c');
  await zoomControl(page).evaluate((b: HTMLElement) => b.click());
  await page.waitForTimeout(1000);
  expect([...server.asked].sort()).toEqual(['0', '1', 'a', 'b', 'c']);
});

test('the switch turned off again: copies kept from before are not used, and no picture is missing', async ({ page, context }) => {
  const server = await pictureServer(context, PHOTO);
  const first = await openPhotos(page, PHOTO);
  await expect.poll(() => tilesNow(first.tiles)).toEqual(Array(5).fill({ state: 'loaded', enough: true }));
  server.switchedOn = false;
  server.asked.length = 0;
  const { tiles, picture } = await openPhotos(page, PHOTO);
  await expect.poll(() => tilesNow(tiles)).toEqual(Array(5).fill({ state: 'loaded', enough: true }));
  await tapAt(page, tiles.nth(2));
  await expect.poll(() => fileNow(picture)).toBe('c');
  expect([...server.asked].sort()).toEqual(['0', '1', 'a', 'b', 'c']);
});

test('offline, in a fresh document: the tiles stand from their copies, though no server says there are any', async ({ page, context }) => {
  const server = await pictureServer(context, PHOTO);
  await openPhotos(page, PHOTO, 3);
  await expect.poll(() => kept(page)).toEqual(['a/512', 'b/512', 'c/512']);
  server.up = false;
  const again = await openPhotos(page, PHOTO, 3);
  await expect.poll(() => tilesNow(again.tiles)).toEqual(Array(3).fill({ state: 'loaded', enough: true }));
});
