import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { IKEA_KLINGSBO } from '../cabinetPresets';
import type { Camera, Vec3 } from '../caseCamera';
import { frameCap, frameCase, frontsOf, roomBox } from '../caseFraming';
import {
  FIGURE_BUDGET_VIEWPORTS,
  FIGURE_TEXEL_MAX,
  cullRect,
  figureCap,
  figureScales,
  figureTexelScale,
  figuresToDraw,
  freeTexelScale,
  nearestCabinets,
  opaqueBoards,
  texelScale,
  trimFace,
} from '../caseCull';
import { meshFaces, sceneCost, type BudgetFigure, type BudgetScene } from '../caseBudget';
import { wallLayout } from '../packCabinets';

// SHARP-2 (Ross 11-24, "raise limit"): a figure close to the eye is drawn at up to FIGURE_TEXEL_MAX px per mm, what the
// screen shows of it, where the faces and the mesh shelves stay at 1; the figures' budget still binds, and the GPU
// projection counts the figures at the px per mm they are really drawn at.

const DEG = Math.PI / 180;
const OPEN = { width: 870, height: 475 };
const WALL = wallLayout(Array.from({ length: 12 }, () => IKEA_KLINGSBO));
const HEADROOM = WALL.cabinets.map(() => 300);
const FRONTS = frontsOf(WALL, HEADROOM);
const SPAN = { y0: 0, y1: 2100, z0: -420, z1: 60 };
const FRAMING = frameCase({ frame: OPEN, wall: WALL, headroomMm: HEADROOM, view: 'wall', focus: 6, shelf: 0, level: true });
const len = (u: Vec3) => Math.hypot(u[0], u[1], u[2]);
/** What the screen shows, px per mm, at the span's nearest point for a level, unturned eye. */
const shownAt = (camera: Camera) => camera.focalPx / Math.min(...[SPAN.z0, SPAN.z1].map((z) => camera.z - z));
/** A level eye `mm` in front of the cabinets' feet. */
const at = (mm: number, patch: Partial<Camera> = {}): Camera => ({ ...FRAMING.camera, z: SPAN.z1 + mm, pitch: 0, ...patch });

describe('figureTexelScale: a close figure drawn at up to FIGURE_TEXEL_MAX px per mm', () => {
  it('the ceiling is 2 px per mm', () => {
    expect(FIGURE_TEXEL_MAX).toBe(2);
  });

  it('a close figure is not capped at 1: an eye the screen shows 3 px per mm at draws figures at 2, faces at 1', () => {
    const close = at(FRAMING.camera.focalPx / 3);
    expect(shownAt(close)).toBeCloseTo(3, 6);
    expect(texelScale(close, SPAN)).toBe(1);
    expect(figureTexelScale(close, SPAN)).toBe(2);
  });

  it('between 1 and 2 shown: the quarter octave at or over it, never above the ceiling', () => {
    fc.assert(
      fc.property(fc.double({ min: 1, max: 2, noNaN: true }), (shown) => {
        const camera = at(FRAMING.camera.focalPx / shown);
        const need = shownAt(camera);
        const k = figureTexelScale(camera, SPAN);
        expect(k).toBeLessThanOrEqual(FIGURE_TEXEL_MAX);
        expect(k).toBeGreaterThanOrEqual(Math.min(FIGURE_TEXEL_MAX, need) - 1e-12);
        if (need < FIGURE_TEXEL_MAX) expect(k).toBeLessThan(need * 2 ** 0.25 + 1e-12);
        expect(Math.log2(k) * 4).toBeCloseTo(Math.round(Math.log2(k) * 4), 9);
        expect(texelScale(camera, SPAN)).toBe(1);
      }),
      { numRuns: 300 },
    );
  });

  it('where the screen shows under 1 px per mm (the framing, an eye far back): the scene\'s own', () => {
    for (const camera of [FRAMING.camera, at(5000), at(1e7)]) {
      expect(shownAt(camera)).toBeLessThan(1);
      expect(figureTexelScale(camera, SPAN)).toBe(texelScale(camera, SPAN));
    }
  });

  it('turned, held from where the turn left yaw 0, as the scene\'s is (freeTexelScale)', () => {
    const near = at(FRAMING.camera.focalPx / 1.6);
    const closer = at(FRAMING.camera.focalPx / 4);
    // turned where it stands: its own unturned view's
    expect(figureTexelScale({ ...near, yaw: 30 * DEG }, SPAN)).toBe(figureTexelScale(near, SPAN));
    // a move toward the fronts while turned never sharpens it past where the turn began
    expect(figureTexelScale({ ...closer, yaw: 30 * DEG }, SPAN, near)).toBe(figureTexelScale(near, SPAN));
    expect(figureTexelScale(near, SPAN)).toBeLessThan(FIGURE_TEXEL_MAX);
    // unturned, the reference plays no part
    expect(figureTexelScale(closer, SPAN, near)).toBe(FIGURE_TEXEL_MAX);
    // the scene's own under the same rule stays at 1
    expect(freeTexelScale({ ...closer, yaw: 30 * DEG }, SPAN, near)).toBe(1);
  });
});

