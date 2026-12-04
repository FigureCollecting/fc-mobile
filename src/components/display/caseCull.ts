/**
 * What the case draws (MOB-NAV-2, Ross 2026-10-13: "realistically, we could
 * limit to probably 4 or 5 cabinets drawn at a time"). Chrome rasters every
 * face of the scene, a layer under a perspective, at no less than the
 * device pixel ratio per element pixel and well past what shows, so the
 * phone's GPU tile budget is spent by what the DOM holds, not by what the
 * screen shows: the Fold8 ghosted its whole chrome when the case held some
 * hundred viewports of faces. So the case draws at most five cabinets, the
 * ones nearest the frame centre; inside them only what draws into the frame
 * and half a viewport round it (each face cut to it, nothing hidden under a
 * board); every face at the px per mm the screen shows it; and it re-culls
 * on a camera change, the margin absorbing small moves. Pure maths, no DOM.
 */
import { castRay, project, rayHitPlane, type Camera, type Frame, type Vec3 } from './caseCamera';
import type { RoomSpan } from './caseFraming';
import { sideOverhangMm } from './cabinetProfile';
import type { WallLayout, WallSlot } from './packCabinets';

/** Ross 2026-10-13: the most cabinets drawn at a time (and so on one wall page) where the panel needs no more; the fallback. */
export const MAX_DRAWN_CABINETS = 5;
/**
 * CF1 (a): the most a panel may draw, so the full-height wall (CASE-FB1) spans a wide or short panel with no bands at
 * its sides: each panel draws as many as its frame shows fronts (wallCamera), up to this; the scene's layers stay
 * under the 3-viewport ceiling (e2e/case-budget). CF1 (b), the frame cropped to five, is this set to MAX_DRAWN_CABINETS.
 * G2 (close-out 2): the most any of the Fold8's four panels needs for any wall pattern at any headroom up to
 * TOP_CLEARANCE_CAP_MM (fullHeightCap; measured in caseFraming.test: the Detolf wall on the sideways cover, 20 when
 * Detolfs butted together, 19 since they stand half an inch apart; kept at 20), so no Fold8 panel is ever cropped; only
 * a wider frame (a desktop window) is.
 */
export const DRAWN_CABINETS_LIMIT = 20;
/** What the case draws past the frame on each side, as a share of the frame: half a viewport. */
export const CULL_MARGIN = 0.5;
/** A drawn cabinet keeps its place until another draws nearer the frame centre by this share of the frame width. */
export const CABINET_HYSTERESIS = 0.1;
/** The case re-culls once the picture has moved this share of the frame width since it last did (half the margin). */
export const RECULL_SHARE = 0.25;
/** Nothing nearer the camera than this (mm along its axis) is drawn. */
export const NEAR_MM = 10;
/** The coarsest px per mm a face is drawn at. */
export const TEXEL_SCALE_MIN = 1 / 64;
/**
 * Ross 2026-10-12 (12:2xC): the most figures drawn at a time, with five cabinets drawn. G1 (close-out 2): with more
 * cabinets drawn (CF1 a) the cap scales with them (figureCap), so no cabinet the frame shows stands empty; this is
 * what figuresToDraw caps at when it is given no cap.
 */
export const MAX_DRAWN_FIGURES = 250;
/**
 * G1: the most figures drawn at a time on any panel, whatever the drawn cabinets hold: the most the scene was measured
 * drawing under the 3-viewport ceiling of its layers (e2e/case-budget, the densest wall: one 17 mm figure in every
 * slot, labels on, fifteen KLINGSBOs drawn on the sideways cover: 1,440 figures, 2.49 viewports), the figures past
 * their budget of px drawn coarser (figureScales). Past it figuresToDraw thins every cabinet in turn, never one empty.
 */
export const DRAWN_FIGURES_LIMIT = 1440;
/**
 * What the figures' layers may cost together, element px, as a share of the frame's area: their pictures, at the
 * scene's px per mm, are what fills the tile budget (a 35 mm figure's picture is some 150 mm wide), and stepping the
 * camera in raises that px per mm; the faces, on their texel grids, cost a fraction of a viewport.
 */
