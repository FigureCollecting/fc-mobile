import type { CDPSession, Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { CASE_VIEWPORTS, FOLD8_DPR } from './caseViewports';
import { touchDown, touchTap } from './touch';
import { centreOf, depth, hat, orb } from './navControls';
import { DEPTH_FULL_PX } from '../src/components/display/caseDepth';
import { TILT, quatOfEuler, type Quat } from '../src/sensors/relativeOrientation';

/**
 * NAV-1127 N5 (R8 a) through the REAL Generic Sensor path: Chromium's own RelativeOrientationSensor and GravitySensor,
 * their readings set by CDP (Emulation.setSensorOverride*), never a dispatched event. A body turn about gravity turns the
 * view the same at every hold, counted once upright; a still phone's heading drift never slides it; OFF, no sensor runs.
 * (The event path, iOS's, is nav-logpose.spec.ts's.)
 */

test.describe.configure({ mode: 'parallel' });
test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'runs in the chromium project');
});
test.use({ hasTouch: true, isMobile: true, deviceScaleFactor: FOLD8_DPR });

const COVER = CASE_VIEWPORTS.find((v) => v.name === 'fold8-cover')!;
const SIDE = CASE_VIEWPORTS.find((v) => v.name === 'fold8-cover-sideways')!;
const DEG = Math.PI / 180;
/** The camera's turn for a body turn of `deg` (past the dead zone at the gain, below the cap). */
const viewTurn = (deg: number) => Math.min(TILT.yawCapDeg, (deg - TILT.deadDeg) * TILT.gain);

