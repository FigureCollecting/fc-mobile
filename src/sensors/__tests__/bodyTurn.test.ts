import { describe, it, expect, afterEach } from 'vitest';
import fc from 'fast-check';
import { TILT, leakHeading, quatOfEuler, relativeLook, screenRoll, shapeTilt, toScreen, upAtNeutral, upOf, type Quat, type Vec3 } from '../relativeOrientation';
import { propertySeed } from '../../test/propertySeed';

// NAV-1127 N5 (R8 a): a body turn (about gravity) turns the view the same as a sideways tilt, at ANY hold of the phone.
// Today's maths measured the turn about the screen's own vertical, so a 20 deg body turn read 20 x cos(hold): 11.4 deg of
// camera upright, 7.8 at 45, 2.4 at 15 (strategy-1127/yaw-probe.out). These pin the swing-twist decomposition about the up
// axis: the twist about gravity plus the swing about the screen's vertical, counted once upright; pitch = the swing about
// the screen's horizontal.

const DEG = Math.PI / 180;
const about = (axis: Vec3, deg: number): Quat => {
  const h = (deg * DEG) / 2;
  return [axis[0] * Math.sin(h), axis[1] * Math.sin(h), axis[2] * Math.sin(h), Math.cos(h)];
};
const mul = (a: Quat, b: Quat): Quat => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
/** The phone held tipped back `beta` deg from flat (90 = upright), rolled `gamma`, in a Z-up world. */
const hold = (beta: number, gamma = 0): Quat => quatOfEuler(0, beta, gamma);
/** The whole body (and the phone with it) turned `deg` to the RIGHT about the world's vertical. */
const bodyTurn = (q: Quat, deg: number): Quat => mul(about([0, 0, 1], -deg), q);
/** The body leaning back `deg` (looking up), about the world's horizontal axis along the screen's x. */
const lean = (q: Quat, deg: number): Quat => mul(about([1, 0, 0], deg), q);

const TOL = 0.5;
const restore = { ...TILT };
afterEach(() => Object.assign(TILT, restore));

describe('N5 item 1: a 20 deg body turn is the same lateral turn at every hold', () => {
  it.each([90, 45, 15])('held at %i deg: lateral 20 +-0.5 deg, the camera 11.4 deg (below the cap)', (beta) => {
    const look = relativeLook(hold(beta), bodyTurn(hold(beta), 20));
    expect(Math.abs(look.yaw - 20)).toBeLessThan(TOL);
    expect(Math.abs(look.pitch)).toBeLessThan(TOL);
    const cam = shapeTilt(look);
    expect(Math.abs(cam.yaw - (20 - TILT.deadDeg) * TILT.gain)).toBeLessThan(TOL);
    expect(cam.yaw).toBeLessThan(TILT.yawCapDeg);
  });

  it('a body turn LEFT is the mirror, and flat on the palm (hold 0) a turn still counts', () => {
    expect(relativeLook(hold(45), bodyTurn(hold(45), -20)).yaw).toBeCloseTo(-20, 6);
    expect(relativeLook(hold(0), bodyTurn(hold(0), 20)).yaw).toBeCloseTo(20, 6);
  });

  it('the heading (the twist about up) is reported on its own, in the yaw\'s sign', () => {
    const look = relativeLook(hold(30), bodyTurn(hold(30), 12));
    expect(look.heading).toBeCloseTo(12, 6);
  });
});

describe('N5 item 2: upright, the turn is counted once (twist and screen-vertical swing are the same rotation there)', () => {
  it('upright, a 10 deg body turn is 10 deg, never 20; a 10 deg sideways tilt is 10 deg too', () => {
    expect(relativeLook(hold(90), bodyTurn(hold(90), 10)).yaw).toBeCloseTo(10, 6);
    expect(relativeLook(hold(90), mul(hold(90), about([0, 1, 0], -10))).yaw).toBeCloseTo(10, 6);
  });
});

