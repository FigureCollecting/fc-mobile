/**
 * NAV-LOGPOSE (handoff FINAL 11-17, section 6; plan U8): the source the Log-Pose orb's fine Look reads. Relative only:
 * the device's turn from a neutral taken at switch-on, in the screen's frame, as a yaw (turned right +) and a pitch
 * (looked up +), measured against gravity (NAV-1127 N5: a body turn counts at any hold). No compass and no location: a
 * relative orientation and gravity's direction are all it asks for.
 * - Which API: the Generic Sensor RelativeOrientationSensor (screen frame, 30 Hz), with GravitySensor beside it for the
 *   up axis, where their permission is not denied; else deviceorientation (Z-up; iOS asks permission for it, inside the
 *   orb's click: askTilt); else none.
 * - Available only once a first real sample arrives within 1 s (probeTilt): a desktop's API with no hardware is none.
 * - The handlers only keep the latest sample; the orb's frame reads it (useTiltLook). Quaternions throughout, so a phone
 *   held upright (beta 90) has no gimbal lock.
 */

/** A unit quaternion [x, y, z, w] (the Generic Sensor's order): the device's frame turned into the world's. */
export type Quat = readonly [number, number, number, number];

/**
 * Plan section 3 (starting values, to tune on the Fold): 1 deg of the device is 0.6 deg of the camera past a 1 deg dead
 * zone, capped (12 deg of yaw and 8 of pitch at the opening view, up to 16 and 11 up close: see below); smoothed
 * exponentially (tau, ms); the sensor's rate; the first sample's wait. The camera's own cone still bounds the sum.
 * - yawCapDeg, pitchCapDeg: the caps at the opening view and further back (NAV-1218 Y2). closeYawCapDeg,
 *   closePitchCapDeg: the caps at closeMm (mm from the cabinet fronts) or nearer; tiltCaps eases between them.
 * - leakTauMs (NAV-1127 N5): the heading drift leak's time constant. Inside the dead zone the neutral's heading eases to
 *   the phone's, so a still phone's drift of d deg/s settles at d x tau (10 s: 0.05 deg/s settles at 0.5 deg, inside the
 *   1 deg dead zone; drift up to deadDeg / tau = 0.1 deg/s never moves the view). Retune from H0 (D9). Faster drift is
 *   its own unit after H0 (NAV-DRIFT).
 * - rotateRollDeg (N5 B1): a hand roll about the screen's normal past this is the phone being turned to the other
 *   orientation: at the screen's turn its offset is dropped, never folded in.
 */
export const TILT = {
  gain: 0.6,
  deadDeg: 1,
  yawCapDeg: 12,
  pitchCapDeg: 8,
  closeYawCapDeg: 16,
  closePitchCapDeg: 11,
  closeMm: 500,
  tauMs: 80,
  hz: 30,
  firstSampleMs: 1000,
  leakTauMs: 10_000,
  rotateRollDeg: 30,
} as const;

const RAD = Math.PI / 180;

const mul = (a: Quat, b: Quat): Quat => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const conj = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];

/** deviceorientation's alpha, beta, gamma (deg; Z-X'-Y'' intrinsic) as a quaternion (the W3C's getQuaternion). */
export function quatOfEuler(alpha: number, beta: number, gamma: number): Quat {
  const [z, x, y] = [alpha, beta, gamma].map((d) => (d * RAD) / 2);
  const [cX, cY, cZ] = [Math.cos(x), Math.cos(y), Math.cos(z)];
  const [sX, sY, sZ] = [Math.sin(x), Math.sin(y), Math.sin(z)];
  return [sX * cY * cZ - cX * sY * sZ, cX * sY * cZ + sX * cY * sZ, cX * cY * sZ + sX * sY * cZ, cX * cY * cZ - sX * sY * sZ];
}

