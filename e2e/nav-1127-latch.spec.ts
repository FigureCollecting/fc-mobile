import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { CASE_VIEWPORTS, FOLD8_DPR, SHOT_VIEWPORTS } from './caseViewports';
import { touchDown, touchFingers, touchPinch, touchTap } from './touch';
import { centreOf, depth, eye, hat, latch } from './navControls';
import { lookDown } from './sceneLook';
import { DEPTH_FULL_PX } from '../src/components/display/caseDepth';
import { JOG_MAX_STEP_MS, SPRING_MS } from '../src/components/display/casePose';
import { LATCH_CLEAR_PX, NAV_OPACITY, NAV_REFUSED } from '../src/components/display/navTuning';

/**
 * NAV-1127 N2 (Ross 11-27), in Chromium at the Fold8's panels through its own touch pipeline (CDP touches), and on a
 * mouse-only desktop: the temporary depth latch on the hat's lower-left shoulder. Pressed and slid onto the hat, the hat's
 * dy drives depth (up = closer) and x stays put to the mm; the left rail's shape is drawn over the dial while it is held;
 * the release (or a cancel) restores the mode latched before; the Z rail already held refuses it with a visible cue; a
 * tap on it does nothing; its hit area clears the case tabs, the Reset chip and the scene's top on six viewports.
 * Acceptance 1-7 of the B1a brief, named below.
 */

test.use({ hasTouch: true, isMobile: true, deviceScaleFactor: FOLD8_DPR });
test.describe.configure({ mode: 'parallel' });

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'runs in the chromium project');
});

const COVER = CASE_VIEWPORTS.find((v) => v.name === 'fold8-cover')!;
const OPEN = CASE_VIEWPORTS.find((v) => v.name === 'fold8-open')!;
const DESKTOP = SHOT_VIEWPORTS.find((v) => v.name === 'desktop')!;
const DEG = Math.PI / 180;

const settle = (page: Page, ms = 300) => page.evaluate((m) => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, m)))), ms);
/** `ms` and as many frames as a drive counts in `ms` (a loaded runner's frames come far apart). */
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
const frameBox = async (page: Page) => (await page.locator('.cabinet-scene__frame').boundingBox())!;
const overlay = (page: Page) => hat(page).locator('.nav-hat__zrail');

async function openCase(page: Page, size: { width: number; height: number }) {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('seeded') === '1') return;
    sessionStorage.setItem('seeded', '1');
    localStorage.setItem('onboarding_complete', '1');
    localStorage.setItem('fc-fixture-mode', 'on');
    localStorage.setItem('fc-case-prefs', JSON.stringify({ view: 'wall', clearanceMm: 0 }));
  });
  await page.setViewportSize({ width: size.width, height: size.height });
  await page.goto('/?layout=case&fx=40');
  await page.waitForSelector('button.cab-figure');
  await expect(page.locator('#pre-splash')).toHaveCount(0, { timeout: 30_000 });
  await expect(latch(page)).toHaveCount(1);
  await settle(page, 500);
}

/**
 * A finger pressed on the latch's bubble and slid onto the hat's centre: the hat holds a temporary depth from where it
 * came on. That is 11 to 13 px below the centre, so at the centre the finger already pushes up and the eye moves closer
 * for as long as it stays: a test that measures a pull down reads z once the finger is where the pull ends, not before
 * the slide. Returns the finger, held at the hat's centre.
 */
async function slideOn(page: Page) {
  const l = await centreOf(latch(page));
  const c = await centreOf(hat(page));
  const f = await touchDown(page, l.x, l.y);
  await f.to(c.x, c.y, 8, 16);
  await expect(hat(page)).toHaveAttribute('data-mode', 'depth');
  return { f, c };
}

