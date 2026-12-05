import type { Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { CASE_VIEWPORTS } from './caseViewports';
import { hat } from './navControls';
import { touchDown } from './touch';
import { decodePng, type Rgba } from './paintCheck';
import { JOG_FULL_PX } from '../src/components/display/casePose';

/**
 * CASE-BLANK-RETURN: a figure that left the view and comes back is a new element, and its picture is asked for again once the
 * browser has dropped it (the service worker answers no-store, so it is read from the worker each time). Where it is
 * still not in after a short wait, the figure stands as its plate until it is, never as an empty place. Every picture the wall
 * opened with is dropped (a garbage collection, what a phone short of memory does by itself), and each second request held for
 * as long as the test looks. That a return from the worker's store shows no plate: e2e/screens/case-memory.
 */

// the app's service worker would answer the pictures itself, round the route below
test.use({ serviceWorkers: 'block', hasTouch: true, isMobile: true, deviceScaleFactor: 1 });

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'runs in the chromium project');
});

const PANEL = CASE_VIEWPORTS.find((v) => v.name === 'fold8-open-rotated')!;
/** The least share of a figure's box that must differ from the case without its figures: a plate or a picture is far over it. */
const DRAWN_SHARE = 0.1;

const ids = (page: Page) => page.locator('button.cab-figure').evaluateAll((bs) => bs.map((b) => (b as HTMLElement).dataset.figureId!));
const cameraX = async (page: Page) => (JSON.parse((await page.locator('.cabinet-scene').getAttribute('data-camera'))!) as { x: number }).x;

/** The jog held at full reach until the eye stops at the wall's end. */
async function jogToEnd(page: Page, dir: 1 | -1) {
  const b = (await hat(page).boundingBox())!;
  const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  const thumb = await touchDown(page, at.x, at.y);
  await thumb.to(at.x + dir * JOG_FULL_PX, at.y, 6, 16);
  // stopped: the same x ten drawn frames and 500 ms on (a loaded host can draw none for seconds, and answer reads meanwhile)
  let last = NaN;
  await expect
    .poll(
      async () => {
        await page.evaluate(
          () =>
            new Promise<void>((resolve) => {
              const t0 = performance.now();
              let n = 0;
              const onFrame = () => (++n >= 10 && performance.now() - t0 >= 500 ? resolve() : void requestAnimationFrame(onFrame));
              requestAnimationFrame(onFrame);
            }),
        );
        const x = await cameraX(page);
        const stopped = x === last;
        last = x;
        return stopped;
      },
      { intervals: [0], timeout: 60_000 },
    )
    .toBe(true);
  await thumb.end();
  await page.waitForTimeout(500);
}

/** The share of `box` in which two pictures of the page differ. */
function differing(a: Rgba, b: Rgba, box: { x0: number; y0: number; x1: number; y1: number }): number {
  let off = 0;
  for (let y = box.y0; y < box.y1; y++)
    for (let x = box.x0; x < box.x1; x++) {
      const o = (y * a.width + x) * 4;
      if (Math.abs(a.data[o] - b.data[o]) + Math.abs(a.data[o + 1] - b.data[o + 1]) + Math.abs(a.data[o + 2] - b.data[o + 2]) > 12) off++;
    }
  return off / ((box.x1 - box.x0) * (box.y1 - box.y0));
}

/** For each figure wholly in the frame, what share of its box is drawn by it: the page as it is against the page without its figures. */
async function drawnShares(page: Page): Promise<Map<string, number>> {
  const boxes = await page.evaluate(() => {
    const f = document.querySelector('.cabinet-scene__frame')!.getBoundingClientRect();
    return [...document.querySelectorAll<HTMLElement>('button.cab-figure')].flatMap((b) => {
      const r = b.getBoundingClientRect();
      if (r.left < f.left || r.right > f.right || r.top < f.top || r.bottom > f.bottom) return [];
      return [{ id: b.dataset.figureId!, x0: Math.ceil(r.left), y0: Math.ceil(r.top), x1: Math.floor(r.right), y1: Math.floor(r.bottom) }];
    });
  });
  const on = decodePng(await page.screenshot());
  await page.evaluate(() => document.querySelectorAll<HTMLElement>('button.cab-figure').forEach((b) => (b.style.opacity = '0')));
  await page.waitForTimeout(200);
  const off = decodePng(await page.screenshot());
  await page.evaluate(() => document.querySelectorAll<HTMLElement>('button.cab-figure').forEach((b) => (b.style.opacity = '')));
  await page.waitForTimeout(200);
  return new Map(boxes.map((b) => [b.id, differing(on, off, b)]));
}

