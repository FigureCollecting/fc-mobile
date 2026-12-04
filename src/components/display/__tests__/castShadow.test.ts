import { describe, it, expect, vi, afterEach } from 'vitest';
import type { AlphaMask } from '../alphaMargin';
import {
  CAST_LIGHT,
  CAST_MIN_PX,
  CAST_MIN_PX_PER_MM,
  CAST_PAD,
  CAST_PX_PER_MM,
  CAST_ROWS,
  __clearCastCache,
  blurred,
  castBitmaps,
  castFit,
  castLayout,
  castOnFor,
  castPlaneOf,
  castPx,
  castShown,
  encodeAlpha,
  sheared,
  silhouette,
  type CastFigure,
  type Grid,
} from '../castShadow';
import { IKEA_DETOLF, IKEA_KLINGSBO, OPEN_STEEL_RACK } from '../cabinetPresets';
import { surfaceSlots, wallLayout } from '../packCabinets';

/** A mask `w` x `h` cells with the cells `on(x, y)` says set. */
function maskOf(w: number, h: number, on: (x: number, y: number) => boolean): AlphaMask {
  const bits = new Uint8Array(Math.ceil((w * h) / 8));
  let drawn = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (on(x, y)) {
        const c = y * w + x;
        bits[c >> 3] |= 1 << (c & 7);
        drawn++;
      }
  return { width: w, height: h, bits, drawn };
}

const at = (g: Grid, x: number, y: number) => g.a[y * g.w + x];
const sum = (g: Grid) => g.a.reduce((s, v) => s + v, 0);

afterEach(() => {
  __clearCastCache();
  vi.restoreAllMocks();
});

describe('castOnFor: the cast shadow is on unless the hidden test switch turns it off', () => {
  it('is on with no address, and with anything but cast=0 or cast=off', () => {
    expect(castOnFor('')).toBe(true);
    expect(castOnFor('?shade=cast')).toBe(true);
    expect(castOnFor('?cast=1')).toBe(true);
  });
  it('is off with cast=0 or cast=off', () => {
    expect(castOnFor('?cast=0')).toBe(false);
    expect(castOnFor('?x=1&cast=off')).toBe(false);
  });
});

describe('the light and its look are what Ross picked (11-24)', () => {
  it('one parallel light 0.22 right and 0.30 down per mm behind', () => {
    expect(CAST_LIGHT).toEqual({ lx: 0.22, ly: 0.3, back: 0.55, floor: 0.6 });
  });
});

describe('silhouette: the picture alpha only, CAST_ROWS rows, CAST_PAD clear px round it', () => {
  it('a full mask is solid inside the pad and clear in it; columns keep the mask aspect', () => {
    const g = silhouette(maskOf(20, 40, () => true));
    expect(g.h).toBe(CAST_ROWS + 2 * CAST_PAD);
    expect(g.w).toBe(CAST_ROWS / 2 + 2 * CAST_PAD);
    expect(at(g, CAST_PAD, CAST_PAD)).toBeCloseTo(1, 6);
    expect(at(g, g.w - CAST_PAD - 1, g.h - CAST_PAD - 1)).toBeCloseTo(1, 6);
    expect(at(g, CAST_PAD - 1, CAST_PAD)).toBe(0);
    expect(at(g, CAST_PAD, g.h - CAST_PAD)).toBe(0);
  });
  it('each cell is the share of the mask it covers: the left half set reads half at a cell straddling it', () => {
    // 3 mask columns onto 1 bitmap column: the middle one is half-on, so the column is 0.5
    const g = silhouette(maskOf(4, 8, (x) => x < 2), 4, 0);
    expect(g.w).toBe(2);
    expect(at(g, 0, 0)).toBeCloseTo(1, 6);
    expect(at(g, 1, 0)).toBeCloseTo(0, 6);
    const odd = silhouette(maskOf(3, 6, (x) => x < 1), 2, 0);
    expect(odd.w).toBe(1);
    expect(at(odd, 0, 0)).toBeCloseTo(1 / 3, 6);
  });
  it('a mask far wider than tall keeps at least one column, and a tall thin one too', () => {
    expect(silhouette(maskOf(1, 256, () => true), 32, 0).w).toBe(1);
    expect(silhouette(maskOf(256, 2, () => true), 4, 0).w).toBe(512);
  });
});