for (const panel of [COVER, OPEN]) {
  test(`N2 acceptance 1 ${panel.name}: latch held, a drag up (and sideways) moves z closer; x and y unchanged to the mm; the overlay shows while held`, async ({ page }) => {
    await openCase(page, panel);
    const start = await cameraOf(page);
    await expect(overlay(page)).toHaveCount(0);
    const { f, c } = await slideOn(page);
    await expect(overlay(page)).toBeVisible();
    await expect(latch(page)).toHaveAttribute('data-held', '');
    // up, and sideways too: the sideways is ignored
    await f.to(c.x + 40, c.y - DEPTH_FULL_PX * 0.7, 6, 16);
    await hold(page, 700);
    const held = await cameraOf(page);
    // the knob moves up only
    const knob = await hat(page).evaluate((h) => ({ x: h.style.getPropertyValue('--hat-x'), y: Number(h.style.getPropertyValue('--hat-y')) }));
    await f.end();
    await settle(page);
    const end = await cameraOf(page);
    expect(Math.abs(held.x - start.x), 'x to the mm while held').toBeLessThan(1);
    expect(Math.abs(end.x - start.x), 'x to the mm after').toBeLessThan(1);
    expect(Math.abs(end.y - start.y), 'y to the mm').toBeLessThan(1);
    expect(end.z, 'up = closer').toBeLessThan(start.z - 50);
    expect(knob.x, 'the knob never moves sideways').toBe('');
    expect(knob.y, 'the knob up').toBeLessThan(-0.5);
    await expect(overlay(page)).toHaveCount(0);
  });
}

test('N2 acceptance 1: a drag down backs the eye away; N4: a depth start from a turned view faces front, x still to the mm', async ({ page }) => {
  test.setTimeout(60_000);
  await openCase(page, COVER);
  // turned by the scene's own Look (a right drag)
  const fr = await frameBox(page);
  const focal = (await cameraOf(page) as Cam & { focalPx: number }).focalPx;
  const at = { x: fr.x + fr.width / 2, y: fr.y + fr.height / 2 };
  const l = await lookDown(page, at.x, at.y);
  await l.to(at.x - focal * Math.tan(15 * DEG), at.y, 10, 16);
  await l.end();
  await settle(page, SPRING_MS + 300);
  const turned = await cameraOf(page);
  expect(Math.abs(turned.yaw) / DEG).toBeGreaterThan(5);
  const { f, c } = await slideOn(page);
  await f.to(c.x, c.y + DEPTH_FULL_PX * 0.7, 6, 16);
  // the finger is down there now: from here on the pull alone moves the eye, however long the slide took (see slideOn)
  const pulled = await cameraOf(page);
  await hold(page, SPRING_MS + 600);
  await f.end();
  await settle(page);
  const end = await cameraOf(page);
  // NAV-1218-W: from the opening the cover backs off only to the wall's height plus its margin (about 285 mm further),
  // and the drive eases into that limit, so a short pull backs less than it did toward the room's own end
  expect(end.z, 'down = back').toBeGreaterThan(pulled.z + 20);
  expect(end.z, 'never past the furthest back').toBeLessThanOrEqual(Number(await page.locator('.cabinet-scene').getAttribute('data-far-mm')) + 1);
  expect(Math.abs(end.x - turned.x), 'x to the mm').toBeLessThan(1);
  expect([end.yaw, end.pitch], 'faced front (N4)').toEqual([0, 0]);
});

test('N2 acceptance 2: the release restores Move; with Look latched it restores Look; the eye tapped meanwhile, the mode latched now', async ({ page }) => {
  test.setTimeout(60_000);
  await openCase(page, COVER);
  let s = await slideOn(page);
  await s.f.end();
  await settle(page);
  await expect(hat(page)).toHaveAttribute('data-mode', 'move');
  await expect(latch(page)).not.toHaveAttribute('data-held', '');
  // Look latched
  const e = await centreOf(eye(page));
  await touchTap(page, e.x, e.y);
  await expect(eye(page)).toHaveAttribute('aria-pressed', 'true');
  s = await slideOn(page);
  await s.f.end();
  await settle(page);
  await expect(hat(page)).toHaveAttribute('data-mode', 'look');
  await expect(eye(page)).toHaveAttribute('aria-pressed', 'true');
  // held, the eye tapped by the other thumb: the release gives the mode latched NOW (Move)
  const l = await centreOf(latch(page));
  const c = await centreOf(hat(page));
  const fingers = await touchFingers(page);
  await fingers.down(1, l.x, l.y);
  await fingers.to(1, c.x, c.y, 8, 16);
  await expect(hat(page)).toHaveAttribute('data-mode', 'depth');
  await fingers.down(2, e.x, e.y);
  await fingers.up(2);
  await expect(eye(page)).toHaveAttribute('aria-pressed', 'false');
  await expect(hat(page)).toHaveAttribute('data-mode', 'depth');
  await fingers.up(1);
  await expect(hat(page)).toHaveAttribute('data-mode', 'move');
});

