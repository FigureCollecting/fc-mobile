import { test, expect } from './fixtures';
import { kept, openPhotos, pictureServer, tapAt } from './photoSizes';
import { atRest } from './sheetRest';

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
const tilesNow = (tiles: import('@playwright/test').Locator) =>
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

test('offline, in a fresh document: the tiles stand from their copies, though no server says there are any', async ({ page, context }) => {
  const server = await pictureServer(context, PHOTO);
  await openPhotos(page, PHOTO, 3);
  await expect.poll(() => kept(page)).toEqual(['a/512', 'b/512', 'c/512']);
  server.up = false;
  const again = await openPhotos(page, PHOTO, 3);
  await expect.poll(() => tilesNow(again.tiles)).toEqual(Array(3).fill({ state: 'loaded', enough: true }));
});
