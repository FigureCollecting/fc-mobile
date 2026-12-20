import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { FOLD8_DPR, SHOT_VIEWPORTS } from './caseViewports';
import { touchFingers } from './touch';
import { centreOf, depth, hat } from './navControls';
import { DEPTH_FULL_PX } from '../src/components/display/caseDepth';
import { JOG_FULL_PX, JOG_MAX_STEP_MS } from '../src/components/display/casePose';

// CHALLENGER e2e probe (NEAR-STOP round 1): on the mixed wall at the Fold8 cover (444x701, DPR 2.8125), Go to on the
// DETOLF's top, the hat trucks the eye to the DETOLF's rack side and raises it a little, then the Z rail forward 3 s. The
// unit promised the rail stops in front of the cabinets above a top (z > 0). Logs every attempt; asserts min end z > 0.

test.use({ hasTouch: true, isMobile: true, deviceScaleFactor: FOLD8_DPR });
test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'runs in the chromium project');
});

const COVER_FULL = SHOT_VIEWPORTS.find((v) => v.name === 'fold8-cover-full')!;
const MIXED = 'ikea-klingsbo+ikea-detolf+open-steel-rack';
const DETOLF = 1;
const settle = (page: Page, ms = 300) => page.evaluate((m) => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, m)))), ms);
const hold = (page: Page, ms: number) =>
  page.evaluate(
    ({ ms, frames }) =>
      new Promise<void>((resolve) => {
        const t0 = performance.now();
        let n = 0;
        const onFrame = () => (++n >= frames && performance.now() - t0 >= ms ? resolve() : void requestAnimationFrame(onFrame));
        requestAnimationFrame(onFrame);
      }),
    { ms, frames: Math.ceil(ms / JOG_MAX_STEP_MS) },
  );
type Cam = { x: number; y: number; z: number; yaw: number; pitch: number };
const cameraOf = async (page: Page) => JSON.parse((await page.locator('.cabinet-scene').getAttribute('data-camera'))!) as Cam;

test('CHAL fold8-cover-full: Go to on the mixed wall DETOLF top, hat to its rack side and up a little, Z rail forward: stops in front', async ({ page }, testInfo) => {
  test.setTimeout(300_000);
  await page.addInitScript((pattern) => {
    if (sessionStorage.getItem('seeded') === '1') return;
    sessionStorage.setItem('seeded', '1');
    localStorage.setItem('onboarding_complete', '1');
    localStorage.setItem('fc-fixture-mode', 'on');
    localStorage.setItem('fc-case-prefs', JSON.stringify({ view: 'wall', pattern, clearanceMm: 0 }));
  }, MIXED);
  await page.setViewportSize({ width: COVER_FULL.width, height: COVER_FULL.height });
  await page.goto('/?layout=case&fx=622');
  await page.waitForSelector('button.cab-figure');
  await expect(page.locator('#pre-splash')).toHaveCount(0, { timeout: 30_000 });
  await settle(page, 1000);
  const host = page.locator('.cabinet-scene');
  const boxes = JSON.parse((await host.getAttribute('data-wall'))!) as number[][];
  const [dx0, dx1, dTop] = boxes[DETOLF];
  const order = JSON.parse((await host.getAttribute('data-order'))!) as string[][];
  const id = order[DETOLF][0];
  await host.locator(`button.cab-figure[data-figure-id="${id}"]`).first().dispatchEvent('click');
  const goTo = page.getByRole('button', { name: 'Go to' }).first();
  await goTo.scrollIntoViewIfNeeded();
  await goTo.click();
  await expect(page.locator('.figure-viewer-sheet, .detail-pane')).toHaveCount(0);
  await settle(page, 800);
  const c0 = await cameraOf(page);
  const f = await touchFingers(page);
  const h = await centreOf(hat(page));
  const r = await centreOf(depth(page));
  // the hat, thumb right, until the eye stands over the DETOLF's rack side
  const xTarget = dx0 + 300;
  if ((await cameraOf(page)).x < xTarget) {
    await f.down(1, h.x, h.y);
    await f.to(1, h.x + JOG_FULL_PX / 4, h.y, 6);
    await expect.poll(async () => (await cameraOf(page)).x, { intervals: [16], timeout: 30_000 }).toBeGreaterThanOrEqual(xTarget);
    await f.up(1);
    await settle(page, 300);
  }
  const results: unknown[] = [];
  let minZ = Infinity;
  for (const target of [400, 415, 430, 445, 460]) {
    // back out first so every push starts from the far side
    await f.down(2, r.x, r.y);
    await f.to(2, r.x, r.y + DEPTH_FULL_PX, 6);
    await expect.poll(async () => (await cameraOf(page)).z, { intervals: [50], timeout: 20_000 }).toBeGreaterThanOrEqual(900);
    await f.up(2);
    await settle(page, 200);
    // the hat, thumb up, until the eye is `target` over the DETOLF's top
    if ((await cameraOf(page)).y < dTop + target) {
      await f.down(1, h.x, h.y);
      await f.to(1, h.x, h.y - JOG_FULL_PX / 4, 6);
      await expect.poll(async () => (await cameraOf(page)).y, { intervals: [16], timeout: 20_000 }).toBeGreaterThanOrEqual(dTop + target);
      await f.up(1);
      await settle(page, 300);
    }
    const before = await cameraOf(page);
    await f.down(2, r.x, r.y);
    await f.to(2, r.x, r.y - DEPTH_FULL_PX, 6);
    await hold(page, 3000);
    const held = await host.getAttribute('data-dolly-held');
    await f.up(2);
    await settle(page, 400);
    const after = await cameraOf(page);
    minZ = Math.min(minZ, after.z);
    results.push({ target, x: Math.round(before.x * 10) / 10, dyBoard: Math.round((before.y - dTop) * 10) / 10, from: Math.round(before.z), to: Math.round(after.z * 10) / 10, held });
    if (after.z < 0) {
      const path = testInfo.outputPath(`over-${target}.png`);
      await page.screenshot({ path });
      await testInfo.attach(`over-${target}`, { path, contentType: 'image/png' });
    }
  }
  console.log(`chal-detolf ${JSON.stringify({ go: c0, detolf: [dx0, dx1, dTop], results })}`);
  expect(minZ, 'the rail stopped in front of the fronts\' plane every time').toBeGreaterThan(0);
});