/** A device-frame quaternion in the screen's frame, the screen turned `angleDeg` (screen.orientation.angle) from upright. */
export function toScreen(q: Quat, angleDeg: number): Quat {
  const h = (-angleDeg * RAD) / 2;
  return mul(q, [0, 0, Math.sin(h), Math.cos(h)]);
}

/** A 3-vector in the screen's frame (x right, y up the screen, z out of it toward the face). */
export type Vec3 = readonly [number, number, number];

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const scaled = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
/** `a` at length 1, or null when it is no direction (zero, NaN). */
const unit = (a: Vec3): Vec3 | null => {
  const n = Math.hypot(a[0], a[1], a[2]);
  return n > 1e-9 ? scaled(a, 1 / n) : null;
};
/** The part of `a` square to the unit `n`, at length 1 (null when `a` lies along `n`). */
const square = (a: Vec3, n: Vec3) => unit([a[0] - n[0] * dot(a, n), a[1] - n[1] * dot(a, n), a[2] - n[2] * dot(a, n)]);
/** The rotation by `rad` about the unit `axis`. */
const turnAbout = (axis: Vec3, rad: number): Quat => [...scaled(axis, Math.sin(rad / 2)), Math.cos(rad / 2)] as unknown as Quat;

/** The world's up (its +Z) in the frame of `q` (Z-up worlds: deviceorientation's by spec, Android's relative sensor in practice). */
export function upOf(q: Quat): Vec3 {
  const [x, y, z, w] = q;
  // conj(q) applied to (0, 0, 1): the rotation matrix's third row
  return [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)];
}

/**
 * NAV-1127 N5 (R8 a): the turn from `neutral` to `now` (deg), measured against `up`, the world's up in the neutral's
 * screen frame (gravity's at the neutral; else the neutral's Z-up). Yaw + is turned right, pitch + is looking up.
 * The relative turn is split (swing-twist) into a twist about up, the body's turn (`heading`), and a swing square to up:
 * - yaw = the heading + the swing about the screen's vertical, the latter weighted 1 / (1 + up . vertical): a body turn
 *   and a sideways tilt then turn the view the same at ANY hold, and upright (up = the vertical) the turn counts once;
 * - pitch = the swing about the screen's level horizontal, so a body turn leaks no pitch and leaning back is pitch.
 */
export function relativeLook(neutral: Quat, now: Quat, up?: Vec3): { yaw: number; pitch: number; heading: number } {
  let r = mul(conj(neutral), now);
  if (r[3] < 0) r = [-r[0], -r[1], -r[2], -r[3]];
  const u = (up && unit(up)) ?? unit(upOf(neutral))!;
  const twist = 2 * Math.atan2(dot(r as unknown as Vec3, u), r[3]);
  const s = mul(conj(turnAbout(u, twist)), r);
  // the swing as a rotation vector (its axis is square to up)
  const sin = Math.hypot(s[0], s[1], s[2]);
  const swing = sin < 1e-12 ? ([0, 0, 0] as Vec3) : scaled([s[0], s[1], s[2]], (2 * Math.atan2(sin, s[3])) / sin);
  // the screen's level horizontal, and its vertical square to that (the phone on its side: the screen's y stands in)
  const across = square([1, 0, 0], u) ?? square([0, 1, 0], u)!;
  const vertical = square([0, 1, 0], across) ?? u;
  // the weight 1 / (1 + up . vertical) stops at 1 once the screen's top tips below level (S1: toward 1 / 0 as the top
  // points to the floor, a hand roll there read as a 23x turn, flipping sign across straight down)
  const lean = Math.max(1, 1 + dot(u, vertical));
  const lateral = twist + dot(swing, vertical) / lean;
  const deg = (v: number) => (Math.abs(v) < 1e-12 ? 0 : v / RAD);
  return { yaw: deg(-lateral), pitch: deg(dot(swing, across)), heading: deg(-twist) };
}

