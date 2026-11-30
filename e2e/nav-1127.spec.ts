import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { CASE_VIEWPORTS, FOLD8_DPR, SHOT_VIEWPORTS } from './caseViewports';
import { mouseDoubleClick, touchDoubleTap, touchDown, touchFingers, touchPinch, touchTap } from './touch';
import { centreOf, depth, eye, hat, orb } from './navControls';
import { lookDown } from './sceneLook';
import { JOG_FULL_PX, JOG_MAX_STEP_MS, SPRING_MS } from '../src/components/display/casePose';
import { HAT_DOUBLE_TAP, NAV_HINT, THUMB_EDGE_PX } from '../src/components/display/navTuning';

/**
 * NAV-1127 unit A (Ross 11-27), in Chromium at the Fold8 cover through its own touch pipeline (CDP touches) and on a
 * mouse-only desktop:
 * - N1/N3 (a): a double-tap on the hat's centre resets the view: unzoomed (k 1) and front-facing (yaw 0, pitch 0), the
 *   eye where it stands; the mode and the eye's latch unchanged; with the orb ON and a tilt held, it stays reset.
 * - (b) a double-tap on the ring (8 px inside its edge) resets nothing.
 * - (c) the reset with the left thumb holding Z: front now, the dolly straight ahead, and the lift keeps it.
 * - N4 (d) a hat Move from a turned, zoomed view: 1x at once, front-facing within SPRING_MS, z constant while x moves.
 * - (e) R2: a Z start under a held hat Look keeps the Look.
 * - (f) R4: the Reset view chip, zoomed and turned: 1x and front-facing.
 * - (g) the hint: after NAV_HINT.afterMs zoomed, never during a drag, at most NAV_HINT.times (a reload remembers).
 * - N7 (h): the hat's centre JOG_FULL_PX + THUMB_EDGE_PX in from the right on six viewports; the eye, the chip, the hint
 *   and the tabs clear of each other; a right drag of JOG_FULL_PX moves the camera as fast as a left one.
 */

test.describe.configure({ mode: 'parallel' });

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'runs in the chromium project');
});

const COVER = CASE_VIEWPORTS.find((v) => v.name === 'fold8-cover')!;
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
const zoomK = async (page: Page) => (JSON.parse((await page.locator('.cabinet-scene').getAttribute('data-zoom'))!) as { k: number }).k;
const frameBox = async (page: Page) => (await page.locator('.cabinet-scene__frame').boundingBox())!;
const hint = (page: Page) => page.locator('[data-nav="hint"]');

/** Every frame's data-camera for `ms` from now (started before an input, awaited after it). */
const recordFrames = (page: Page, ms: number) =>
  page.evaluate(
    (ms) =>
      new Promise<{ t: number; cam: { x: number; y: number; z: number; yaw: number; pitch: number } }[]>((resolve) => {
        const out: { t: number; cam: { x: number; y: number; z: number; yaw: number; pitch: number } }[] = [];
        const t0 = performance.now();
        const host = document.querySelector<HTMLElement>('.cabinet-scene')!;
        const frame = (now: number) => {
          out.push({ t: now - t0, cam: JSON.parse(host.dataset.camera!) });
          if (now - t0 < ms) requestAnimationFrame(frame);
          else resolve(out);
        };
        requestAnimationFrame(frame);
      }),
    ms,
  );

type Frame = { t: number; cam: { x: number; y: number; z: number; yaw: number; pitch: number } };
/** Every frame's data-camera from now until stopRecording (frame times from the first frame recorded). */
const startRecording = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __rec: { on: boolean; out: { t: number; cam: object }[] } };
    w.__rec = { on: true, out: [] };
    const host = document.querySelector<HTMLElement>('.cabinet-scene')!;
    let t0: number | undefined;
    const frame = (now: number) => {
      if (!w.__rec.on) return;
      t0 ??= now;
      w.__rec.out.push({ t: now - t0, cam: JSON.parse(host.dataset.camera!) });
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
const stopRecording = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __rec: { on: boolean; out: Frame[] } };
    w.__rec.on = false;
    return w.__rec.out;
  });

