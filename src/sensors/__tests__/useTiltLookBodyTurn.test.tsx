import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/preact';
import { useTiltLook } from '../useTiltLook';
import { TILT, openTilt, quatOfEuler, shapeTilt, upOf, type Quat, type Vec3 } from '../relativeOrientation';
import type { TiltDrive } from '../../stores/jog';
import { handFrames } from '../../components/display/__tests__/freeDrivesScene';

// NAV-1127 N5 through the orb's sampling: a body turn about gravity turns the view the same at every hold, on both
// paths: deviceorientation (iOS; Z-up by spec) and the Generic Sensor (Android; up from GravitySensor at the neutral).
// A still phone's heading drift never slides the view. The U8 contracts hold for the gravity sensor too.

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
const hold = (beta: number): Quat => quatOfEuler(0, beta, 0);
const bodyTurn = (q: Quat, deg: number): Quat => mul(about([0, 0, 1], -deg), q);
/** deviceorientation's alpha, beta, gamma (Z-X'-Y'') of a device quaternion: quatOfEuler's inverse (beta in [-90, 90]). */
function eulerOf(q: Quat): [number, number, number] {
  const [x, y, z, w] = q;
  const r01 = 2 * (x * y - w * z);
  const r11 = 1 - 2 * (x * x + z * z);
  const r20 = 2 * (x * z - w * y);
  const r21 = 2 * (y * z + w * x);
  const r22 = 1 - 2 * (x * x + y * y);
  const beta = Math.asin(Math.max(-1, Math.min(1, r21))) / DEG;
  if (Math.abs(r21) > 1 - 1e-12) {
    // upright exactly (gimbal lock): gamma 0, the whole turn in alpha
    const r00 = 1 - 2 * (y * y + z * z);
    const r10 = 2 * (x * y + w * z);
    return [Math.atan2(r10, r00) / DEG, beta, 0];
  }
  return [Math.atan2(-r01, r11) / DEG, beta, Math.atan2(-r20, r22) / DEG];
}
function orientation(q: Quat): Event {
  const [alpha, beta, gamma] = eulerOf(q);
  const ev = new Event('deviceorientation');
  Object.defineProperties(ev, { alpha: { value: alpha }, beta: { value: beta }, gamma: { value: gamma } });
  return ev;
}
/** 20 deg past the 1 deg dead zone at 0.6: the camera's turn for a 20 deg body turn. */
const WANT = (20 - TILT.deadDeg) * TILT.gain;

class FakeOrientation extends EventTarget {
  static made: FakeOrientation[] = [];
  quaternion: number[] | null = null;
  started = 0;
  stopped = 0;
  readonly opts: unknown;
  constructor(opts: unknown) {
    super();
    this.opts = opts;
    FakeOrientation.made.push(this);
  }
  start() {
    this.started++;
  }
  stop() {
    this.stopped++;
  }
  read(q: Quat) {
    this.quaternion = [...q];
    this.dispatchEvent(new Event('reading'));
  }
}
class FakeGravity extends EventTarget {
  static made: FakeGravity[] = [];
  static throws: Error | null = null;
  x: number | null = null;
  y: number | null = null;
  z: number | null = null;
  started = 0;
  stopped = 0;
  readonly opts: unknown;
  constructor(opts: unknown) {
    super();
    this.opts = opts;
    if (FakeGravity.throws) throw FakeGravity.throws;
    FakeGravity.made.push(this);
  }
  start() {
    this.started++;
  }
  stop() {
    this.stopped++;
  }
  /** Gravity's reading (m/s^2, the accelerometer's sign: up), rounded to 0.1 as Chromium rounds it. */
  read(up: Vec3) {
    [this.x, this.y, this.z] = up.map((v) => Math.round(v * 9.81 * 10) / 10);
    this.dispatchEvent(new Event('reading'));
  }
  fail() {
    this.dispatchEvent(new Event('error'));
  }
}

