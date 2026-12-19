import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { depth } from './navControls';

/**
 * NAV-1218-W (Ross 12-18, WALLDIST): the eye backs away from the wall no further than the wall's height plus a margin
 * (portrait) or 5 m of width (wide landscape), never nearer than the opening view. In Chromium, fixture mode, the default
 * KLINGSBO wall and 8 ft ceiling: the Z rail held full back for 5 s ends at d_max (within 1 mm), every animation frame
 * as far as the last or further and never past it; the far cue shows while it is held there and goes on the release;
 * a fold (443x558 -> 870x475 -> back) works d_max out again without moving the eye; the View card says the limit here.
 * The d_max values are P1's (~/tmp/nav-w/PREMISE.md: measured here, worked out by an independent script).
 */

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'runs in the chromium project');
});

const SIZES = [
  // the height binds
  { name: 'Fold8 cover 443x558', width: 443, height: 558, far: 2360.918, open: 2075.7 },
  // the opening view binds: the opening already shows more than 5 m of the wall
  { name: 'desktop 1536x730', width: 1536, height: 730, far: 3595.262, open: 3595.262 },
];

const settle = (page: Page, ms = 300) => page.evaluate((m) => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, m)))), ms);
const z = async (page: Page) => (JSON.parse((await page.locator('.cabinet-scene').getAttribute('data-camera'))!) as { z: number }).z;
const farMm = async (page: Page) => Number(await page.locator('.cabinet-scene').getAttribute('data-far-mm'));
const cue = (page: Page) => page.locator('.cabinet-scene__far-cue');

async function open(page: Page, size: { width: number; height: number }) {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('seeded') === '1') return;
    sessionStorage.setItem('seeded', '1');
    localStorage.setItem('onboarding_complete', '1');
    localStorage.setItem('fc-fixture-mode', 'on');
  });
  await page.setViewportSize(size);
  await page.goto('/?layout=case&fx=40');
  await page.waitForSelector('button.cab-figure');
  await expect(page.locator('#pre-splash')).toHaveCount(0, { timeout: 30_000 });
  await settle(page, 800);
}

/** Every animation frame's eye z, from now until stopLog. */
const startLog = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __z: number[]; __zOn: boolean };
    w.__z = [];
    w.__zOn = true;
    const host = document.querySelector<HTMLElement>('.cabinet-scene')!;
    const tick = () => {
      if (!w.__zOn) return;
      w.__z.push((JSON.parse(host.dataset.camera!) as { z: number }).z);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
const stopLog = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __z: number[]; __zOn: boolean };
    w.__zOn = false;
    return w.__z;
  });

/** The Z rail pressed and pulled full back (down), held; returns the release. */
async function holdBack(page: Page) {
  const b = (await depth(page).boundingBox())!;
  const [cx, cy] = [b.x + b.width / 2, b.y + b.height / 2];
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx, cy + 60, { steps: 4 });
  return () => page.mouse.up();
}

for (const size of SIZES) {
  test(`NAV-1218-W ${size.name}: the Z rail held full back 5 s ends at d_max, monotone, never past it; the far cue shows there`, async ({ page }) => {
    await open(page, size);
    expect(await farMm(page)).toBeCloseTo(size.far, 1);
    const z0 = await z(page);
    expect(z0).toBeCloseTo(size.open, 0);
    await expect(cue(page)).toBeHidden();
    await startLog(page);
    const release = await holdBack(page);
    await page.waitForTimeout(5000);
    await expect(cue(page)).toBeVisible();
    const zs = await stopLog(page);
    await release();
    await settle(page);
    await expect(cue(page)).toBeHidden();
    // the drive ran for the whole hold, and got to the limit
    expect(zs.length, 'animation frames logged').toBeGreaterThan(100);
    expect(zs[zs.length - 1]).toBeGreaterThan(size.far - 1);
    for (let i = 1; i < zs.length; i++) {
      expect(zs[i], `frame ${i}`).toBeGreaterThanOrEqual(zs[i - 1]);
      expect(zs[i], `frame ${i}`).toBeLessThanOrEqual(size.far + 1);
    }
    // where it stopped, after the release too
    expect(await z(page)).toBeLessThanOrEqual(size.far + 1);
  });
}

type Box = { x: number; y: number; width: number; height: number };
const overlapPx2 = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

// The far cue is drawn clear of every floating control (the Z rail, the hat, its eye and its depth latch): 0 px2 of
// overlap while it shows, on the narrowest phone, the repo's phone and Fold sizes, the Fold's open browser and the cover
// held sideways (the shortest scene).
for (const size of [
  { width: 360, height: 640 },
  { width: 412, height: 915 },
  { width: 443, height: 558 },
  { width: 870, height: 475 },
  { width: 616, height: 357 },
]) {
  test(`NAV-1218-W ${size.width}x${size.height}: the far cue overlaps no floating control`, async ({ page }) => {
    await open(page, size);
    const release = await holdBack(page);
    await expect(cue(page)).toBeVisible({ timeout: 6000 });
    const cueBox = (await cue(page).boundingBox())!;
    const parts = page.locator('[data-nav]');
    const hits: string[] = [];
    for (let i = 0; i < (await parts.count()); i++) {
      const part = parts.nth(i);
      if (!(await part.isVisible())) continue;
      const o = overlapPx2(cueBox, (await part.boundingBox())!);
      if (o > 0) hits.push(`${await part.getAttribute('data-nav')} ${o.toFixed(0)} px2`);
    }
    const scene = (await page.locator('.cabinet-scene').boundingBox())!;
    await release();
    expect(hits, `cue ${JSON.stringify(cueBox)}`).toEqual([]);
    // still wholly in the scene, in its lower half (never at the top)
    expect(cueBox.x).toBeGreaterThanOrEqual(scene.x);
    expect(cueBox.x + cueBox.width).toBeLessThanOrEqual(scene.x + scene.width);
    expect(cueBox.y).toBeGreaterThan(scene.y + scene.height / 2);
    expect(cueBox.y + cueBox.height).toBeLessThanOrEqual(scene.y + scene.height);
  });
}

test('NAV-1218-W: a fold works d_max out again and never moves the eye; the View card says the limit here', async ({ page }) => {
  await open(page, { width: 443, height: 558 });
  const release = await holdBack(page);
  await page.waitForTimeout(4000);
  await release();
  await settle(page);
  const at = await z(page);
  expect(at).toBeGreaterThan(2360.918 - 1);
  // unfolded (the browser's 870x475): the opening view binds there, further than the eye stands
  await page.setViewportSize({ width: 870, height: 475 });
  await settle(page, 600);
  expect(await farMm(page)).toBeCloseTo(3696.348, 1);
  expect(await z(page)).toBe(at);
  // folded again
  await page.setViewportSize({ width: 443, height: 558 });
  await settle(page, 600);
  expect(await farMm(page)).toBeCloseTo(2360.918, 1);
  expect(await z(page)).toBe(at);
  // the View card: the setting at 5 m, the 2.4 m in force on this screen
  await page.getByRole('button', { name: 'View', exact: true }).click();
  await expect(page.getByLabel('Furthest back (m)')).toHaveValue('5');
  await expect(page.getByText('here: 2.4 m')).toBeVisible();
});