const settle = (page: Page, ms = 300) => page.evaluate((m) => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, m)))), ms);
const cameraOf = async (page: Page) => JSON.parse((await page.locator('.cabinet-scene').getAttribute('data-camera'))!) as { z: number; yaw: number; pitch: number };
/** Every frame's data-camera for `ms` from now (started before an input, awaited after it). */
const recordFrames = (page: Page, ms: number) =>
  page.evaluate(
    (ms) =>
      new Promise<{ t: number; cam: { z: number; yaw: number; pitch: number } }[]>((resolve) => {
        const out: { t: number; cam: { z: number; yaw: number; pitch: number } }[] = [];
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

const mul = (a: Quat, b: Quat): Quat => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const aboutX = (deg: number): Quat => [Math.sin((deg * DEG) / 2), 0, 0, Math.cos((deg * DEG) / 2)];
/** The world's up in the device frame of `q` (the test's own, not the app's: what a GravitySensor reads, over g). */
const upIn = ([x, y, z, w]: Quat) => [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)];

/**
 * The phone held `beta` deg back from flat with the body turned `right` deg, in a sensor world tipped `tip` deg from level
 * (the relative sensor's world need not be level: gravity says where up is).
 */
async function pose(cdp: CDPSession, beta: number, right: number, tip = 0, roll = 0) {
  // (`roll`: the hand turning the phone about the screen's normal, counterclockwise +)
  const truth = mul(quatOfEuler(-right, beta, 0), [0, 0, Math.sin((roll * DEG) / 2), Math.cos((roll * DEG) / 2)]);
  const [x, y, z, w] = mul(aboutX(tip), truth);
  await cdp.send('Emulation.setSensorOverrideReadings', { type: 'relative-orientation', reading: { quaternion: { x, y, z, w } } });
  const [ux, uy, uz] = upIn(truth);
  await cdp.send('Emulation.setSensorOverrideReadings', { type: 'gravity', reading: { xyz: { x: ux * 9.81, y: uy * 9.81, z: uz * 9.81 } } });
}

/** Sensors made and still running, counted by wrapping the page's own constructors (no stand-ins). */
const running = (page: Page) => page.evaluate(() => (window as unknown as { __sensors: Record<string, number> }).__sensors);

async function openWithSensors(page: Page, beta: number, tip = 0): Promise<CDPSession> {
  await page.context().grantPermissions(['accelerometer', 'gyroscope']);
  const cdp = await page.context().newCDPSession(page);
  for (const type of ['relative-orientation', 'gravity']) await cdp.send('Emulation.setSensorOverrideEnabled', { enabled: true, type, metadata: { available: true } });
  await pose(cdp, beta, 0, tip);
  await page.addInitScript(() => {
    localStorage.setItem('onboarding_complete', '1');
    localStorage.setItem('fc-fixture-mode', 'on');
    localStorage.setItem('fc-case-prefs', JSON.stringify({ view: 'wall', clearanceMm: 0 }));
    // no deviceorientation reaches the page: only the Generic Sensor path can move the view
    const add = window.addEventListener.bind(window);
    window.addEventListener = ((type: string, ...rest: unknown[]) => (type === 'deviceorientation' ? undefined : (add as (...a: unknown[]) => void)(type, ...rest))) as typeof window.addEventListener;
    const counts: Record<string, number> = { RelativeOrientationSensor: 0, GravitySensor: 0, RelativeOrientationSensorRunning: 0, GravitySensorRunning: 0 };
    (window as unknown as { __sensors: object }).__sensors = counts;
    for (const name of ['RelativeOrientationSensor', 'GravitySensor'] as const) {
      const Real = (window as unknown as Record<string, { prototype: { start(): void; stop(): void } }>)[name];
      if (!Real) continue;
      const { start, stop } = Real.prototype;
      Real.prototype.start = function (this: { __on?: boolean }) {
        if (!this.__on) counts[`${name}Running`]++;
        this.__on = true;
        return start.call(this);
      };
      Real.prototype.stop = function (this: { __on?: boolean }) {
        if (this.__on) counts[`${name}Running`]--;
        this.__on = false;
        return stop.call(this);
      };
      (window as unknown as Record<string, unknown>)[name] = new Proxy(Real, {
        construct(target, args) {
          counts[name]++;
          return Reflect.construct(target as unknown as new (...a: unknown[]) => object, args);
        },
      });
    }
  });
  await page.setViewportSize({ width: COVER.width, height: COVER.height });
  // a real sensor streams: readings keep coming (a hair apart) until the probe has seen one, however loaded the box is
  let streaming = true;
  const stream = (async () => {
    for (let i = 0; streaming; i++) {
      await pose(cdp, beta, i % 2 ? 1e-4 : 0, tip);
      await new Promise((r) => setTimeout(r, 50));
    }
  })();
  await page.goto('/?layout=case&fx=40');
  await page.waitForSelector('button.cab-figure');
  await expect(page.locator('#pre-splash')).toHaveCount(0, { timeout: 30_000 });
  await expect(hat(page)).toHaveCount(1);
  // the probe found the sensor (the orb shows only then) and stopped it
  await expect(orb(page)).toHaveCount(1, { timeout: 15_000 });
  streaming = false;
  await stream;
  await pose(cdp, beta, 0, tip);
  await expect.poll(async () => (await running(page)).RelativeOrientationSensorRunning).toBe(0);
  await settle(page, 300);
  return cdp;
}

async function switchOn(page: Page) {
  const c = await centreOf(orb(page));
  await touchTap(page, c.x, c.y);
  await expect(orb(page)).toHaveAttribute('aria-checked', 'true');
  await expect.poll(async () => (await running(page)).RelativeOrientationSensorRunning).toBe(1);
  await settle(page, 400);
}
/** The real sensor path ran: the orientation sensor and, beside it, gravity (asserted after the view, so a red says why). */
async function bothRunning(page: Page) {
  const n = await running(page);
  expect(n.RelativeOrientationSensor).toBeGreaterThanOrEqual(2);
  expect(n.RelativeOrientationSensorRunning).toBe(1);
  expect(n.GravitySensorRunning).toBe(1);
}

for (const beta of [90, 45, 15]) {
  test(`N5 items 1 and 9: held at ${beta} deg, a 20 deg body turn on the real sensor path turns the view ${viewTurn(20).toFixed(1)} deg (+-0.5), no pitch`, async ({ page }) => {
    test.setTimeout(90_000);
    const cdp = await openWithSensors(page, beta);
    await switchOn(page);
    const c0 = await cameraOf(page);
    await pose(cdp, beta, 20);
    await settle(page, 800);
    const c1 = await cameraOf(page);
    expect(Math.abs((c1.yaw - c0.yaw) / DEG - viewTurn(20))).toBeLessThan(0.5);
    expect(Math.abs((c1.pitch - c0.pitch) / DEG)).toBeLessThan(0.5);
    // and back: the view returns
    await pose(cdp, beta, 0);
    await settle(page, 800);
    expect(Math.abs(((await cameraOf(page)).yaw - c0.yaw) / DEG)).toBeLessThan(0.05);
    await bothRunning(page);
  });
}

test('N5 item 2: upright, a 10 deg body turn is counted once: (10 - 1) x 0.6, never the doubled 11.4', async ({ page }) => {
  test.setTimeout(90_000);
  const cdp = await openWithSensors(page, 90);
  await switchOn(page);
  const c0 = await cameraOf(page);
  await pose(cdp, 90, 10);
  await settle(page, 800);
  expect(((await cameraOf(page)).yaw - c0.yaw) / DEG).toBeCloseTo(viewTurn(10), 1);
  await bothRunning(page);
});

test('N5 (D8): in a sensor world tipped 25 deg, gravity gives up: a 20 deg body turn at hold 45 is still the same turn', async ({ page }) => {
  test.setTimeout(90_000);
  const cdp = await openWithSensors(page, 45, 25);
  await switchOn(page);
  const c0 = await cameraOf(page);
  await pose(cdp, 45, 20, 25);
  await settle(page, 800);
  const c1 = await cameraOf(page);
  expect(Math.abs((c1.yaw - c0.yaw) / DEG - viewTurn(20))).toBeLessThan(0.5);
  expect(Math.abs((c1.pitch - c0.pitch) / DEG)).toBeLessThan(0.5);
  await bothRunning(page);
});

// (0.05 deg/s settles at 0.5 deg, inside the dead zone; faster drift is NAV-DRIFT, after H0)
for (const rate of [0.05]) {
  test(`N5 items 6 and 9: 60 s still at hold 45, the heading creeping ${rate} deg/s (${rate * 60} deg in all): the view never slides`, async ({ page }) => {
    test.setTimeout(150_000);
    const cdp = await openWithSensors(page, 45);
    await switchOn(page);
    const c0 = await cameraOf(page);
    const t0 = Date.now();
    let worst = 0;
    let creep = 0;
    while (Date.now() - t0 < 60_000) {
      creep = rate * ((Date.now() - t0) / 1000);
      await pose(cdp, 45, creep);
      await page.waitForTimeout(100);
      worst = Math.max(worst, Math.abs(((await cameraOf(page)).yaw - c0.yaw) / DEG));
    }
    expect(creep).toBeGreaterThan(rate * 58);
    expect(worst).toBe(0);
    await bothRunning(page);
  });
}

// B1 (challenge round 1): the hand turns the phone a quarter counterclockwise at 30 Hz (a roll about the screen's normal,
// which off upright reads partly as turn and pitch), then the screen turns to landscape (angle 90). Nothing it made is kept.
for (const beta of [90, 45, 15]) {
  test(`N5 item 7 (B1): held at ${beta} deg, the phone turned to landscape, then the screen: no offset kept; a body turn right then turns right`, async ({ page }) => {
    test.setTimeout(120_000);
    const cdp = await openWithSensors(page, beta);
    await switchOn(page);
    const c0 = await cameraOf(page);
    for (let r = 5; r <= 90; r += 5) {
      await pose(cdp, beta, 0, 0, r);
      await page.waitForTimeout(33);
    }
    // a real sensor keeps reading while the OS turns the screen
    let feeding = true;
    const feeder = (async () => {
      while (feeding) {
        await pose(cdp, beta, 0, 0, 90);
        await page.waitForTimeout(33);
      }
    })();
    await page.waitForTimeout(150);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: SIDE.width, height: SIDE.height, deviceScaleFactor: FOLD8_DPR, mobile: true, screenOrientation: { type: 'landscapePrimary', angle: 90 } });
    let worst = 0;
    for (let i = 0; i < 20; i++) {
      await page.waitForTimeout(100);
      const c = await cameraOf(page);
      worst = Math.max(worst, Math.abs((c.yaw - c0.yaw) / DEG), Math.abs((c.pitch - c0.pitch) / DEG));
    }
    feeding = false;
    await feeder;
    expect(await page.evaluate(() => screen.orientation.angle)).toBe(90);
    // 2 s after the screen turned: the view is back on its pose, and stays there
    const c1 = await cameraOf(page);
    expect(Math.abs((c1.yaw - c0.yaw) / DEG)).toBeLessThan(0.05);
    expect(Math.abs((c1.pitch - c0.pitch) / DEG)).toBeLessThan(0.05);
    for (let i = 0; i < 20; i++) {
      await pose(cdp, beta, 20, 0, 90);
      await page.waitForTimeout(33);
    }
    await settle(page, 600);
    const c2 = await cameraOf(page);
    expect(Math.abs((c2.yaw - c1.yaw) / DEG - viewTurn(20))).toBeLessThan(0.5);
    expect(Math.abs((c2.pitch - c1.pitch) / DEG)).toBeLessThan(0.5);
    await bothRunning(page);
  });
}