describe('sheared: the surface shadow, the top row moved furthest right', () => {
  it('row r moves k (h - r - 0.5) px right, the grid widened by round(k h)', () => {
    const g: Grid = { w: 1, h: 4, a: Float32Array.from([1, 1, 1, 1]) };
    const s = sheared(g, 1);
    expect(s.w).toBe(5);
    expect(s.h).toBe(4);
    // the bottom row: half a px right, split over its two cells; the top row 3.5 px right
    expect(at(s, 0, 3)).toBeCloseTo(0.5, 6);
    expect(at(s, 1, 3)).toBeCloseTo(0.5, 6);
    expect(at(s, 3, 0)).toBeCloseTo(0.5, 6);
    expect(at(s, 4, 0)).toBeCloseTo(0.5, 6);
    // nothing is lost or made
    expect(sum(s)).toBeCloseTo(sum(g), 6);
  });
  it('no shear keeps the grid as it is', () => {
    const g: Grid = { w: 2, h: 2, a: Float32Array.from([1, 0, 0, 1]) };
    expect(Array.from(sheared(g, 0).a)).toEqual([1, 0, 0, 1]);
  });
});

describe('blurred: box blurs, about a Gaussian, edges read as clear', () => {
  it('spreads one cell over its neighbours, losing only what falls off the edge', () => {
    const a = new Float32Array(49);
    a[24] = 9;
    const b = blurred({ w: 7, h: 7, a }, 1, 1);
    expect(at(b, 3, 3)).toBeCloseTo(1, 6);
    expect(at(b, 2, 2)).toBeCloseTo(1, 6);
    expect(at(b, 1, 1)).toBe(0);
    expect(sum(b)).toBeCloseTo(9, 5);
  });
  it('three passes by default', () => {
    const a = new Float32Array(121);
    a[60] = 1;
    const b = blurred({ w: 11, h: 11, a });
    // a 3-wide box three times reaches 3 cells out
    expect(at(b, 5 + 3, 5)).toBeGreaterThan(0);
    expect(at(b, 5 + 4, 5)).toBe(0);
  });
});

/** A 2D context that keeps what was put and hands back a data URL naming its size. */
function fakeCanvas(ok = true) {
  const put: ImageData[] = [];
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    if (!ok) return null;
    return {
      createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(4 * w * h) }),
      putImageData: (d: ImageData) => put.push(d),
    } as unknown as CanvasRenderingContext2D;
  } as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (this: HTMLCanvasElement) {
    return `data:image/png;base64,${this.width}x${this.height}`;
  });
  return put;
}

describe('encodeAlpha: black with the grid as its alpha, a PNG data URL', () => {
  it('writes black pixels whose alpha is the grid (0..255)', () => {
    const put = fakeCanvas();
    const url = encodeAlpha({ w: 2, h: 1, a: Float32Array.from([1, 0.5]) });
    expect(url).toBe('data:image/png;base64,2x1');
    expect(Array.from(put[0].data)).toEqual([0, 0, 0, 255, 0, 0, 0, 128]);
  });
  it('null where there is no 2D canvas', () => {
    fakeCanvas(false);
    expect(encodeAlpha({ w: 1, h: 1, a: Float32Array.from([1]) })).toBeNull();
  });
  it('null where the canvas throws', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
      throw new Error('no');
    });
    expect(encodeAlpha({ w: 1, h: 1, a: Float32Array.from([1]) })).toBeNull();
  });
});

