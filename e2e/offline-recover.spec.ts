import { readFileSync } from 'node:fs';
import type { Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { atRest } from './sheetRest';
import { touchTap } from './touch';
import { seedSignedIn, stubOffMachine } from './signedIn';
import { routeQueuedCoordinator } from './queuedCoordinator';

/**
 * OFFLINE-O7/O8 (the 12-07 phone recording): back on the network, the offline strip goes by itself and the photo tiles
 * that failed offline come back without reopening the Photos sheet. Every request is answered here (a route), never by
 * the network. Shots land in the test's output folder.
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

test('back on the network: the strip goes at once, and the failed photo tiles load once the image host answers, without reopening the sheet', async ({ page, context }, testInfo) => {
  const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
  // the image host: refused while `hostUp` is false (offline, then the radio still warming after the online event)
  let hostUp = true;
  const gets = new Map<string, number>();
  let heads = 0;
  await page.addInitScript(() => {
    localStorage.setItem('onboarding_complete', '1');
    localStorage.setItem('fc-fixture-mode', 'on');
  });
  await page.route(/^https:\/\/images\.figurecollecting\.com\//, (route) => {
    const url = route.request().url();
    if (route.request().method() === 'HEAD') heads += 1;
    else gets.set(url, (gets.get(url) ?? 0) + 1);
    if (!hostUp) return route.abort('internetdisconnected');
    return route.fulfill({ status: 200, contentType: 'image/png', body: PICTURE, headers: { 'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin' } });
  });
  await page.goto('/?layout=case&fxphotos=1&fxphotocount=6');
  await page.waitForSelector('button.cab-figure');
  await expect(page.locator('#pre-splash')).toHaveCount(0, { timeout: 15_000 });
  const figures = await page.locator('button.cab-figure').count();

  // offline: the strip says so, the case still shows every figure
  hostUp = false;
  await context.setOffline(true);
  const strip = page.locator('.offline-banner');
  await expect(strip).toHaveText("You're offline — showing what's on this device");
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
  const count = (await tileStates(page)).length;
  // A4: while truly offline nothing is asked again
  const getsOffline = new Map(gets);
  await page.waitForTimeout(3_000);
  expect(heads, 'no check of the image host while offline').toBe(0);
  expect([...gets].every(([url, n]) => n === getsOffline.get(url)), 'no photo asked again while offline').toBe(true);
  await shot('offline-strip-412x915');

  // back: the online event comes, but the image host only answers 1.5 s later (the radio warming). No tap, no reopen.
  const back = Date.now();
  await context.setOffline(false);
  // B1: no session here, so the browser saying online is the answer: the strip goes at once
  await expect(strip).toHaveCount(0, { timeout: 1_000 });
  expect(Date.now() - back, 'the strip went within 1 s').toBeLessThanOrEqual(1_000);
  await page.waitForTimeout(1_500);
  expect((await tileStates(page)).filter((s) => s === 'failed').length, 'no retry was spent while the host did not answer').toBeGreaterThan(0);
  hostUp = true;
  await expect.poll(() => tileStates(page), { timeout: 8_000 }).toEqual(Array.from({ length: count }, () => 'loaded'));
  await shot('back-online-412x915');

  // no retry storm: each photo asked again at most twice (the cap), the host checked a handful of times
  await page.waitForTimeout(2_000);
  for (const [url, n] of gets) expect(n - (getsOffline.get(url) ?? 0), `${url} asked again at most twice`).toBeLessThanOrEqual(2);
  expect(heads).toBeGreaterThanOrEqual(2);
  expect(heads).toBeLessThanOrEqual(6);
});

// B2: a network that drops and returns every second. The strip may go at once (B1), but it appears again no sooner than
// 5 s after it went, so it shows at most once per 5 s; and it is gone the moment the network is back for good.
test('a network flapping every second: the strip appears at most once per 5 s, and goes at once when the network stays', async ({ page, context }) => {
  await page.addInitScript(() => {
    localStorage.setItem('onboarding_complete', '1');
    localStorage.setItem('fc-fixture-mode', 'on');
  });
  await page.route(/^https:\/\/images\.figurecollecting\.com\//, (route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: PICTURE, headers: { 'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin' } }),
  );
  await page.goto('/?layout=case');
  await page.waitForSelector('button.cab-figure');
  await expect(page.locator('#pre-splash')).toHaveCount(0, { timeout: 15_000 });
  await page.evaluate(() => {
    const w = window as unknown as { __strip: Array<[number, boolean]> };
    w.__strip = [];
    let last = document.querySelector('.offline-banner') !== null;
    new MutationObserver(() => {
      const now = document.querySelector('.offline-banner') !== null;
      if (now !== last) {
        last = now;
        w.__strip.push([performance.now(), now]);
      }
    }).observe(document.body, { subtree: true, childList: true });
  });
  let off = false;
  for (let i = 0; i < 12; i++) {
    off = !off;
    await context.setOffline(off);
    await page.waitForTimeout(1_000);
  }
  await context.setOffline(false);
  await expect(page.locator('.offline-banner')).toHaveCount(0, { timeout: 1_000 });
  const changes = await page.evaluate(() => (window as unknown as { __strip: Array<[number, boolean]> }).__strip);
  const shows = changes.filter(([, up]) => up).map(([t]) => t);
  const hides = changes.filter(([, up]) => !up).map(([t]) => t);
  expect(shows.length, `it showed more than once (${JSON.stringify(changes)})`).toBeGreaterThanOrEqual(2);
  for (let i = 1; i < shows.length; i++) expect(shows[i]! - shows[i - 1]!, `show ${i} after the one before`).toBeGreaterThanOrEqual(4_900);
  for (const show of shows) for (const hide of hides) if (hide < show) expect(show - hide, `the show at ${show} after the hide at ${hide}`).toBeGreaterThanOrEqual(4_900);
});

/**
 * OFFLINE-O7 S1, the phone case of the 12-07 recording: signed in, the browser never says offline (no online event ever
 * comes), the server cannot be reached for a long time, then it can, and nothing is touched. The only way back is the
 * engine's retry timer: at most a minute while the page is visible (it was 5 min). The coordinator is a route
 * (e2e/queuedCoordinator.ts); the clock is Playwright's, so the minutes pass at once; Math.random is pinned at 0.9.
 */
test('the browser never says offline: after a long outage the strip goes within a minute of the server answering, with no online event and no touch', async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.clock.install();
  await page.addInitScript(() => {
    Math.random = () => 0.9;
  });
  const offMachine = await stubOffMachine(context);
  await routeQueuedCoordinator(context, { imported: true });
  let down = false;
  let refused = 0;
  let answered = 0;
  await context.route('**/api/coordinator.v1.SyncService/Status', (route: Route) => {
    if (down) {
      refused += 1;
      return route.abort('connectionrefused');
    }
    answered += 1;
    return route.fallback();
  });
  const onlineEvents = () => page.evaluate(() => (window as unknown as { __online?: number }).__online ?? 0);
  await page.addInitScript(() => {
    window.addEventListener('online', () => {
      const w = window as unknown as { __online?: number };
      w.__online = (w.__online ?? 0) + 1;
    });
  });
  await seedSignedIn(page);
  await expect(page.getByText('Collection (4)')).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => answered).toBeGreaterThan(0);
  const strip = page.locator('.offline-banner');
  await expect(strip).toHaveCount(0);

  // the server goes away for a long time: the idle poll fails, then retry after retry (each further away)
  down = true;
  for (let i = 1; i <= 8; i++) {
    await page.clock.fastForward(300_000);
    await expect.poll(() => refused, { message: `failed probe ${i}` }).toBeGreaterThanOrEqual(i);
  }
  await expect(strip).toHaveText("Can't reach the server — showing what's on this device");
  expect(await page.evaluate(() => navigator.onLine)).toBe(true);

  // the server is back; no online event, no request of the page's own, no touch: one minute later the strip is gone
  down = false;
  const before = answered;
  await page.clock.fastForward(60_000);
  await expect.poll(() => answered, { message: 'the retry timer asked again within the minute', timeout: 5_000 }).toBeGreaterThan(before);
  await expect(strip).toHaveCount(0, { timeout: 5_000 });
  expect(await onlineEvents()).toBe(0);
  expect(offMachine.filter((u) => !u.startsWith('https://images.figurecollecting.com/'))).toEqual([]);
});