describe('N5 item 3: pitch follows the body up and down, and a body turn leaks none', () => {
  it('a 45 deg body turn at hold 60 has no pitch (it was -7.3 deg, yaw-probe.out)', () => {
    const look = relativeLook(hold(60), bodyTurn(hold(60), 45));
    expect(Math.abs(look.pitch)).toBeLessThan(TOL);
    expect(look.yaw).toBeCloseTo(45, 6);
  });

  it('the body leaning back 8 deg is 8 deg of pitch up, at any hold; tipping the phone back is too', () => {
    for (const beta of [90, 60, 45, 15]) {
      const leaned = relativeLook(hold(beta), lean(hold(beta), 8));
      expect(leaned.pitch).toBeCloseTo(8, 6);
      expect(Math.abs(leaned.yaw)).toBeLessThan(1e-6);
      expect(relativeLook(hold(beta), hold(beta + 8)).pitch).toBeCloseTo(8, 6);
    }
  });

  it('a body turn while leaning back: each part on its own axis', () => {
    const look = relativeLook(hold(45), bodyTurn(lean(hold(45), 6), 15));
    expect(look.yaw).toBeCloseTo(15, 6);
    expect(look.pitch).toBeCloseTo(6, 6);
  });
});

describe('N5 item 4: the sign at screen rotations 0, 90 and 270', () => {
  // the device turned `angle` in the hand, the screen frame (toScreen) upright and tipped back `beta`
  const device = (angle: number, beta: number): Quat => mul(hold(beta), about([0, 0, 1], angle));
  it.each([0, 90, 270])('screen at %i: a body turn right is yaw +, left is yaw -', (angle) => {
    for (const beta of [90, 45, 15]) {
      const n = toScreen(device(angle, beta), angle);
      expect(relativeLook(n, toScreen(bodyTurn(device(angle, beta), 20), angle)).yaw).toBeCloseTo(20, 4);
      expect(relativeLook(n, toScreen(bodyTurn(device(angle, beta), -20), angle)).yaw).toBeCloseTo(-20, 4);
    }
  });

  // (a body turn about gravity reads the same in any consistent frame, so it alone cannot catch a rotation's sign; the
  // screen's own axes can: a sideways tilt about the SCREEN's vertical and a tip back about its horizontal)
  it.each([0, 90, 270])('screen at %i: a sideways tilt right is yaw +, the screen\'s top tipped back is pitch +', (angle) => {
    for (const beta of [90, 45, 15]) {
      const n = toScreen(device(angle, beta), angle);
      expect(relativeLook(n, mul(n, about([0, 1, 0], -10))).yaw).toBeCloseTo(10, 2);
      // the same tilts done on the DEVICE, about the screen's axes as the hand sees them
      // (angle 90: the device turned a quarter counterclockwise, so the screen's up is the device's +x)
      const screenUp: Vec3 = angle === 0 ? [0, 1, 0] : angle === 90 ? [1, 0, 0] : [-1, 0, 0];
      const screenRight: Vec3 = angle === 0 ? [1, 0, 0] : angle === 90 ? [0, -1, 0] : [0, 1, 0];
      expect(relativeLook(n, toScreen(mul(device(angle, beta), about(screenUp, -10)), angle)).yaw).toBeCloseTo(10, 2);
      expect(relativeLook(n, toScreen(mul(device(angle, beta), about(screenRight, 8)), angle)).pitch).toBeCloseTo(8, 2);
    }
  });
});

describe('N5 item 5: the 12 deg cap is held, and it is ONE named constant (NAV-YAW-RANGE is a one-line change)', () => {
  it('a 40 deg body turn at any hold caps at TILT.yawCapDeg = 12', () => {
    expect(TILT.yawCapDeg).toBe(12);
    for (const beta of [90, 45, 15]) expect(shapeTilt(relativeLook(hold(beta), bodyTurn(hold(beta), 40))).yaw).toBe(TILT.yawCapDeg);
  });

  it('changing that one constant changes the cap (nothing else holds a copy)', () => {
    (TILT as { yawCapDeg: number }).yawCapDeg = 20;
    expect(shapeTilt(relativeLook(hold(45), bodyTurn(hold(45), 40))).yaw).toBe(20);
  });
});

