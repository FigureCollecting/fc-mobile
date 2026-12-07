import { describe, it, expect } from 'vitest';
import { BUBBLE, EYE, EYE_GLYPH_BOX, EYE_HIT, EYE_PAD, FUSED_PATH, LATCH, LATCH_ARC_PATH, LATCH_FILL_PATH, LATCH_HIT, LATCH_OVERHANG, LATCH_PAD, RING, RING_PATH, SEAM_PATH, eyeTakes, latchTakes } from '../navEyeShape';
import { EYE_HIT_PX, EYE_SLOT_DEG, HAT_RING_PX, LATCH_SLOT_DEG, NAV_MOUSE_SCALE } from '../navTuning';

// NAV-EYE shape (Ross 11-22, "fused"): the eye sits wholly OUTSIDE the hat's ring, in a bubble at the ring's upper-left,
// inboard shoulder; the bubble's arc (more than a semicircle) runs into the ring's outer perimeter on both sides, so the
// hat and the eye read as one outline. Everything here is in the hat's box, 100 units across (its outer radius 50).

const C = { x: 50, y: 50 };
const OUTER = 50;
type P = { x: number; y: number };
const dist = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y);
/** The fewest px a unit is: the compact ring on a mouse-only desktop. */
const MIN_PX_PER_UNIT = (HAT_RING_PX.compact * NAV_MOUSE_SCALE) / 100;
/** The outline's stroke is 1.5 px (vector-effect: non-scaling-stroke): half of it reaches out past the path. */
const HALF_STROKE_PX = 0.75;

interface Arc {
  from: P;
  to: P;
  r: number;
  large: boolean;
  sweep: boolean;
}

/** The path's commands: one M, then arcs, then Z (nothing else is allowed in the outline). */
function parse(d: string): { start: P; arcs: Arc[]; closed: boolean; moves: number } {
  const tokens = d.trim().split(/[\s,]+|(?=[MAZmaz])|(?<=[MAZmaz])/).filter(Boolean);
  let i = 0;
  const num = () => Number(tokens[i++]);
  let start: P | null = null;
  let at: P | null = null;
  const arcs: Arc[] = [];
  let closed = false;
  let moves = 0;
  while (i < tokens.length) {
    const cmd = tokens[i++];
    if (cmd === 'M') {
      start = at = { x: num(), y: num() };
      moves += 1;
    } else if (cmd === 'A') {
      const rx = num();
      const ry = num();
      expect(ry, 'a circle, not an ellipse').toBe(rx);
      expect(num(), 'no rotation').toBe(0);
      const large = num() === 1;
      const sweep = num() === 1;
      const to = { x: num(), y: num() };
      arcs.push({ from: at!, to, r: rx, large, sweep });
      at = to;
    } else if (cmd === 'Z') {
      closed = true;
    } else {
      throw new Error(`unexpected command ${cmd} in ${d}`);
    }
  }
  return { start: start!, arcs, closed, moves };
}

/** SVG's endpoint-to-centre conversion (SVG 1.1 F.6.5) for a circular arc: the centre the flags choose. */
function centreOf(a: Arc): P {
  const hx = (a.from.x - a.to.x) / 2;
  const hy = (a.from.y - a.to.y) / 2;
  const h2 = hx * hx + hy * hy;
  const k = Math.sqrt(Math.max(0, (a.r * a.r - h2) / h2)) * (a.large === a.sweep ? -1 : 1);
  return { x: k * hy + (a.from.x + a.to.x) / 2, y: -k * hx + (a.from.y + a.to.y) / 2 };
}

