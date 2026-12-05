import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { IKEA_KLINGSBO } from '../cabinetPresets';
import { project, type Camera, type Vec3 } from '../caseCamera';
import { frameCap, frameCase, frontsOf, roomBox } from '../caseFraming';
import {
  FIGURE_BUDGET_VIEWPORTS,
  FIGURE_CLOSE_VIEWPORTS,
  FIGURE_TEXEL_MAX,
  RECULL_SHARE,
  closeScales,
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
import {
  CAST_BUDGET_VIEWPORTS,
  CONTROLS_VIEWPORTS,
  SCENE_CEILING_VIEWPORTS,
  castsAt,
  fitScale,
  fitsCeiling,
  meshFaces,
  projector,
  sceneCost,
  sceneCostAt,
  sceneFit,
  type BudgetFigure,
  type BudgetScene,
  type Projected,
} from '../caseBudget';
import { castFit, castPx } from '../castShadow';
import { EYE_MARGIN_MM, poseOf, withPose } from '../casePose';
import { wallLayout } from '../packCabinets';
import type { FreeScene } from '../useFreeCamera';
import { KLINGSBO_WALL, LONG_WALL, ROSS_WALL, freeSceneOf, type SceneOpts } from './freeDrivesScene';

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
  it('the ceiling is 2 px per mm, the close budget half a frame over the figures\' own', () => {
    expect(FIGURE_TEXEL_MAX).toBe(2);
    expect(FIGURE_CLOSE_VIEWPORTS - FIGURE_BUDGET_VIEWPORTS).toBe(0.5);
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

  it('close: the figures at closeScales up to the figures\' px per mm (2), the mesh shelves at the scene\'s (1)', () => {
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
    const scales = closeScales(view, boxes, 1, 2, FIGURE_BUDGET_VIEWPORTS * OPEN.width * OPEN.height, cost.figuresMost);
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

  it('close over large figures their close budget still binds: never past it, whole px counted', () => {
    const big = figuresOf(3, 100, 200);
    const camera = at(FRAMING.camera.focalPx / 3, { y: 1000 });
    const cost = sceneCost(camera, sceneOf(big), big);
    const budget = FIGURE_BUDGET_VIEWPORTS * OPEN.width * OPEN.height;
    expect(cost.figuresDrawn * 100 * 200 * cost.figureS ** 2).toBeGreaterThan(2 * budget);
    expect(cost.figures).toBeLessThanOrEqual(FIGURE_CLOSE_VIEWPORTS * OPEN.width * OPEN.height);
    expect(cost.figures).toBeGreaterThan(budget * 0.5);
  });
});

// SHARP-2 with NAV-DOLLY and NAV-SHADE: only the figures are drawn finer, out of what the scene leaves under its ceiling.
describe('SHARP-2: the scene around the figures is drawn as it is without it, on the largest walls', () => {
  const PANELS = {
    cover: { frame: { width: 443, height: 418 }, viewportPx: 443 * 558 },
    'cover sideways': { frame: { width: 616, height: 217 }, viewportPx: 616 * 357 },
    open: { frame: { width: 870, height: 335 }, viewportPx: 870 * 475 },
    PC: { frame: { width: 1280, height: 660 }, viewportPx: 1280 * 800 },
    'a split screen': { frame: { width: 443, height: 300 }, viewportPx: 443 * 300 },
  };
  const WALLS = {
    '7 KLINGSBOs, 622 figures': { wall: KLINGSBO_WALL, figures: 622, real: true },
    '40 KLINGSBOs, 3400 figures': { wall: LONG_WALL, figures: 3400, real: true },
    '7 KLINGSBOs, their front rows': { wall: KLINGSBO_WALL, figures: 622, real: true, rows: 1 },
    'mixed, 1200 small figures': { wall: ROSS_WALL, figures: 1200, real: false },
  };
  const cases = Object.entries(WALLS).flatMap(([wall, w]) => Object.entries(PANELS).map(([panel, p]) => [wall, panel, { ...w, ...p, cast: true }] as const));

  /** `rows`: only the figures of each shelf's front rows. */
  function sceneWith({ rows = 3, ...opts }: SceneOpts & { rows?: number }): FreeScene {
    const scene = freeSceneOf({ ...opts, focus: 2 });
    const figures = scene.budget.figures().filter((f) => rows === 3 || f.z >= -60 - (rows - 1) * 110);
    return { ...scene, budget: { ...scene.budget, figures: () => figures } };
  }
  /** The scene at this pose with its figures at its own px per mm, as it is fitted without SHARP-2. */
  function without(camera: Camera, scene: FreeScene, figures: readonly BudgetFigure[], unturned?: Camera) {
    const at = (s: number) => sceneCostAt(camera, scene.budget, figures, s);
    return at(fitScale(freeTexelScale(camera, scene.budget.span, unturned), (s) => fitsCeiling(at(s).vp)));
  }
  /** The cast shadows of that scene: their px and px per mm, out of their budget and what it leaves under the ceiling. */
  function castsWithout(camera: Camera, { budget }: FreeScene, figures: readonly BudgetFigure[], old: Projected) {
    const drawn = new Set(old.cost.drawn);
    const inDrawn = figures.filter((f) => drawn.has(f.cab));
    const { shown } = figuresToDraw({ camera, panPx: 0 }, cullRect(camera.frame), inDrawn, drawn, budget.boards, figureCap(budget.counts, budget.kinds, old.cost.drawn));
    const elements = castsAt(shown.map((i) => inDrawn[i]), old.cost.s, 1);
    const castS = castFit(elements, old.cost.s, Math.min(CAST_BUDGET_VIEWPORTS, SCENE_CEILING_VIEWPORTS - old.vp) * budget.viewportPx);
    return [castS > 0 ? castPx(elements, castS) : 0, castS];
  }

  it.each(cases)('%s on %s: the faces, the mesh, the room and the shadows keep their px; the figures stay within their budget; all of it under the ceiling', (_wall, _panel, opts) => {
    const scene = sceneWith(opts);
    const figures = scene.budget.figures();
    const costAt = projector(scene.budget);
    const p0 = poseOf(scene.base);
    const margin = Math.max(...scene.boxes.map((b) => b.z1)) + EYE_MARGIN_MM;
    let finer = 0;
    let cast = 0;
    for (const yaw of [0, 25 * DEG]) {
      for (const dy of [0, -300]) {
        for (let k = 0; k <= 40; k++) {
          const unturned = withPose(scene.base, { ...p0, y: p0.y + dy, z: p0.z + (k / 40) * (margin - p0.z) });
          const camera = { ...unturned, yaw };
          const { vp, cost } = costAt(camera, unturned);
          const old = without(camera, scene, figures, unturned);
          const at = `z ${camera.z} dy ${dy} yaw ${yaw}`;
          expect(cost.s, at).toBe(old.cost.s);
          expect(cost.meshS, at).toBe(old.cost.meshS);
          expect(cost.mesh, at).toBe(old.cost.mesh);
          expect([cost.room, cost.shadows, cost.faces], at).toEqual([old.cost.room, old.cost.shadows, old.cost.faces]);
          expect(cost.figureS, at).toBeGreaterThanOrEqual(cost.s);
          expect(cost.figureS, at).toBeLessThanOrEqual(figureTexelScale(camera, scene.budget.span, unturned));
          if (cost.figures > old.cost.figures) expect(cost.figures, at).toBeLessThanOrEqual(FIGURE_CLOSE_VIEWPORTS * opts.frame.width * opts.frame.height);
          // the render there: the projected scene, and the cast shadows it draws without SHARP-2
          const render = sceneFit(camera, scene.budget, figures, unturned);
          const { casts, castS, ...rest } = render.cost;
          expect(rest, at).toEqual(cost);
          expect([casts, castS], at).toEqual(castsWithout(camera, scene, figures, old));
          if (casts > 0) cast++;
          if (fitsCeiling(old.vp)) expect(render.vp, at).toBeLessThanOrEqual(SCENE_CEILING_VIEWPORTS);
          else expect(vp, at).toBe(old.vp);
          // the viewports the dolly's budget stop reads: every part as drawn, the figures at their finer px, less the cast shadows
          const px = cost.figures + cost.shadows + cost.mesh + cost.room + cost.faces;
          expect(vp, at).toBeCloseTo(px / scene.budget.viewportPx + CONTROLS_VIEWPORTS, 9);
          expect(render.vp, at).toBeCloseTo((px + casts) / scene.budget.viewportPx + CONTROLS_VIEWPORTS, 9);
          if (cost.figures !== old.cost.figures) finer++;
        }
      }
    }
    expect(finer).toBeGreaterThan(0);
    expect(cast).toBeGreaterThan(0);
  }, 60_000);
});

describe('closeScales: the nearest the centre finer out of what is left, no figure ever coarser than without it', () => {
  const BUDGET = FIGURE_BUDGET_VIEWPORTS * OPEN.width * OPEN.height;
  const arb = fc.record({
    figures: fc.array(
      fc.record({ x: fc.integer({ min: -900, max: 900 }), y: fc.integer({ min: 0, max: 1800 }), w: fc.integer({ min: 10, max: 400 }), h: fc.integer({ min: 20, max: 600 }), plate: fc.boolean() }),
      { minLength: 1, maxLength: 60 },
    ),
    shown: fc.double({ min: 0.3, max: 5, noNaN: true }),
    q: fc.integer({ min: 0, max: 6 }),
    most: fc.oneof(fc.constant(FIGURE_CLOSE_VIEWPORTS * OPEN.width * OPEN.height), fc.double({ min: -1e5, max: 1e6, noNaN: true })),
    aside: fc.boolean(),
  });

  it('property: in the frame at least figureScales\' at the scene\'s, outside it at most an octave under; at most `max`, finer ones on its quarter octaves; their px, whole px counted, within `mostPx` once any is raised', () => {
    let raised = 0;
    let partly = 0;
    let gave = false;
    fc.assert(
      fc.property(arb, ({ figures, shown, q, most, aside }) => {
        const camera = at(FRAMING.camera.focalPx / shown, { y: 1000 });
        const view = { camera, panPx: 0 };
        const boxes = figures.map((f) => ({ cab: 0, x0: camera.x + f.x, x1: camera.x + f.x + f.w, y0: f.y, y1: f.y + f.h, z: -150, plateMm2: f.plate ? f.w * Math.min(f.h, 17.2) : 0 }));
        const s = 2 ** (-q / 4);
        const centre = aside ? { x: 100, y: 50 } : undefined;
        const base = figureScales(view, boxes, s, BUDGET, centre);
        const scales = closeScales(view, boxes, s, 2, BUDGET, most, centre);
        const near = cullRect(camera.frame, RECULL_SHARE);
        scales.forEach((k, i) => {
          const f = boxes[i];
          const shows = trimFace(view, [f.x0, f.y0, f.z], [f.x1 - f.x0, 0, 0], [0, f.y1 - f.y0, 0], near) !== null;
          expect(k).toBeGreaterThanOrEqual(shows ? base[i] : base[i] / 2);
          expect(k).toBeLessThanOrEqual(2);
          if (k <= base[i]) {
            gave ||= k < base[i];
            return;
          }
          expect(k).toBeGreaterThan(s);
          expect(4 * Math.log2(2 / k)).toBeCloseTo(Math.round(4 * Math.log2(2 / k)), 9);
        });
        if (scales.every((k, i) => k <= base[i])) return;
        raised++;
        if (new Set(scales).size > 2) partly++;
        const px = boxes.reduce(
          (sum, f, i) => sum + Math.ceil((f.x1 - f.x0) * scales[i]) * Math.ceil((f.y1 - f.y0) * scales[i]) + (f.plateMm2 ? Math.ceil((f.x1 - f.x0) * scales[i]) * Math.ceil(Math.min(f.y1 - f.y0, 17.2) * scales[i]) : 0),
          0,
        );
        expect(px).toBeLessThanOrEqual(most + 1e-6);
      }),
      { numRuns: 500, seed: 1124 },
    );
    expect(raised).toBeGreaterThan(50);
    expect(partly).toBeGreaterThan(20);
    expect(gave).toBe(true);
  });

  it('a `max` no finer than the scene\'s, or nothing left: figureScales\' own', () => {
    const view = { camera: at(400, { y: 1000 }), panPx: 0 };
    const boxes = [{ cab: 0, x0: view.camera.x - 50, x1: view.camera.x + 50, y0: 900, y1: 1100, z: -150 }];
    expect(closeScales(view, boxes, 1, 1, BUDGET, Infinity)).toEqual([1]);
    expect(closeScales(view, boxes, 1, 0.5, BUDGET, Infinity)).toEqual([1]);
    expect(closeScales(view, boxes, 1, 2, BUDGET, 0)).toEqual([1]);
    expect(closeScales(view, boxes, 1, 2, BUDGET, BUDGET)).toEqual([2]);
    expect(closeScales(view, [], 1, 2, BUDGET, Infinity)).toEqual([]);
  });

  it('the figures the frame may show are told from the pose last culled at, not from this one', () => {
    const camera = at(FRAMING.camera.focalPx / 2, { y: 1000 });
    const view = { camera, panPx: 0 };
    const moved = { camera: { ...camera, x: camera.x - 600 }, panPx: 0 };
    const boxes = Array.from({ length: 40 }, (_, i) => ({ cab: 0, x0: camera.x - 1000 + i * 50, x1: camera.x - 950 + i * 50, y0: 900, y1: 1100, z: -150 }));
    const here = closeScales(view, boxes, 1, 2, BUDGET, BUDGET);
    const there = closeScales(view, boxes, 1, 2, BUDGET, BUDGET, undefined, moved);
    // the left end shows from where the scene was culled: it keeps its own there
    expect(here[0]).toBe(0.5);
    expect(there[0]).toBe(1);
    expect(there.at(-1)).toBe(0.5);
  });

  // what flickers is a figure drawn softer, then sharper again, while the view moves one way: a render there comes once the
  // picture has moved RECULL_SHARE of the frame
  it.each([
    ['PC, three rows deep', { width: 1280, height: 660 }, 1280 * 800, 3],
    ['PC, the front row', { width: 1280, height: 660 }, 1280 * 800, 1],
    ['open Fold, three rows deep', { width: 870, height: 335 }, 870 * 475, 3],
    ['open Fold, the front row', { width: 870, height: 335 }, 870 * 475, 1],
  ] as const)('%s: walked sideways close up, no figure in view is ever coarser than without it, and none sharpens, softens and sharpens again', (_, frame, viewportPx, rows) => {
    const scene = freeSceneOf({ wall: KLINGSBO_WALL, figures: 622, real: true, cast: true, frame, viewportPx, focus: 2 });
    const figures = scene.budget.figures().filter((f) => f.z >= -60 - (rows - 1) * 110);
    const costAt = projector({ ...scene.budget, figures: () => figures });
    const p0 = poseOf(scene.base);
    const budget = FIGURE_BUDGET_VIEWPORTS * frame.width * frame.height;
    let finer = 0;
    let dips = 0;
    let short = 0;
    for (const z of [350, 500, 700, 1000]) {
      const step = (RECULL_SHARE * frame.width * (z - SPAN.z1)) / scene.base.focalPx;
      const asked = new Set<number>();
      const seen = new Map<BudgetFigure, number[]>();
      let last = new Map<BudgetFigure, number>();
      for (let x = p0.x - 1000; x < p0.x + 1000; x += step) {
        const camera = withPose(scene.base, { ...p0, x, z });
        const view = { camera, panPx: 0 };
        const { cost } = costAt(camera);
        asked.add(cost.figureS);
        const drawn = new Set(cost.drawn);
        const inDrawn = figures.filter((f) => drawn.has(f.cab));
        const { shown } = figuresToDraw(view, cullRect(frame), inDrawn, drawn, scene.budget.boards, inDrawn.length);
        const boxes = shown.map((i) => inDrawn[i]);
        const without = figureScales(view, boxes, cost.s, budget);
        const scales = closeScales(view, boxes, cost.s, cost.figureS, budget, cost.figuresMost, undefined, view, boxes.map((f) => last.get(f)));
        last = new Map(boxes.map((f, i) => [f, scales[i]]));
        let top = 0;
        boxes.forEach((f, i) => {
          const q = project(camera, [(f.x0 + f.x1) / 2, (f.y0 + f.y1) / 2, f.z]);
          if (q.x < 0 || q.x > frame.width || q.y < 0 || q.y > frame.height) return;
          expect(scales[i]).toBeGreaterThanOrEqual(without[i]);
          if (scales[i] > without[i]) finer++;
          top = Math.max(top, scales[i]);
          seen.set(f, [...(seen.get(f) ?? []), scales[i]]);
        });
        if (top > 0 && top < cost.figureS) short++;
      }
      // the finest they may be asks the depth alone: a sideways walk never moves it
      expect(asked.size).toBe(1);
      for (const ks of seen.values()) {
        const turns = ks.slice(1).map((k, i) => Math.sign(k - ks[i])).filter((d) => d !== 0);
        if (turns.some((d, i) => i > 0 && turns[i - 1] < 0 && d > 0)) dips++;
      }
    }
    // the one nearest the centre at all the eye asks, at every step
    expect(finer).toBeGreaterThan(0);
    expect(short).toBe(0);
    expect(dips).toBe(0);
  }, 60_000);
});