export const FIGURE_BUDGET_VIEWPORTS = 1.5;
/**
 * SHARP-2 (Ross 11-24): the finest px per mm a figure is drawn at (figureTexelScale): close up, the screen shows a
 * figure at more than the faces' 1, so its picture is drawn at up to this, out of what is left of the scene's; the faces stay at 1.
 */
export const FIGURE_TEXEL_MAX = 2;
/**
 * SHARP-2: what the figures may cost together once some are drawn finer than the scene, as a share of the frame's area,
 * where the scene leaves it under its ceiling (caseBudget's figuresMost). At FIGURE_BUDGET_VIEWPORTS a full wall close up
 * has nothing to spare for it (the open Fold, the cover); half a frame over it draws the nearest the centre at what the
 * eye asks on every panel.
 */
export const FIGURE_CLOSE_VIEWPORTS = 2;

/** A face's own element size in px, when it is not its size in the world at the scene's px per mm. */
export interface TexelGrid {
  readonly u: number;
  readonly v: number;
}

/**
 * A face of one flat colour (steel, wood, a rod, a glass edge or fill) looks the same at any resolution, so it is
 * drawn on this grid and its matrix stretches it onto the face: it costs 16 px whatever its size or slant.
 */
export const FLAT_GRID: TexelGrid = { u: 4, v: 4 };
/** A face of a smooth gradient (a contact shadow, a rack's board): this grid, stretched the same way. */
export const GRADIENT_GRID: TexelGrid = { u: 16, v: 16 };

/** A picture: the camera and how far (CSS px) the drawn photo is slid (CC4 pan). */
export interface CullView {
  readonly camera: Camera;
  readonly panPx: number;
}

/** A rectangle in the frame's CSS px. */
export interface Rect {
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly y1: number;
}

/** The part [s0, s1] x [t0, t1] of a face a + s u + t v (s, t in [0, 1]). */
export interface Trim {
  readonly s0: number;
  readonly s1: number;
  readonly t0: number;
  readonly t1: number;
}

/** The frame and `margin` of its size round it. */
export function cullRect(frame: Frame, margin: number = CULL_MARGIN): Rect {
  return { x0: -frame.width * margin, x1: frame.width * (1 + margin), y0: -frame.height * margin, y1: frame.height * (1 + margin) };
}

/**
 * The conditions (each >= 0) for a world point to draw inside `rect`, in front of the near plane: affine in the
 * point, as the camera's frustum planes are planes. NAV-1A: a turned camera's offsets are turned first (project).
 */
export function frustum(view: CullView, rect: Rect): ((p: Vec3) => number)[] {
  const { camera, panPx } = view;
  const sin = Math.sin(camera.pitch);
  const cos = Math.cos(camera.pitch);
  const yaw = camera.yaw;
  const yc = Math.cos(yaw ?? 0);
  const ys = Math.sin(yaw ?? 0);
  const f = camera.focalPx;
  const cx = camera.frame.width / 2 + panPx;
  const cy = camera.frame.height / 2;
  const parts = (p: Vec3) => {
    let dx = p[0] - camera.x;
    const dy = p[1] - camera.y;
    let dz = p[2] - camera.z;
    if (yaw) [dx, dz] = [dx * yc + dz * ys, dz * yc - dx * ys];
    return { dx, up: dy * cos - dz * sin, depth: -dy * sin - dz * cos };
  };
  return [
    (p) => parts(p).depth - NEAR_MM,
    (p) => {
      const q = parts(p);
      return f * q.dx + (cx - rect.x0) * q.depth;
    },
    (p) => {
      const q = parts(p);
      return (rect.x1 - cx) * q.depth - f * q.dx;
    },
    (p) => {
      const q = parts(p);
      return (cy - rect.y0) * q.depth - f * q.up;
    },
    (p) => {
      const q = parts(p);
      return f * q.up + (rect.y1 - cy) * q.depth;
    },
  ];
}