/** A phone held upright (beta 90), turned `yaw` deg right (the orb's event path; nav-logpose's fake device). */
const tiltTo = (page: Page, yaw: number) => page.evaluate((yaw) => void ((window as unknown as { __tilt: object }).__tilt = { alpha: -yaw, beta: 90, gamma: 0 }), yaw);
async function fakeDevice(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __tilt: object };
    Object.defineProperty(window, 'RelativeOrientationSensor', { value: undefined, configurable: true, writable: true });
    w.__tilt = { alpha: 0, beta: 90, gamma: 0 };
    setInterval(() => window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', w.__tilt as DeviceOrientationEventInit)), 33);
  });
}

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
  await ready(page);
}
async function ready(page: Page) {
  await page.waitForSelector('button.cab-figure');
  await expect(page.locator('#pre-splash')).toHaveCount(0, { timeout: 30_000 });
  await expect(hat(page)).toHaveCount(1);
  await settle(page, 500);
}

/** The scene's own Look (a right drag): right by about `yawDeg` and down by about `pitchDeg`. */
async function turn(page: Page, yawDeg: number, pitchDeg: number) {
  const f = await frameBox(page);
  const c = await cameraOf(page);
  const focal = (JSON.parse((await page.locator('.cabinet-scene').getAttribute('data-camera'))!) as { focalPx: number }).focalPx;
  const at = { x: f.x + f.width / 2, y: f.y + f.height / 2 };
  const l = await lookDown(page, at.x, at.y);
  await l.to(at.x - focal * Math.tan(yawDeg * DEG), at.y - focal * Math.tan(pitchDeg * DEG), 10, 16);
  await l.end();
  await settle(page, SPRING_MS + 300);
  expect((await cameraOf(page)).yaw, 'turned').not.toBe(c.yaw);
}
/** A pinch out about the frame's middle (fingers 40 px apart to 120 px). */
async function pinchOut(page: Page) {
  const f = await frameBox(page);
  const m = { x: f.x + f.width / 2, y: f.y + f.height * 0.55 };
  await touchPinch(page, { x: m.x - 20, y: m.y }, { x: m.x + 20, y: m.y }, { x: m.x - 60, y: m.y }, { x: m.x + 60, y: m.y });
  await settle(page, 400);
  expect(await zoomK(page), 'zoomed').toBeGreaterThan(1.5);
}
/** Two short, still taps on (x, y), 80 ms apart by their input times (CDP touches). */
const doubleTap = (page: Page, x: number, y: number) => touchDoubleTap(page, x, y, 80);
const front = (c: Cam) => ({ x: c.x, y: c.y, z: c.z, yaw: 0, pitch: 0 });
const place = (c: Cam) => ({ x: c.x, y: c.y, z: c.z, yaw: c.yaw, pitch: c.pitch });