let visibility: DocumentVisibilityState = 'visible';
let angle = 0;
beforeEach(() => {
  visibility = 'visible';
  angle = 0;
  FakeOrientation.made = [];
  FakeGravity.made = [];
  FakeGravity.throws = null;
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  vi.stubGlobal('screen', {
    orientation: Object.assign(new EventTarget(), {
      get angle() {
        return angle;
      },
    }),
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount(kind: 'event' | 'sensor' = 'event', active = true) {
  const frames = handFrames(1000, true);
  const set = vi.fn((_y: number, _p: number) => true);
  const drive = { set, fold: vi.fn<() => void>() } satisfies TiltDrive;
  const show = vi.fn();
  const unavailable = vi.fn();
  const hook = renderHook((p: { active: boolean }) => useTiltLook(drive, p.active, kind, show, unavailable), { initialProps: { active } });
  const yaw = () => m.set.mock.calls.at(-1)![0] / DEG;
  const pitch = () => -m.set.mock.calls.at(-1)![1] / DEG;
  const m = { frames, set, drive, show, unavailable, hook, yaw, pitch };
  return m;
}

/** Feed `q` (and gravity, on the sensor path) for `ms` at 30 Hz. */
function feed(m: ReturnType<typeof mount>, sample: () => unknown, ms: number) {
  for (let t = 0; t < ms; t += 33) {
    act(() => {
      sample();
    });
    m.frames.tick(33);
  }
}

describe('the deviceorientation path (iOS): items 1-4', () => {
  it.each([90, 45, 15])('item 1: a 20 deg body turn held at %i deg turns the view 11.4 deg (+-0.5), no pitch', (beta) => {
    const m = mount('event');
    feed(m, () => window.dispatchEvent(orientation(hold(beta))), 33);
    feed(m, () => window.dispatchEvent(orientation(bodyTurn(hold(beta), 20))), 1500);
    expect(Math.abs(m.yaw() - WANT)).toBeLessThan(0.5);
    expect(Math.abs(m.pitch())).toBeLessThan(0.5);
  });

  it('item 2: upright, a 10 deg body turn is (10 - 1) x 0.6, never the doubled 11.4', () => {
    const m = mount('event');
    feed(m, () => window.dispatchEvent(orientation(hold(90))), 33);
    feed(m, () => window.dispatchEvent(orientation(bodyTurn(hold(90), 10))), 1500);
    expect(m.yaw()).toBeCloseTo((10 - TILT.deadDeg) * TILT.gain, 4);
  });

  it('item 3: a 45 deg body turn at hold 60 sends no pitch; leaning back 6 deg sends (6 - 1) x 0.6 up', () => {
    const m = mount('event');
    feed(m, () => window.dispatchEvent(orientation(hold(60))), 33);
    feed(m, () => window.dispatchEvent(orientation(bodyTurn(hold(60), 45))), 1500);
    expect(m.yaw()).toBeCloseTo(TILT.yawCapDeg, 4);
    expect(Math.abs(m.pitch())).toBeLessThan(0.5);
    feed(m, () => window.dispatchEvent(orientation(mul(about([1, 0, 0], 6), hold(60)))), 1500);
    expect(Math.abs(m.yaw())).toBeLessThan(1e-6);
    expect(m.pitch()).toBeCloseTo((6 - TILT.deadDeg) * TILT.gain, 4);
  });

  it.each([0, 90, 270])('item 4: the screen at %i, a body turn right turns the view right (and left, left)', (a) => {
    angle = a;
    // the device turned `a` in the hand so the SCREEN stands upright-ish, tipped back 45
    const device = mul(hold(45), about([0, 0, 1], a));
    const m = mount('event');
    feed(m, () => window.dispatchEvent(orientation(device)), 33);
    feed(m, () => window.dispatchEvent(orientation(bodyTurn(device, 20))), 1500);
    expect(Math.abs(m.yaw() - WANT)).toBeLessThan(0.5);
    feed(m, () => window.dispatchEvent(orientation(bodyTurn(device, -20))), 1500);
    expect(Math.abs(m.yaw() + WANT)).toBeLessThan(0.5);
  });

  it('item 5: a 40 deg body turn at hold 15 holds at the 12 deg cap', () => {
    const m = mount('event');
    feed(m, () => window.dispatchEvent(orientation(hold(15))), 33);
    feed(m, () => window.dispatchEvent(orientation(bodyTurn(hold(15), 40))), 1500);
    expect(m.yaw()).toBe(TILT.yawCapDeg);
  });
});

describe('the Generic Sensor path (Android): up from GravitySensor, in a sensor world that need not be level', () => {
  // the relative sensor's world tipped 25 deg from level (D8 unverified): its quaternions say so, gravity does not
  const W = about([1, 0, 0], 25);
  const sensor = () => {
    vi.stubGlobal('RelativeOrientationSensor', FakeOrientation);
    vi.stubGlobal('GravitySensor', FakeGravity);
  };
  const reading = (q: Quat) => () => {
    FakeGravity.made.at(-1)!.read(upOf(q));
    FakeOrientation.made.at(-1)!.read(mul(W, q));
  };

  it('the gravity sensor is opened beside it, in the screen frame at the same rate', () => {
    sensor();
    mount('sensor');
    expect(FakeGravity.made).toHaveLength(1);
    expect(FakeGravity.made[0].opts).toEqual({ frequency: TILT.hz, referenceFrame: 'screen' });
    expect(FakeGravity.made[0].started).toBe(1);
  });

  it.each([90, 45, 15])('items 1 and 3: held at %i deg in a tipped sensor world, a 20 deg body turn is 11.4 deg (+-0.5), no pitch', (beta) => {
    sensor();
    const m = mount('sensor');
    feed(m, reading(hold(beta)), 33);
    feed(m, reading(bodyTurn(hold(beta), 20)), 1500);
    expect(Math.abs(m.yaw() - WANT)).toBeLessThan(0.5);
    expect(Math.abs(m.pitch())).toBeLessThan(0.5);
  });

  it('no GravitySensor (an older Chromium): the sensor world\'s Z is up; in a level world that is right', () => {
    vi.stubGlobal('RelativeOrientationSensor', FakeOrientation);
    vi.stubGlobal('GravitySensor', undefined);
    const m = mount('sensor');
    feed(m, () => FakeOrientation.made[0].read(hold(45)), 33);
    feed(m, () => FakeOrientation.made[0].read(bodyTurn(hold(45), 20)), 1500);
    expect(Math.abs(m.yaw() - WANT)).toBeLessThan(0.5);
  });

  it('GravitySensor that throws (a policy) or errors (no hardware): the orb still runs on Z-up, never "unavailable"', () => {
    vi.stubGlobal('RelativeOrientationSensor', FakeOrientation);
    vi.stubGlobal('GravitySensor', FakeGravity);
    FakeGravity.throws = new DOMException('blocked', 'SecurityError');
    const m = mount('sensor');
    feed(m, () => FakeOrientation.made[0].read(hold(45)), 33);
    feed(m, () => FakeOrientation.made[0].read(bodyTurn(hold(45), 20)), 1500);
    expect(Math.abs(m.yaw() - WANT)).toBeLessThan(0.5);
    expect(m.unavailable).not.toHaveBeenCalled();
    m.hook.unmount();
    FakeGravity.throws = null;
    const k = mount('sensor');
    const g = FakeGravity.made[0];
    g.read(upOf(hold(90)));
    g.fail();
    // the failed sensor's last reading is not trusted: Z-up again
    feed(k, () => FakeOrientation.made.at(-1)!.read(hold(45)), 33);
    feed(k, () => FakeOrientation.made.at(-1)!.read(bodyTurn(hold(45), 20)), 1500);
    expect(Math.abs(k.yaw() - WANT)).toBeLessThan(0.5);
    expect(k.unavailable).not.toHaveBeenCalled();
  });

  it('a gravity reading of no direction (all 0) is none', () => {
    vi.stubGlobal('RelativeOrientationSensor', FakeOrientation);
    vi.stubGlobal('GravitySensor', FakeGravity);
    const src = openTilt('sensor', () => {});
    FakeGravity.made[0].read([0, 0, 0]);
    expect(src.up()).toBeNull();
    FakeGravity.made[0].read([0, 1, 0]);
    expect(src.up()).toEqual([0, 1, 0]);
    // a reading with no values (a stopped sensor's nulls) is none too
    for (const axis of ['x', 'y', 'z'] as const) {
      FakeGravity.made[0].read([0, 1, 0]);
      FakeGravity.made[0][axis] = null;
      FakeGravity.made[0].dispatchEvent(new Event('reading'));
      expect(src.up()).toBeNull();
    }
    src.stop();
    expect(FakeGravity.made[0].stopped).toBe(1);
    expect(openTilt('event', () => {}).up()).toBeNull();
  });

  it('item 7: re-neutralised on rotation, the new up is gravity\'s THEN (an upright up kept would misread a 45 deg hold)', () => {
    sensor();
    const m = mount('sensor');
    feed(m, reading(hold(90)), 66);
    act(() => {
      (screen.orientation as unknown as EventTarget).dispatchEvent(new Event('change'));
    });
    expect(m.drive.fold).toHaveBeenCalledTimes(1);
    feed(m, reading(hold(45)), 33);
    feed(m, reading(bodyTurn(hold(45), 20)), 1500);
    expect(Math.abs(m.yaw() - WANT)).toBeLessThan(0.5);
    expect(Math.abs(m.pitch())).toBeLessThan(0.5);
  });

  it('a refusal by the drive (a thumb on the hat) takes a new neutral, and gravity\'s up with it', () => {
    sensor();
    const m = mount('sensor');
    feed(m, reading(hold(90)), 66);
    m.set.mockReturnValue(false);
    feed(m, reading(hold(45)), 33);
    m.set.mockReturnValue(true);
    feed(m, reading(bodyTurn(hold(45), 20)), 1500);
    expect(Math.abs(m.yaw() - WANT)).toBeLessThan(0.5);
    expect(Math.abs(m.pitch())).toBeLessThan(0.5);
  });

  it('item 7 (U8): OFF opens no gravity sensor; hidden and unmounted stop it with the orientation sensor', () => {
    sensor();
    const off = mount('sensor', false);
    expect(FakeGravity.made).toHaveLength(0);
    expect(FakeOrientation.made).toHaveLength(0);
    off.hook.rerender({ active: true });
    expect(FakeGravity.made).toHaveLength(1);
    visibility = 'hidden';
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(FakeGravity.made[0].stopped).toBe(1);
    expect(FakeOrientation.made[0].stopped).toBe(1);
    visibility = 'visible';
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(FakeGravity.made).toHaveLength(2);
    off.hook.rerender({ active: false });
    expect(FakeGravity.made[1].stopped).toBe(1);
    expect(FakeOrientation.made[1].stopped).toBe(1);
    expect(off.frames.pending()).toBe(0);
  });
});

describe('item 6: a still phone\'s heading drift never slides the view (the leak, TILT.leakTauMs)', () => {
  // the creep stated: 0.05 deg/s (3 deg a minute), a pessimistic relative-sensor yaw drift; retune from H0 (D9)
  const CREEP = 0.05;
  it.each([90, 45, 15])('60 s still at %i deg, the heading creeping 0.05 deg/s: every offset sent is 0', (beta) => {
    const m = mount('event');
    let t = 0;
    feed(
      m,
      () => {
        window.dispatchEvent(orientation(bodyTurn(hold(beta), CREEP * (t / 1000))));
        t += 33;
      },
      60_000,
    );
    expect(t).toBeGreaterThanOrEqual(60_000);
    expect(m.set.mock.calls.length).toBeGreaterThan(1000);
    expect(m.set.mock.calls.every(([y, p]) => y === 0 && p === 0)).toBe(true);
  });

  it('a 20 deg turn held 60 s is not leaked: the view stays turned (the leak works only inside the dead zone)', () => {
    const m = mount('event');
    feed(m, () => window.dispatchEvent(orientation(hold(45))), 33);
    feed(m, () => window.dispatchEvent(orientation(bodyTurn(hold(45), 20))), 60_000);
    expect(Math.abs(m.yaw() - WANT)).toBeLessThan(0.5);
    expect(m.yaw()).toBeCloseTo(shapeTilt({ yaw: 20, pitch: 0 }).yaw, 4);
  });

  it('after the turn, back to the drifted neutral: no offset left', () => {
    const m = mount('event');
    feed(m, () => window.dispatchEvent(orientation(hold(45))), 33);
    feed(m, () => window.dispatchEvent(orientation(bodyTurn(hold(45), 0.8))), 30_000);
    feed(m, () => window.dispatchEvent(orientation(hold(45))), 3000);
    expect(Math.abs(m.yaw())).toBe(0);
  });
});
