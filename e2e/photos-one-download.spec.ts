import { readFileSync } from 'node:fs';
import type { BrowserContext, Locator, Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { atRest } from './sheetRest';
import { touchTap } from './touch';

/**
 * IMG-S1-A: a photo tapped while its tile still loads is downloaded once, by the real worker (src/sw.ts) in a real browser.
 * The picture server is the context route below: it holds the third photo's answer until the test lets it go, and counts what
 * the worker asks of it. The large picture is PhotoSwipe's on the cover (an <img> without crossorigin) and the pane's
 * ZoomableImage on the open screen (with it). Fixtures: ?fxphotos=1&fxphotocount=5, answered with a synthetic picture.
 */

test.use({ hasTouch: true, isMobile: true, serviceWorkers: 'allow' });

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'runs in the chromium project');
});

const PICTURE = readFileSync(new URL('../src/dev-fixtures/synthetic/clean/dark-angel.png', import.meta.url));
const THIRD = `https://images.figurecollecting.com/d/${'c'.repeat(64)}`;
const HEADERS = { 'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin', 'cache-control': 'public, max-age=31536000, immutable' };
const COVER = { width: 444, height: 701 };
const OPEN = { width: 870, height: 657 };

const answer = (route: Route) => route.fulfill({ status: 200, contentType: 'image/png', body: PICTURE, headers: HEADERS });

/** The picture server: each request for the third photo waits in `asked` for the test's own answer; any other is answered at once. */
async function pictureServer(context: BrowserContext): Promise<{ asked: Route[]; at: number[]; down: () => void }> {
  const asked: Route[] = [];
  /** When each came. */
  const at: number[] = [];
  let up = true;
  await context.route(/^https:\/\/images\.figurecollecting\.com\//, async (route) => {
    if (!up) return route.abort('internetdisconnected');
    if (route.request().url() !== THIRD) return answer(route);
    asked.push(route);
    at.push(Date.now());
  });
  return { asked, at, down: () => void (up = false) };
}

const tapAt = async (page: Page, l: Locator) => {
  const b = (await l.boundingBox())!;
  await touchTap(page, b.x + b.width / 2, b.y + b.height / 2);
};

/** The app under its worker, a figure open and its Photos sheet at the strip. */
async function openPhotos(page: Page, size: { width: number; height: number }): Promise<{ picture: Locator; tiles: Locator }> {
  await page.addInitScript(() => {
    localStorage.setItem('onboarding_complete', '1');
    localStorage.setItem('fc-fixture-mode', 'on');
  });
  await page.setViewportSize(size);
  await page.goto('/?layout=case&fxphotos=1&fxphotocount=5');
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null, undefined, { timeout: 15_000 });
  await page.waitForSelector('button.cab-figure');
  await expect(page.locator('#pre-splash')).toHaveCount(0, { timeout: 15_000 });
  const frame = (await page.locator('.cabinet-scene').boundingBox())!;
  const figures = page.locator('button.cab-figure');
  let opened = false;
  for (let i = 0; i < (await figures.count()) && !opened; i++) {
    const b = await figures.nth(i).boundingBox();
    if (b && b.y >= frame.y && b.y + b.height <= frame.y + frame.height && b.x >= frame.x && b.x + b.width <= frame.x + frame.width) {
      await touchTap(page, b.x + b.width / 2, b.y + b.height / 2);
      opened = true;
    }
  }
  expect(opened, 'a figure the frame shows whole').toBe(true);
  const cover = size.width === COVER.width;
  if (cover) await atRest(page.locator('.figure-viewer-sheet'));
  await tapAt(page, page.getByRole('button', { name: '5 photos', exact: true }));
  const sheet = page.getByRole('dialog', { name: 'Photos' });
  await atRest(sheet);
  return {
    picture: page.locator(cover ? '.pswp__item[aria-hidden="false"] img.pswp__img' : '.detail-pane .zoomable img'),
    tiles: sheet.getByRole('button', { name: /^Photo \d/ }),
  };
}

/** The addresses the worker's cache of shown pictures holds. */
const kept = (page: Page) => page.evaluate(async () => (await (await caches.open('fc-derivatives-v2')).keys()).map((r) => r.url));
const drawn = (picture: Locator) => picture.evaluate((img) => (img as HTMLImageElement).naturalWidth > 0);