test.describe('on the Fold8 cover (touch)', () => {
  test.use({ hasTouch: true, isMobile: true, deviceScaleFactor: FOLD8_DPR });

  test('N1/N3 (a): turned 15+/8+, zoomed, Look latched, the orb ON with a tilt held: a centre double-tap gives k 1, yaw 0, pitch 0 at the same x/y/z; the mode and the eye unchanged; it stays reset', async ({ page }) => {
    test.setTimeout(90_000);
    await fakeDevice(page);
    await openCase(page, COVER);
    await turn(page, 18, 10);
    const turned = await cameraOf(page);
    expect(Math.abs(turned.yaw) / DEG).toBeGreaterThanOrEqual(15);
    expect(Math.abs(turned.pitch) / DEG).toBeGreaterThanOrEqual(8);
    await pinchOut(page);
    // Look latched (the eye's tap), and the orb ON with the phone held turned: an offset on the view
    const e = await centreOf(eye(page));
    await touchTap(page, e.x, e.y);
    await expect(eye(page)).toHaveAttribute('aria-pressed', 'true');
    await expect(orb(page)).toHaveCount(1);
    const o = await centreOf(orb(page));
    await touchTap(page, o.x, o.y);
    await expect(orb(page)).toHaveAttribute('aria-checked', 'true');
    await settle(page, 300);
    await tiltTo(page, 20);
    await settle(page, 800);
    const tilted = await cameraOf(page);
    expect(Math.abs(tilted.yaw - turned.yaw) / DEG, 'the tilt offset is on the view').toBeGreaterThan(5);
    // the reset
    const c = await centreOf(hat(page));
    await page.waitForTimeout(HAT_DOUBLE_TAP.gapMs + 100);
    await doubleTap(page, c.x, c.y);
    await settle(page, 200);
    const reset = await cameraOf(page);
    expect(place(reset)).toEqual(front(turned));
    expect(await zoomK(page)).toBe(1);
    await expect(hat(page)).toHaveAttribute('data-mode', 'look');
    await expect(eye(page)).toHaveAttribute('aria-pressed', 'true');
    await expect(orb(page)).toHaveAttribute('aria-checked', 'true');
    // the tilt still held: the source took a new neutral, so the view stays front (no snap back to the held tilt)
    const after = await recordFrames(page, 1000);
    for (const f of after) expect(Math.abs(f.cam.yaw) / DEG, `${f.t.toFixed(0)} ms after`).toBeLessThan(0.5);
  });

  test('(b) a double-tap on the ring 8 px inside its edge, and one on the eye\'s side, resets nothing', async ({ page }) => {
    await openCase(page, COVER);
    await turn(page, 15, 0);
    await pinchOut(page);
    const before = await cameraOf(page);
    const k = await zoomK(page);
    const h = (await hat(page).boundingBox())!;
    const c = { x: h.x + h.width / 2, y: h.y + h.height / 2 };
    for (const p of [{ x: c.x + h.width / 2 - 8, y: c.y }, { x: c.x, y: c.y + h.height / 2 - 8 }]) {
      await page.waitForTimeout(HAT_DOUBLE_TAP.gapMs + 100);
      await doubleTap(page, p.x, p.y);
      await settle(page, 200);
      expect(place(await cameraOf(page))).toEqual(place(before));
      expect(await zoomK(page)).toBe(k);
    }
  });

  test('(c) the left thumb holding Z, a centre double-tap with the right: front at once, the dolly straight ahead, the lift keeps it', async ({ page }) => {
    test.setTimeout(60_000);
    await openCase(page, COVER);
    await turn(page, 15, 8);
    const turned = await cameraOf(page);
    const z = await centreOf(depth(page));
    const c = await centreOf(hat(page));
    const fingers = await touchFingers(page);
    await fingers.down(1, z.x, z.y);
    await fingers.to(1, z.x, z.y - 30, 6, 16);
    // the Z start eased the facing to front already (N4): the reset must still stand, and the lift keep it
    await hold(page, SPRING_MS + 200);
    // the taps carry their own input times: the running depth drive makes the page handle each one late
    const t = Date.now();
    await fingers.down(2, c.x, c.y, t);
    await fingers.up(2, t + 60);
    await page.waitForTimeout(80);
    await fingers.down(2, c.x, c.y, t + 140);
    await fingers.up(2, t + 200);
    const during = await recordFrames(page, 500);
    for (const f of during) {
      expect(f.cam.yaw, 'front while the dolly runs').toBe(0);
      expect(f.cam.pitch).toBe(0);
      expect(Math.abs(f.cam.x - turned.x), 'straight ahead: x kept').toBeLessThanOrEqual(1);
    }
    expect(during[during.length - 1].cam.z, 'the dolly went on').toBeLessThan(during[0].cam.z - 10);
    const lifting = recordFrames(page, 400);
    await fingers.up(1);
    const lift = await lifting;
    for (const f of lift) expect([f.cam.yaw, f.cam.pitch], 'no overwrite at the lift').toEqual([0, 0]);
  });

  test('N4 (d): a hat Move from a turned, zoomed view: 1x at once, front within SPRING_MS, an ease (never a snap back), z constant while x moves', async ({ page }) => {
    test.setTimeout(60_000);
    await openCase(page, COVER);
    await turn(page, 18, 10);
    await pinchOut(page);
    const turned = await cameraOf(page);
    const c = await centreOf(hat(page));
    // recorded from before the press until after the lift, however slowly a loaded runner gets through the drag
    await startRecording(page);
    const thumb = await touchDown(page, c.x, c.y);
    await thumb.to(c.x + JOG_FULL_PX, c.y, 6, 16);
    await hold(page, SPRING_MS + 700);
    const k = await zoomK(page);
    await thumb.end();
    await hold(page, 100);
    const seen = await stopRecording(page);
    expect(k, 'the zoom dropped at the start').toBe(1);
    const moving = seen.filter((f) => f.cam.x !== turned.x || f.cam.yaw !== turned.yaw);
    expect(moving.length).toBeGreaterThan(1);
    const t0 = moving[0].t;
    let last = Math.abs(turned.yaw);
    let lastPitch = Math.abs(turned.pitch);
    for (const f of moving) {
      expect(Math.abs(f.cam.z - turned.z), `z at ${f.t.toFixed(0)} ms`).toBeLessThanOrEqual(1);
      expect(Math.abs(f.cam.yaw), 'the facing only ever eases toward front').toBeLessThanOrEqual(last + 1e-9);
      expect(Math.abs(f.cam.pitch)).toBeLessThanOrEqual(lastPitch + 1e-9);
      last = Math.abs(f.cam.yaw);
      lastPitch = Math.abs(f.cam.pitch);
      // the ease's own first frames step by up to about a third of the turn (ease-out over SPRING_MS); never a snap
      if (f.t - t0 > SPRING_MS + 2 * JOG_MAX_STEP_MS) expect([f.cam.yaw, f.cam.pitch]).toEqual([0, 0]);
    }
    // never a snap: between two frames the facing moves no more than the ease's steepest stretch (its start) of that
    // length allows, however far apart a loaded runner's frames come. The window is two frames: the recorder's frame
    // callback may run before the drive's in the same frame, so a sample can lag the write by one frame
    const steepest = (dt: number) => Math.abs(turned.yaw) * (1 - (1 - Math.min(1, dt / SPRING_MS)) ** 3) + 1e-6;
    for (let i = 1; i < seen.length; i++) {
      const dt = seen[i].t - seen[Math.max(0, i - 2)].t;
      expect(Math.abs(seen[i].cam.yaw - seen[i - 1].cam.yaw), `the step at ${seen[i].t.toFixed(0)} ms (${dt.toFixed(0)} ms window)`).toBeLessThanOrEqual(steepest(dt));
    }
    expect(seen[seen.length - 1].cam.x, 'x moved').toBeGreaterThan(turned.x + 50);
  });

  test('(e) R2: a Z start under a held hat Look keeps the Look (the facing is the Look\'s, never reset)', async ({ page }) => {
    test.setTimeout(60_000);
    await openCase(page, COVER);
    const e = await centreOf(eye(page));
    await touchTap(page, e.x, e.y);
    await expect(eye(page)).toHaveAttribute('aria-pressed', 'true');
    const c = await centreOf(hat(page));
    const z = await centreOf(depth(page));
    const fingers = await touchFingers(page);
    await fingers.down(1, c.x, c.y);
    await fingers.to(1, c.x + JOG_FULL_PX / 2, c.y, 6, 16);
    await hold(page, 500);
    await fingers.to(1, c.x, c.y, 2, 16);
    await hold(page, 200);
    const looked = (await cameraOf(page)).yaw;
    expect(Math.abs(looked) / DEG).toBeGreaterThan(2);
    await fingers.down(2, z.x, z.y);
    await fingers.to(2, z.x, z.y - 30, 6, 16);
    const seen = await recordFrames(page, 500);
    for (const f of seen) expect(Math.abs(f.cam.yaw - looked) / DEG, 'the Look holds its facing').toBeLessThan(1);
    await fingers.up(2);
    await fingers.up(1);
  });

  test('(c2) R1: a hat Look held, then Z, the Look lifted (really turned under Z): a centre double-tap faces front at once, and the Z lift keeps it', async ({ page }) => {
    test.setTimeout(90_000);
    await openCase(page, COVER);
    const e = await centreOf(eye(page));
    await touchTap(page, e.x, e.y);
    await expect(eye(page)).toHaveAttribute('aria-pressed', 'true');
    const c = await centreOf(hat(page));
    const z = await centreOf(depth(page));
    const fingers = await touchFingers(page);
    await fingers.down(1, c.x, c.y);
    await fingers.to(1, c.x + JOG_FULL_PX, c.y, 6, 16);
    await hold(page, 700);
    await fingers.down(2, z.x, z.y);
    await fingers.to(2, z.x, z.y - 30, 6, 16);
    await hold(page, 150);
    await fingers.up(1); // the Look lifted; the depth drive runs on, turned
    await hold(page, SPRING_MS + 200);
    const turned = await cameraOf(page);
    expect(Math.abs(turned.yaw) / DEG, 'precondition: really turned while Z runs').toBeGreaterThan(3);
    // the taps carry their own input times: the running depth drive makes the page handle each one late
    const t = Date.now();
    await fingers.down(3, c.x, c.y, t);
    await fingers.up(3, t + 60);
    await page.waitForTimeout(80);
    await fingers.down(3, c.x, c.y, t + 140);
    await fingers.up(3, t + 200);
    await hold(page, 300);
    const mid = await cameraOf(page);
    expect([mid.yaw, mid.pitch], 'front while Z is still held').toEqual([0, 0]);
    await fingers.up(2);
    await hold(page, 400);
    const after = await cameraOf(page);
    expect([after.yaw, after.pitch], 'front after the Z lift').toEqual([0, 0]);
  });

  test('(f) R4: the Reset view chip, zoomed and turned: one tap gives 1x and front-facing', async ({ page }) => {
    await openCase(page, COVER);
    await turn(page, 15, 8);
    await pinchOut(page);
    const turned = await cameraOf(page);
    const chip = page.locator('.cabinet-scene__reset');
    await expect(chip).toBeVisible();
    await chip.tap();
    await settle(page, 200);
    expect(await zoomK(page)).toBe(1);
    expect(place(await cameraOf(page))).toEqual(front(turned));
    await expect(chip).toHaveCount(0);
  });

  test('(g) the hint: shown after NAV_HINT.afterMs zoomed, never while a thumb holds the hat; at most NAV_HINT.times, a reload remembers', async ({ page }) => {
    test.setTimeout(120_000);
    await openCase(page, COVER);
    // never during a gesture: zoomed, a thumb holds the hat still (no drive) past the wait
    await pinchOut(page);
    const c = await centreOf(hat(page));
    const thumb = await touchDown(page, c.x, c.y);
    await page.waitForTimeout(NAV_HINT.afterMs + 600);
    await expect(hint(page)).toHaveCount(0);
    await thumb.end();
    await expect(hint(page)).toHaveText('Double-tap the centre to reset', { timeout: NAV_HINT.afterMs + 2000 });
    const chip = page.locator('.cabinet-scene__reset');
    await chip.tap();
    await expect(hint(page)).toHaveCount(0);
    for (let i = 1; i < NAV_HINT.times; i++) {
      await pinchOut(page);
      await expect(hint(page), `showing ${i + 1}`).toHaveCount(1, { timeout: NAV_HINT.afterMs + 2000 });
      await chip.tap();
    }
    await pinchOut(page);
    await page.waitForTimeout(NAV_HINT.afterMs + 800);
    await expect(hint(page), 'not a fourth time').toHaveCount(0);
    await page.reload();
    await ready(page);
    await pinchOut(page);
    await page.waitForTimeout(NAV_HINT.afterMs + 800);
    await expect(hint(page), 'nor after a reload').toHaveCount(0);
  });

  test('(g2) the hint from a turn alone (15 deg, never zoomed): shown after NAV_HINT.afterMs; a 5 deg glance shows none', async ({ page }) => {
    test.setTimeout(90_000);
    await openCase(page, COVER);
    await turn(page, 5, 0);
    await page.waitForTimeout(NAV_HINT.afterMs + 800);
    await expect(hint(page), 'a glance is not resettable').toHaveCount(0);
    await turn(page, 15, 0);
    expect(await zoomK(page)).toBe(1);
    await expect(hint(page)).toHaveText('Double-tap the centre to reset', { timeout: NAV_HINT.afterMs + 2500 });
  });
});