describe('NAV-EYE shape: the eye wholly outside the ring', () => {
  it('the eye sits at the upper-left, inboard shoulder (EYE_SLOT_DEG), beyond the ring', () => {
    expect(EYE_SLOT_DEG).toBe(135);
    expect((Math.atan2(C.y - EYE.y, EYE.x - C.x) * 180) / Math.PI).toBeCloseTo(EYE_SLOT_DEG, 6);
    expect(dist(EYE, C), 'the bubble\'s centre is outside the ring: more than a semicircle of it shows').toBeGreaterThan(OUTER);
    // and it reaches into the ring: the two outlines cross (they fuse), at two points
    expect(dist(BUBBLE, C) - BUBBLE.r).toBeLessThan(RING.r);
    expect(dist(BUBBLE, C) + BUBBLE.r).toBeGreaterThan(RING.r);
    expect([BUBBLE.x, BUBBLE.y]).toEqual([EYE.x, EYE.y]);
  });

  it('the eye glyph\'s bounding circle lies entirely outside the ring\'s outer radius', () => {
    const glyphR = Math.hypot(EYE_GLYPH_BOX.w, EYE_GLYPH_BOX.h) / 2;
    expect(dist(EYE, C) - glyphR).toBeGreaterThan(OUTER);
    // and inside the bubble, clear of its line
    expect(glyphR).toBeLessThan(BUBBLE.r - 2);
    // a glyph still big enough to read: 12 px across at the compact ring
    expect((EYE_GLYPH_BOX.w * HAT_RING_PX.compact) / 100).toBeGreaterThanOrEqual(12);
  });

  it('the bubble is at least EYE_HIT_PX across on the compact touch ring', () => {
    expect(EYE_HIT_PX).toBeGreaterThanOrEqual(48);
    expect((2 * EYE.r * HAT_RING_PX.compact) / 100).toBeGreaterThanOrEqual(EYE_HIT_PX);
  });

  it('what is drawn stays inside what takes the touch: the ring\'s and the bubble\'s strokes inside the hat\'s and the eye\'s boxes', () => {
    expect(OUTER - RING.r).toBeGreaterThanOrEqual(HALF_STROKE_PX / MIN_PX_PER_UNIT);
    expect(EYE.r - BUBBLE.r).toBeGreaterThanOrEqual(HALF_STROKE_PX / MIN_PX_PER_UNIT);
    expect([RING.x, RING.y]).toEqual([C.x, C.y]);
  });
});

