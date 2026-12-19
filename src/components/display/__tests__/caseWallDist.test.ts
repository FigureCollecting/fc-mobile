import { describe, it, expect } from 'vitest';
import type { Camera } from '../caseCamera';
import { eyeSpace, walk } from '../casePose';
import { roomBox } from '../caseFraming';
import { wallLayout } from '../packCabinets';
import { IKEA_KLINGSBO } from '../cabinetPresets';
import {
  FAR_CUE_MM,
  FURTHEST_MAX_MM,
  FURTHEST_MIN_MM,
  FURTHEST_STEP_MM,
  WALL_VIEW_MARGIN,
  WALL_WIDTH_MAX_MM,
  capSpace,
  furthestMm,
  heldAtFar,
  readFurthest,
} from '../caseWallDist';

// NAV-1218-W (Ross 12-18, WALLDIST): how far back the eye may stand from the fronts. The expected table is NOT worked out
// by the helper: it is the P1 measurement (data-camera at the opening view, headless Chromium, fixture mode, KLINGSBO
// wall, 8 ft ceiling) run through an independent script (~/tmp/nav-w/PREMISE.md), the numbers pasted here.

const CEILING = 2438.4;
const ROOM_LIMIT = 5550;
/** The opening camera P1 measured at each screen: frame w x h (CSS px), focal px, opening z (mm). */
const P1 = [
  { screen: '412x915', w: 412, h: 775, f: 466.573911, open: 1654.667396, at125: 1834.99, at25: 2201.988 },
  { screen: '443x558', w: 443, h: 418, f: 323.774174, open: 2075.69991, at125: 2360.918, at25: 2833.101 },
  { screen: '657x687', w: 657, h: 547, f: 454.451514, open: 2174.757515, at125: 2532.3, at25: 3038.76 },
  { screen: '870x657', w: 870, h: 517, f: 537.973776, open: 2641.571865, at125: 3091.803, at25: 3091.803 },
  { screen: '870x475', w: 870, h: 335, f: 495.578177, open: 3696.347818, at125: 3696.348, at25: 3696.348 },
  { screen: '1536x730', w: 1536, h: 590, f: 874.675464, open: 3595.262321, at125: 3595.262, at25: 3595.262 },
  { screen: '1920x1080', w: 1920, h: 940, f: 1136.394577, open: 2955.27141, at125: 2959.361, at25: 2959.361 },
];
const cam = (r: (typeof P1)[number]): Camera => ({ x: 0, y: 1050, z: r.open, pitch: 0, focalPx: r.f, frame: { width: r.w, height: r.h } });

describe('NAV-1218-W: the furthest the eye may stand back (W1, W2)', () => {
  it('the named constants: margin 12.5 % of the ceiling above and below, 5 m width, setting 1 to 5 m in 0.25 m steps', () => {
    expect(WALL_VIEW_MARGIN).toBe(0.125);
    expect(WALL_WIDTH_MAX_MM).toBe(5000);
    expect([FURTHEST_MIN_MM, FURTHEST_MAX_MM, FURTHEST_STEP_MM]).toEqual([1000, 5000, 250]);
  });

  for (const r of P1) {
    it(`${r.screen}: d_max = ${r.at125} mm (margin 12.5 %), ${r.at25} mm at 25 %`, () => {
      expect(furthestMm(cam(r), CEILING, FURTHEST_MAX_MM, ROOM_LIMIT)).toBeCloseTo(r.at125, 2);
      expect(furthestMm(cam(r), CEILING, FURTHEST_MAX_MM, ROOM_LIMIT, 0.25)).toBeCloseTo(r.at25, 2);
    });
  }

  it('portrait: the wall height plus its margin binds (it caps the width); wide landscape: the 5 m width does', () => {
    const portrait = P1[0];
    // the height shown at d_max is the ceiling plus 12.5 % above and below: 3048 mm
    expect((furthestMm(cam(portrait), CEILING, FURTHEST_MAX_MM, ROOM_LIMIT) * portrait.h) / portrait.f).toBeCloseTo(3048, 1);
    const wide = P1[3];
    expect((furthestMm(cam(wide), CEILING, FURTHEST_MAX_MM, ROOM_LIMIT) * wide.w) / wide.f).toBeCloseTo(5000, 1);
  });

  it('never nearer than the opening view (reset and Go to land inside it), whatever the setting', () => {
    for (const r of P1) expect(furthestMm(cam(r), CEILING, FURTHEST_MIN_MM, ROOM_LIMIT)).toBe(r.open);
    // a 1.75 m setting binds on the phone (opening 1655, geometric cap 1835)
    expect(furthestMm(cam(P1[0]), CEILING, 1750, ROOM_LIMIT)).toBe(1750);
  });

  it('a higher ceiling lets the eye back further, never past today’s room limit or 5 m', () => {
    const r = P1[0];
    // 4 m ceiling: 5000 x 466.57 / 775 = 3010.2 mm (independent: 4000 x 1.25 x 466.573911 / 775)
    expect(furthestMm(cam(r), 4000, FURTHEST_MAX_MM, ROOM_LIMIT)).toBeCloseTo(3010.154, 2);
    expect(furthestMm(cam(r), 40_000, FURTHEST_MAX_MM, ROOM_LIMIT)).toBe(5000);
    expect(furthestMm(cam(r), 40_000, FURTHEST_MAX_MM, 4200)).toBe(4200);
  });

  it('a degenerate camera or setting never gives NaN: the room limit, or the opening, holds', () => {
    const r = P1[0];
    expect(furthestMm({ ...cam(r), frame: { width: 0, height: 0 } }, CEILING, FURTHEST_MAX_MM, ROOM_LIMIT)).toBe(5000);
    // no ceiling to measure by: the 5 m (setting and width) and the room hold
    expect(furthestMm(cam(r), Number.NaN, FURTHEST_MAX_MM, ROOM_LIMIT)).toBe(5000);
    expect(furthestMm(cam(r), CEILING, Number.NaN, ROOM_LIMIT)).toBeCloseTo(1834.99, 2);
    expect(furthestMm({ ...cam(r), z: Number.NaN }, CEILING, FURTHEST_MAX_MM, ROOM_LIMIT)).toBeCloseTo(1834.99, 2);
  });
});