type Rect = { x: number; y: number; width: number; height: number };
const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** N7: the hat's place on this viewport, the reach each way, and its neighbours clear of it. */
async function reachAndClear(page: Page, name: string) {
  const h = (await hat(page).boundingBox())!;
  const c = { x: h.x + h.width / 2, y: h.y + h.height / 2 };
  const view = page.viewportSize()!;
  const right = view.width - c.x;
  const left = c.x;
  console.log(`NAV-1127-REACH ${name} ${view.width}x${view.height} hat ${h.width.toFixed(1)} centre ${c.x.toFixed(1)} right ${right.toFixed(1)} left ${left.toFixed(1)} need ${JOG_FULL_PX + THUMB_EDGE_PX}`);
  expect(right, `${name}: the right reach is a full-speed drag plus the thumb's edge loss`).toBeGreaterThanOrEqual(JOG_FULL_PX + THUMB_EDGE_PX - 0.5);
  expect(left, `${name}: the left reach as much`).toBeGreaterThanOrEqual(JOG_FULL_PX + THUMB_EDGE_PX);
  // its neighbours: the eye (and its hit area), the Reset chip (with its 48 px target) and the case tabs never overlap
  await pinchOut(page);
  const chip = (await page.locator('.cabinet-scene__reset').boundingBox())!;
  const target = { x: chip.x - 4, y: chip.y - 4, width: chip.width + 8, height: chip.height + 8 };
  const strip = (await page.locator('.case-tabs').boundingBox())!;
  const e = (await eye(page).boundingBox())!;
  for (const [what, b] of [['the hat', h], ['the eye', e]] as const) {
    expect(overlaps(b, target), `${name}: ${what} clear of Reset view`).toBe(false);
    expect(overlaps(b, strip), `${name}: ${what} clear of the case tabs`).toBe(false);
    expect(b.x + b.width, `${name}: ${what} inside the window`).toBeLessThanOrEqual(view.width);
  }
  const top = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)!.closest('.cabinet-scene__reset') !== null, { x: chip.x + chip.width / 2, y: chip.y + chip.height / 2 });
  expect(top, `${name}: Reset view still the top element at its centre`).toBe(true);
  await expect(hint(page)).toHaveCount(1, { timeout: NAV_HINT.afterMs + 2000 });
  const t = (await hint(page).boundingBox())!;
  console.log(`NAV-1127-HINT ${name} ${JSON.stringify(t)} eye ${JSON.stringify(e)}`);
  expect(overlaps(t, e), `${name}: the hint clear of the eye`).toBe(false);
  expect(t.x, `${name}: the hint inside the window`).toBeGreaterThanOrEqual(0);
}