for (const [art, branch] of [
  ['cutout', ''],
  ['masked', '&fxbranch=masked'],
] as const) {
  test(`a ${art} figure shown before is never an empty place while its picture is fetched again`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.addInitScript(() => {
      localStorage.setItem('onboarding_complete', '1');
      localStorage.setItem('fc-fixture-mode', 'on');
    });
    await page.setViewportSize({ width: PANEL.width, height: PANEL.height });
    await page.goto(`/?layout=case&fx=40&fxuniq=1${branch}`);
    await page.waitForSelector('button.cab-figure');
    await expect(page.locator('#pre-splash')).toHaveCount(0, { timeout: 30_000 });
    await expect(page.locator('button.cab-figure:not([data-grounded="1"])')).toHaveCount(0, { timeout: 30_000 });
    await page.waitForLoadState('networkidle');
    // the far end first, then the start: the wall is walked once with every picture in, so each was shown
    await jogToEnd(page, 1);
    await jogToEnd(page, -1);
    await page.waitForLoadState('networkidle');
    const shown = new Set(await ids(page));
    const x = await cameraX(page);
    const before = await drawnShares(page);
    expect(before.size, 'figures wholly in the frame').toBeGreaterThan(5);
    expect(Math.min(...before.values()), 'every one drawn').toBeGreaterThan(DRAWN_SHARE);

    await jogToEnd(page, 1);
    expect((await ids(page)).filter((id) => shown.has(id)), 'all of them left the view').toEqual([]);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('HeapProfiler.collectGarbage');

    const held: Route[] = [];
    let holding = true;
    const ended = new Set<string>();
    page.on('requestfailed', (r) => ended.add(r.url()));
    await page.route(/\.(png|jpe?g|webp)(\?|$)/, (route) => {
      if (!holding) return route.fallback();
      held.push(route);
    });
    await jogToEnd(page, -1);
    // the eye stops within a jog's step of the wall's end: a cabinet at the frame's edge may be wholly in it one time only
    expect(Math.abs((await cameraX(page)) - x), 'back where it stood, mm').toBeLessThan(200);
    const back = await drawnShares(page);
    const empty = [...back].filter(([, share]) => share < DRAWN_SHARE).map(([id]) => id);
    console.log(`CASE-RETURN ${art}: in frame ${back.size}, requests held ${held.length}, empty places ${empty.length}`);
    expect(held.length, 'pictures asked for again').toBeGreaterThan(5);
    const both = [...before.keys()].filter((id) => back.has(id));
    expect(both.length, 'figures in the frame both times').toBeGreaterThan(5);
    expect(empty, 'figures shown before, now an empty place').toEqual([]);
    // a masked figure passed on the way ended its requests as it left: those still open are of the figures that stand
    if (art === 'masked') {
      const standing = new Set(
        await page.locator('.cab-figure__art--masked').evaluateAll((els) => els.flatMap((e) => [(e as HTMLElement).dataset.imageUrl!, (e as HTMLElement).dataset.maskUrl!].map((u) => new URL(u, location.href).href))),
      );
      const asked = held.map((route) => route.request().url());
      const open = asked.filter((url) => !ended.has(url));
      console.log(`CASE-RETURN ${art}: requests ended ${asked.length - open.length}, open ${open.length}, pictures standing ${standing.size}`);
      expect(asked.filter((url) => !standing.has(url)).length, 'pictures asked for, their figures passed').toBeGreaterThan(5);
      expect(open.filter((url) => !standing.has(url)), 'requests still open for figures that left the view').toEqual([]);
    }

    // the pictures come in: no plate is left, and each figure is drawn (not compared with before: the eye stands a little off)
    holding = false;
    await Promise.all(held.map((route) => route.fallback()));
    await expect(page.locator('.cab-figure__plate')).toHaveCount(0, { timeout: 15_000 });
    await page.waitForLoadState('networkidle');
    const after = await drawnShares(page);
    expect(both.filter((id) => !(after.get(id)! > DRAWN_SHARE)), 'figures not drawn once their pictures are in').toEqual([]);
  });
}