describe('NAV-1218-W: the setting as stored (W4)', () => {
  it('a finite number is clamped to 1 to 5 m; anything else is the default 5 m', () => {
    expect(readFurthest(2500)).toBe(2500);
    expect(readFurthest(1234.5)).toBe(1234.5);
    expect(readFurthest(-3)).toBe(1000);
    expect(readFurthest(0)).toBe(1000);
    expect(readFurthest(1e9)).toBe(5000);
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '2500', null, undefined, {}, [2500], true]) {
      expect(readFurthest(bad)).toBe(5000);
    }
  });
});

describe('NAV-1218-W: the eye space and the far cue (W5, cue)', () => {
  const room = roomBox(wallLayout([IKEA_KLINGSBO, IKEA_KLINGSBO]), CEILING);
  const space = eyeSpace(room, CEILING);

  it('capSpace moves only the far side in, never out past the room', () => {
    expect(space.z1).toBe(ROOM_LIMIT);
    expect(capSpace(space, 2000)).toEqual({ ...space, z1: 2000 });
    expect(capSpace(space, 9000)).toEqual(space);
    expect(capSpace(space, Number.NaN)).toEqual(space);
  });

  it('W5: a finger or hat move on a turned view (it changes z by sin(yaw)) slides along the capped far side, never past it; past it, never further', () => {
    const capped = capSpace(space, 1835);
    const turned = { x: 500, y: 1050, z: 1830, yaw: 0.5, pitch: 0 };
    // 300 px to the left at a 2 m anchor, f 466: 1.29 m along the view's x, +0.62 m of it in z
    const moved = walk(turned, -300, 0, 2000, 466, capped, []);
    expect(moved.z).toBe(1835);
    expect(moved.x).toBeGreaterThan(turned.x + 1000);
    const past = { ...turned, z: 2400 };
    expect(walk(past, -300, 0, 2000, 466, capped, []).z).toBe(2400);
    expect(walk(past, 300, 0, 2000, 466, capped, []).z).toBeLessThan(2400);
  });

  it('heldAtFar: backing (r < 0) within FAR_CUE_MM of the far side, or already past it', () => {
    expect(FAR_CUE_MM).toBe(10);
    expect(heldAtFar(-1, 1835, 1835)).toBe(true);
    expect(heldAtFar(-0.2, 1826, 1835)).toBe(true);
    expect(heldAtFar(-1, 2400, 1835)).toBe(true);
    expect(heldAtFar(-1, 1824, 1835)).toBe(false);
    expect(heldAtFar(1, 1835, 1835)).toBe(false);
    expect(heldAtFar(0, 1835, 1835)).toBe(false);
    expect(heldAtFar(-1, Number.NaN, 1835)).toBe(false);
  });
});