describe('NAV-EYE shape: one fused outline', () => {
  it('is one closed path: the ring\'s arc then the bubble\'s, sharing both endpoints', () => {
    const p = parse(FUSED_PATH);
    expect(p.moves).toBe(1);
    expect(p.closed).toBe(true);
    expect(p.arcs).toHaveLength(2);
    const [ring, bubble] = p.arcs;
    expect(ring.from).toEqual(p.start);
    expect(dist(ring.to, bubble.from)).toBe(0);
    expect(dist(bubble.to, p.start), 'the bubble\'s arc closes on the ring\'s start').toBeLessThanOrEqual(0.005);
  });

  it('each arc is its own circle\'s, and both joins lie on both circles (within 0.5 px at the widest ring)', () => {
    const [ring, bubble] = parse(FUSED_PATH).arcs;
    const halfPx = 0.5 / (HAT_RING_PX.wide / 100);
    expect(ring.r).toBeCloseTo(RING.r, 2);
    expect(bubble.r).toBeCloseTo(BUBBLE.r, 2);
    expect(dist(centreOf(ring), RING)).toBeLessThanOrEqual(0.01);
    expect(dist(centreOf(bubble), BUBBLE)).toBeLessThanOrEqual(0.01);
    for (const j of [ring.from, ring.to]) {
      expect(Math.abs(dist(j, RING) - RING.r)).toBeLessThanOrEqual(halfPx);
      expect(Math.abs(dist(j, BUBBLE) - BUBBLE.r)).toBeLessThanOrEqual(halfPx);
    }
  });

  it('the ring\'s arc is the long way round, away from the eye; the bubble\'s the part outside the ring: no line crosses the eye', () => {
    const [ring, bubble] = parse(FUSED_PATH).arcs;
    expect(ring.large).toBe(true);
    expect(bubble.large).toBe(true);
    // both traversed the same way round: the outline of the union, not a figure eight
    expect(ring.sweep).toBe(bubble.sweep);
    // the ring's arc never passes inside the bubble, and the bubble's never inside the ring: sample each
    const sample = (a: Arc, c: P, n: number) => {
      const t0 = Math.atan2(a.from.y - c.y, a.from.x - c.x);
      let t1 = Math.atan2(a.to.y - c.y, a.to.x - c.x);
      if (a.sweep) while (t1 <= t0) t1 += 2 * Math.PI;
      else while (t1 >= t0) t1 -= 2 * Math.PI;
      return Array.from({ length: n - 1 }, (_, k) => {
        const t = t0 + ((t1 - t0) * (k + 1)) / n;
        return { x: c.x + a.r * Math.cos(t), y: c.y + a.r * Math.sin(t) };
      });
    };
    for (const q of sample(ring, RING, 72)) expect(dist(q, BUBBLE)).toBeGreaterThan(BUBBLE.r);
    for (const q of sample(bubble, BUBBLE, 72)) expect(dist(q, RING)).toBeGreaterThan(RING.r);
    // the bubble's arc passes the eye's far side: the point straight out from the hat's centre
    const far = { x: EYE.x + ((EYE.x - C.x) / dist(EYE, C)) * BUBBLE.r, y: EYE.y + ((EYE.y - C.y) / dist(EYE, C)) * BUBBLE.r };
    expect(sample(bubble, BUBBLE, 360).some((q) => dist(q, far) < 0.5)).toBe(true);
  });

  it('the seam (Ross 11-22 refs): the ring\'s arc inside the bubble, drawn on its own, from join to join under the eye; the glyph clears it', () => {
    const p = parse(SEAM_PATH);
    expect(p.moves).toBe(1);
    expect(p.closed, 'an open arc, not a shape').toBe(false);
    expect(p.arcs).toHaveLength(1);
    const [seam] = p.arcs;
    const [ring, bubble] = parse(FUSED_PATH).arcs;
    // the ring's own circle, the short way, between the outline's two joins
    expect(seam.r).toBeCloseTo(RING.r, 2);
    expect(seam.large).toBe(false);
    expect(dist(centreOf(seam), RING)).toBeLessThanOrEqual(0.01);
    expect(dist(seam.from, ring.to)).toBeLessThanOrEqual(0.005);
    expect(dist(seam.to, bubble.to)).toBeLessThanOrEqual(0.005);
    // its middle is straight under the eye: on the line from the hat's centre to the eye, inside the bubble
    const u = { x: (EYE.x - C.x) / dist(EYE, C), y: (EYE.y - C.y) / dist(EYE, C) };
    const mid = { x: C.x + u.x * RING.r, y: C.y + u.y * RING.r };
    const t0 = Math.atan2(seam.from.y - C.y, seam.from.x - C.x);
    let t1 = Math.atan2(seam.to.y - C.y, seam.to.x - C.x);
    if (seam.sweep) while (t1 <= t0) t1 += 2 * Math.PI;
    else while (t1 >= t0) t1 -= 2 * Math.PI;
    const pts = Array.from({ length: 101 }, (_, k) => {
      const t = t0 + ((t1 - t0) * k) / 100;
      return { x: C.x + RING.r * Math.cos(t), y: C.y + RING.r * Math.sin(t) };
    });
    expect(Math.min(...pts.map((q) => dist(q, mid))), 'it passes under the eye').toBeLessThan(0.1);
    for (const q of pts) expect(dist(q, BUBBLE), 'inside the bubble').toBeLessThanOrEqual(BUBBLE.r + 0.005);
    // the glyph clears it, by more than half its 1.5 px stroke at the smallest hat
    const glyphR = Math.hypot(EYE_GLYPH_BOX.w, EYE_GLYPH_BOX.h) / 2;
    for (const q of pts) expect(dist(q, EYE) - glyphR).toBeGreaterThan(HALF_STROKE_PX / MIN_PX_PER_UNIT);
  });

  it('with no eye (no Look on offer) the hat is the ring alone: one closed circle', () => {
    const p = parse(RING_PATH);
    expect(p.moves).toBe(1);
    expect(p.closed).toBe(true);
    for (const a of p.arcs) {
      expect(a.r).toBeCloseTo(RING.r, 2);
      expect(dist(centreOf(a), RING)).toBeLessThanOrEqual(0.01);
    }
    expect(p.arcs.length).toBe(2);
  });
});