for (const panel of CASE_VIEWPORTS) {
  test.describe(`N7 (h) ${panel.name} (touch)`, () => {
    test.use({ hasTouch: true, isMobile: true, deviceScaleFactor: FOLD8_DPR });
    test(`N7 (h) ${panel.name}: the hat's centre JOG_FULL_PX + THUMB_EDGE_PX in from the right; the eye, the chip, the hint and the tabs clear`, async ({ page }) => {
      test.setTimeout(60_000);
      await openCase(page, panel);
      await reachAndClear(page, panel.name);
    });
  });
}

test.describe('N7 (h) on the cover: a right drag reaches the speed a left drag does', () => {
  test.use({ hasTouch: true, isMobile: true, deviceScaleFactor: FOLD8_DPR });
  test('N7 (h) fold8-cover: JOG_FULL_PX right and left from the centre walk the camera equally fast; the right drag ends THUMB_EDGE_PX or more short of the edge', async ({ page }) => {
    test.setTimeout(60_000);
    await openCase(page, COVER);
    const speed = async (dx: number) => {
      const c = await centreOf(hat(page));
      const thumb = await touchDown(page, c.x, c.y);
      await thumb.to(c.x + dx, c.y, 6, 16);
      await hold(page, 200);
      const a = await cameraOf(page);
      const t0 = Date.now();
      await hold(page, 600);
      const b = await cameraOf(page);
      const t1 = Date.now();
      await thumb.end();
      await settle(page);
      if (dx > 0) expect(COVER.width - (c.x + dx), 'the thumb stays THUMB_EDGE_PX in from the edge').toBeGreaterThanOrEqual(THUMB_EDGE_PX - 0.5);
      return Math.abs(b.x - a.x) / (t1 - t0);
    };
    const right = await speed(JOG_FULL_PX);
    const left = await speed(-JOG_FULL_PX);
    console.log(`NAV-1127-SPEED fold8-cover right ${right.toFixed(3)} left ${left.toFixed(3)} mm/ms`);
    expect(right).toBeGreaterThan(0);
    expect(Math.abs(right - left) / Math.max(right, left), 'right as fast as left').toBeLessThan(0.25);
  });
});