test('N2 acceptance 3: the window blurred mid-hold restores the latched mode and stops the depth', async ({ page }) => {
  await openCase(page, COVER);
  const { f, c } = await slideOn(page);
  await f.to(c.x, c.y - DEPTH_FULL_PX * 0.7, 6, 16);
  await hold(page, 300);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(hat(page)).toHaveAttribute('data-mode', 'move');
  await settle(page);
  const stopped = await cameraOf(page);
  await hold(page, 400);
  expect((await cameraOf(page)).z, 'the depth stopped').toBe(stopped.z);
  await f.end();
  await expect(overlay(page)).toHaveCount(0);
});

test('N2 acceptance 4: the Z rail held, the latch is refused with the cue (refused colour, struck overlay); only the rail drives; the lift clears it', async ({ page }) => {
  test.setTimeout(60_000);
  await openCase(page, COVER);
  const r = await centreOf(depth(page));
  const l = await centreOf(latch(page));
  const c = await centreOf(hat(page));
  const fingers = await touchFingers(page);
  // the left thumb pushes the rail up (closer)
  await fingers.down(1, r.x, r.y);
  await fingers.to(1, r.x, r.y - DEPTH_FULL_PX * 0.6, 6, 16);
  await hold(page, 200);
  // the right thumb slides the latch on and pulls DOWN: were it not refused, it would back the eye away
  await fingers.down(2, l.x, l.y);
  await fingers.to(2, c.x, c.y, 8, 16);
  await fingers.to(2, c.x, c.y + DEPTH_FULL_PX * 0.9, 6, 16);
  await expect(hat(page)).toHaveAttribute('data-refused', '');
  const cue = await overlay(page).evaluate((o) => ({ color: getComputedStyle(o).color, struck: getComputedStyle(o, '::after').content }));
  const want = await page.evaluate(([hsl, a]) => {
    const p = document.createElement('p');
    p.style.color = `hsl(${hsl} / ${a})`;
    document.body.append(p);
    const c = getComputedStyle(p).color;
    p.remove();
    return c;
  }, [NAV_REFUSED, String(NAV_OPACITY.look)] as const);
  expect(cue.color, 'the refused colour').toBe(want);
  expect(cue.struck, 'struck through').toBe('""');
  const a = await cameraOf(page);
  await hold(page, 500);
  const b = await cameraOf(page);
  expect(b.z, 'still closer: the rail drives, the refused latch does not').toBeLessThan(a.z);
  await fingers.up(2);
  await expect(hat(page)).not.toHaveAttribute('data-refused', '');
  await expect(hat(page)).toHaveAttribute('data-mode', 'move');
  await fingers.up(1);
});