describe('the up axis: gravity\'s, not the sensor world\'s Z (D8: the relative sensor\'s world may not be level)', () => {
  // the sensor's world tipped 30 deg from level: its quaternions are that world's, gravity is the truth
  const W = about([1, 0, 0], 30);
  it('with gravity measured at the neutral, a body turn at hold 45 is 20 deg in a tipped world; Z-up would not be', () => {
    const n = hold(45);
    const now = bodyTurn(n, 20);
    const up = upOf(n);
    const look = relativeLook(mul(W, n), mul(W, now), up);
    expect(look.yaw).toBeCloseTo(20, 6);
    expect(Math.abs(look.pitch)).toBeLessThan(1e-6);
    expect(Math.abs(relativeLook(mul(W, n), mul(W, now)).yaw - 20)).toBeGreaterThan(1);
  });

  it('upOf: the world\'s up in the device frame (upright: the screen\'s +y; flat face-up: +z)', () => {
    upOf(hold(90)).forEach((v, i) => expect(v).toBeCloseTo([0, 1, 0][i], 9));
    upOf(hold(0)).forEach((v, i) => expect(v).toBeCloseTo([0, 0, 1][i], 9));
  });

  it('an up that is no direction (zero, NaN) falls back to the neutral\'s Z-up; its length does not matter', () => {
    const n = hold(45);
    const now = bodyTurn(n, 20);
    expect(relativeLook(n, now, [0, 0, 0]).yaw).toBeCloseTo(20, 6);
    expect(relativeLook(n, now, [Number.NaN, 1, 1]).yaw).toBeCloseTo(20, 6);
    const g = upOf(n);
    expect(relativeLook(n, now, [g[0] * 9.81, g[1] * 9.81, g[2] * 9.81]).yaw).toBeCloseTo(20, 6);
  });

  it('the phone on its side against the screen (up along the screen\'s x): no NaN, a body turn still turns', () => {
    const n = hold(0, -90);
    upOf(n).forEach((v, i) => expect(v).toBeCloseTo([1, 0, 0][i], 9));
    const look = relativeLook(n, bodyTurn(n, 15));
    expect(Number.isFinite(look.yaw) && Number.isFinite(look.pitch)).toBe(true);
    expect(Math.abs(look.yaw)).toBeCloseTo(15, 6);
  });

  it('held upside down (the screen\'s top straight down): the swing has no vertical to weigh; the twist alone, no NaN', () => {
    const n = hold(-90);
    upOf(n).forEach((v, i) => expect(v).toBeCloseTo([0, -1, 0][i], 9));
    const look = relativeLook(n, bodyTurn(n, 15));
    expect(Number.isFinite(look.yaw) && Number.isFinite(look.pitch)).toBe(true);
    expect(Math.abs(look.yaw)).toBeCloseTo(15, 6);
  });

  it('the same orientation is no turn; the quaternion\'s sign does not matter', () => {
    const n = hold(45);
    expect(relativeLook(n, n)).toEqual({ yaw: 0, pitch: 0, heading: 0 });
    const now = bodyTurn(n, 20);
    const neg = now.map((v) => -v) as unknown as Quat;
    expect(relativeLook(n, neg).yaw).toBeCloseTo(20, 6);
  });
});

describe('S1: the screen\'s top toward the floor (up -> minus the screen\'s vertical): no singularity, no flip', () => {
  /** The phone at `beta`, rolled `roll` about the screen's normal in the hand. */
  const rolled = (beta: number, roll: number): Quat => mul(hold(beta), about([0, 0, 1], roll));
  it('a slow hand roll (0 -> 10 deg in 0.1 steps) at every hold from -60 through -90 to -120: no camera step over 1 deg', () => {
    let worst = 0;
    for (let beta = -60; beta >= -120; beta -= 0.5) {
      let prev = 0;
      for (let r = 0.1; r <= 10.001; r += 0.1) {
        const y = shapeTilt(relativeLook(hold(beta), rolled(beta, r))).yaw;
        worst = Math.max(worst, Math.abs(y - prev));
        prev = y;
      }
    }
    expect(worst).toBeLessThan(1);
  });

  it('a 5 deg sideways tilt with a 2 deg hand roll, swept across the holds -60 -> -120 in 0.25 steps: no camera step over 1 deg (no flip at -90)', () => {
    let worst = 0;
    let prev: number | null = null;
    for (let beta = -60; beta >= -120; beta -= 0.25) {
      const y = shapeTilt(relativeLook(hold(beta), mul(rolled(beta, 2), about([0, 1, 0], -5)))).yaw;
      if (prev !== null) worst = Math.max(worst, Math.abs(y - prev));
      prev = y;
    }
    expect(worst).toBeLessThan(1);
  });

  it('a body turn there is still exact (it is all twist): 20 deg at holds -60, -85, -90, -120', () => {
    for (const beta of [-60, -85, -90, -120]) {
      const look = relativeLook(hold(beta), bodyTurn(hold(beta), 20));
      expect(look.yaw).toBeCloseTo(20, 6);
      expect(Math.abs(look.pitch)).toBeLessThan(1e-6);
    }
  });
});