type St = readonly [number, number];

/** Sutherland-Hodgman: the part of a convex polygon where the affine l(s, t) >= 0. */
export function clipConvex(poly: readonly St[], l: (s: number, t: number) => number): St[] {
  const out: St[] = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    const lp = l(p[0], p[1]);
    const lq = l(q[0], q[1]);
    if (lp >= 0) out.push(p);
    if (lp >= 0 !== lq >= 0) {
      const k = lp / (lp - lq);
      out.push([p[0] + k * (q[0] - p[0]), p[1] + k * (q[1] - p[1])]);
    }
  }
  return out;
}

const at = (a: Vec3, u: Vec3, v: Vec3, s: number, t: number): Vec3 => [a[0] + s * u[0] + t * v[0], a[1] + s * u[1] + t * v[1], a[2] + s * u[2] + t * v[2]];

/** NAV-1A: the part of the flat face a + s u + t v that draws inside `rect` in front of the near plane, as world points (its corners); none when nothing does. */
export function faceInView(view: CullView, a: Vec3, u: Vec3, v: Vec3, rect: Rect): Vec3[] {
  let poly: St[] = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ];
  for (const plane of frustum(view, rect)) {
    const l0 = plane(a);
    const ls = plane(at(a, u, v, 1, 0)) - l0;
    const lt = plane(at(a, u, v, 0, 1)) - l0;
    poly = clipConvex(poly, (s, t) => l0 + s * ls + t * lt);
    if (poly.length === 0) return [];
  }
  return poly.map(([s, t]) => at(a, u, v, s, t));
}

/** The six faces of the box x0..x1, y0..y1, z0..z1, each a corner and its two sides. */
export function boxFaces(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): [Vec3, Vec3, Vec3][] {
  return [
    [[x0, y0, z1], [x1 - x0, 0, 0], [0, y1 - y0, 0]],
    [[x0, y0, z0], [x1 - x0, 0, 0], [0, y1 - y0, 0]],
    [[x0, y0, z0], [0, 0, z1 - z0], [0, y1 - y0, 0]],
    [[x1, y0, z0], [0, 0, z1 - z0], [0, y1 - y0, 0]],
    [[x0, y1, z0], [x1 - x0, 0, 0], [0, 0, z1 - z0]],
    [[x0, y0, z0], [x1 - x0, 0, 0], [0, 0, z1 - z0]],
  ];
}

/**
 * The part of the flat face a + s u + t v that draws inside `rect` in front of the near plane: the face cut by
 * the camera's frustum through `rect` (exact, the planes meeting the face in lines), as the bounding box of what
 * is left in (s, t); null when nothing of it does.
 */
export function trimFace(view: CullView, a: Vec3, u: Vec3, v: Vec3, rect: Rect): Trim | null {
  let poly: St[] = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ];
  for (const plane of frustum(view, rect)) {
    const l0 = plane(a);
    const ls = plane(at(a, u, v, 1, 0)) - l0;
    const lt = plane(at(a, u, v, 0, 1)) - l0;
    poly = clipConvex(poly, (s, t) => l0 + s * ls + t * lt);
    if (poly.length === 0) return null;
  }
  const ss = poly.map((p) => p[0]);
  const ts = poly.map((p) => p[1]);
  const s0 = Math.max(0, Math.min(...ss));
  const s1 = Math.min(1, Math.max(...ss));
  const t0 = Math.max(0, Math.min(...ts));
  const t1 = Math.min(1, Math.max(...ts));
  if (!(s1 > s0) || !(t1 > t0)) return null;
  return { s0, s1, t0, t1 };
}

/**
 * Whether the view's frame shows the cabinet's front: feet to top, splayed feet included, on the fronts' plane. `frame`:
 * the part of the frame asked about (NAV-EMPTY's wallShown asks about its middle); the whole of it unless given.
 */