/**
 * Against the relative sensor's heading drift (it has no compass): the neutral turned about `up` toward the current
 * `heading` (deg, relativeLook's), closing 1 - e^(-dt / TILT.leakTauMs) of it. The orb leaks only while the turn is inside
 * the dead zone, so the leak never moves the view.
 */
export function leakHeading(neutral: Quat, up: Vec3, heading: number, dtMs: number): Quat {
  if (!(dtMs > 0)) return neutral;
  const u = unit(up) ?? unit(upOf(neutral))!;
  const k = 1 - Math.exp(-dtMs / TILT.leakTauMs);
  return mul(neutral, turnAbout(u, -heading * RAD * k));
}

/** `g` (a direction in `now`'s screen frame, e.g. gravity read late) in the neutral's frame. */
export function upAtNeutral(neutral: Quat, now: Quat, g: Vec3): Vec3 {
  const r = mul(conj(neutral), now);
  const v = mul(mul(r, [g[0], g[1], g[2], 0]), conj(r));
  return [v[0], v[1], v[2]];
}

/**
 * NAV-1127 N5 B1: how far the hand has turned the phone about the screen's normal since the neutral (deg, counter-
 * clockwise +): the start of a portrait-to-landscape turn, which the OS's screen turn follows.
 */
export function screenRoll(neutral: Quat, now: Quat): number {
  const [x, y, z, w] = mul(conj(neutral), now);
  // the screen's x now, in the neutral's frame: the rotation's first column
  return Math.atan2(2 * (x * y + w * z), 1 - 2 * (y * y + z * z)) / RAD;
}

/** The tilt's caps (deg): how far it may turn the view sideways (yaw) and up or down (pitch). */
export type TiltCaps = { yaw: number; pitch: number };

/**
 * NAV-1218 Y2 (Ross 12-18, NAV-YAW-RANGE c, "only moderately adaptive ... a little more look ability esp up close"): the
 * caps by the eye's distance from the cabinet fronts (`zMm`) and the opening view's (`openMm`, the framing's): the close
 * caps at TILT.closeMm or nearer, today's at the opening view or further, linear between. A distance that is no number,
 * or an opening view with no room for the ramp, keeps today's caps past closeMm.
 */
export function tiltCaps(zMm: number, openMm: number): TiltCaps {
  const far = { yaw: TILT.yawCapDeg, pitch: TILT.pitchCapDeg };
  if (!Number.isFinite(zMm) || !Number.isFinite(openMm)) return far;
  if (zMm <= TILT.closeMm) return { yaw: TILT.closeYawCapDeg, pitch: TILT.closePitchCapDeg };
  if (openMm <= TILT.closeMm || zMm >= openMm) return far;
  const t = (openMm - zMm) / (openMm - TILT.closeMm);
  return { yaw: far.yaw + (TILT.closeYawCapDeg - far.yaw) * t, pitch: far.pitch + (TILT.closePitchCapDeg - far.pitch) * t };
}

/** The device's turn (deg) as the camera's offset (deg): the dead zone taken off its edge, the gain, the caps (TILT's when none given). */
export function shapeTilt(look: { yaw: number; pitch: number }, caps?: TiltCaps): { yaw: number; pitch: number } {
  const shape = (d: number, cap: number) => {
    if (!Number.isFinite(d)) return 0;
    const past = Math.max(0, Math.abs(d) - TILT.deadDeg) * TILT.gain;
    return past === 0 ? 0 : Math.sign(d) * Math.min(cap, past);
  };
  return { yaw: shape(look.yaw, caps?.yaw ?? TILT.yawCapDeg), pitch: shape(look.pitch, caps?.pitch ?? TILT.pitchCapDeg) };
}

/** The offset shown moved toward the one asked for over `dtMs` (exponential, TILT.tauMs); within 0.01 deg it lands. */
export function smoothToward(from: { yaw: number; pitch: number }, to: { yaw: number; pitch: number }, dtMs: number): { yaw: number; pitch: number } {
  if (!(dtMs > 0)) return from;
  const k = 1 - Math.exp(-dtMs / TILT.tauMs);
  const step = (a: number, b: number) => (Math.abs(b - a) < 0.01 ? b : a + (b - a) * k);
  return { yaw: step(from.yaw, to.yaw), pitch: step(from.pitch, to.pitch) };
}