describe('sceneCost: the figures counted at the px per mm they are drawn at', () => {
  function figuresOf(perSurface: number, w = 17, h = 90): BudgetFigure[] {
    return WALL.cabinets.flatMap((slot, cab) =>
      slot.profile.surfaces.flatMap((surface) =>
        Array.from({ length: perSurface }, (_, i) => {
          const x0 = slot.leftMm + 40 + i * (w + 13);
          return { cab, x0, x1: x0 + w, y0: surface.topMm, y1: surface.topMm + h, z: -150, tapMm: w, plate: null };
        }),
      ),
    );
  }
  function sceneOf(figures: BudgetFigure[]): BudgetScene {
    const room = roomBox(WALL, 2400);
    return {
      span: SPAN,
      wall: WALL,
      fronts: FRONTS,
      cap: FRAMING.drawCap,
      counts: WALL.cabinets.map((_, cab) => figures.filter((f) => f.cab === cab).length),
      kinds: WALL.cabinets.map((c) => c.profile.id),
      boards: (cab) => opaqueBoards(WALL.cabinets[cab]),
      figures: () => figures,
      room: [[[room.x0, room.y1, room.zBack], [room.x1 - room.x0, 0, 0], [0, -room.y1, 0]]],
      roomFacePx: 64 * 256,
      viewportPx: OPEN.width * OPEN.height,
    };
  }

  it('close: the figures at figureScales from the figures\' px per mm (2), the mesh shelves at the scene\'s (1)', () => {
    const figures = figuresOf(2);
    const scene = sceneOf(figures);
    const camera = at(FRAMING.camera.focalPx / 3, { y: 1000 });
    const cost = sceneCost(camera, scene, figures);
    expect(cost.s).toBe(1);
    expect(cost.figureS).toBe(2);
    const view = { camera, panPx: 0 };
    const rect = cullRect(camera.frame);
    const drawn = nearestCabinets(view, WALL, [], frameCap(camera, WALL, FRONTS, FRAMING.drawCap));
    const set = new Set(drawn);
    const inDrawn = figures.filter((f) => set.has(f.cab));
    const { shown } = figuresToDraw(view, rect, inDrawn, set, scene.boards, figureCap(scene.counts, scene.kinds, drawn));
    expect(shown.length).toBeGreaterThan(0);
    const boxes = shown.map((i) => ({ ...inDrawn[i], plateMm2: 0 }));
    const scales = figureScales(view, boxes, 2, FIGURE_BUDGET_VIEWPORTS * OPEN.width * OPEN.height);
    expect(Math.max(...scales)).toBe(2);
    const px = boxes.reduce((sum, f, n) => sum + Math.ceil(f.tapMm * scales[n]) * Math.ceil((f.y1 - f.y0) * scales[n]), 0);
    expect(cost.figures).toBe(px);
    let mesh = 0;
    for (const i of cost.drawn) {
      for (const [a, u, v] of meshFaces(WALL.cabinets[i])) {
        const cut = trimFace(view, a, u, v, rect);
        if (cut) mesh += len(u) * (cut.s1 - cut.s0) * len(v) * (cut.t1 - cut.t0);
      }
    }
    expect(cost.mesh).toBeCloseTo(mesh, 6);
  });

  it('at the framing (under 1 px per mm shown) the figures\' px per mm is the scene\'s', () => {
    const figures = figuresOf(2);
    const cost = sceneCost(FRAMING.camera, sceneOf(figures), figures);
    expect(cost.figureS).toBe(cost.s);
  });

  it('close over large figures the budget still binds: about it, never past it but by whole-px rounding', () => {
    const big = figuresOf(3, 100, 200);
    const camera = at(FRAMING.camera.focalPx / 3, { y: 1000 });
    const cost = sceneCost(camera, sceneOf(big), big);
    const budget = FIGURE_BUDGET_VIEWPORTS * OPEN.width * OPEN.height;
    expect(cost.figuresDrawn * 100 * 200 * cost.figureS ** 2).toBeGreaterThan(2 * budget);
    expect(cost.figures).toBeLessThanOrEqual(budget * 1.1);
    expect(cost.figures).toBeGreaterThan(budget * 0.5);
  });
});