export function frontShown(view: CullView, slot: WallSlot, frame: Rect = { x0: 0, x1: view.camera.frame.width, y0: 0, y1: view.camera.frame.height }): boolean {
  const feet = sideOverhangMm(slot.profile);
  return trimFace(view, [slot.leftMm - feet, 0, 0], [slot.rightMm - slot.leftMm + 2 * feet, 0, 0], [0, slot.profile.outer.heightMm, 0], frame) !== null;
}

/**
 * The cabinets drawn (by wall index, ascending): at most `cap`, those whose box (floor to top, back to the
 * front of the feet) draws nearest the frame centre: first every one whose front (feet to top, on the front
 * plane) the frame shows, then every other one it shows (seen through the glass at its edge), then the rest, each
 * by how far its span on screen lies from the centre, then by its middle. One drawn before counts `hysteresis` of
 * the frame width nearer, so a small move never swaps two cabinets back and forth. One behind the camera comes
 * last.
 */
export function nearestCabinets(
  view: CullView,
  wall: WallLayout,
  previous: readonly number[],
  cap: number = MAX_DRAWN_CABINETS,
  hysteresis: number = CABINET_HYSTERESIS,
): number[] {
  const { camera, panPx } = view;
  const kept = new Set(previous);
  const bonus = hysteresis * camera.frame.width;
  const centre = camera.frame.width / 2;
  const ranked = wall.cabinets.map((slot, i) => {
    const p = slot.profile;
    const feet = sideOverhangMm(p);
    const xs: number[] = [];
    for (const x of [slot.leftMm - feet, slot.rightMm + feet]) {
      for (const y of [0, p.outer.heightMm]) {
        for (const z of [-p.outer.depthMm, p.footprint?.frontOverhangMm ?? 0]) {
          const q = project(camera, [x, y, z]);
          if (q.depth > NEAR_MM) xs.push(q.x + panPx);
        }
      }
    }
    if (xs.length === 0) return { i, front: false, shown: false, d: Infinity, mid: Infinity };
    const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
    const shown = x1 >= 0 && x0 <= camera.frame.width;
    const front = shown && frontShown(view, slot);
    const off = x1 < centre ? centre - x1 : x0 > centre ? x0 - centre : 0;
    return { i, front, shown, d: kept.has(i) ? off - bonus : off, mid: Math.abs((x0 + x1) / 2 - centre) };
  });
  ranked.sort((x, y) => Number(y.front) - Number(x.front) || Number(y.shown) - Number(x.shown) || x.d - y.d || x.mid - y.mid || x.i - y.i);
  return ranked
    .slice(0, cap)
    .map((r) => r.i)
    .sort((x, y) => x - y);
}

/** A turned camera's x reach when texelScale is given none: far past any wall. */
const REACH_MM = 1e6;

/**
 * The px per mm the faces are drawn at: what the screen shows at the nearest point of `span` (the cabinets'
 * room: floor to headroom, back to the front of their feet), rounded up to a quarter octave so a camera
 * walking the wall keeps it and nothing is drawn coarser than it shows; at most `max` (1, the world's own mm;
 * the figures' FIGURE_TEXEL_MAX), at least 1/64. NAV-1A: a turned camera sees the room nearer at one edge than at the other, so its nearest point
 * is the nearest the frame and its margin show of the room over `xs` (the wall's reach; not clamped: the figures'
 * own budget bounds what that costs, rulings S3); none shown, the coarsest.
 */
export function texelScale(camera: Camera, span: RoomSpan, xs?: readonly [number, number], max = 1): number {
  const sin = Math.sin(camera.pitch);
  const cos = Math.cos(camera.pitch);
  const depths = camera.yaw
    ? seenDepths(camera, span, xs ?? [camera.x - REACH_MM, camera.x + REACH_MM])
    : [span.y0, span.y1].flatMap((y) => [span.z0, span.z1].map((z) => (camera.y - y) * sin + (camera.z - z) * cos));
  if (depths.length === 0) return TEXEL_SCALE_MIN;
  const nearest = Math.max(NEAR_MM, Math.min(...depths));
  const shown = camera.focalPx / nearest;
  if (shown >= max) return max;
  return Math.max(TEXEL_SCALE_MIN, 2 ** (Math.ceil(4 * Math.log2(shown)) / 4));
}