describe('castBitmaps: one pair of shadow bitmaps per picture, made once from its alpha read', () => {
  it('a back bitmap (the silhouette) and a surface one (sheared), and how much wider the sheared is', () => {
    fakeCanvas();
    const b = castBitmaps('a.png', maskOf(20, 40, () => true))!;
    const w = CAST_ROWS / 2 + 2 * CAST_PAD;
    const h = CAST_ROWS + 2 * CAST_PAD;
    const extra = Math.ceil((CAST_LIGHT.lx / CAST_LIGHT.ly) * h);
    expect(b.back).toBe(`data:image/png;base64,${w}x${h}`);
    expect(b.floor).toBe(`data:image/png;base64,${w + extra}x${h}`);
    expect(b.widen).toBeCloseTo((w + extra) / w, 9);
  });
  it('made once per picture: the second ask is the same object, no new canvas', () => {
    const put = fakeCanvas();
    const mask = maskOf(4, 4, () => true);
    const first = castBitmaps('b.png', mask);
    const n = put.length;
    expect(castBitmaps('b.png', mask)).toBe(first);
    expect(put.length).toBe(n);
  });
  it('no bitmap is made until one is drawn (a whole wall is laid out and costed every render, most of it out of view)', () => {
    const put = fakeCanvas();
    const b = castBitmaps('e.png', maskOf(20, 40, () => true))!;
    expect(b.widen).toBeGreaterThan(1);
    const els = castLayout([fig({ bitmap: b })], 0.2);
    castPx(els);
    expect(put).toHaveLength(0);
    expect(els[0].pieces[0].url).toBe(b.back);
    expect(put).toHaveLength(1);
    expect(els[1].pieces[0].url).toBe(b.floor);
    expect(put).toHaveLength(2);
  });
  it('none for a picture not read yet, or one that draws nothing, and no URL (kept) where no canvas encodes it', () => {
    fakeCanvas();
    expect(castBitmaps('c.png', undefined)).toBeNull();
    expect(castBitmaps('c.png', null)).toBeNull();
    vi.restoreAllMocks();
    fakeCanvas(false);
    const mask = maskOf(2, 2, () => true);
    expect(castBitmaps('d.png', mask)).toMatchObject({ back: null, floor: null });
    vi.restoreAllMocks();
    fakeCanvas();
    // the failed make is kept for that read: it is not tried again each frame
    expect(castBitmaps('d.png', mask)).toMatchObject({ back: null, floor: null });
    // a new read of the picture (a new mask) is made again
    expect(castBitmaps('d.png', maskOf(2, 2, () => true))!.back).not.toBeNull();
  });
});

describe('castPlaneOf: where each surface throws its back shadow', () => {
  const wall = wallLayout([IKEA_KLINGSBO, IKEA_DETOLF, OPEN_STEEL_RACK]);
  const WALL_Z = -907;
  it('inside a KLINGSBO or a Detolf: on its glass back, between its sides, the shelf stopping the light below it', () => {
    for (const ws of wall.cabinets.slice(0, 2)) {
      const inside = surfaceSlots(ws.profile).find((s) => !s.isTop && !ws.profile.surfaces[s.surfaceIndex].outsideDoor)!;
      expect(castPlaneOf(ws, inside, WALL_Z)).toEqual({ backZ: -ws.profile.outer.depthMm + ws.profile.panels.backMm, backX: [ws.leftMm + ws.profile.panels.sideMm, ws.rightMm - ws.profile.panels.sideMm], cuts: true });
    }
  });
  it("the open rack, a cabinet's top and the KLINGSBO's open shelf below its doors: on the room's wall", () => {
    const rack = wall.cabinets[2];
    for (const s of surfaceSlots(rack.profile)) expect(castPlaneOf(rack, s, WALL_Z)).toEqual({ backZ: WALL_Z, cuts: false });
    const k = wall.cabinets[0];
    const slots = surfaceSlots(k.profile);
    expect(castPlaneOf(k, slots.find((s) => s.isTop)!, WALL_Z)).toEqual({ backZ: WALL_Z, cuts: false });
    expect(castPlaneOf(k, slots.find((s) => k.profile.surfaces[s.surfaceIndex].outsideDoor)!, WALL_Z)).toEqual({ backZ: WALL_Z, cuts: false });
  });
});

describe('castShown: the LOD rung', () => {
  it('a figure under CAST_MIN_PX tall at the scene\'s px per mm casts nothing (its shadow would be a smudge of a px or two)', () => {
    expect(castShown(100, CAST_MIN_PX / 100)).toBe(true);
    expect(castShown(100, (CAST_MIN_PX - 0.01) / 100)).toBe(false);
  });
});

/** A figure 100 mm wide and 200 mm tall at z -100 on a surface at y 500, 300 mm deep, its back plane at z -350. */
function fig(over: Partial<CastFigure> = {}): CastFigure {
  return {
    key: '0:1',
    x0: 0,
    x1: 100,
    yBottom: 500,
    yTop: 700,
    z: -100,
    floorY: 500,
    floorX0: -200,
    floorX1: 400,
    floorBackZ: -330,
    floorFrontZ: 0,
    backZ: -350,
    backX: [-200, 400],
    cuts: true,
    bitmap: { back: 'B', floor: 'F', widen: 1.5 },
    ...over,
  };
}

