/**
 * NAV-EYE shape (Ross 11-22, "fused"; handoff FINAL B, ref 02): the hat and its eye drawn as ONE outline. The eye sits
 * wholly outside the hat's ring, in a bubble at its upper-left, inboard shoulder (EYE_SLOT_DEG); the bubble's arc, more
 * than a semicircle, runs into the ring's outer perimeter on both sides. The ring's arc inside the bubble is a seam of its
 * own (SEAM_PATH), under the eye, as both references draw it. Everything is in the hat's box, 100 units across (its outer
 * radius 50), so the shape scales with the ring (compact or wide, and smaller on a mouse-only desktop). The seam is where
 * a touch changes hands (EYE_HIT): inside the ring is the hat's, outside it the eye's.
 *
 * NAV-1127 N2 (Ross 11-27): the depth latch is the same bubble on the hat's lower-left shoulder (LATCH_SLOT_DEG), drawn
 * and hit-tested by the same rules (bubbleAt): its fill and its arc outside the ring are drawn apart from the ring's
 * outline (LATCH_FILL_PATH, LATCH_ARC_PATH), so with the ring's own stroke through it they read as one fused outline.
 */
import { EYE_BUBBLE, EYE_SLOT_DEG, LATCH_SLOT_DEG } from './navTuning';

export interface Circle {
  readonly x: number;
  readonly y: number;
  readonly r: number;
}

/**
 * How far in (units) each drawn line sits from the edge of what takes the touch: half its 1.5 px stroke (non-scaling)
 * at the smallest hat (the compact ring on a mouse-only desktop, 88.4 px: 0.85 units = 0.75 px), so the line never
 * draws outside the hat's circle or the eye's.
 */
const INSET = 0.85;
const OUTER = 50;

/** The ring as drawn. */
export const RING: Circle = { x: OUTER, y: OUTER, r: OUTER - INSET };

const n = (v: number) => v.toFixed(3);
const pt = (c: Circle, t: number) => `${n(c.x + c.r * Math.cos(t))} ${n(c.y + c.r * Math.sin(t))}`;

/** Points along a circle's arc, from angle t0 to t1 (radians), at most `step` apart in angle; both ends included. */
const arc = (c: Circle, t0: number, t1: number, step = Math.PI / 96) => {
  const steps = Math.max(1, Math.ceil(Math.abs(t1 - t0) / step));
  return Array.from({ length: steps + 1 }, (_, i) => ({ x: c.x + c.r * Math.cos(t0 + ((t1 - t0) * i) / steps), y: c.y + c.r * Math.sin(t0 + ((t1 - t0) * i) / steps) }));
};

/** A bubble fused to the ring at a slot: its circles, joins, hit area and the paths that draw it. */
export interface Bubble {
  /** Its centre and its outer radius (the bubble as drawn lies just inside it). */
  readonly outer: Circle;
  /** The bubble as drawn. */
  readonly drawn: Circle;
  /** How far (units) its hit area reaches out past the bubble: as deep as the ring cuts into it. */
  readonly pad: number;
  /** Its hit area as a polygon (hat units), its box, and the CSS clip-path that cuts it from that box. */
  readonly hit: { readonly points: readonly { x: number; y: number }[]; readonly box: { x: number; y: number; w: number; h: number }; readonly clip: string };
  /** Does it take a press at (x, y) (hat units): outside the ring as drawn, within the bubble swept out by the pad. */
  takes(x: number, y: number): boolean;
  /** The ring with this bubble alone: one closed outline. */
  readonly fused: string;
  /** The ring's arc inside the bubble, join to join the short way. */
  readonly seam: string;
  /** The bubble's arc outside the ring, join to join round its far side (an open line). */
  readonly arc: string;
  /** The bubble's part outside the ring, closed along the ring (a fill). */
  readonly fill: string;
}