/**
 * NAV-1A (a), Ross 10-28: the px per mm the Free camera's scene is drawn at. Unturned (yaw 0: the framing, or turned
 * straight anywhere), today's: texelScale at this eye. Turned, held: never above `unturned`'s, the eye where the turn left
 * yaw 0, and lower where this eye unturned would ask less (walked back). A turn, a move or a pitch made while turned never
 * sharpens the scene, so a cabinet beside the eye cannot raise every face and figure in view to its own need (things at
 * the frame's edge near the eye may draw a little soft). With no `unturned`, this eye unturned.
 */
export function freeTexelScale(camera: Camera, span: RoomSpan, unturned?: Camera, max = 1): number {
  if (!camera.yaw) return texelScale(camera, span, undefined, max);
  const level = texelScale({ ...camera, yaw: 0 }, span, undefined, max);
  return unturned === undefined ? level : Math.min(level, texelScale(unturned, span, undefined, max));
}

/**
 * SHARP-2 (Ross 11-24): the px per mm the figures are drawn at, before their budget (figureScales): freeTexelScale's
 * rule up to FIGURE_TEXEL_MAX, so a figure the screen shows finer than 1 px per mm is drawn finer; elsewhere the scene's.
 */
export function figureTexelScale(camera: Camera, span: RoomSpan, unturned?: Camera): number {
  return freeTexelScale(camera, span, unturned, FIGURE_TEXEL_MAX);
}

/** The depths of the corners of what the frame and its margin show of the room's box over `xs`. */
function seenDepths(camera: Camera, span: RoomSpan, xs: readonly [number, number]): number[] {
  const view = { camera, panPx: 0 };
  const rect = cullRect(camera.frame);
  return boxFaces(xs[0], xs[1], span.y0, span.y1, span.z0, span.z1).flatMap(([a, u, v]) => faceInView(view, a, u, v, rect).map((p) => project(camera, p).depth));
}

/**
 * NAV-1A, the Free camera's re-cull (rulings S3, spec 6.9): the last cull while each corner of the new frame, cast to
 * the fronts' plane (or the floor where it misses them), still draws in the old picture inside its cull rect less
 * `share` of the frame (so the margin still covers the new frame); else the new one. A new lens or frame, or a corner
 * ray that meets neither plane, re-culls.
 */
export function stickyPose(previous: CullView | null, next: CullView, share: number = RECULL_SHARE): CullView {
  if (previous === null) return next;
  const a = previous.camera;
  const b = next.camera;
  if (a.focalPx !== b.focalPx || a.frame.width !== b.frame.width || a.frame.height !== b.frame.height) return next;
  // the same pose keeps it, wherever it stands (a render there never asks for another: no loop where no corner meets a plane)
  if (samePose(a, b)) return previous;
  const keep = cullRect(a.frame, CULL_MARGIN - share);
  for (const [sx, sy] of [
    [0, 0],
    [b.frame.width, 0],
    [0, b.frame.height],
    [b.frame.width, b.frame.height],
  ]) {
    const ray = castRay(b, sx, sy);
    const hit = rayHitPlane(ray, 'z', 0) ?? rayHitPlane(ray, 'y', 0);
    if (hit === null) return next;
    const q = project(a, hit.at);
    if (!(q.depth > NEAR_MM) || q.x < keep.x0 || q.x > keep.x1 || q.y < keep.y0 || q.y > keep.y1) return next;
  }
  return previous;
}