// chal2 SHOULD-1 (orchestrator ruling 11-22): what the user sees is what they tap. The seam is the boundary: a press
// inside the ring (the hat's side of the seam) is the hat's; only a press outside the ring is the eye's. The eye's hit
// area keeps its size by reaching OUTWARD past the bubble, into the scene; what is drawn does not change.
describe('NAV-EYE hit: the seam is the boundary; the eye takes only what lies outside the ring', () => {
  const k = dist(EYE, C);
  const u = { x: (EYE.x - C.x) / k, y: (EYE.y - C.y) / k };
  const v = { x: -u.y, y: u.x };
  /** `out` units from the hat's centre straight out through the eye, then `across` units sideways. */
  const along = (out: number, across = 0): P => ({ x: C.x + u.x * out + v.x * across, y: C.y + u.y * out + v.y * across });
  const takes = (p: P) => eyeTakes(p.x, p.y);
  const RINGS: Record<string, number> = { compact: HAT_RING_PX.compact, wide: HAT_RING_PX.wide, desktop: HAT_RING_PX.compact * NAV_MOUSE_SCALE };
  /** Every 0.25 units over the box round the hat and the eye's reach. */
  const grid = (): P[] => {
    const out: P[] = [];
    for (let x = -40; x <= 100; x += 0.25) for (let y = -40; y <= 100; y += 0.25) out.push({ x, y });
    return out;
  };

  for (const [name, ringPx] of Object.entries(RINGS)) {
    it(`${name} ring (${ringPx} px): 1, 2, 4, 8 and 12 px inside the seam, straight under the eye, are the hat's; 1 and 2 px outside it, the eye's`, () => {
      const unit = ringPx / 100;
      for (const px of [1, 2, 4, 8, 12]) expect(takes(along(RING.r - px / unit)), `${px} px inside the seam`).toBe(false);
      for (const px of [1, 2]) expect(takes(along(RING.r + px / unit)), `${px} px outside the seam`).toBe(true);
    });
  }

  it('no point inside the ring as drawn (the seam\'s circle) is the eye\'s; every point of the bubble outside it is (the eye loses nothing it shows)', () => {
    const inHat = grid().filter((p) => dist(p, RING) <= RING.r);
    const bubbleOut = grid().filter((p) => dist(p, RING) > RING.r && dist(p, EYE) <= EYE.r);
    expect(inHat.length).toBeGreaterThan(100_000);
    expect(bubbleOut.length).toBeGreaterThan(5000);
    expect(inHat.filter(takes)).toEqual([]);
    expect(bubbleOut.filter((p) => !takes(p))).toEqual([]);
  });

  it('padded outward only, into the scene: beyond the bubble it reaches straight out, never toward the hat or sideways', () => {
    // the pad is as deep as the ring cuts into the bubble, so from the ring straight out the hit area is the bubble's width
    expect(EYE_PAD).toBeCloseTo(EYE.r - (k - RING.r), 9);
    const pad = grid().filter((p) => takes(p) && dist(p, EYE) > EYE.r);
    expect(pad.length).toBeGreaterThan(1000);
    for (const p of pad) {
      const o = (p.x - EYE.x) * u.x + (p.y - EYE.y) * u.y;
      const s = (p.x - EYE.x) * v.x + (p.y - EYE.y) * v.y;
      expect(o, 'further out than the bubble\'s centre').toBeGreaterThan(0);
      expect(Math.abs(s), 'no wider than the bubble').toBeLessThanOrEqual(EYE.r);
      expect(o, 'no further out than the bubble moved out by the pad').toBeLessThanOrEqual(EYE_PAD + EYE.r);
    }
  });

  it('still EYE_HIT_PX each way on the compact touch ring: from the ring straight out, and across the eye', () => {
    const unit = HAT_RING_PX.compact / 100;
    const outs = Array.from({ length: 15_001 }, (_, i) => i * 0.01).filter((o) => takes(along(o)));
    const acrosses = Array.from({ length: 10_001 }, (_, i) => -50 + i * 0.01).filter((s) => takes(along(k, s)));
    const deep = outs[outs.length - 1] - outs[0];
    const wide = acrosses[acrosses.length - 1] - acrosses[0];
    // it starts at the seam and runs out to the padded bubble's far side
    expect(outs[0]).toBeCloseTo(RING.r, 1);
    expect(outs[outs.length - 1]).toBeCloseTo(k + EYE_PAD + EYE.r, 1);
    expect(deep * unit, 'from the ring straight out').toBeGreaterThanOrEqual(EYE_HIT_PX);
    expect(wide * unit, 'across').toBeGreaterThanOrEqual(EYE_HIT_PX);
  });

  it('EYE_HIT is that area as a polygon in its own box: inside it exactly where eyeTakes, but for a hair at its edge', () => {
    const { box, points, clip } = EYE_HIT;
    expect(points.length).toBeGreaterThan(60);
    for (const p of points) {
      expect(p.x).toBeGreaterThanOrEqual(box.x - 1e-9);
      expect(p.y).toBeGreaterThanOrEqual(box.y - 1e-9);
      expect(p.x).toBeLessThanOrEqual(box.x + box.w + 1e-9);
      expect(p.y).toBeLessThanOrEqual(box.y + box.h + 1e-9);
    }
    // the box is the polygon's own: it touches every side
    expect(Math.min(...points.map((p) => p.x))).toBeCloseTo(box.x, 9);
    expect(Math.min(...points.map((p) => p.y))).toBeCloseTo(box.y, 9);
    expect(Math.max(...points.map((p) => p.x))).toBeCloseTo(box.x + box.w, 9);
    expect(Math.max(...points.map((p) => p.y))).toBeCloseTo(box.y + box.h, 9);
    const inside = (q: P) => {
      let c = false;
      for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
        const a = points[i];
        const b = points[j];
        if (a.y > q.y !== b.y > q.y && q.x < ((b.x - a.x) * (q.y - a.y)) / (b.y - a.y) + a.x) c = !c;
      }
      return c;
    };
    const edgeGap = (q: P) =>
      Math.min(
        ...points.map((a, i) => {
          const b = points[(i + 1) % points.length];
          const t = Math.max(0, Math.min(1, ((q.x - a.x) * (b.x - a.x) + (q.y - a.y) * (b.y - a.y)) / ((b.x - a.x) ** 2 + (b.y - a.y) ** 2)));
          return dist(q, { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
        }),
      );
    // a hair: well under a hundredth of a px at the widest ring
    const hair = 0.01 / (HAT_RING_PX.wide / 100);
    const differ = grid().filter((q) => inside(q) !== takes(q) && edgeGap(q) > hair);
    expect(differ).toEqual([]);
    // the clip-path is the polygon in percentages of its box (3 decimals)
    const pct = (n: number) => `${n.toFixed(3)}%`;
    expect(clip).toBe(`polygon(${points.map((p) => `${pct((100 * (p.x - box.x)) / box.w)} ${pct((100 * (p.y - box.y)) / box.h)}`).join(', ')})`);
  });
});

// NAV-1127 N2 (Ross 11-27): the temporary depth latch, the eye's bubble on the hat's lower-left shoulder (F10: "with the
// same thumb"), drawn and hit-tested by the same rules; its fill and arc drawn apart from the ring's outline, so the
// ring's own stroke through it is its seam.
describe('NAV-1127 N2 latch shape: the eye\'s bubble on the lower-left shoulder', () => {
  const grid = (): P[] => {
    const out: P[] = [];
    for (let x = -50; x <= 100; x += 0.25) for (let y = 0; y <= 150; y += 0.25) out.push({ x, y });
    return out;
  };
  const takes = (p: P) => latchTakes(p.x, p.y);

  it('sits at LATCH_SLOT_DEG (lower-left: below the hat\'s centre, left of it), beyond the ring, the eye\'s size, and fused (the circles cross)', () => {
    expect(LATCH_SLOT_DEG).toBeGreaterThan(180);
    expect(LATCH_SLOT_DEG).toBeLessThan(270);
    expect((Math.atan2(C.y - LATCH.y, LATCH.x - C.x) * 180) / Math.PI + 360).toBeCloseTo(LATCH_SLOT_DEG, 6);
    expect(LATCH.r).toBe(EYE.r);
    expect(dist(LATCH, C)).toBeCloseTo(dist(EYE, C), 9);
    expect(dist(LATCH, C)).toBeGreaterThan(OUTER);
    expect(dist(LATCH, C) - (LATCH.r - (EYE.r - BUBBLE.r))).toBeLessThan(RING.r);
  });

  it('its arc is the bubble\'s part outside the ring, join to join round its far side; its fill is that part closed along the ring', () => {
    const a = parse(LATCH_ARC_PATH);
    expect(a.moves).toBe(1);
    expect(a.closed, 'an open line').toBe(false);
    expect(a.arcs).toHaveLength(1);
    const [arc] = a.arcs;
    expect(arc.large).toBe(true);
    expect(arc.r).toBeCloseTo(BUBBLE.r, 2);
    expect(dist(centreOf(arc), LATCH)).toBeLessThanOrEqual(0.01);
    for (const j of [arc.from, arc.to]) expect(Math.abs(dist(j, RING) - RING.r)).toBeLessThanOrEqual(0.005);
    const f = parse(LATCH_FILL_PATH);
    expect(f.closed).toBe(true);
    expect(f.arcs).toHaveLength(2);
    const [out, back] = f.arcs;
    expect(out).toEqual(arc);
    // back along the ring the short way: the seam, the ring's own stroke draws it
    expect(back.large).toBe(false);
    expect(back.r).toBeCloseTo(RING.r, 2);
    expect(dist(centreOf(back), RING)).toBeLessThanOrEqual(0.01);
    expect(dist(back.to, arc.from)).toBeLessThanOrEqual(0.005);
  });

  it('takes nothing inside the ring and every point of the bubble outside it; padded outward only; never the eye\'s', () => {
    const g = grid();
    expect(g.filter((p) => dist(p, RING) <= RING.r).filter(takes)).toEqual([]);
    expect(g.filter((p) => dist(p, RING) > RING.r && dist(p, LATCH) <= LATCH.r).filter((p) => !takes(p))).toEqual([]);
    const k = dist(LATCH, C);
    const u = { x: (LATCH.x - C.x) / k, y: (LATCH.y - C.y) / k };
    expect(LATCH_PAD).toBeCloseTo(EYE_PAD, 9);
    for (const p of g.filter((q) => takes(q) && dist(q, LATCH) > LATCH.r)) expect((p.x - LATCH.x) * u.x + (p.y - LATCH.y) * u.y).toBeGreaterThan(0);
    expect(g.filter((p) => takes(p) && eyeTakes(p.x, p.y))).toEqual([]);
  });

  it('LATCH_HIT is that area as a polygon in its own box; LATCH_OVERHANG how far it reaches left of the hat\'s box', () => {
    const { box, points } = LATCH_HIT;
    expect(Math.min(...points.map((p) => p.x))).toBeCloseTo(box.x, 9);
    expect(Math.max(...points.map((p) => p.y))).toBeCloseTo(box.y + box.h, 9);
    expect(LATCH_OVERHANG).toBeCloseTo(-box.x, 9);
    expect(LATCH_OVERHANG).toBeGreaterThan(0);
    const inside = (q: P) => {
      let c = false;
      for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
        const a = points[i];
        const b = points[j];
        if (a.y > q.y !== b.y > q.y && q.x < ((b.x - a.x) * (q.y - a.y)) / (b.y - a.y) + a.x) c = !c;
      }
      return c;
    };
    // well inside and well outside agree (the eye's own test pins the edge to a hair; here the same builder)
    const sure = grid().filter((q) => Math.abs(dist(q, LATCH) - LATCH.r) > 1 && Math.abs(dist(q, RING) - RING.r) > 1);
    expect(sure.filter((q) => takes(q) && !inside(q) && dist(q, LATCH) < LATCH.r)).toEqual([]);
    expect(sure.filter((q) => !takes(q) && inside(q) && dist(q, RING) > RING.r + 1 && dist(q, LATCH) > LATCH.r + LATCH_PAD + 1)).toEqual([]);
  });
});