// chal SHOULD-1 (probe B1b): the latch's finger holds a slow approach still; a second finger dragged down on the hat never
// takes the depth (a hijack would back the eye away at full rate)
test('N2 acceptance 5: a second finger dragged down on the hat during a latch drive: the approach goes on, the knob still shows the latch finger', async ({ page }) => {
  await openCase(page, COVER);
  const l = await centreOf(latch(page));
  const c = await centreOf(hat(page));
  const fingers = await touchFingers(page);
  await fingers.down(1, l.x, l.y);
  await fingers.to(1, c.x, c.y, 8, 16);
  await expect(hat(page)).toHaveAttribute('data-mode', 'depth');
  // a slow approach: 8 px up, past the 3.6 px dead zone
  await fingers.to(1, c.x, c.y - 8, 4, 16);
  await settle(page, 300);
  const z0 = (await cameraOf(page)).z;
  await fingers.down(2, c.x + 24, c.y - 10);
  await fingers.to(2, c.x + 24, c.y + 30, 8, 16);
  await settle(page, 400);
  const z1 = (await cameraOf(page)).z;
  const knob = await hat(page).evaluate((h) => h.style.getPropertyValue('--hat-y'));
  await fingers.up(2);
  await fingers.up(1);
  await settle(page);
  expect(z1, 'still approaching: the second finger never drives the depth').toBeLessThan(z0);
  expect(Number(knob), 'the knob still shows the latch finger (up)').toBeLessThan(0);
  await expect(hat(page)).toHaveAttribute('data-mode', 'move');
});

test('N2 acceptance 5: a tap, and a still press, on the latch do nothing lasting', async ({ page }) => {
  await openCase(page, COVER);
  const start = await cameraOf(page);
  const l = await centreOf(latch(page));
  await touchTap(page, l.x, l.y);
  await settle(page);
  const f = await touchDown(page, l.x, l.y);
  await hold(page, 600);
  await f.end();
  await settle(page);
  await expect(hat(page)).toHaveAttribute('data-mode', 'move');
  await expect(eye(page)).toHaveAttribute('aria-pressed', 'false');
  await expect(latch(page)).not.toHaveAttribute('data-held', '');
  expect(await cameraOf(page)).toEqual(start);
  await expect(page.locator('.pswp, .detail-pane')).toHaveCount(0);
});

// --- acceptance 6: geometry on six viewports ---

type Rect = { x: number; y: number; width: number; height: number };
const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const gapOf = (a: Rect, b: Rect) => Math.hypot(Math.max(0, b.x - (a.x + a.width), a.x - (b.x + b.width)), Math.max(0, b.y - (a.y + a.height), a.y - (b.y + b.height)));

/** The latch's hit area's box (its ::before), in the viewport. */
const latchHit = (page: Page): Promise<Rect> =>
  latch(page).evaluate((b) => {
    const e = b.getBoundingClientRect();
    const s = getComputedStyle(b, '::before');
    return { x: e.x + parseFloat(s.left), y: e.y + parseFloat(s.top), width: parseFloat(s.width), height: parseFloat(s.height) };
  });

const whatAt = (page: Page, p: { x: number; y: number }) =>
  page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    return el?.closest('[data-nav="latch"]') ? 'latch' : el?.closest('[data-nav="eye"]') ? 'eye' : el?.closest('[data-nav="hat"]') ? 'hat' : el?.closest('[data-nav]') ? 'nav' : 'scene';
  }, p);