function samePose(a: Camera, b: Camera): boolean {
  return a.x === b.x && a.y === b.y && a.z === b.z && (a.yaw ?? 0) === (b.yaw ?? 0) && a.pitch === b.pitch;
}

/**
 * NAV-JOG: the Free camera's re-cull made whole. The scene draws only the cabinets its frame needs (frameCap), nearest
 * the cull's centre, so stickyPose's margin alone let a walk of a sixth of a frame, or a look held toward the hard yaw,
 * show background where a front stood. The last cull while stickyPose keeps it and what it drew (`drawn`) takes in
 * every cabinet whose front the new frame shows (or the pose is the same); else the new one.
 */
export function stickyWhole(previous: CullView | null, next: CullView, wall: WallLayout, drawn: readonly number[], share: number = RECULL_SHARE): CullView {
  const kept = stickyPose(previous, next, share);
  if (kept === next || samePose(kept.camera, next.camera)) return kept;
  const has = new Set(drawn);
  return wall.cabinets.some((slot, i) => !has.has(i) && frontShown(next, slot)) ? next : kept;
}

/** An opaque horizontal board: x0..x1 along the wall, z0..z1 back to front, its underside y0 and its top y1. */
export interface Board {
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly y1: number;
  readonly z0: number;
  readonly z1: number;
}

/**
 * Whether the board hides the flat figure with these corners from the camera: the camera above the board and
 * the figure under it (or the camera under it and the figure above), every ray from the camera to a corner
 * through the board's face. Exact for a flat convex figure: what the rays to its corners meet bounds what the
 * rays to all of it do.
 */
export function hiddenUnder(camera: Camera, corners: readonly Vec3[], board: Board): boolean {
  const above = camera.y > board.y1;
  const below = camera.y < board.y0;
  if (!above && !below) return false;
  const face = above ? board.y1 : board.y0;
  return corners.every((p) => {
    if (above ? p[1] > board.y0 : p[1] < board.y1) return false;
    const t = (camera.y - face) / (camera.y - p[1]);
    const x = camera.x + t * (p[0] - camera.x);
    const z = camera.z + t * (p[2] - camera.z);
    return x >= board.x0 && x <= board.x1 && z >= board.z0 && z <= board.z1;
  });
}

/** A cabinet's opaque boards (wood shelves and tops, a rack's boards): what may hide a figure under or over it. */
export function opaqueBoards(slot: WallSlot): Board[] {
  const p = slot.profile;
  const D = p.outer.depthMm;
  if (p.frame === 'open-rack') {
    const post = p.rack?.postMm ?? 38;
    return p.surfaces.map((x) => ({ x0: slot.leftMm + post / 2, x1: slot.rightMm - post / 2, y0: x.topMm - x.thicknessMm, y1: x.topMm, z0: -D + post / 2, z1: -post / 2 }));
  }
  return p.surfaces
    .filter((x) => x.material === 'wood')
    .map((x) => ({ x0: slot.leftMm, x1: slot.rightMm, y0: x.topMm - x.thicknessMm, y1: x.topMm, z0: -D, z1: 0 }));
}

/** A figure as the cull sees it: its cabinet (wall index) and the flat box it stands in (x0..x1, y0..y1 at z). */
export interface FigureBox {
  readonly cab: number;
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly y1: number;
  readonly z: number;
  /** What else the figure draws at its px per mm (its name plate, SHOULD 29), mm2: it spends the same budget. */
  readonly plateMm2?: number;
}

/**
 * The figures (their indices) nearest the frame centre on screen first, by their box's middle; one behind the camera
 * last. Zoomed (PINCH-1), nearest `at` first: the middle of the zoomed view, a point of the picture.
 */
export function byFrameCentre(view: CullView, figures: readonly FigureBox[], at?: { x: number; y: number }): number[] {
  const { camera, panPx } = view;
  const { x, y } = at ?? { x: camera.frame.width / 2, y: camera.frame.height / 2 };
  const d = figures.map((f) => {
    const q = project(camera, [(f.x0 + f.x1) / 2, (f.y0 + f.y1) / 2, f.z]);
    return q.depth > NEAR_MM ? Math.hypot(q.x + panPx - x, q.y - y) : Infinity;
  });
  return figures.map((_, i) => i).sort((a, b) => d[a] - d[b] || a - b);
}