/** The bubble at `slotDeg` (degrees anticlockwise from the right), EYE_BUBBLE's size. */
export function bubbleAt(slotDeg: number): Bubble {
  const at = (slotDeg * Math.PI) / 180;
  const outer: Circle = { x: OUTER + EYE_BUBBLE.at * OUTER * Math.cos(at), y: OUTER - EYE_BUBBLE.at * OUTER * Math.sin(at), r: EYE_BUBBLE.r * OUTER };
  const drawn: Circle = { x: outer.x, y: outer.y, r: outer.r - INSET };

  /*
   * The fused outline: from one join, the ring's arc the long way round (away from the bubble), then the bubble's arc
   * round its far side back to the start. Both arcs run clockwise on screen (sweep 1): the outline of the two circles'
   * union. The joins are where the two drawn circles cross: angle `spread` either side of the bubble's direction.
   */
  const d = Math.hypot(drawn.x - RING.x, drawn.y - RING.y);
  const toward = Math.atan2(drawn.y - RING.y, drawn.x - RING.x);
  const spread = Math.acos((RING.r * RING.r - drawn.r * drawn.r + d * d) / (2 * d * RING.r));
  const start = pt(RING, toward + spread);
  const end = pt(RING, toward - spread);

  /*
   * What takes a touch (chal2 SHOULD-1, ruling 11-22: what the user sees is what they tap). The seam is the boundary:
   * every press inside the ring as drawn (RING, the seam's circle), the bubble's part over it included, is the hat's; the
   * bubble takes only what lies outside it (over the hat's own hit circle, the bubble is on top). Cut there, it would be
   * shallower than the bubble, so its hit area reaches out past the bubble, away from the ring into the scene, by as
   * much as the ring cuts in (pad): from the seam straight out it is the bubble's width again. Nothing of it is drawn.
   */
  const k = Math.hypot(outer.x - RING.x, outer.y - RING.y);
  const u = { x: (outer.x - RING.x) / k, y: (outer.y - RING.y) / k };
  const pad = outer.r - (k - RING.r);
  /** The bubble moved out by the pad: the far end of its hit area. */
  const far = { x: outer.x + u.x * pad, y: outer.y + u.y * pad };
  const takes = (x: number, y: number): boolean => {
    if (Math.hypot(x - RING.x, y - RING.y) <= RING.r) return false;
    const along = Math.max(0, Math.min(pad, (x - outer.x) * u.x + (y - outer.y) * u.y));
    return Math.hypot(x - (outer.x + u.x * along), y - (outer.y + u.y * along)) <= outer.r;
  };

  /*
   * The hit area as a polygon: the seam's arc between the two joins (where the ring crosses the bubble), the bubble's arc
   * out to its side, straight out by the pad, round the far end, back in, and the bubble's arc to the other join.
   */
  const hit = (() => {
    // the joins: on the hat's circle, `reach` either side of the bubble's direction; seen from the bubble's centre,
    // `side` either side of it
    const dir = Math.atan2(u.y, u.x);
    const reach = Math.acos((RING.r * RING.r + k * k - outer.r * outer.r) / (2 * RING.r * k));
    const j = { x: RING.x + RING.r * Math.cos(dir + reach), y: RING.y + RING.r * Math.sin(dir + reach) };
    const off = Math.atan2(j.y - outer.y, j.x - outer.x) - dir;
    const side = Math.atan2(Math.sin(off), Math.cos(off));
    const points = [
      ...arc(RING, dir - reach, dir + reach),
      ...arc(outer, dir + side, dir + Math.PI / 2).slice(1),
      ...arc({ ...far, r: outer.r }, dir + Math.PI / 2, dir - Math.PI / 2),
      ...arc(outer, dir - Math.PI / 2, dir - side).slice(0, -1),
    ];
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    const box = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    const pc = (v: number) => `${v.toFixed(3)}%`;
    const clip = `polygon(${points.map((p) => `${pc((100 * (p.x - box.x)) / box.w)} ${pc((100 * (p.y - box.y)) / box.h)}`).join(', ')})`;
    return { points, box, clip } as const;
  })();

  return {
    outer,
    drawn,
    pad,
    hit,
    takes,
    fused: `M ${start} A ${n(RING.r)} ${n(RING.r)} 0 1 1 ${end} A ${n(drawn.r)} ${n(drawn.r)} 0 1 1 ${start} Z`,
    seam: `M ${end} A ${n(RING.r)} ${n(RING.r)} 0 0 1 ${start}`,
    arc: `M ${end} A ${n(drawn.r)} ${n(drawn.r)} 0 1 1 ${start}`,
    fill: `M ${end} A ${n(drawn.r)} ${n(drawn.r)} 0 1 1 ${start} A ${n(RING.r)} ${n(RING.r)} 0 0 0 ${end} Z`,
  };
}

