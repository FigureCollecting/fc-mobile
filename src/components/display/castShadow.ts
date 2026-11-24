/**
 * NAV-SHADE cast (Ross 11-24: "cast shadow quads on looks best"): a soft shadow of each figure's silhouette, thrown by
 * ONE fixed parallel light (up, left, in front) onto the surface it stands on and onto the plane behind it (a glass
 * cabinet's back pane; the room's wall behind the open rack, a cabinet's top and the KLINGSBO's open shelf). The figure's
 * own picture is never touched: the shadow is a small blurred bitmap of the picture's ALPHA (the mask its alpha read
 * already made, alphaMargin), black, drawn on elements lying in those planes, so the camera's own perspective slides
 * it against the figure as the eye moves. Nothing is recomputed per frame.
 *
 * Cost (the 11-18 prototype drew 2 quads per figure: +4 to +12 ms a frame): one back element and one surface element per
 * SURFACE, each figure's shadow a background layer of them; the surface shadow's shear is baked into its bitmap, so both
 * elements are plain rectangles cut at the surface's and the plane's edges; their px are spent from the figures' budget.
 */
import type { AlphaMask } from './alphaMargin';
import type { SurfaceSlot, WallSlot } from './packCabinets';

type V3 = readonly [number, number, number];

/** The light Ross saw (0.22 right and 0.30 down per mm behind) and its two opacities: on the plane behind, on the surface. */
export const CAST_LIGHT = { lx: 0.22, ly: 0.3, back: 0.55, floor: 0.6 } as const;
/** The silhouette's rows (the picture's height), and the clear px round it the blur fades into. */
export const CAST_ROWS = 32;
export const CAST_PAD = 5;
/** The shadow elements' px per mm (a shadow is soft: it needs no more), never finer than the scene's. */
export const CAST_PX_PER_MM = 0.2;
/** The LOD rung: a figure whose layer is drawn under this many px tall casts nothing (its shadow would be a smudge). */
export const CAST_MIN_PX = 12;
/** Each element stands this far off its plane, so it never fights the plane over which draws on top. */
const BACK_LIFT_MM = 2;
const FLOOR_LIFT_MM = 0.4;

/** On unless the address says `cast=0` or `cast=off` (a hidden switch, for tests and measurements). */
export function castOnFor(search: string): boolean {
  const v = new URLSearchParams(search).get('cast');
  return v !== '0' && v !== 'off';
}

/** castOnFor the page's own address. */
export function castOn(): boolean {
  return castOnFor(typeof location === 'undefined' ? '' : location.search);
}

/** One alpha channel, 0..1, row-major. */
export interface Grid {
  readonly w: number;
  readonly h: number;
  readonly a: Float32Array;
}

/** How much of [lo, hi) lies in [c, c + 1). */
const overlap = (lo: number, hi: number, c: number) => Math.max(0, Math.min(hi, c + 1) - Math.max(lo, c));

/**
 * The mask's silhouette on `rows` rows (its columns keep the mask's aspect, at least one), each cell the share of the
 * mask it covers, `pad` clear cells round it.
 */
export function silhouette(mask: AlphaMask, rows = CAST_ROWS, pad = CAST_PAD): Grid {
  const cols = Math.max(1, Math.round((rows * mask.width) / mask.height));
  const w = cols + 2 * pad;
  const h = rows + 2 * pad;
  const a = new Float32Array(w * h);
  const fx = mask.width / cols;
  const fy = mask.height / rows;
  for (let y = 0; y < rows; y++) {
    const my0 = y * fy;
    const my1 = my0 + fy;
    for (let x = 0; x < cols; x++) {
      const mx0 = x * fx;
      const mx1 = mx0 + fx;
      let on = 0;
      for (let my = Math.floor(my0); my < Math.min(mask.height, Math.ceil(my1)); my++) {
        const wy = overlap(my0, my1, my);
        for (let mx = Math.floor(mx0); mx < Math.min(mask.width, Math.ceil(mx1)); mx++) {
          const cell = my * mask.width + mx;
          if (mask.bits[cell >> 3] & (1 << (cell & 7))) on += wy * overlap(mx0, mx1, mx);
        }
      }
      a[(y + pad) * w + x + pad] = on / (fx * fy);
    }
  }
  return { w, h, a };
}

/**
 * The surface's shadow of a silhouette: row r moved k (h - r - 0.5) px right (its height above the bottom edge, by the
 * light's lx / ly), split over the two cells it lands between; the grid widened by ceil(k h) to hold it.
 */
export function sheared(g: Grid, k: number): Grid {
  const w = g.w + Math.ceil(k * g.h);
  const a = new Float32Array(w * g.h);
  for (let y = 0; y < g.h; y++) {
    const shift = k * (g.h - y - 0.5);
    const i = Math.floor(shift);
    const f = shift - i;
    for (let x = 0; x < g.w; x++) {
      const v = g.a[y * g.w + x];
      a[y * w + x + i] += v * (1 - f);
      if (f > 0) a[y * w + x + i + 1] += v * f;
    }
  }
  return { w, h: g.h, a };
}