export type TiltKind = 'sensor' | 'event';

/** A running source: its latest sample (null before one), the world's up in the screen frame now if it measures it, and its stop. */
export interface TiltSource {
  readonly kind: TiltKind;
  latest(): Quat | null;
  /** GravitySensor's latest reading as a unit vector (the sensor path); null where there is none (use upOf). */
  up(): Vec3 | null;
  stop(): void;
}

/** The Generic Sensors this needs (not in TypeScript's DOM library). */
interface OrientationSensor extends EventTarget {
  readonly quaternion: readonly number[] | null;
  start(): void;
  stop(): void;
}
type SensorOpts = { frequency: number; referenceFrame: 'screen' | 'device' };
type OrientationSensorCtor = new (opts: SensorOpts) => OrientationSensor;
interface GravityReader extends EventTarget {
  readonly x: number | null;
  readonly y: number | null;
  readonly z: number | null;
  start(): void;
  stop(): void;
}
type GravityCtor = new (opts: SensorOpts) => GravityReader;
const gravityCtor = (): GravityCtor | undefined => (globalThis as { GravitySensor?: GravityCtor }).GravitySensor;

/**
 * NAV-1127 N5: GravitySensor beside the orientation sensor, the up axis at a neutral (D8: the relative sensor's world
 * need not be level). Optional: none, a constructor that throws, or its error leave `up` null and the orb on Z-up.
 * Read in the DEVICE frame and turned into the screen's here, by the rule the orientation sensor's screen frame follows
 * (toScreen): Chromium 151 turns GravitySensor's own 'screen' reading the other way at angles 90 and 270
 * (evidence/probe/rot-frame-probe.out: upright landscape, the orientation upright but gravity pointing down the screen).
 */
function openGravity(): { up(): Vec3 | null; stop(): void } {
  const none = { up: () => null, stop: () => {} };
  const Gravity = gravityCtor();
  if (!Gravity) return none;
  let up: Vec3 | null = null;
  let sensor: GravityReader;
  try {
    sensor = new Gravity({ frequency: TILT.hz, referenceFrame: 'device' });
  } catch {
    return none;
  }
  const onReading = () => {
    const g = unit([sensor.x ?? Number.NaN, sensor.y ?? Number.NaN, sensor.z ?? Number.NaN]);
    // v_screen = Rz(angle) v_device, as q_screen = q_device Rz(-angle)
    const a = screenAngle() * RAD;
    up = g === null ? null : [g[0] * Math.cos(a) - g[1] * Math.sin(a), g[0] * Math.sin(a) + g[1] * Math.cos(a), g[2]];
  };
  const onError = () => {
    up = null;
  };
  sensor.addEventListener('reading', onReading);
  sensor.addEventListener('error', onError);
  sensor.start();
  return {
    up: () => up,
    stop: () => {
      sensor.removeEventListener('reading', onReading);
      sensor.removeEventListener('error', onError);
      sensor.stop();
    },
  };
}
/** iOS 13+ asks before deviceorientation reaches a page. */
type PermissionAsker = { requestPermission?: () => Promise<string> };

const sensorCtor = (): OrientationSensorCtor | undefined => (globalThis as { RelativeOrientationSensor?: OrientationSensorCtor }).RelativeOrientationSensor;
const eventCtor = (): PermissionAsker | undefined => (globalThis as { DeviceOrientationEvent?: PermissionAsker }).DeviceOrientationEvent;