/**
 * G1: how many figures the case draws for these drawn cabinets (by wall index): each one's kind's capacity (the
 * most figures one cabinet of that kind holds on this wall, from `counts` and `kinds`, by wall index), summed, at
 * most `limit`: a drawn cabinet never has fewer figures drawn for it than it holds.
 */
export function figureCap(counts: readonly number[], kinds: readonly string[], drawn: readonly number[], limit: number = DRAWN_FIGURES_LIMIT): number {
  const capacity = new Map<string, number>();
  counts.forEach((n, i) => capacity.set(kinds[i], Math.max(capacity.get(kinds[i]) ?? 0, n)));
  return Math.min(limit, drawn.reduce((sum, i) => sum + (capacity.get(kinds[i]) ?? 0), 0));
}

/**
 * The figures drawn (their indices in `figures`, ascending): those of a drawn cabinet whose box draws into `rect`
 * and that no board of their cabinet hides from the camera, at most `cap` of them; and how many a board hid. Past
 * the cap (G1) each cabinet keeps its own nearest the frame centre in turn, one each before any keeps another
 * (ties to the nearer), so no cabinet with a figure in view is left empty while the cap holds one for it.
 */
export function figuresToDraw(
  view: CullView,
  rect: Rect,
  figures: readonly FigureBox[],
  drawn: ReadonlySet<number>,
  boards: (cab: number) => readonly Board[],
  cap: number = MAX_DRAWN_FIGURES,
): { shown: number[]; hidden: number } {
  const shown: number[] = [];
  let hidden = 0;
  figures.forEach((f, i) => {
    if (!drawn.has(f.cab)) return;
    if (!trimFace(view, [f.x0, f.y0, f.z], [f.x1 - f.x0, 0, 0], [0, f.y1 - f.y0, 0], rect)) return;
    const corners: Vec3[] = [
      [f.x0, f.y0, f.z],
      [f.x1, f.y0, f.z],
      [f.x0, f.y1, f.z],
      [f.x1, f.y1, f.z],
    ];
    if (boards(f.cab).some((b) => hiddenUnder(view.camera, corners, b))) {
      hidden++;
      return;
    }
    shown.push(i);
  });
  if (shown.length <= cap) return { shown, hidden };
  // each figure's turn: its place among its own cabinet's, nearest the frame centre first
  const order = byFrameCentre(view, shown.map((i) => figures[i]));
  const turn = new Array<number>(shown.length);
  const taken = new Map<number, number>();
  for (const k of order) {
    const cab = figures[shown[k]].cab;
    turn[k] = taken.get(cab) ?? 0;
    taken.set(cab, turn[k] + 1);
  }
  const rank = new Array<number>(shown.length);
  order.forEach((k, r) => (rank[k] = r));
  const kept = order.slice().sort((a, b) => turn[a] - turn[b] || rank[a] - rank[b]).slice(0, cap);
  return { shown: kept.map((k) => shown[k]).sort((a, b) => a - b), hidden };
}

/**
 * The px per mm each figure is drawn at, so that together they cost at most `budgetPx` element px (each its box's
 * area and its name plate's at its px per mm), wherever the camera stands: the nearest the frame centre first
 * (byFrameCentre), each at the scene's `s` while the budget holds, then a whole octave coarser at a time, never finer
 * than a nearer one, down to the coarsest a face is drawn at; one the budget cannot hold even there is drawn there
 * all the same. Zoomed (PINCH-1), `s` is the zoom's and the nearest `at` (the middle of the zoomed view) come first.
 */