/** `passes` box blurs of `radius` cells (about a Gaussian), edges read as clear. */
export function blurred(g: Grid, radius = 1, passes = 3): Grid {
  const { w, h } = g;
  const n = 2 * radius + 1;
  let src = g.a;
  for (let p = 0; p < passes; p++) {
    const mid = new Float32Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        let s = 0;
        for (let d = Math.max(-radius, -x); d <= Math.min(radius, w - 1 - x); d++) s += src[y * w + x + d];
        mid[y * w + x] = s / n;
      }
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        let s = 0;
        for (let d = Math.max(-radius, -y); d <= Math.min(radius, h - 1 - y); d++) s += mid[(y + d) * w + x];
        out[y * w + x] = s / n;
      }
    src = out;
  }
  return { w, h, a: src };
}

/** Black, the grid its alpha, as a PNG data URL; null where no 2D canvas makes one. */
export function encodeAlpha(g: Grid): string | null {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = g.w;
    canvas.height = g.h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const img = ctx.createImageData(g.w, g.h);
    for (let i = 0; i < g.w * g.h; i++) img.data[4 * i + 3] = Math.round(Math.min(1, g.a[i]) * 255);
    ctx.putImageData(img, 0, 0);
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

/** A picture's two shadow bitmaps, and how much wider the surface's (sheared) is than the silhouette. */
export interface CastBitmaps {
  readonly back: string;
  readonly floor: string;
  readonly widen: number;
}

const made = new Map<string, { mask: AlphaMask; bitmaps: CastBitmaps | null }>();

/**
 * The shadow bitmaps of the picture whose alpha read made `mask` (alphaMargin's getAlphaMask): made once per picture
 * and read, shared by every figure that draws it. None while it is unread or draws nothing, or where no canvas makes them.
 */
export function castBitmaps(url: string, mask: AlphaMask | null | undefined): CastBitmaps | null {
  if (!mask) return null;
  const kept = made.get(url);
  if (kept && kept.mask === mask) return kept.bitmaps;
  const shape = silhouette(mask);
  const back = encodeAlpha(blurred(shape));
  const floorGrid = blurred(sheared(shape, CAST_LIGHT.lx / CAST_LIGHT.ly));
  const floor = back === null ? null : encodeAlpha(floorGrid);
  const bitmaps = back !== null && floor !== null ? { back, floor, widen: floorGrid.w / shape.w } : null;
  made.set(url, { mask, bitmaps });
  return bitmaps;
}

/** Tests: forget every bitmap made. */
export function __clearCastCache(): void {
  made.clear();
}

/** The plane a surface throws its back shadow on, the x it runs between (a pane), and whether the surface cuts it. */
export interface CastPlane {
  readonly backZ: number;
  readonly backX?: readonly [number, number];
  /** The surface stops the light short of the plane below its back edge's line (a pane standing on it). */
  readonly cuts: boolean;
}

/**
 * Ross 11-24: the KLINGSBO and the Detolf are glass on all sides, the rack open on all sides. Inside a glass cabinet the
 * shadow lands on its back pane, between its sides, cut where its shelf meets it; the open rack, a cabinet's top and the
 * KLINGSBO's open shelf below its doors have nothing behind them but the room's wall (not cut: a board there would lay
 * its own shade, and a cut would draw a hard line across the wall).
 */
export function castPlaneOf(ws: WallSlot, slot: SurfaceSlot, wallZ: number): CastPlane {
  const p = ws.profile;
  if (p.materials.back === 'open' || slot.isTop || p.surfaces[slot.surfaceIndex]?.outsideDoor) return { backZ: wallZ, cuts: false };
  return { backZ: -p.outer.depthMm + p.panels.backMm, backX: [ws.leftMm + p.panels.sideMm, ws.rightMm - p.panels.sideMm], cuts: true };
}

/** Whether a figure whose layer is drawn at `scale` px per mm casts (CAST_MIN_PX). */
export function castShown(heightMm: number, scale: number): boolean {
  return heightMm * scale >= CAST_MIN_PX;
}

/** The shadow elements' px per mm in a scene drawn at `s`. */
export function castDensity(s: number): number {
  return Math.min(CAST_PX_PER_MM, s);
}

/** A figure that casts: its picture's box (world mm) at its depth, its surface, the plane behind, its bitmaps. */
export interface CastFigure extends CastPlane {
  /** Its surface (cabinet and surface): the figures of one surface share its two elements. */
  readonly key: string;
  readonly x0: number;
  readonly x1: number;
  readonly yBottom: number;
  readonly yTop: number;
  readonly z: number;
  readonly floorY: number;
  readonly floorX0: number;
  readonly floorX1: number;
  readonly floorBackZ: number;
  readonly floorFrontZ: number;
  readonly bitmap: CastBitmaps;
}

/** A figure's shadow on an element: its bitmap over [s0, s0 + ds] x [t0, t0 + dt] of the element's face (may run past it). */
export interface CastPiece {
  readonly url: string;
  readonly s0: number;
  readonly t0: number;
  readonly ds: number;
  readonly dt: number;
}

/** One shadow element: a face a + s u + t v, drawn pu x pv px, and the shadows on it. */
export interface CastElement {
  readonly kind: 'back' | 'floor';
  readonly key: string;
  readonly a: V3;
  readonly u: V3;
  readonly v: V3;
  readonly pu: number;
  readonly pv: number;
  readonly opacity: number;
  readonly pieces: readonly CastPiece[];
}

/** A shadow's rectangle on its plane: x across, `v` along the face's v (down the plane, or forward on the surface). */
interface Rect {
  readonly url: string;
  readonly x0: number;
  readonly x1: number;
  readonly v0: number;
  readonly v1: number;
}

/** The element holding `rects` cut to [lo..hi] across and [vLo..vHi] along v; null when nothing of them is left. */
function element(kind: 'back' | 'floor', key: string, rects: readonly Rect[], lo: number, hi: number, vLo: number, vHi: number) {
  const x0 = Math.max(lo, Math.min(...rects.map((r) => r.x0)));
  const x1 = Math.min(hi, Math.max(...rects.map((r) => r.x1)));
  const v0 = Math.max(vLo, Math.min(...rects.map((r) => r.v0)));
  const v1 = Math.min(vHi, Math.max(...rects.map((r) => r.v1)));
  if (!(x1 > x0) || !(v1 > v0)) return null;
  const W = x1 - x0;
  const V = v1 - v0;
  return { kind, key, x0, W, v0, V, pieces: rects.map((r) => ({ url: r.url, s0: (r.x0 - x0) / W, t0: (r.v0 - v0) / V, ds: (r.x1 - r.x0) / W, dt: (r.v1 - r.v0) / V })) };
}

/**
 * Where the figures' shadows land, one back and one surface element per surface (in the order first met), at `d` px
 * per mm. A point h above the surface and dz in front of a plane throws its shadow dz lx right and dz ly down on that
 * plane; on the surface, h lx / ly right and h / ly back. The two meet along the surface's back edge: the surface takes
 * the low part of the figure, the plane the rest (where the surface cuts it).
 */
export function castLayout(figures: readonly CastFigure[], d: number): CastElement[] {
  const { lx, ly } = CAST_LIGHT;
  const k = lx / ly;
  const groups = new Map<string, CastFigure[]>();
  for (const f of figures) groups.set(f.key, [...(groups.get(f.key) ?? []), f]);
  const out: CastElement[] = [];
  for (const [key, fs] of groups) {
    const first = fs[0];
    const backs: Rect[] = [];
    const floors: Rect[] = [];
    for (const f of fs) {
      const pad = (CAST_PAD * (f.yTop - f.yBottom)) / CAST_ROWS;
      const X0 = f.x0 - pad;
      const Wp = f.x1 - f.x0 + 2 * pad;
      const top = f.yTop + pad;
      const Hp = f.yTop - f.yBottom + 2 * pad;
      const dz = f.z - f.backZ;
      // the back plane's v runs down from its top: v = top - y
      if (dz > 0) backs.push({ url: f.bitmap.back, x0: X0 + dz * lx, x1: X0 + dz * lx + Wp, v0: -(top - dz * ly), v1: -(top - dz * ly) + Hp });
      const hTop = top - f.floorY;
      const hBot = hTop - Hp;
      const fx0 = X0 + hBot * k;
      floors.push({ url: f.bitmap.floor, x0: fx0, x1: fx0 + Wp * f.bitmap.widen, v0: f.z - hTop / ly, v1: f.z - hBot / ly });
    }
    const [bx0, bx1] = first.backX ?? [-Infinity, Infinity];
    const yCut = first.cuts ? first.floorY - (first.floorBackZ - first.backZ) * ly : -Infinity;
    const back = backs.length > 0 ? element('back', key, backs, bx0, bx1, -Infinity, -yCut) : null;
    if (back) {
      const top = -back.v0;
      out.push({
        kind: 'back',
        key,
        a: [back.x0, top, first.backZ + BACK_LIFT_MM],
        u: [back.W, 0, 0],
        v: [0, -back.V, 0],
        pu: back.W * d,
        pv: back.V * d,
        opacity: CAST_LIGHT.back,
        pieces: back.pieces,
      });
    }
    const floor = element('floor', key, floors, first.floorX0, first.floorX1, first.floorBackZ, first.floorFrontZ);
    if (floor) {
      out.push({
        kind: 'floor',
        key,
        a: [floor.x0, first.floorY + FLOOR_LIFT_MM, floor.v0],
        u: [floor.W, 0, 0],
        v: [0, 0, floor.V],
        pu: floor.W * d,
        // stretched back 1 / ly, a surface shadow's rows are that much sparser
        pv: floor.V * d * ly,
        opacity: CAST_LIGHT.floor,
        pieces: floor.pieces,
      });
    }
  }
  return out;
}

/** The element px of `elements` (what they spend of the figures' budget). */
export function castPx(elements: readonly CastElement[]): number {
  return elements.reduce((s, e) => s + e.pu * e.pv, 0);
}
