/**
 * NAV-LOGPOSE (handoff FINAL 11-17 section 6; plan U8): the orb's fine Look while it is ON. Position-based: the device's
 * turn from a neutral (the first sample after switch-on, a recenter, a rotation, a resume, or any refusal by the drive)
 * is shaped (dead zone, gain, caps) and smoothed into an offset the camera composes at its output (TiltDrive's set); a
 * phone held tilted holds the view turned, it never spins.
 * - NAV-1127 N5: the turn is measured against the world's up taken with the neutral (gravity's on the sensor path), so a
 *   body turn counts the same at any hold; inside the dead zone the neutral's heading leaks toward the phone's, so a
 *   still phone's drift never slides the view.
 * - Battery: nothing exists while OFF or hidden: no listener, no sensor, no frame. The handler only keeps the latest
 *   sample and asks for one frame; the frame reads it. Once the offset has landed no frame is asked until a sample comes.
 * - Off, hidden, pagehide, unmounted, a recenter, the screen rotated or the window resized (the Fold opened or closed):
 *   the offset is folded into the camera's pose (fold), so the view stays where it is drawn.
 * - No real sample within TILT.firstSampleMs of starting, or the sensor's error: `unavailable`.
 */
import { useEffect, useRef } from 'preact/hooks';
import type { TiltDrive } from '../stores/jog';
import {
  TILT,
  leakHeading,
  openTilt,
  relativeLook,
  screenAngle,
  screenRoll,
  shapeTilt,
  shiftHeading,
  smoothToward,
  upAtNeutral,
  upOf,
  type Quat,
  type TiltKind,
  type TiltSource,
  type Vec3,
} from './relativeOrientation';

const RAD = Math.PI / 180;
const ZERO = { yaw: 0, pitch: 0 } as const;

/** The offset (camera degrees: yaw + right, pitch + up) the orb's needle shows. */
export type TiltShown = { yaw: number; pitch: number };

export function useTiltLook(drive: TiltDrive, active: boolean, kind: TiltKind | null, show: (o: TiltShown) => void, unavailable: () => void): { recenter: () => void } {
  const recenter = useRef<() => void>(() => {});
  const out = useRef({ show, unavailable });
  out.current = { show, unavailable };

  useEffect(() => {
    if (!active || kind === null) return;
    let src: TiltSource | null = null;
    // the running source's gravity (its up now, or null: Z-up)
    let gravity: () => Vec3 | null = () => null;
    let neutral: Quat | null = null;
    // the world's up in the neutral's screen frame, taken with it (measured: gravity's, else Z-up until gravity reads)
    let up: Vec3 = [0, 0, 1];
    let measured = false;
    // the screen's angle at the neutral (B1), and the heading's last value and smoothed rate (deg/s; S2 drift)
    let angleAt = 0;
    let heading: number | null = null;
    let rate = 0;
    let shown: TiltShown = ZERO;
    let last = 0;
    let frame: number | undefined;
    let first: ReturnType<typeof setTimeout> | undefined;

    const renew = () => {
      neutral = null;
      shown = ZERO;
      out.current.show(ZERO);
    };
    const take = (q: Quat) => {
      neutral = q;
      const g = gravity();
      up = g ?? upOf(q);
      measured = g !== null;
      angleAt = screenAngle();
      heading = null;
      rate = 0;
    };
    const tick = (now: number) => {
      frame = undefined;
      const q = src?.latest();
      if (!q) return;
      if (neutral === null) {
        take(q);
        last = now;
        return;
      }
      if (!measured) {
        // S3: gravity's first reading came after the neutral: carry it back into the neutral's frame
        const g = gravity();
        if (g) [up, measured] = [upAtNeutral(neutral, q, g), true];
      }
      const dt = now - last;
      let look = relativeLook(neutral, q, up);
      if (heading !== null && dt > 0) {
        // S2: a heading changing slower than TILT.driftDegS is drift: the neutral moves with it (a held turn, rate 0, never)
        const dh = look.heading - heading;
        rate += ((dh * 1000) / dt - rate) * (1 - Math.exp(-dt / TILT.driftRateTauMs));
        if (Math.abs(rate) < TILT.driftDegS) {
          neutral = shiftHeading(neutral, up, dh);
          look = relativeLook(neutral, q, up);
        }
      }
      // N5: inside the dead zone the neutral's heading eases to the phone's too; neither ever moves the view
      if (Math.abs(look.yaw) < TILT.deadDeg) {
        neutral = leakHeading(neutral, up, look.heading, dt);
        look = relativeLook(neutral, q, up);
      }
      heading = look.heading;
      const target = shapeTilt(look);
      shown = smoothToward(shown, target, dt);
      last = now;
      // the pose's pitch is + down; the device's look up is +
      if (!drive.set(shown.yaw * RAD, -shown.pitch * RAD)) {
        // a finger, a drive or an ease has the view, or a fold since: this orientation is the new neutral
        take(q);
        shown = ZERO;
        out.current.show(ZERO);
        return;
      }
      out.current.show(shown);
      if (shown.yaw !== target.yaw || shown.pitch !== target.pitch) frame = requestAnimationFrame(tick);
    };
    const heard = () => {
      clearTimeout(first);
      if (frame === undefined) frame = requestAnimationFrame(tick);
    };
    const start = () => {
      if (src !== null || document.visibilityState === 'hidden') return;
      renew();
      src = openTilt(kind, heard, () => out.current.unavailable());
      gravity = src.up;
      first = setTimeout(() => {
        if (src?.latest() == null) out.current.unavailable();
      }, TILT.firstSampleMs);
    };
    const stop = () => {
      if (src === null) return;
      src.stop();
      src = null;
      clearTimeout(first);
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
      drive.fold();
      out.current.show(ZERO);
    };
    const refold = () => {
      if (src === null) return;
      drive.fold();
      renew();
    };
    // the screen turned or the window resized: the Fold opened keeps its offset (fold); the phone turned to the other
    // orientation (the screen's angle changed, or the hand's roll is past TILT.rotateRollDeg) drops it, never folding in
    // what the roll made (B1: it read as turn + pitch and parked the view at both caps)
    const turned = () => {
      if (src === null) return;
      const q = src.latest();
      if (neutral !== null && q !== null && (screenAngle() !== angleAt || Math.abs(screenRoll(neutral, q)) > TILT.rotateRollDeg)) drive.set(0, 0);
      else drive.fold();
      renew();
    };
    const visibility = () => (document.visibilityState === 'hidden' ? stop() : start());
    const orientation = (globalThis.screen as Screen | undefined)?.orientation as (ScreenOrientation & EventTarget) | undefined;

    recenter.current = refold;
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', stop);
    window.addEventListener('pageshow', start);
    window.addEventListener('resize', turned);
    orientation?.addEventListener?.('change', turned);
    start();
    return () => {
      recenter.current = () => {};
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', stop);
      window.removeEventListener('pageshow', start);
      window.removeEventListener('resize', turned);
      orientation?.removeEventListener?.('change', turned);
      stop();
    };
  }, [active, kind, drive]);

  return { recenter: () => recenter.current() };
}