describe('screenRoll: the hand turning the phone about the screen\'s normal (the start of a portrait-to-landscape turn)', () => {
  it('a 90 deg roll reads 90 at any hold; a body turn upright and a lean read 0', () => {
    for (const beta of [90, 45, 15]) {
      expect(screenRoll(hold(beta), mul(hold(beta), about([0, 0, 1], 90)))).toBeCloseTo(90, 6);
      expect(screenRoll(hold(beta), mul(hold(beta), about([0, 0, 1], -35)))).toBeCloseTo(-35, 6);
      expect(screenRoll(hold(beta), lean(hold(beta), 10))).toBeCloseTo(0, 6);
    }
    expect(screenRoll(hold(90), bodyTurn(hold(90), 20))).toBeCloseTo(0, 6);
  });
});

describe('upAtNeutral: gravity read now, carried into the neutral\'s frame (gravity late to start)', () => {
  it('a reading taken after a lean and a turn gives the neutral\'s own up', () => {
    const n = hold(45);
    const now = bodyTurn(lean(n, 12), 17);
    upAtNeutral(n, now, upOf(now)).forEach((v, i) => expect(v).toBeCloseTo(upOf(n)[i], 9));
  });
});

describe('leakHeading: the neutral eases toward the current heading (drift), never its pitch or swing', () => {
  it('over one tau the heading left is e^-1 of it; the pitch is untouched', () => {
    const n = hold(45);
    const now = bodyTurn(lean(n, 3), 0.8);
    const up = upOf(n);
    const before = relativeLook(n, now, up);
    const leaked = leakHeading(n, up, before.heading, TILT.leakTauMs);
    const after = relativeLook(leaked, now, up);
    expect(after.heading).toBeCloseTo(before.heading * Math.exp(-1), 6);
    expect(after.pitch).toBeCloseTo(before.pitch, 6);
  });

  it('an up of no direction leaks about the neutral\'s Z-up', () => {
    const n = hold(45);
    const now = bodyTurn(n, 0.8);
    const leaked = leakHeading(n, [0, 0, 0], relativeLook(n, now).heading, TILT.leakTauMs);
    expect(relativeLook(leaked, now).heading).toBeCloseTo(0.8 * Math.exp(-1), 6);
  });

  it('no time (or a clock stepped back) leaks nothing', () => {
    const n = hold(45);
    expect(leakHeading(n, upOf(n), 0.5, 0)).toEqual(n);
    expect(leakHeading(n, upOf(n), 0.5, -16)).toEqual(n);
  });
});

describe('H2 properties (fast-check): random holds and body turns', () => {
  it('hold beta in [0, 90], roll in [-15, 15], turn theta in +-40: lateral = theta +-0.5, pitch +-0.5', () => {
    fc.assert(
      fc.property(fc.double({ min: 0, max: 90, noNaN: true }), fc.double({ min: -15, max: 15, noNaN: true }), fc.double({ min: -40, max: 40, noNaN: true }), (beta, gamma, theta) => {
        const n = hold(beta, gamma);
        const look = relativeLook(n, bodyTurn(n, theta));
        expect(Math.abs(look.yaw - theta)).toBeLessThan(TOL);
        expect(Math.abs(look.pitch)).toBeLessThan(TOL);
        // and the camera: the same shaped turn, or the cap
        expect(Math.abs(shapeTilt(look).yaw - shapeTilt({ yaw: theta, pitch: 0 }).yaw)).toBeLessThan(TOL);
      }),
      { numRuns: 2000, seed: propertySeed() },
    );
  });

  it('a tipped sensor world, gravity giving up: the same', () => {
    fc.assert(
      fc.property(fc.double({ min: 0, max: 90, noNaN: true }), fc.double({ min: -40, max: 40, noNaN: true }), fc.double({ min: -45, max: 45, noNaN: true }), (beta, theta, tip) => {
        const W = about([0.6, 0.8, 0], tip);
        const n = hold(beta);
        const look = relativeLook(mul(W, n), mul(W, bodyTurn(n, theta)), upOf(n));
        expect(Math.abs(look.yaw - theta)).toBeLessThan(TOL);
        expect(Math.abs(look.pitch)).toBeLessThan(TOL);
      }),
      { numRuns: 1000, seed: propertySeed() },
    );
  });

  it('a sideways tilt keeps its full lateral at any hold (the reference the body turn now matches)', () => {
    fc.assert(
      fc.property(fc.double({ min: 0, max: 90, noNaN: true }), fc.double({ min: -20, max: 20, noNaN: true }), (beta, g) => {
        const n = hold(beta);
        expect(Math.abs(relativeLook(n, mul(n, about([0, 1, 0], -g))).yaw - g)).toBeLessThan(TOL);
      }),
      { numRuns: 1000, seed: propertySeed() },
    );
  });
});