/** The latch, its hit area, the eye's clear of the tabs, the Reset chip's 48 px target (by LATCH_CLEAR_PX) and the scene's top. */
async function expectLatchClear(page: Page, what: string) {
  const reset = page.locator('.cabinet-scene__reset');
  await expect(reset, `${what}: Reset view shows once zoomed`).toBeVisible({ timeout: 5000 });
  const chip = (await reset.boundingBox())!;
  const target = { x: chip.x - 4, y: chip.y - 4, width: chip.width + 8, height: chip.height + 8 };
  const strip = (await page.locator('.case-tabs').boundingBox())!;
  const scene = (await page.locator('.cabinet-scene').boundingBox())!;
  const l = (await latch(page).boundingBox())!;
  const hit = await latchHit(page);
  const view = page.viewportSize()!;
  console.log(`NAV-LATCH-CLEAR ${what} latch ${JSON.stringify(l)} hit ${JSON.stringify(hit)} chip ${JSON.stringify(chip)} chip-gap ${gapOf(hit, target).toFixed(1)} tabs-gap ${(strip.y - (hit.y + hit.height)).toFixed(1)} top ${(hit.y - scene.y).toFixed(1)} left ${hit.x.toFixed(1)}`);
  for (const [name, b] of [['the latch', l], ['its hit area', hit]] as const) {
    expect(overlaps(b, target), `${what}: ${name} clear of Reset view`).toBe(false);
    expect(overlaps(b, strip), `${what}: ${name} clear of the case tabs`).toBe(false);
    expect(b.y, `${what}: ${name} under the scene's top`).toBeGreaterThanOrEqual(scene.y);
    expect(b.x, `${what}: ${name} inside the window`).toBeGreaterThanOrEqual(0);
    expect(b.x + b.width, `${what}: ${name} inside the window`).toBeLessThanOrEqual(view.width);
  }
  // out of a touch's adjustment reach of both its neighbours (Chromium retargets to a button within about 16 px)
  expect(gapOf(hit, target), `${what}: the chip's target LATCH_CLEAR_PX from the hit area`).toBeGreaterThanOrEqual(LATCH_CLEAR_PX - 0.5);
  expect(strip.y - (hit.y + hit.height), `${what}: the tabs 16 px below the hit area`).toBeGreaterThanOrEqual(LATCH_CLEAR_PX);
  // the eye and the latch never meet
  const eyeBox = (await eye(page).boundingBox())!;
  expect(overlaps(eyeBox, l), `${what}: the eye and the latch apart`).toBe(false);
  // what takes a touch: the bubble's centre is the latch's; straight in from it, 4 px inside the ring, the hat's
  const lc = { x: l.x + l.width / 2, y: l.y + l.height / 2 };
  const h = (await hat(page).boundingBox())!;
  const hc = { x: h.x + h.width / 2, y: h.y + h.height / 2 };
  const k = Math.hypot(lc.x - hc.x, lc.y - hc.y);
  const inRing = { x: hc.x + ((lc.x - hc.x) / k) * (h.width / 2 - 4), y: hc.y + ((lc.y - hc.y) / k) * (h.width / 2 - 4) };
  expect(await whatAt(page, lc), `${what}: the bubble's centre`).toBe('latch');
  expect(await whatAt(page, inRing), `${what}: 4 px inside the ring under it`).toBe('hat');
  expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)!.closest('.cabinet-scene__reset') !== null, { x: chip.x + chip.width / 2, y: chip.y + chip.height / 2 }), `${what}: Reset view still on top at its centre`).toBe(true);
}

async function pinch(page: Page) {
  const s = (await page.locator('.cabinet-scene').boundingBox())!;
  const m = { x: s.x + s.width / 2, y: s.y + s.height * 0.4 };
  await touchPinch(page, { x: m.x - 20, y: m.y }, { x: m.x + 20, y: m.y }, { x: m.x - 60, y: m.y }, { x: m.x + 60, y: m.y });
  await settle(page);
}

for (const panel of CASE_VIEWPORTS) {
  test(`N2 acceptance 6 ${panel.name}: the latch and its hit area clear of the tabs, the Reset chip (by LATCH_CLEAR_PX), the scene's top and the eye; the bubble is the latch's, the ring the hat's`, async ({ page }) => {
    await openCase(page, panel);
    await pinch(page);
    await expectLatchClear(page, panel.name);
  });
}