/** Hold the Z rail full up (closer) until the eye stands at `mm` or nearer to the fronts, then lift; the camera after. */
async function driveCloser(page: Page, cdp: CDPSession, mm: number, beta: number, right: number) {
  const z = await centreOf(depth(page));
  const finger = await touchDown(page, z.x, z.y);
  await finger.to(z.x, z.y - DEPTH_FULL_PX, 6, 16);
  const t0 = Date.now();
  // the phone stays turned while the eye moves: a real sensor keeps reading (each refused by the drive)
  for (let i = 0; (await cameraOf(page)).z > mm && Date.now() - t0 < 20_000; i++) {
    await pose(cdp, beta, right + (i % 2 ? 1e-4 : 0));
    await page.waitForTimeout(50);
  }
  await finger.end();
}

test('NAV-1218 Y2 + Y3: on the real sensor path a 40 deg body turn peeks 12 deg from the opening view; driven to 500 mm, no jump at the lift, then 16 deg sideways and 11 deg up', async ({ page }) => {
  test.setTimeout(120_000);
  const cdp = await openWithSensors(page, 90);
  await switchOn(page);
  const c0 = await cameraOf(page);
  // the opening view: today's 12 deg cap
  await pose(cdp, 90, 40);
  await settle(page, 800);
  expect(Math.abs(((await cameraOf(page)).yaw - c0.yaw) / DEG - 12)).toBeLessThan(0.5);
  await driveCloser(page, cdp, 480, 90, 40);
  // Y3: the lift with the phone still turned 40 deg: the eye now stands where the cap is 16, and the view never steps
  // to it (the drive folded the offset and the source took a new neutral): every frame within 0.5 deg of the last
  const lifting = recordFrames(page, 1000);
  for (let i = 0; i < 10; i++) {
    await pose(cdp, 90, 40 + (i % 2 ? 1e-4 : 0));
    await page.waitForTimeout(60);
  }
  const lift = await lifting;
  const near = await cameraOf(page);
  expect(near.z, 'the drive really reached 500 mm').toBeLessThanOrEqual(500);
  for (let i = 1; i < lift.length; i++) expect(Math.abs(lift[i].cam.yaw - lift[i - 1].cam.yaw) / DEG, `frame ${i}`).toBeLessThanOrEqual(0.5);
  // the body turned back 40 deg from the new neutral: 16 deg the other way (12 would be today's)
  await pose(cdp, 90, 0);
  await settle(page, 800);
  const back = await cameraOf(page);
  expect(Math.abs((back.yaw - near.yaw) / DEG + 16)).toBeLessThan(0.5);
  // and tipped back 30 deg there: 11 deg up (the pose's pitch is + down)
  await pose(cdp, 120, 0);
  await settle(page, 800);
  const up = await cameraOf(page);
  expect(Math.abs((up.pitch - back.pitch) / DEG + 11)).toBeLessThan(0.5);
  await bothRunning(page);
});