for (const [name, size] of [['the cover viewer', COVER], ['the pane', OPEN]] as const) {
  test(`a tap on a tile still loading asks for the photo once: ${name}`, async ({ page, context }) => {
    const server = await pictureServer(context);
    const { picture, tiles } = await openPhotos(page, size);
    await expect.poll(() => server.asked.length, 'the tile asks for its photo').toBe(1);
    await expect(tiles.nth(2)).toHaveAttribute('data-state', 'loading');

    await tapAt(page, tiles.nth(2));
    await expect(picture).toHaveAttribute('src', THIRD);
    // time enough for a second request to leave
    await page.waitForTimeout(1500);
    for (const route of server.asked) await answer(route);
    await expect.poll(() => drawn(picture)).toBe(true);
    await expect(tiles.nth(2)).toHaveAttribute('data-state', 'loaded');
    // on a slow machine all this may take longer than the 5 s of silence after which the worker asks again (SILENCE_MS): such a
    // request is right, any before it is the fault this test is for
    const early = server.at.filter((t) => t - server.at[0]! < 4900);
    expect(early, 'requests for the photo while its first download may still answer').toHaveLength(1);

    // it is kept: in a fresh document, the picture server gone, the photo opens again from the device
    await expect.poll(() => kept(page)).toContain(THIRD);
    server.down();
    const again = await openPhotos(page, size);
    await tapAt(page, again.tiles.nth(2));
    await expect(again.picture).toHaveAttribute('src', THIRD);
    await expect.poll(() => drawn(again.picture)).toBe(true);
  });
}

test('the tile\'s download breaks off while the large picture waits for it: the large picture is loaded all the same', async ({ page, context }) => {
  const server = await pictureServer(context);
  const { picture, tiles } = await openPhotos(page, COVER);
  await expect.poll(() => server.asked.length).toBe(1);
  await tapAt(page, tiles.nth(2));
  await expect(picture).toHaveAttribute('src', THIRD);
  await page.waitForTimeout(1500);
  expect(server.asked.length).toBe(1);
  await server.asked[0]!.abort('connectionreset');
  await expect.poll(() => server.asked.length, 'the one that waited asks itself').toBe(2);
  await answer(server.asked[1]!);
  await expect.poll(() => drawn(picture)).toBe(true);
});

/** Two <img>s of the third photo in the page itself, the tile's kind (crossorigin) and then the viewer's (without): what each came to. */
async function twoPictures(page: Page): Promise<{ states: () => Promise<string[]>; giveUpFirst: () => Promise<void> }> {
  await page.addInitScript(() => localStorage.setItem('onboarding_complete', '1'));
  await page.goto('/');
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null, undefined, { timeout: 15_000 });
  await page.evaluate((src) => {
    for (const cors of [true, false]) {
      const img = document.createElement('img');
      img.className = 'two-pictures';
      img.dataset.state = 'loading';
      if (cors) img.crossOrigin = 'anonymous';
      img.onload = () => (img.dataset.state = 'drawn');
      img.onerror = () => (img.dataset.state = 'failed');
      img.src = src;
      document.body.append(img);
    }
  }, THIRD);
  return {
    states: () => page.locator('img.two-pictures').evaluateAll((all) => all.map((img) => (img as HTMLElement).dataset.state ?? '')),
    giveUpFirst: () => page.locator('img.two-pictures').first().evaluate((img) => {
      img.removeAttribute('src');
      img.remove();
    }),
  };
}

test('the first picture is given up by its page (a sheet closed) while the second waits: the second is still drawn', async ({ page, context }) => {
  const server = await pictureServer(context);
  const pictures = await twoPictures(page);
  await expect.poll(() => server.asked.length).toBe(1);
  await page.waitForTimeout(1000);
  expect(server.asked.length).toBe(1);
  await pictures.giveUpFirst();
  await page.waitForTimeout(1000);
  // the browser may cancel the first request or let it run: at most one more is asked, and the second picture has its answer
  expect(server.asked.length).toBeLessThanOrEqual(2);
  for (const route of server.asked) await answer(route).catch(() => undefined);
  await expect.poll(pictures.states).toEqual(['drawn']);
  expect(server.asked.length).toBeLessThanOrEqual(2);
});

test('the photo is withheld while the second picture waits: it is refused, not asked for again, and nothing of it is kept', async ({ page, context }) => {
  const server = await pictureServer(context);
  const pictures = await twoPictures(page);
  await expect.poll(() => server.asked.length).toBe(1);
  await page.waitForTimeout(1000);
  // the record an image sync writes (src/media/keptImages.ts withheldKey)
  await page.evaluate(async (url) => (await caches.open('fc-withheld-v1')).put(`/__fc/withheld/${encodeURIComponent(url)}`, new Response(null)), THIRD);
  await answer(server.asked[0]!);
  await expect.poll(pictures.states).toEqual(['drawn', 'failed']);
  await expect.poll(() => kept(page)).not.toContain(THIRD);
  expect(server.asked.length).toBe(1);
});