export function figureScales(view: CullView, figures: readonly FigureBox[], s: number, budgetPx: number, at?: { x: number; y: number }): number[] {
  const scales: number[] = new Array<number>(figures.length);
  let octave = 0;
  let spent = 0;
  for (const i of byFrameCentre(view, figures, at)) {
    const f = figures[i];
    const area = (f.x1 - f.x0) * (f.y1 - f.y0) + (f.plateMm2 ?? 0);
    while (s / 2 ** (octave + 1) >= TEXEL_SCALE_MIN && spent + area * (s / 2 ** octave) ** 2 > budgetPx) octave++;
    scales[i] = s / 2 ** octave;
    spent += area * scales[i] ** 2;
  }
  return scales;
}

/** SHARP-2: the most element px a figure's layers cost at `k` px per mm, each side rounded up to whole px (its plate is no wider or taller than it). */
function layerPxMost(f: FigureBox, k: number): number {
  const w = f.x1 - f.x0;
  const h = f.y1 - f.y0;
  const rounding = (w + h) * k + 1;
  return (w * h + (f.plateMm2 ?? 0)) * k * k + (f.plateMm2 ? 2 : 1) * rounding;
}

/** Whether a figure's box draws into `rect`. */
function drawsInto(view: CullView, f: FigureBox, rect: Rect): boolean {
  return trimFace(view, [f.x0, f.y0, f.z], [f.x1 - f.x0, 0, 0], [0, f.y1 - f.y0, 0], rect) !== null;
}

/**
 * SHARP-2 (Ross 11-24): the px per mm each figure is drawn at close up. figureScales' at the scene's `s` first; what those
 * leave of `mostPx` then draws the nearest the frame centre (or `at`) finer, at `max` px per mm while it holds, then a
 * quarter octave less at a time, down to `s`: never finer than a nearer one. Where that is not enough to draw them all at
 * `max`, the figures the frame cannot come to show before the scene is culled again (wholly past RECULL_SHARE of it round
 * the pose last culled at, `culled`) give an octave of theirs: so no figure ever shows coarser than without it. While the
 * view moves, `held` (each figure's px per mm at the last render) goes first: one drawn finer that the frame may still show
 * keeps it, so none softens and sharpens again as others pass. A `max` no finer than `s` draws figureScales'.
 */
export function closeScales(
  view: CullView,
  figures: readonly FigureBox[],
  s: number,
  max: number,
  budgetPx: number,
  mostPx: number,
  at?: { x: number; y: number },
  culled: CullView = view,
  held: readonly (number | undefined)[] = [],
): number[] {
  const scales = figureScales(view, figures, s, budgetPx, at);
  if (!(max > s)) return scales;
  const near = cullRect(culled.camera.frame, RECULL_SHARE);
  const shows = figures.map((f) => drawsInto(culled, f, near));
  if (figures.reduce((sum, f) => sum + layerPxMost(f, max), 0) > mostPx) {
    shows.forEach((show, i) => {
      if (!show && scales[i] / 2 >= TEXEL_SCALE_MIN) scales[i] /= 2;
    });
  }
  let spare = mostPx - figures.reduce((sum, f, i) => sum + layerPxMost(f, scales[i]), 0);
  /** Draws figure `i` at `k` where that is finer and there is enough left: whether it is drawn at `k` or finer. */
  const raise = (i: number, k: number): boolean => {
    if (k <= scales[i]) return true;
    const more = layerPxMost(figures[i], k) - layerPxMost(figures[i], scales[i]);
    if (more > spare) return false;
    spare -= more;
    scales[i] = k;
    return true;
  };
  const order = byFrameCentre(view, figures, at);
  // (a hair over `s` is `s`: the notches of `max` meet it but for the rounding)
  const over = s * (1 + 1e-9);
  for (const i of order) {
    const k = Math.min(max, held[i] ?? 0);
    if (shows[i] && k > over) raise(i, k);
  }
  let k = max;
  for (const i of order) {
    while (k > over && !raise(i, k)) k /= 2 ** 0.25;
    if (!(k > over)) break;
  }
  return scales;
}
