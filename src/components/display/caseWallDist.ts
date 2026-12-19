/**
 * NAV-1218-W (Ross 12-18, WALLDIST): how far back from the fronts (z = 0) the eye may stand. "Limit width to the lesser
 * of 5m or the ratio that corresponds to wall height (plus suitable margin to see ceiling/floor above/below shelving)".
 * At the eye's z, the camera's frame (w x h CSS px, focal f px) shows z h / f mm of height and z w / f mm of width, so:
 *
 *   d_max = min(room, max(d_open, min(setting, 5000, H_cap f / h, 5000 f / w)))
 *
 * with H_cap the room's ceiling plus WALL_VIEW_MARGIN of it above and below, d_open the opening (and reset) view's z,
 * never cut (a reset never lands outside the space), and the room's own limit (eyeSpace z1) never passed. On a portrait
 * frame the height term binds (it caps the width); on a wide landscape frame the 5 m width term does.
 * The setting ("Furthest back") is the device's (casePrefs), never the account's.
 */
import type { Camera } from './caseCamera';
import type { Box } from './caseFraming';

/** The room shown above and below the ceiling's height at the furthest view, as a fraction of the ceiling (each side). */
export const WALL_VIEW_MARGIN = 0.125;
/** Never more of the wall's width than this across the frame (Ross: "the lesser of 5m or ..."). */
export const WALL_WIDTH_MAX_MM = 5000;
/** The "Furthest back" setting: 1 to 5 m in 0.25 m steps, 5 m by default (then the geometric cap governs). */
export const FURTHEST_MIN_MM = 1000;
export const FURTHEST_MAX_MM = 5000;
export const FURTHEST_STEP_MM = 250;
/** A back drive this near the far side (or past it) is held against it: the far cue shows. */
export const FAR_CUE_MM = 10;

const finite = (v: number): number => (Number.isFinite(v) ? v : Infinity);

/**
 * The furthest the eye may stand (mm from the fronts) for the opening camera `opening` (its frame as drawn, its lens),
 * a room of `ceilingMm`, the setting `userMm` and the room's own limit `roomMm`. A term that is not a number is no limit.
 */
export function furthestMm(opening: Camera, ceilingMm: number, userMm: number, roomMm: number, margin: number = WALL_VIEW_MARGIN): number {
  const { width: w, height: h } = opening.frame;
  const f = opening.focalPx;
  const height = finite((ceilingMm * (1 + 2 * margin) * f) / h);
  const width = finite((WALL_WIDTH_MAX_MM * f) / w);
  const cap = Math.min(finite(userMm), FURTHEST_MAX_MM, height, width);
  const open = Number.isFinite(opening.z) ? opening.z : -Infinity;
  return Math.min(finite(roomMm), Math.max(open, cap));
}

/** The stored setting: a finite number clamped to [FURTHEST_MIN_MM, FURTHEST_MAX_MM]; anything else the default. */
export function readFurthest(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return FURTHEST_MAX_MM;
  return Math.min(FURTHEST_MAX_MM, Math.max(FURTHEST_MIN_MM, value));
}

/** Where the eye may be, its far side brought in to `z1` (never pushed out past the room's). */
export function capSpace(space: Box, z1: number): Box {
  return z1 < space.z1 ? { ...space, z1 } : space;
}

/** A depth drive backing away (r < 0) with the eye at the far side (within FAR_CUE_MM) or past it. */
export function heldAtFar(r: number, z: number, z1: number): boolean {
  return r < 0 && z >= z1 - FAR_CUE_MM;
}