const eye = bubbleAt(EYE_SLOT_DEG);

/** The eye: its bubble's centre and its outer radius (the bubble as drawn lies just inside it). */
export const EYE: Circle = eye.outer;
/** The bubble as drawn. */
export const BUBBLE: Circle = eye.drawn;

/** The eye glyph's own box (its viewBox, tight round its ink): width over height. */
export const EYE_GLYPH_VIEWBOX = '0.9 4.4 22.2 15.2';
const [, , vbW, vbH] = EYE_GLYPH_VIEWBOX.split(' ').map(Number);
/** The eye glyph's box (units), centred on the bubble. */
export const EYE_GLYPH_BOX = { w: EYE_BUBBLE.glyph * 2 * EYE.r, h: (EYE_BUBBLE.glyph * 2 * EYE.r * vbH) / vbW } as const;

/** The hat with its eye: one closed outline. */
export const FUSED_PATH = eye.fused;
/**
 * The seam (Ross 11-22, "like this image": both references draw it): the ring's own arc inside the bubble, from one join
 * to the other the short way, straight under the eye; an open line of its own, in the ring's stroke. The glyph clears it.
 */
export const SEAM_PATH = eye.seam;
/** The hat with no eye (no Look on offer): the ring alone, two half circles. */
export const RING_PATH = `M ${pt(RING, Math.PI)} A ${n(RING.r)} ${n(RING.r)} 0 1 1 ${pt(RING, 0)} A ${n(RING.r)} ${n(RING.r)} 0 1 1 ${pt(RING, Math.PI)} Z`;

/** How far (units) the eye's hit area reaches out past its bubble: as deep as the ring cuts into the bubble. */
export const EYE_PAD = eye.pad;
/** Does the eye take a press at (x, y) (hat units): outside the ring as drawn, within the bubble swept out by the pad. */
export const eyeTakes = eye.takes;
/** The eye's hit area as a polygon (hat units), its box, and the CSS clip-path that cuts it from that box. */
export const EYE_HIT = eye.hit;

const latch = bubbleAt(LATCH_SLOT_DEG);

/** NAV-1127 N2: the depth latch: its bubble's centre and outer radius (the eye's size, at LATCH_SLOT_DEG). */
export const LATCH: Circle = latch.outer;
/** How far (units) the latch's hit area reaches out past its bubble (the eye's pad). */
export const LATCH_PAD = latch.pad;
/** Does the latch take a press at (x, y) (hat units). */
export const latchTakes = latch.takes;
/** The latch's hit area as a polygon (hat units), its box, and the CSS clip-path. */
export const LATCH_HIT = latch.hit;
/** How far (units) the latch's hit area reaches left of the hat's box (x = 0): what the Reset chip stands inboard of. */
export const LATCH_OVERHANG = -latch.hit.box.x;
/** The latch's bubble outside the ring, filled (drawn under the ring's outline, whose stroke through it is its seam). */
export const LATCH_FILL_PATH = latch.fill;
/** The latch's bubble's arc outside the ring, in the ring's stroke. */
export const LATCH_ARC_PATH = latch.arc;