test.describe('a mouse-only desktop', () => {
  test.use({ hasTouch: false, isMobile: false, deviceScaleFactor: 1 });

  test('N7 (h) desktop: the hat\'s centre JOG_FULL_PX + THUMB_EDGE_PX in from the right; the chip clear of it', async ({ page }) => {
    await openCase(page, DESKTOP);
    const h = (await hat(page).boundingBox())!;
    const c = { x: h.x + h.width / 2, y: h.y + h.height / 2 };
    console.log(`NAV-1127-REACH desktop ${DESKTOP.width}x${DESKTOP.height} hat ${h.width.toFixed(1)} centre ${c.x.toFixed(1)} right ${(DESKTOP.width - c.x).toFixed(1)} left ${c.x.toFixed(1)} need ${JOG_FULL_PX + THUMB_EDGE_PX}`);
    expect(DESKTOP.width - c.x).toBeGreaterThanOrEqual(JOG_FULL_PX + THUMB_EDGE_PX - 0.5);
    const f = await frameBox(page);
    await page.mouse.move(f.x + f.width / 2, f.y + f.height * 0.4);
    await page.mouse.wheel(0, -300);
    await settle(page, 600);
    const chip = (await page.locator('.cabinet-scene__reset').boundingBox())!;
    expect(overlaps(chip, h)).toBe(false);
  });

  test('N1 desktop: a double click on the hat\'s centre resets a turned, zoomed view; the mode unchanged', async ({ page }) => {
    await openCase(page, DESKTOP);
    await turn(page, 15, 8);
    const turned = await cameraOf(page);
    const f = await frameBox(page);
    await page.mouse.move(f.x + f.width / 2, f.y + f.height * 0.4);
    await page.mouse.wheel(0, -300);
    await settle(page, 600);
    expect(await zoomK(page)).toBeGreaterThan(1);
    const c = await centreOf(hat(page));
    await mouseDoubleClick(page, c.x, c.y, 80);
    await settle(page, 200);
    expect(await zoomK(page)).toBe(1);
    expect(place(await cameraOf(page))).toEqual(front(turned));
    await expect(hat(page)).toHaveAttribute('data-mode', 'move');
  });
});
