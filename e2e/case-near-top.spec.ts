import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { FOLD8_DPR, SHOT_VIEWPORTS } from './caseViewports';
import { touchFingers } from './touch';
import { centreOf, depth } from './navControls';
import { DEPTH_FULL_PX } from '../src/components/display/caseDepth';
import { JOG_MAX_STEP_MS } from '../src/components/display/casePose';

/**
 * NEAR-STOP (Ross 12-19: "Top shelf: I think I am not able to depth move nearly close enough"), in Chromium at the
 * Fold8's cover as the installed app fills it (444 x 701 at DPR 2.8125), on the mixed wall (KLINGSBO, DETOLF, open rack):
 * Go to on the rack's top, then the Z rail held forward 3 s. The wall check counted only the cabinet's front, so above a
 * top the rail stopped some 365 mm out; the top board now counts too, and the rail reaches the furniture margin (100 mm
 * off the rack) with the top's figures still in the frame.
 */

test.use({ hasTouch: true, isMobile: true, deviceScaleFactor: FOLD8_DPR });

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'runs in the chromium project');
});

const COVER_FULL = SHOT_VIEWPORTS.find((v) => v.name === 'fold8-cover-full')!;
const MIXED = 'ikea-klingsbo+ikea-detolf+open-steel-rack';
/** The open rack's place on the mixed wall. */
const RACK = 2;

const settle = (page: Page, ms = 300) => page.evaluate((m) => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, m)))), ms);

/** `ms` and as many frames as a drive counts in `ms` (a loaded runner's frames come far apart): case-depth-rocker's. */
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

/** The figures whose box meets the case's frame (case-room-empty's count). */
const figuresInFrame = (page: Page) =>
  page.evaluate(() => {
    const host = document.querySelector<HTMLElement>('.cabinet-scene')!;
    const frame = document.querySelector<HTMLElement>('.cabinet-scene__frame')!.getBoundingClientRect();
    return Array.from(host.querySelectorAll('button.cab-figure')).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.right > frame.left && r.left < frame.right && r.bottom > frame.top && r.top < frame.bottom;
    }).length;
  });

test('NEAR-STOP fold8-cover 444x701: Go to on the rack\'s top, the Z rail forward 3 s reaches the margin, the top\'s figures in the frame', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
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
  const [, , rackTop, , rackFront] = boxes[RACK];
  // Go to on the rack's topmost figure (data-order: each cabinet's figures, its top first), as goToFirstFigure does
  const order = JSON.parse((await host.getAttribute('data-order'))!) as string[][];
  const id = order[RACK][0];
  expect(id, 'a figure on the rack to go to').toBeTruthy();
  const opened = await host.getAttribute('data-camera');
  await host.locator(`button.cab-figure[data-figure-id="${id}"]`).first().dispatchEvent('click');
  const goTo = page.getByRole('button', { name: 'Go to' }).first();
  await goTo.scrollIntoViewIfNeeded();
  await goTo.click();
  await expect(page.locator('.figure-viewer-sheet, .detail-pane')).toHaveCount(0);
  await expect.poll(async () => host.getAttribute('data-camera'), { message: 'Go to moved the camera' }).not.toBe(opened);
  await settle(page, 500);
  const c0 = await cameraOf(page);
  expect(c0.y, 'Go to stood the eye above the rack\'s top').toBeGreaterThan(rackTop);
  expect(c0.z, 'from further out than the margin').toBeGreaterThan(rackFront + 200);

  const f = await touchFingers(page);
  const at = await centreOf(depth(page));
  await f.down(1, at.x, at.y);
  await f.to(1, at.x, at.y - DEPTH_FULL_PX, 6);
  await hold(page, 3000);
  const held = await host.getAttribute('data-dolly-held');
  await f.up(1);
  await settle(page, 500);
  const c1 = await cameraOf(page);
  const figures = await figuresInFrame(page);
  const path = testInfo.outputPath('near-top.png');
  await page.screenshot({ path });
  await testInfo.attach('near-top', { path, contentType: 'image/png' });
  console.log(`case-near-top ${JSON.stringify({ from: c0, to: c1, held, figures, rackTop, rackFront })}`);
  expect(c1.z, 'the rail reached the furniture margin (100 mm off the rack)').toBeLessThanOrEqual(rackFront + 101);
  expect(held, 'the furniture, not the wall check, holds it').toBe('room');
  expect([c1.x, c1.y], 'only the depth moved').toEqual([c0.x, c0.y]);
  expect(figures, 'the top\'s figures are in the frame').toBeGreaterThan(0);
});