test('NAV-1218 Y1: the free cone the case publishes is 0.8 of rulings S8 at the drawn frame (fold8 cover)', async ({ page }) => {
  test.setTimeout(90_000);
  await openWithSensors(page, 90);
  const cone = JSON.parse((await page.locator('.cabinet-scene').getAttribute('data-cone'))!) as { soft: number; hard: number };
  const cam = JSON.parse((await page.locator('.cabinet-scene').getAttribute('data-camera'))!) as { width: number; focalPx: number };
  // the test's own port of S8 on the drawn frame (not casePose's): soft clamp(70 - h/2, 20, 45), hard min(+15, 60), both x 0.8
  const half = Math.atan(cam.width / 2 / cam.focalPx) / DEG;
  const s8 = Math.min(45, Math.max(20, 70 - half));
  expect(cone.soft).toBeCloseTo(0.8 * s8, 2);
  expect(cone.hard).toBeLessThanOrEqual(0.8 * Math.min(s8 + 15, 60) + 1e-6);
  // P6: wider than the largest sensor cap
  expect(cone.soft).toBeGreaterThan(16);
});

test('N5 item 7: OFF, no sensor runs (orientation or gravity); ON, both; OFF again, both stopped and the view kept', async ({ page }) => {
  test.setTimeout(90_000);
  const cdp = await openWithSensors(page, 45);
  let n = await running(page);
  expect(n.RelativeOrientationSensorRunning + n.GravitySensorRunning).toBe(0);
  await switchOn(page);
  const c0 = await cameraOf(page);
  await pose(cdp, 45, 15);
  await settle(page, 600);
  const turned = await cameraOf(page);
  expect(Math.abs(turned.yaw - c0.yaw) / DEG).toBeGreaterThan(5);
  await bothRunning(page);
  const c =await centreOf(orb(page));
  await touchTap(page, c.x, c.y);
  await expect(orb(page)).toHaveAttribute('aria-checked', 'false');
  // (the sampling stops in the effect's cleanup, after the switch has painted)
  await expect.poll(async () => ((n = await running(page)), n.RelativeOrientationSensorRunning + n.GravitySensorRunning)).toBe(0);
  expect(await cameraOf(page)).toEqual(turned);
  await pose(cdp, 45, -10);
  await settle(page, 400);
  expect(await cameraOf(page)).toEqual(turned);
});