test('N2 acceptance 6 fold8-cover, touch adjustment: broad and narrow touches just inside the hit area\'s bottom and left edges go to the latch; just past them, on the tabs and the chip, never', async ({ page }) => {
  test.setTimeout(90_000);
  await page.addInitScript(() => {
    const w = window as unknown as { __ev: string[] };
    w.__ev = [];
    document.addEventListener('pointerdown', (e) => {
      const el = e.target as Element | null;
      w.__ev.push(el?.closest?.('[data-nav]')?.getAttribute('data-nav') ?? (el?.closest?.('.case-tabs') ? 'tabs' : el?.closest?.('.cabinet-scene__reset') ? 'chip' : 'scene'));
    }, true);
  });
  await openCase(page, COVER);
  await pinch(page);
  const cdp = await page.context().newCDPSession(page);
  const hit = await latchHit(page);
  const strip = (await page.locator('.case-tabs').boundingBox())!;
  const chip = (await page.locator('.cabinet-scene__reset').boundingBox())!;
  // the hit area's lowest and leftmost points (its polygon, sampled through the page's own hit test)
  const edge = await page.evaluate((b) => {
    const isLatch = (x: number, y: number) => document.elementFromPoint(x, y)?.closest('[data-nav="latch"]') != null;
    let low = { x: 0, y: -1 };
    let left = { x: Infinity, y: 0 };
    for (let x = b.x; x <= b.x + b.width; x += 1) for (let y = b.y; y <= b.y + b.height; y += 1) {
      if (!isLatch(x, y)) continue;
      if (y > low.y) low = { x, y };
      if (x < left.x) left = { x, y };
    }
    return { low, left };
  }, hit);
  const probes: [string, { x: number; y: number }, (got: string) => boolean][] = [
    ['2 px inside the bottom edge', { x: edge.low.x, y: edge.low.y - 2 }, (g) => g === 'latch'],
    ['2 px inside the left edge', { x: edge.left.x + 2, y: edge.left.y }, (g) => g === 'latch'],
    ['2 px into the tabs strip under it', { x: edge.low.x, y: strip.y + 2 }, (g) => g !== 'latch'],
    ['2 px inside the chip\'s right edge', { x: chip.x + chip.width - 2, y: chip.y + chip.height / 2 }, (g) => g !== 'latch'],
  ];
  for (const radius of [1, 20]) {
    for (const [name, p, ok] of probes) {
      await page.evaluate(() => ((window as unknown as { __ev: string[] }).__ev.length = 0));
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: p.x, y: p.y, radiusX: radius, radiusY: radius }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await settle(page, 350);
      const ev = await page.evaluate(() => (window as unknown as { __ev: string[] }).__ev);
      console.log(`NAV-LATCH-ADJUST radius ${radius} ${name} at ${p.x.toFixed(1)},${p.y.toFixed(1)}: ${ev.join(',')}`);
      expect(ev.length, `radius ${radius}, ${name}: one pointerdown`).toBe(1);
      expect(ok(ev[0]), `radius ${radius}, ${name}: went to ${ev[0]}`).toBe(true);
      // a tap on the chip resets the zoom: zoom again for the next probe
      if (!(await page.locator('.cabinet-scene__reset').isVisible())) await pinch(page);
      await expect(hat(page)).toHaveAttribute('data-mode', 'move');
    }
  }
});

test.describe('a mouse-only desktop', () => {
  test.use({ hasTouch: false, isMobile: false, deviceScaleFactor: 1 });

  test('N2 acceptance 6 desktop: drawn smaller, the latch clear of the tabs, the Reset chip and the scene\'s top; a mouse slide from it drives depth, x to the mm', async ({ page }) => {
    await openCase(page, DESKTOP);
    const f = await frameBox(page);
    await page.mouse.move(f.x + f.width / 2, f.y + f.height * 0.4);
    await page.mouse.wheel(0, -300);
    await settle(page, 600);
    await expectLatchClear(page, 'desktop');
    // the chip's own tap: unzoomed again, then the mouse slide
    await page.locator('.cabinet-scene__reset').click();
    await settle(page, 400);
    const start = await cameraOf(page);
    const l = await centreOf(latch(page));
    const c = await centreOf(hat(page));
    await page.mouse.move(l.x, l.y);
    await page.mouse.down();
    await page.mouse.move(c.x, c.y, { steps: 8 });
    await expect(hat(page)).toHaveAttribute('data-mode', 'depth');
    await page.mouse.move(c.x + 30, c.y - DEPTH_FULL_PX * 0.7, { steps: 6 });
    await hold(page, 600);
    await page.mouse.up();
    await settle(page);
    const end = await cameraOf(page);
    expect(Math.abs(end.x - start.x)).toBeLessThan(1);
    expect(end.z).toBeLessThan(start.z - 30);
    await expect(hat(page)).toHaveAttribute('data-mode', 'move');
  });
});