/** The screen's turn from upright (deg): screen.orientation, else the old window.orientation (iOS), else 0. */
export function screenAngle(): number {
  const angle = (globalThis.screen as Screen | undefined)?.orientation?.angle;
  if (typeof angle === 'number') return angle;
  const old = (globalThis as { orientation?: number }).orientation;
  return typeof old === 'number' ? (old + 360) % 360 : 0;
}

/**
 * Start the `kind` source; `heard` is told of each real sample (it should only ask for a frame), `failed` of the
 * sensor's error (no hardware, a permission refused). The sensor's constructor may throw (a policy blocks it).
 */
export function openTilt(kind: TiltKind, heard: () => void, failed?: () => void): TiltSource {
  let latest: Quat | null = null;
  if (kind === 'sensor') {
    const sensor = new (sensorCtor()!)({ frequency: TILT.hz, referenceFrame: 'screen' });
    const onReading = () => {
      const q = sensor.quaternion;
      if (!q || q.length !== 4) return;
      latest = [q[0], q[1], q[2], q[3]];
      heard();
    };
    const onError = () => failed?.();
    sensor.addEventListener('reading', onReading);
    sensor.addEventListener('error', onError);
    sensor.start();
    const gravity = openGravity();
    return {
      kind,
      latest: () => latest,
      up: gravity.up,
      stop: () => {
        sensor.removeEventListener('reading', onReading);
        sensor.removeEventListener('error', onError);
        sensor.stop();
        gravity.stop();
      },
    };
  }
  const onEvent = (e: Event) => {
    const { alpha, beta, gamma } = e as DeviceOrientationEvent;
    if (beta === null || gamma === null || beta === undefined || gamma === undefined) return;
    latest = toScreen(quatOfEuler(alpha ?? 0, beta, gamma), screenAngle());
    heard();
  };
  window.addEventListener('deviceorientation', onEvent);
  return { kind, latest: () => latest, up: () => null, stop: () => window.removeEventListener('deviceorientation', onEvent) };
}

/** Whether the sensor's permissions are not denied (a query that cannot answer is no denial). */
async function sensorAllowed(): Promise<boolean> {
  try {
    // (the Generic Sensor's names, not in TypeScript's PermissionName)
    const names = ['accelerometer', 'gyroscope'] as unknown as PermissionName[];
    const states = await Promise.all(names.map((name) => navigator.permissions.query({ name })));
    return states.every((s) => s.state !== 'denied');
  } catch {
    return true;
  }
}

/** Open `kind` until its first real sample or `ms`, then stop it: whether one came. */
function firstSample(kind: TiltKind, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    let src: TiltSource | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = (ok: boolean) => {
      clearTimeout(timer);
      src?.stop();
      src = null;
      resolve(ok);
    };
    try {
      src = openTilt(kind, () => done(true), () => done(false));
    } catch {
      resolve(false);
      return;
    }
    timer = setTimeout(() => done(false), ms);
  });
}

export type TiltProbe = TiltKind | 'ask' | 'none';

/**
 * Which source this device can give the orb: iOS's permissioned deviceorientation ('ask': nothing opened until the orb's
 * click), else the first of the sensor and deviceorientation to give a real sample within `ms` each, else none.
 * Whatever it opened is stopped before it resolves.
 */
export async function probeTilt(ms: number = TILT.firstSampleMs): Promise<TiltProbe> {
  const event = eventCtor();
  if (typeof event?.requestPermission === 'function') return 'ask';
  if (sensorCtor() && (await sensorAllowed()) && (await firstSample('sensor', ms))) return 'sensor';
  if (event && (await firstSample('event', ms))) return 'event';
  return 'none';
}

/**
 * iOS: ask for deviceorientation. Called synchronously in the orb's click (the permission needs the click's activation:
 * nothing is awaited before it). null: nothing to ask; else whether it was granted.
 */
export function askTilt(): Promise<boolean> | null {
  const ask = eventCtor()?.requestPermission;
  if (typeof ask !== 'function') return null;
  return ask.call(eventCtor()).then(
    (state) => state === 'granted',
    () => false,
  );
}