/** A piece's rectangle in world mm (x0, x1 and the face's v range), from its element. */
function rectOf(el: ReturnType<typeof castLayout>[number], k: number) {
  const p = el.pieces[k];
  const lu = el.u[0];
  const lv = el.kind === 'back' ? -el.v[1] : el.v[2];
  return { x0: el.a[0] + p.s0 * lu, x1: el.a[0] + (p.s0 + p.ds) * lu, v0: p.t0 * lv, v1: (p.t0 + p.dt) * lv };
}

describe('castLayout: one back element and one surface element per surface, each figure a piece of it', () => {
  const { lx, ly } = CAST_LIGHT;
  const pad = (CAST_PAD * 200) / CAST_ROWS;
  it('the back shadow: the padded silhouette moved d lx right and d ly down on the plane d behind, cut where the shelf stops the light', () => {
    const [back] = castLayout([fig()], 0.2);
    expect(back.kind).toBe('back');
    const d = 250;
    const top = 700 + pad - d * ly;
    // the element runs from the shadow's top down to where the shelf's back edge throws its line (the shelf takes the rest)
    const yCut = 500 - (-330 + 350) * ly;
    expect(back.a[0]).toBeCloseTo(-pad + d * lx, 6);
    expect(back.a[1]).toBeCloseTo(top, 6);
    expect(back.a[2]).toBeCloseTo(-350 + 2, 6);
    expect(back.u[0]).toBeCloseTo(100 + 2 * pad, 6);
    expect(-back.v[1]).toBeCloseTo(top - yCut, 6);
    // the piece is the whole silhouette, its lower part past the element's bottom
    const r = rectOf(back, 0);
    expect(r.x0).toBeCloseTo(-pad + d * lx, 6);
    expect(r.x1 - r.x0).toBeCloseTo(100 + 2 * pad, 6);
    expect(r.v0).toBeCloseTo(0, 6);
    expect(r.v1).toBeCloseTo(200 + 2 * pad, 6);
    expect(back.pieces[0].url).toBe('B');
    // drawn at the density asked, and its opacity
    expect(back.pu).toBeCloseTo(back.u[0] * 0.2, 6);
    expect(back.pv).toBeCloseTo(-back.v[1] * 0.2, 6);
    expect(back.opacity).toBe(0.55);
  });
  it('the surface shadow: laid back and right, the sheared bitmap widened, cut at the surface back and front', () => {
    const [, floor] = castLayout([fig()], 0.2);
    expect(floor.kind).toBe('floor');
    const hTop = 200 + pad;
    const hBot = -pad;
    // back edge: the shelf's back (the shadow would reach z -100 - hTop / ly, past it)
    expect(floor.a).toEqual([expect.closeTo(-pad + hBot * (lx / ly), 6), expect.closeTo(500.4, 6), -330]);
    // front edge: the surface's front (the blurred feet would reach -100 - hBot / ly, just past it)
    expect(-100 - hBot / ly).toBeGreaterThan(0);
    expect(floor.a[2] + floor.v[2]).toBeCloseTo(0, 6);
    const r = rectOf(floor, 0);
    expect(r.x0).toBeCloseTo(-pad + hBot * (lx / ly), 6);
    expect(r.x1 - r.x0).toBeCloseTo((100 + 2 * pad) * 1.5, 6);
    // the piece starts hTop / ly behind the figure, before the element's back edge
    expect(floor.a[2] + r.v0).toBeCloseTo(-100 - hTop / ly, 6);
    expect(r.v1 - r.v0).toBeCloseTo((200 + 2 * pad) / ly, 6);
    expect(floor.pieces[0].url).toBe('F');
    // a surface shadow is stretched back 1 / ly: its rows are that much sparser
    expect(floor.pv).toBeCloseTo(floor.v[2] * 0.2 * ly, 6);
    expect(floor.opacity).toBe(0.6);
  });
  it('cut at the surface sides and the plane sides too', () => {
    const near = fig({ x0: 300, x1: 390 });
    const [back, floor] = castLayout([near], 0.2);
    expect(back.a[0] + back.u[0]).toBeCloseTo(400, 6);
    expect(floor.a[0] + floor.u[0]).toBeCloseTo(400, 6);
    const left = fig({ x0: -200, x1: -150 });
    const [, floorL] = castLayout([left], 0.2);
    expect(floorL.a[0]).toBeCloseTo(-200, 6);
  });
  it('the room wall: no sides, nothing cut (a board under it would lay its own shade there)', () => {
    const [back] = castLayout([fig({ backZ: -900, backX: undefined, cuts: false })], 0.2);
    const d = 800;
    expect(back.a[1] + back.v[1]).toBeCloseTo(500 - pad - d * ly, 6);
    expect(back.a[0]).toBeCloseTo(-pad + d * lx, 6);
  });
  it('a surface whose figures share it: ONE back element and ONE surface element, a piece each, spanning them all', () => {
    const els = castLayout([fig(), fig({ x0: 150, x1: 200, yTop: 600 })], 0.2);
    expect(els.map((e) => e.kind)).toEqual(['back', 'floor']);
    expect(els[0].pieces).toHaveLength(2);
    expect(els[1].pieces).toHaveLength(2);
    expect(els[0].u[0]).toBeCloseTo(200 + (CAST_PAD * 100) / CAST_ROWS - (-pad), 6);
  });
  it('separate surfaces, separate elements, in the order first met', () => {
    const els = castLayout([fig(), fig({ key: '1:0' }), fig({ x0: 120, x1: 160 })], 0.2);
    expect(els.map((e) => `${e.key}:${e.kind}:${e.pieces.length}`)).toEqual(['0:1:back:2', '0:1:floor:2', '1:0:back:1', '1:0:floor:1']);
  });
  it('nothing where the shadow lands off its plane or its surface', () => {
    // a plane in front of the figure takes nothing; a shadow wholly past the plane's side neither
    expect(castLayout([fig({ backZ: -50 })], 0.2).map((e) => e.kind)).toEqual(['floor']);
    expect(castLayout([fig({ backX: [1000, 1200] })], 0.2).map((e) => e.kind)).toEqual(['floor']);
    // a figure standing in front of its surface's front edge throws nothing on it
    expect(castLayout([fig({ floorFrontZ: -900, floorBackZ: -1000, backZ: -1100, backX: undefined, cuts: false })], 0.2).map((e) => e.kind)).toEqual(['back']);
    // a shelf deep enough to stop all the light before the plane: nothing above its line
    expect(castLayout([fig({ floorBackZ: -900, backZ: -950 })], 0.2).map((e) => e.kind)).toEqual(['floor']);
    expect(castLayout([], 0.2)).toEqual([]);
  });
  it('castPx: the element px of them all, each side rounded up to whole px (a layer\'s size); drawn k times finer, those', () => {
    const els = castLayout([fig(), fig({ key: '1:0' })], 0.2);
    expect(castPx(els)).toBe(els.reduce((s, e) => s + Math.ceil(e.pu) * Math.ceil(e.pv), 0));
    expect(castPx(castLayout([fig(), fig({ key: '1:0' })], 1), 0.2)).toBe(castPx(els));
    expect(castPx([])).toBe(0);
  });
  it('castFit: the density asked where that fits, else half an octave coarser at a time to the first that does, none under CAST_MIN_PX_PER_MM', () => {
    const els = castLayout([fig()], 1);
    expect(castFit(els, 5, Infinity)).toBe(CAST_PX_PER_MM);
    expect(castFit(els, 0.15, Infinity)).toBe(0.15);
    const full = castPx(els, 0.2);
    const half = castFit(els, 5, full - 1);
    expect(half).toBeCloseTo(0.2 / Math.SQRT2, 12);
    expect(castPx(els, half)).toBeLessThan(full);
    expect(castFit(els, 5, full / 20)).toBeGreaterThanOrEqual(CAST_MIN_PX_PER_MM);
    expect(castFit(els, 5, 1)).toBe(0);
    expect(castFit(els, 5, 0)).toBe(0);
    expect(castFit(els, 5, -1)).toBe(0);
    expect(castFit([], 5, 100)).toBe(0);
  });
});
