import { describe, it, expect, vi } from 'vitest';
import fc from 'fast-check';
import { IKEA_DETOLF, IKEA_KLINGSBO, OPEN_STEEL_RACK } from '../cabinetPresets';
import type { Camera, Vec3 } from '../caseCamera';
import { frameCap, frameCase, frontsOf, roomBox } from '../caseFraming';
import { FIGURE_BUDGET_VIEWPORTS, GRADIENT_GRID, cullRect, figureCap, figuresToDraw, freeTexelScale, nearestCabinets, opaqueBoards, texelScale, trimFace } from '../caseCull';
import { wallLayout } from '../packCabinets';
import {
  CABINET_FACES_PX,
  CAST_BUDGET_VIEWPORTS,
  CONTROLS_VIEWPORTS,
  MESH_BUDGET_VIEWPORTS,
  SCENE_CEILING_VIEWPORTS,
  SHADOW_PX,
  fitScale,
  meshFaces,
  meshScale,
  projector,
  sceneCost,
  sceneCostAt,
  sceneFit,
  type BudgetFigure,
  type BudgetScene,
  type Projector,
} from '../caseBudget';
import { CAST_PX_PER_MM, castLayout, castPx, castShown } from '../castShadow';
import { EYE_MARGIN_MM, poseOf, withPose } from '../casePose';
import { STEP_RATIO, lookCone, type FreeScene } from '../useFreeCamera';
import type { WallLayout } from '../packCabinets';
import { COVER, COVER_PX, KLINGSBO_WALL, LONG_WALL, ROSS_WALL, castingOn, freeSceneOf } from './freeDrivesScene';

/** NAV-SHADE cast: how many times the shadows were laid out (castLayout), the layout itself unchanged. */
const layouts = vi.hoisted(() => ({ n: 0 }));
vi.mock('../castShadow', async (importOriginal) => {
  const real = await importOriginal<typeof import('../castShadow')>();
  return {
    ...real,
    castLayout: (...args: Parameters<typeof real.castLayout>) => {
      layouts.n++;
      return real.castLayout(...args);
    },
  };
});

// NAV-1A (b), Ross 10-28: what the Free camera's scene would cost the GPU at a pose, before it is drawn there: each
// composited layer's own element px (a figure's tap box and plate at its px per mm, its 16 x 16 shadow, a mesh shelf's
// trimmed area at the scene's px per mm, the room's 64 x 256 faces, a bound for every other face of a cabinet), over the
// screen, plus the scene's controls.

const DEG = Math.PI / 180;
const OPEN = { width: 870, height: 475 };
const WALL = wallLayout(Array.from({ length: 30 }, () => IKEA_KLINGSBO));
const HEADROOM = WALL.cabinets.map(() => 300);
const FRONTS = frontsOf(WALL, HEADROOM);
const SPAN = { y0: 0, y1: 2100, z0: -420, z1: 60 };
const FRAMING = frameCase({ frame: OPEN, wall: WALL, headroomMm: HEADROOM, view: 'wall', focus: 15, shelf: 0, level: true });
const len = (u: Vec3) => Math.hypot(u[0], u[1], u[2]);

/** Every cabinet's surfaces, `perSurface` 17 mm figures on each, 30 mm apart, labelled when `plates`. */
function figuresOf(perSurface: number, plates = false): BudgetFigure[] {
  return WALL.cabinets.flatMap((slot, cab) =>
    slot.profile.surfaces.flatMap((surface) =>
      Array.from({ length: perSurface }, (_, i) => {
        const x0 = slot.leftMm + 40 + i * 30;
        return {
          cab,
          x0,
          x1: x0 + 17,
          y0: surface.topMm,
          y1: surface.topMm + 90,
          z: -150,
          tapMm: 17,
          plate: plates ? { a: [x0, surface.topMm, 5] as Vec3, u: [17, 0, 0] as Vec3, v: [0, -9, 0] as Vec3 } : null,
        };
      }),
    ),
  );
}

function sceneOf(figures: BudgetFigure[], patch: Partial<BudgetScene> = {}): BudgetScene {
  const room = roomBox(WALL, 2400);
  const w = room.x1 - room.x0;
  const d = room.zFront - room.zBack;
  return {
    span: SPAN,
    wall: WALL,
    fronts: FRONTS,
    cap: FRAMING.drawCap,
    counts: WALL.cabinets.map((_, cab) => figures.filter((f) => f.cab === cab).length),
    kinds: WALL.cabinets.map((c) => c.profile.id),
    boards: (cab) => opaqueBoards(WALL.cabinets[cab]),
    figures: () => figures,
    room: [
      [[room.x0, room.y1, room.zBack], [w, 0, 0], [0, -room.y1, 0]],
      [[room.x0, 0, room.zBack], [w, 0, 0], [0, 0, d]],
      [[room.x0, room.y1, room.zBack], [w, 0, 0], [0, 0, d]],
      [[room.x0, room.y1, room.zBack], [0, 0, d], [0, -room.y1, 0]],
      [[room.x1, room.y1, room.zBack], [0, 0, d], [0, -room.y1, 0]],
    ],
    roomFacePx: 64 * 256,
    viewportPx: 870 * 600,
    ...patch,
  };
}

const turned = (yaw: number, patch: Partial<Camera> = {}): Camera => ({ ...FRAMING.camera, yaw: yaw * DEG, ...patch });

describe('constants', () => {
  it('the 3-viewport ceiling (e2e/case-budget); a shadow is its 16 x 16 grid; the controls and a cabinet\'s other faces, bounds measured', () => {
    expect(SCENE_CEILING_VIEWPORTS).toBe(3);
    expect(SHADOW_PX).toBe(GRADIENT_GRID.u * GRADIENT_GRID.v);
    // the controls: over the most measured (0.293, the cover at the hard yaw), and a tight bound (no more than 0.35)
    expect(CONTROLS_VIEWPORTS).toBeGreaterThan(0.293);
    expect(CONTROLS_VIEWPORTS).toBeLessThanOrEqual(0.35);
    expect(CABINET_FACES_PX).toBeGreaterThanOrEqual(80 * 16);
  });
});

describe('meshFaces: the faces a cabinet draws at the scene\'s px per mm (its open mesh shelves), as Surfaces draws them', () => {
  it('the KLINGSBO: a mesh floor on every steel-framed shelf inside its posts; its glass top none', () => {
    const slot = WALL.cabinets[0];
    const faces = meshFaces(slot);
    const p = slot.profile;
    const inside = p.surfaces.slice(0, -1).filter((s) => s.material !== 'wood' && !(s.plate && p.plate) && (s.outsideDoor || s.material !== 'glass'));
    expect(faces).toHaveLength(inside.length);
    expect(faces.length).toBeGreaterThan(0);
    const post = p.panels.sideMm;
    for (const [a, u, v] of faces) {
      expect(a[0]).toBe(slot.leftMm + post);
      expect(u).toEqual([slot.rightMm - slot.leftMm - 2 * post, 0, 0]);
      expect(v).toEqual([0, 0, p.outer.depthMm - 2 * post]);
    }
  });

  it('a Detolf (glass shelves) and an open rack (boards on a grid) draw none', () => {
    const wall = wallLayout([IKEA_DETOLF, OPEN_STEEL_RACK]);
    expect(meshFaces(wall.cabinets[0])).toEqual([]);
    expect(meshFaces(wall.cabinets[1])).toEqual([]);
  });
});

describe('sceneCost: the element px of what the cull at a pose draws', () => {
  const figures = figuresOf(8, true);
  const scene = sceneOf(figures);

  it('the cabinets and figures the scene would draw there: frameCap\'s nearest, figuresToDraw\'s figures', () => {
    const camera = turned(30);
    const cost = sceneCost(camera, scene, figures);
    const view = { camera, panPx: 0 };
    const drawn = nearestCabinets(view, WALL, [], frameCap(camera, WALL, FRONTS, FRAMING.drawCap));
    const set = new Set(drawn);
    const inDrawn = figures.filter((f) => set.has(f.cab));
    const { shown } = figuresToDraw(view, cullRect(camera.frame), inDrawn, set, scene.boards, figureCap(scene.counts, scene.kinds, drawn));
    expect(cost.drawn).toEqual(drawn);
    expect(cost.figuresDrawn).toBe(shown.length);
    expect(cost.shadows).toBe(SHADOW_PX * shown.length);
    expect(cost.faces).toBe(CABINET_FACES_PX * drawn.length);
  });

  it('turned, at the unturned view\'s px per mm (a): the mesh shelves cost their trimmed area at it, not at the turned view\'s need', () => {
    const camera = turned(40);
    const cost = sceneCost(camera, scene, figures);
    const s = freeTexelScale(camera, SPAN);
    expect(s).toBe(texelScale({ ...camera, yaw: 0 }, SPAN));
    expect(cost.s).toBe(s);
    const rect = cullRect(camera.frame);
    let mesh = 0;
    for (const i of cost.drawn) {
      for (const [a, u, v] of meshFaces(WALL.cabinets[i])) {
        const cut = trimFace({ camera, panPx: 0 }, a, u, v, rect);
        if (cut) mesh += len(u) * (cut.s1 - cut.s0) * s * len(v) * (cut.t1 - cut.t0) * s;
      }
    }
    expect(mesh).toBeGreaterThan(0);
    expect(cost.mesh).toBeCloseTo(mesh, 6);
    // what the turned view would have asked for costs more
    const asked = texelScale(camera, SPAN, [WALL.leftMm - 1000, WALL.rightMm + 1000]);
    expect(asked).toBeGreaterThan(s);
  });

  it('turned after a move toward the fronts, held from where the turn left yaw 0 (a): never the moved eye\'s sharper need', () => {
    const moved = turned(30, { z: FRAMING.camera.z - 900 });
    expect(texelScale({ ...moved, yaw: 0 }, SPAN)).toBeGreaterThan(texelScale(FRAMING.camera, SPAN));
    const held = sceneCost(moved, scene, figures, FRAMING.camera);
    expect(held.s).toBe(texelScale(FRAMING.camera, SPAN));
    // no reference known: the moved eye unturned (and so a sharper scene that costs more)
    const free = sceneCost(moved, scene, figures);
    expect(free.s).toBe(texelScale({ ...moved, yaw: 0 }, SPAN));
    expect(free.mesh).toBeGreaterThan(held.mesh);
    // the projector hands the reference on
    expect(projector(scene)(moved, FRAMING.camera).cost).toEqual(held);
  });

  it('where the figures\' budget binds, they cost about it: an octave coarser at a time, never past it but by whole-px rounding', () => {
    // a close eye (the finest px per mm) over a wall of large figures: at that px per mm they would cost many budgets
    const big: BudgetFigure[] = WALL.cabinets.flatMap((slot, cab) =>
      slot.profile.surfaces.flatMap((surface) => [0, 1, 2].map((i) => ({ cab, x0: slot.leftMm + 40 + i * 120, x1: slot.leftMm + 140 + i * 120, y0: surface.topMm, y1: surface.topMm + 200, z: -150, tapMm: 100, plate: null }))),
    );
    const near: Camera = { ...FRAMING.camera, z: FRAMING.camera.z - 2000 };
    const cost = sceneCost(near, sceneOf(big), big);
    const budget = FIGURE_BUDGET_VIEWPORTS * near.frame.width * near.frame.height;
    expect(cost.figuresDrawn).toBeGreaterThan(20);
    expect(cost.figuresDrawn * 100 * 200 * cost.s ** 2).toBeGreaterThan(2 * budget);
    expect(cost.figures).toBeLessThanOrEqual(budget * 1.1);
    expect(cost.figures).toBeGreaterThan(budget * 0.6);
  });

  it('a figure costs its tap box and its plate at its px per mm, each side rounded up to whole px (a layer\'s size)', () => {
    const one = [figures[Math.floor(figures.length / 2)]];
    const solo = sceneOf(one, { counts: WALL.cabinets.map((_, cab) => (cab === one[0].cab ? 1 : 0)) });
    const camera = FRAMING.camera;
    const cost = sceneCost(camera, solo, one);
    expect(cost.figuresDrawn).toBe(1);
    const k = cost.s;
    const plate = one[0].plate!;
    expect(cost.figures).toBe(Math.ceil(17 * k) * Math.ceil(90 * k) + Math.ceil(len(plate.u) * k) * Math.ceil(len(plate.v) * k));
    // no plate (labels off): the tap box only
    const bare = [{ ...one[0], plate: null }];
    expect(sceneCost(camera, { ...solo, figures: () => bare }, bare).figures).toBe(Math.ceil(17 * k) * Math.ceil(90 * k));
  });

  it('a plate outside the frame and its margin costs nothing (the scene does not draw it)', () => {
    const one = [{ ...figures[0], plate: { a: [WALL.rightMm + 50_000, 1000, 5] as Vec3, u: [17, 0, 0] as Vec3, v: [0, -9, 0] as Vec3 } }];
    const solo = sceneOf(one, { counts: WALL.cabinets.map((_, cab) => (cab === one[0].cab ? 1 : 0)) });
    const camera: Camera = { ...FRAMING.camera, x: WALL.cabinets[0].centerMm };
    const cost = sceneCost(camera, solo, one);
    expect(cost.figuresDrawn).toBe(1);
    expect(cost.figures).toBe(Math.ceil(17 * cost.s) * Math.ceil(90 * cost.s));
  });

  it('the room: each of its faces in view costs its grid; turned toward a wall\'s end, a side wall comes in', () => {
    const straight = sceneCost(FRAMING.camera, scene, figures);
    expect(straight.room).toBe(3 * 64 * 256);
    const end: Camera = { ...FRAMING.camera, x: WALL.rightMm - 200, yaw: 45 * DEG };
    expect(sceneCost(end, scene, figures).room).toBe(4 * 64 * 256);
  });
});

describe('projector: the scene\'s cost at a pose in viewports of the screen, the controls added', () => {
  it('px over the screen, plus the controls; its parts with it', () => {
    const figures = figuresOf(8);
    const scene = sceneOf(figures);
    const at = projector(scene)(turned(20));
    const c = sceneCost(turned(20), scene, figures);
    const px = c.figures + c.shadows + c.mesh + c.room + c.faces;
    expect(at.vp).toBeCloseTo(px / scene.viewportPx + CONTROLS_VIEWPORTS, 12);
    expect(at.cost).toEqual(c);
  });

  it('turning toward a dense wall costs more; a smaller screen, more viewports', () => {
    const scene = sceneOf(figuresOf(12));
    const project = projector(scene);
    expect(project(turned(35)).vp).toBeGreaterThan(project(turned(0)).vp);
    const small = projector({ ...scene, viewportPx: scene.viewportPx / 2 });
    expect(small(turned(35)).vp - CONTROLS_VIEWPORTS).toBeCloseTo(2 * (project(turned(35)).vp - CONTROLS_VIEWPORTS), 9);
  });

  it('lists the figures once, however many poses it is asked', () => {
    const figures = figuresOf(4);
    const list = vi.fn(() => figures);
    const project = projector(sceneOf(figures, { figures: list }));
    expect(list).not.toHaveBeenCalled();
    for (const yaw of [0, 10, 20, 30, -30]) project(turned(yaw));
    expect(list).toHaveBeenCalledTimes(1);
  });
});

// NAV-SHADE cast x NAV-DOLLY: on a full wall the shadows once took their px out of the figures' (a cover's 622 figures were
// drawn at a fortieth of their px). They have their own small budget, and yield to everything else under the ceiling.
/** The scene as a render draws it at a pose, its shadows with it (sceneFit). */
const renderOf = (scene: FreeScene) => (camera: Camera, unturned?: Camera) => sceneFit(camera, scene.budget, scene.budget.figures(), unturned);
describe('NAV-SHADE cast: the shadows never cost the figures or the mesh a px', () => {
  const SCENES = {
    'the cover, 622 real figures on Ross\'s mixed wall': { wall: ROSS_WALL, figures: 622, frame: COVER, viewportPx: COVER_PX },
    'the cover, 622 real figures on 7 KLINGSBOs': { wall: KLINGSBO_WALL, figures: 622, frame: COVER, viewportPx: COVER_PX },
    'the open Fold, the biggest wall (3000 figures on 40 KLINGSBOs)': { wall: LONG_WALL, figures: 3000, frame: OPEN, viewportPx: OPEN.width * OPEN.height },
    'a PC, the biggest wall': { wall: LONG_WALL, figures: 3000, frame: { width: 1280, height: 660 }, viewportPx: 1280 * 800 },
  };
  it.each(Object.entries(SCENES))('%s: at every depth of the walk in, the rest of the scene is drawn as without them, and all of it fits the ceiling', (_name, opts) => {
    const scene = freeSceneOf({ ...opts, real: true });
    const shadowed = freeSceneOf({ ...opts, real: true, cast: true });
    const bare = projector(scene.budget);
    const projected = projector(shadowed.budget);
    const cast = renderOf(shadowed);
    const p0 = poseOf(scene.base);
    const margin = Math.max(...scene.boxes.map((b) => b.z1)) + EYE_MARGIN_MM;
    let drawn = 0;
    let poses = 0;
    for (const yaw of [0, 25 * DEG]) {
      for (let i = 0; i <= 40; i++) {
        const camera = withPose(scene.base, { ...p0, yaw, z: p0.z + ((margin - p0.z) * i) / 40 });
        const a = bare(camera, scene.base);
        // a pose's projection leaves them out: they never decide whether it fits, nor how sharp it is drawn
        expect(projected(camera, scene.base)).toEqual(a);
        const b = cast(camera, scene.base);
        const { casts: _casts, castS: _castS, ...rest } = b.cost;
        expect(rest).toEqual(a.cost);
        expect(b.cost.casts).toBeLessThanOrEqual(CAST_BUDGET_VIEWPORTS * scene.budget.viewportPx);
        expect(b.vp).toBeCloseTo(a.vp + b.cost.casts / scene.budget.viewportPx, 9);
        expect(b.vp).toBeLessThanOrEqual(SCENE_CEILING_VIEWPORTS);
        poses++;
        if (b.cost.casts > 0) drawn++;
      }
    }
    // and they are drawn: at every pose but those the rest of the scene leaves no room at
    expect(drawn).toBeGreaterThan(0.9 * poses);
    expect(cast(scene.base).cost.casts).toBeGreaterThan(0);
  }, 30_000);

  it('a scene that leaves them little under the ceiling draws them coarser, one that leaves none draws none', () => {
    const at = (viewportPx: number) => {
      const opts = { wall: KLINGSBO_WALL, figures: 622, real: true, frame: COVER, viewportPx };
      return { bare: projector(freeSceneOf(opts).budget)(freeSceneOf(opts).base), cast: renderOf(freeSceneOf({ ...opts, cast: true }))(freeSceneOf(opts).base) };
    };
    const roomy = at(COVER_PX).cast;
    let coarser = 0;
    let none = 0;
    for (let px = COVER_PX; px > 443 * 250; px -= 443 * 4) {
      const { bare, cast } = at(px);
      expect(cast.cost.figures).toBe(bare.cost.figures);
      expect(cast.vp <= SCENE_CEILING_VIEWPORTS || cast.vp === bare.vp).toBe(true);
      if (cast.cost.castS === 0) none++;
      else if (cast.cost.castS < roomy.cost.castS) coarser++;
    }
    expect(coarser).toBeGreaterThan(0);
    expect(none).toBeGreaterThan(0);
  }, 30_000);

  it.each(Object.entries(SCENES))('%s: a look\'s limits are worked out without laying them out, and are those without them; a render lays them out once', (_name, opts) => {
    const scene = freeSceneOf({ ...opts, real: true });
    const shadowed = freeSceneOf({ ...opts, real: true, cast: true });
    const limits = (s: FreeScene) => {
      let out = '';
      const cone = lookCone(s, poseOf(s.base), null, (b) => (out = b));
      const { ms: _ms, ...published } = JSON.parse(out) as { ms: number; asked: unknown[] };
      return { cone, published };
    };
    const bare = limits(scene);
    layouts.n = 0;
    const cast = limits(shadowed);
    expect(layouts.n).toBe(0);
    expect(cast.published.asked.length).toBeGreaterThan(2);
    expect(cast).toEqual(bare);
    expect(renderOf(shadowed)(shadowed.base).cost.casts).toBeGreaterThan(0);
    expect(layouts.n).toBe(1);
  }, 30_000);

  it('a render whose scene is coarsened to fit lays them out once too, not at each px per mm tried', () => {
    const scene = freeSceneOf({ wall: KLINGSBO_WALL, figures: 622, real: true, frame: COVER, viewportPx: 443 * 300, cast: true });
    const camera = withPose(scene.base, { ...poseOf(scene.base), z: 600 });
    layouts.n = 0;
    expect(renderOf(scene)(camera).cost.s).toBeLessThan(freeTexelScale(camera, scene.budget.span));
    expect(layouts.n).toBe(1);
  });

  it('a window with no size yet has no budget to hold them to: drawn at their own px per mm', () => {
    const scene = freeSceneOf({ figures: 60, real: true, cast: true, viewportPx: 0 });
    const { cost } = renderOf(scene)(scene.base);
    expect(cost.castS).toBe(Math.min(CAST_PX_PER_MM, cost.s));
    expect(cost.casts).toBeGreaterThan(0);
  });
});

describe('sceneFit: what the NAV-SHADE cast shadows cost', () => {
  it('costs the shadow elements of the figures drawn at least CAST_MIN_PX tall, at the density that fits their budget', () => {
    const figures = castingOn(WALL, figuresOf(8));
    const scene = sceneOf(figures);
    const { cost } = sceneFit(FRAMING.camera, scene, figures);
    const view = { camera: FRAMING.camera, panPx: 0 };
    const drawn = nearestCabinets(view, WALL, [], frameCap(FRAMING.camera, WALL, FRONTS, FRAMING.drawCap));
    const set = new Set(drawn);
    const inDrawn = figures.filter((f) => set.has(f.cab));
    const { shown } = figuresToDraw(view, cullRect(FRAMING.camera.frame), inDrawn, set, scene.boards, figureCap(scene.counts, scene.kinds, drawn));
    const kept = shown.map((i) => inDrawn[i]).filter((f) => castShown(f.y1 - f.y0, cost.s));
    expect(kept.length).toBeGreaterThan(0);
    expect(cost.casts).toBe(castPx(castLayout(kept.map((f) => f.cast!), cost.castS)));
    expect(cost.casts).toBeGreaterThan(0);
    expect(cost.castS).toBeLessThanOrEqual(CAST_PX_PER_MM);
    // none cast where none is given one
    expect(sceneFit(FRAMING.camera, sceneOf(figuresOf(8)), figuresOf(8)).cost.casts).toBe(0);
  });

  it('a render counts them', () => {
    const figures = castingOn(WALL, figuresOf(8));
    const scene = sceneOf(figures);
    const { vp, cost: c } = sceneFit(turned(20), scene, figures);
    expect(c.casts).toBeGreaterThan(0);
    const px = c.figures + c.shadows + c.mesh + c.room + c.faces + c.casts;
    expect(vp).toBeCloseTo(px / scene.viewportPx + CONTROLS_VIEWPORTS, 12);
  });
});

// NAV-DOLLY (Ross 11-22: "I hit the rack and stop... cannot move closer"): the scene coarsens to fit the ceiling, so the
// camera is never stopped for it. The open mesh shelves take the coarsening first (their own budget, whole octaves under
// the scene's px per mm); only what is still over coarsens the scene itself, a quarter octave at a time.
/** The walks below project some 400 poses each (Vitest's default is 5 s; under coverage on a loaded runner they took 6 s). */
const HEAVY_MS = 30_000;

describe('NAV-DOLLY: the scene fits the ceiling at every depth of the walk in', () => {
  const SIZES = {
    cover: { frame: COVER, viewportPx: COVER_PX },
    'cover PWA': { frame: { width: 444, height: 561 }, viewportPx: 444 * 701 },
  };
  /** Every 5 mm from the framing to the shelves' margin, the eye `dy` off the framing's height. */
  function walkIn(scene: FreeScene, dy: number, each: (at: ReturnType<Projector>, camera: Camera) => void) {
    const project = projector(scene.budget);
    const p0 = poseOf(scene.base);
    const margin = Math.max(...scene.boxes.map((b) => b.z1)) + EYE_MARGIN_MM;
    for (let z = Math.round(p0.z); z >= margin; z -= 5) {
      const camera = withPose(scene.base, { ...p0, y: p0.y + dy, z });
      each(project(camera), camera);
    }
  }

  for (const [name, size] of Object.entries(SIZES)) {
    const scene = freeSceneOf({ wall: KLINGSBO_WALL, figures: 622, real: true, ...size });

    it.each([0, -100, -200])(`${name}, 622 real figures on 7 KLINGSBOs, the eye %i mm off the framing's height: no depth is over the ceiling`, (dy) => {
      let peak = 0;
      const over: number[] = [];
      walkIn(scene, dy, ({ vp }, camera) => {
        peak = Math.max(peak, vp);
        if (vp > SCENE_CEILING_VIEWPORTS) over.push(camera.z);
      });
      expect({ peak: Math.round(peak * 1000) / 1000, band: over.length ? [over[0], over[over.length - 1]] : null }).toEqual({ peak: expect.any(Number), band: null });
      expect(peak).toBeLessThanOrEqual(SCENE_CEILING_VIEWPORTS);
    }, HEAVY_MS);

    it(`${name}: the mesh shelves take it (at most their budget, whole octaves under the scene's px per mm); the figures stay as sharp as the eye asks`, () => {
      let coarsened = 0;
      for (const dy of [0, -100, -200]) {
        walkIn(scene, dy, ({ cost }, camera) => {
          // the scene's px per mm is the level one: nothing but the mesh gave way
          expect(cost.s).toBe(freeTexelScale(camera, scene.budget.span));
          expect(cost.mesh).toBeLessThanOrEqual(MESH_BUDGET_VIEWPORTS * scene.budget.viewportPx);
          const octaves = Math.log2(cost.s / cost.meshS);
          expect(octaves).toBe(Math.round(octaves));
          expect(octaves).toBeGreaterThanOrEqual(0);
          if (octaves > 0) coarsened++;
        });
      }
      expect(coarsened).toBeGreaterThan(0);
      // far off (the framing) the mesh costs little: drawn at the scene's own px per mm
      const far = projector(scene.budget)(scene.base).cost;
      expect(far.meshS).toBe(far.s);
      expect(far.mesh).toBeGreaterThan(0);
    }, HEAVY_MS);
  }

  it('the mesh costs its trimmed area at its own px per mm', () => {
    const scene = freeSceneOf({ wall: KLINGSBO_WALL, figures: 622, real: true, frame: COVER, viewportPx: COVER_PX });
    const p0 = poseOf(scene.base);
    const camera = withPose(scene.base, { ...p0, y: p0.y - 200, z: 430 });
    const { cost } = projector(scene.budget)(camera);
    expect(cost.meshS).toBeLessThan(cost.s);
    const view = { camera, panPx: 0 };
    let mm2 = 0;
    for (const i of cost.drawn) {
      for (const [a, u, v] of meshFaces(KLINGSBO_WALL.cabinets[i])) {
        const cut = trimFace(view, a, u, v, cullRect(camera.frame));
        if (cut) mm2 += len(u) * (cut.s1 - cut.s0) * len(v) * (cut.t1 - cut.t0);
      }
    }
    expect(cost.mesh).toBeCloseTo(mm2 * cost.meshS ** 2, 6);
    // and an octave finer would be over its budget
    expect(mm2 * (2 * cost.meshS) ** 2).toBeGreaterThan(MESH_BUDGET_VIEWPORTS * COVER_PX);
  });

  it('where the rest of the scene leaves the mesh less than its budget, the mesh gives way further before the figures do', () => {
    // a screen smaller than the cover: the figures, shadows, room and controls leave under 0.6 viewports
    const scene = freeSceneOf({ wall: KLINGSBO_WALL, figures: 622, real: true, frame: COVER, viewportPx: 443 * 400 });
    const p0 = poseOf(scene.base);
    const camera = withPose(scene.base, { ...p0, y: p0.y - 200, z: 430 });
    const { vp, cost } = projector(scene.budget)(camera);
    const rest = (cost.figures + cost.shadows + cost.room + cost.faces) / scene.budget.viewportPx + CONTROLS_VIEWPORTS;
    expect(SCENE_CEILING_VIEWPORTS - rest).toBeLessThan(MESH_BUDGET_VIEWPORTS);
    expect(SCENE_CEILING_VIEWPORTS - rest).toBeGreaterThan(0);
    expect(vp).toBeLessThanOrEqual(SCENE_CEILING_VIEWPORTS);
    expect(cost.s).toBe(freeTexelScale(camera, scene.budget.span));
    expect(cost.mesh).toBeGreaterThan(0);
  });

  it('still over with the mesh at its coarsest: the scene itself a quarter octave coarser at a time, to the first that fits', () => {
    // the frame is the whole of a small screen: the figures' budget, their shadows and the room pass the ceiling alone
    const scene = freeSceneOf({ wall: KLINGSBO_WALL, figures: 622, real: true, frame: COVER, viewportPx: 443 * 300 });
    const p0 = poseOf(scene.base);
    const camera = withPose(scene.base, { ...p0, z: 600 });
    const level = freeTexelScale(camera, scene.budget.span);
    const { vp, cost } = projector(scene.budget)(camera);
    expect(vp).toBeLessThanOrEqual(SCENE_CEILING_VIEWPORTS);
    const notches = 4 * Math.log2(level / cost.s);
    expect(notches).toBeCloseTo(Math.round(notches), 9);
    expect(Math.round(notches)).toBeGreaterThanOrEqual(1);
    // the first that fits: a notch finer is over
    expect(sceneCostAt(camera, scene.budget, scene.budget.figures(), cost.s * 2 ** 0.25).vp).toBeGreaterThan(SCENE_CEILING_VIEWPORTS);
    expect(sceneCostAt(camera, scene.budget, scene.budget.figures(), cost.s).vp).toBe(vp);
  });

  it('a screen nothing fits (its controls and room alone are over): the scene as sharp as the eye asks, the mesh at its own budget, its cost told as it is (the dolly holds the eye)', () => {
    const scene = freeSceneOf({ wall: KLINGSBO_WALL, figures: 622, real: true, frame: COVER, viewportPx: 20_000 });
    const { vp, cost } = projector(scene.budget)(scene.base);
    expect(cost.s).toBe(freeTexelScale(scene.base, scene.budget.span));
    expect(cost.mesh).toBeLessThanOrEqual(MESH_BUDGET_VIEWPORTS * scene.budget.viewportPx);
    // the first whole octave within the mesh's budget, not the coarsest: an octave finer is over it
    expect(cost.meshS).toBeGreaterThan(1 / 64);
    expect(cost.mesh * 4).toBeGreaterThan(MESH_BUDGET_VIEWPORTS * scene.budget.viewportPx);
    expect(vp).toBeGreaterThan(SCENE_CEILING_VIEWPORTS);
    expect(sceneCostAt(scene.base, scene.budget, scene.budget.figures(), cost.s).vp).toBe(vp);
  });

  it('a split screen of many small figures nothing fits: not drawn soft to stay over the ceiling anyway', () => {
    // the challenger's P3, on the mixed wall: 1190 small figures, the cover split (a 443 x 140 frame in 443 x 280)
    const scene = freeSceneOf({ wall: ROSS_WALL, figures: 1190, frame: { width: 443, height: 140 }, viewportPx: 443 * 280 });
    const level = freeTexelScale(scene.base, scene.budget.span);
    const { vp, cost } = projector(scene.budget)(scene.base);
    expect(vp).toBeGreaterThan(SCENE_CEILING_VIEWPORTS);
    expect(cost.s).toBe(level);
  });

  it('property: any eye before the shelves (off the framing sideways, up or down, turned or not) on any of the Fold8\'s screens fits the ceiling, the scene never sharper than the eye asks, the mesh never sharper than the scene', () => {
    const scenes = [
      ...Object.values(SIZES),
      { frame: { width: 616, height: 217 }, viewportPx: 616 * 357 },
      { frame: { width: 870, height: 335 }, viewportPx: 870 * 475 },
    ].map((size) => freeSceneOf({ wall: KLINGSBO_WALL, figures: 622, real: true, ...size }));
    const projectors = scenes.map((scene) => projector(scene.budget));
    fc.assert(
      fc.property(
        fc.record({
          at: fc.nat({ max: scenes.length - 1 }),
          dx: fc.integer({ min: -400, max: 400 }),
          dy: fc.integer({ min: -500, max: 200 }),
          depth: fc.double({ min: 0, max: 1, noNaN: true }),
          yaw: fc.oneof(fc.constant(0), fc.double({ min: -0.6, max: 0.6, noNaN: true })),
        }),
        ({ at, dx, dy, depth, yaw }) => {
          const scene = scenes[at];
          const p0 = poseOf(scene.base);
          const margin = Math.max(...scene.boxes.map((b) => b.z1)) + EYE_MARGIN_MM;
          const unturned = withPose(scene.base, { ...p0, x: p0.x + dx, y: p0.y + dy, z: margin + depth * (p0.z - margin) });
          const camera = { ...unturned, yaw };
          const { vp, cost } = projectors[at](camera, unturned);
          expect(vp).toBeLessThanOrEqual(SCENE_CEILING_VIEWPORTS);
          expect(cost.s).toBeLessThanOrEqual(freeTexelScale(camera, scene.budget.span, unturned));
          expect(cost.meshS).toBeLessThanOrEqual(cost.s);
          expect(cost.mesh).toBeLessThanOrEqual(MESH_BUDGET_VIEWPORTS * scene.budget.viewportPx);
        },
      ),
      { numRuns: 300, seed: 1122 },
    );
  }, HEAVY_MS);

  it('a window with no size yet (0 px, or no number) coarsens nothing: the scene and its mesh at the px per mm the eye asks', () => {
    for (const viewportPx of [0, Number.NaN, -1]) {
      const scene = freeSceneOf({ wall: KLINGSBO_WALL, figures: 622, real: true, frame: COVER, viewportPx });
      const p0 = poseOf(scene.base);
      const camera = withPose(scene.base, { ...p0, y: p0.y - 200, z: 430 });
      const { vp, cost } = projector(scene.budget)(camera);
      expect(cost.s).toBe(freeTexelScale(camera, scene.budget.span));
      expect(cost.meshS).toBe(cost.s);
      // and its cost is no number that fits (the dolly's and the look's own guard, as before)
      expect(vp <= SCENE_CEILING_VIEWPORTS && vp > 0).toBe(false);
    }
  });

  it('turned, never sharper than the px per mm held from where the turn left yaw 0', () => {
    const scene = freeSceneOf({ wall: KLINGSBO_WALL, figures: 622, real: true, frame: COVER, viewportPx: COVER_PX });
    const p0 = poseOf(scene.base);
    const turnedIn = withPose(scene.base, { ...p0, z: 500, yaw: 20 * DEG });
    const { vp, cost } = projector(scene.budget)(turnedIn, scene.base);
    expect(cost.s).toBeLessThanOrEqual(texelScale(scene.base, scene.budget.span));
    expect(vp).toBeLessThanOrEqual(SCENE_CEILING_VIEWPORTS);
  });
});

describe('NAV-DOLLY: fitScale and meshScale', () => {
  it('fitScale: the px per mm itself where it fits; else the first quarter octave under it that does; none, the px per mm itself', () => {
    expect(fitScale(0.5, () => true)).toBe(0.5);
    const asked: number[] = [];
    const s = fitScale(1, (k) => {
      asked.push(k);
      return k <= 0.6;
    });
    expect(s).toBe(2 ** (-3 / 4));
    expect(asked).toEqual([1, 2 ** (-1 / 4), 2 ** (-2 / 4), 2 ** (-3 / 4)]);
    // on the quarter-octave grid whatever it was given (a held px per mm between notches)
    expect(fitScale(0.9, (k) => k < 0.9)).toBe(2 ** (-1 / 4));
    // none fits down to the coarsest a face is drawn at: drawn at what was asked (softer would buy nothing)
    const tried: number[] = [];
    expect(
      fitScale(1, (k) => {
        tried.push(k);
        return false;
      }),
    ).toBe(1);
    expect(tried.at(-1)).toBe(1 / 64);
    expect(tried.at(-2)! / 2 ** 0.25).toBeCloseTo(1 / 64, 12);
    // the coarsest itself where only it fits
    expect(fitScale(1, (k) => k <= 1 / 64)).toBe(1 / 64);
    expect(fitScale(0.9, () => false)).toBe(0.9);
    expect(fitScale(1 / 64, () => false)).toBe(1 / 64);
  });

  it('meshScale: the scene\'s px per mm where it fits; else whole octaves under it to the first that does; none, the coarsest', () => {
    expect(meshScale(0.7, () => true)).toBe(0.7);
    expect(meshScale(0.7, (k) => k < 0.2)).toBe(0.7 / 4);
    expect(meshScale(1, () => false)).toBe(1 / 64);
    // never under the coarsest a face is drawn at
    expect(meshScale(0.05, () => false)).toBe(0.025);
    expect(0.0125).toBeLessThan(1 / 64);
  });
});

// APEX F1 (the batch recheck's sweep): a held walk in's step-up draws the figures at the fit's px per mm, the room's faces
// at the last full render's (fixed px: no cost) and the mesh shelves at CabinetScene's choice, the kept px per mm unless
// the fit wants them coarser. On a short frame with 1000+ small figures the fit raises the figures while it coarsens the
// mesh; keeping the sharper mesh there drew up to 3.067 viewports.
describe('APEX F1: a held walk in\'s step-ups stay under the ceiling the fit keeps', () => {
  function rng(seed: number) {
    let s = seed >>> 0;
    return () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  }
  /** The recheck's small figures (40 to 60 mm wide, three rows a shelf, every front row plated), seeded. */
  function smallFigures(wall: WallLayout, limit: number): BudgetFigure[] {
    const r = rng(7);
    const figures: BudgetFigure[] = [];
    wall.cabinets.forEach((slot, cab) =>
      slot.profile.surfaces.forEach((surface, i, all) => {
        const clear = i + 1 < all.length ? all[i + 1].topMm - surface.topMm - 30 : 300;
        for (let row = 0; row < 3; row++) {
          for (let x = slot.leftMm + slot.profile.panels.sideMm + 5 + (row % 2) * 25; figures.length < limit; ) {
            const w = 40 + r() * 20;
            if (x + w > slot.rightMm - slot.profile.panels.sideMm) break;
            const h = Math.min(clear, 90 + r() * 50);
            const plate = row === 0 ? { a: [x, surface.topMm, 10] as Vec3, u: [w, 0, 0] as Vec3, v: [0, -17.2, 0] as Vec3 } : null;
            figures.push({ cab, x0: x, x1: x + w, y0: surface.topMm, y1: surface.topMm + h, z: -60 - row * 110, tapMm: w, plate });
            x += w + 10;
          }
        }
      }),
    );
    return figures;
  }
  /** CabinetScene's mesh px per mm at a step-up (CabinetScene.tsx, LOD-STEP x NAV-DOLLY). */
  const stepMeshS = (kept: number, fit: number) => Math.min(kept, fit);

  it.each([
    ['K7, 1000 figures, 443 x 300 (the worst: 3.067 kept)', KLINGSBO_WALL, 1000, 443, 300, 443 * 420, -400, 300],
    ['K7, 1300 figures, 443 x 140', KLINGSBO_WALL, 1300, 443, 140, 443 * 280, 0, 0],
    ['ROSS, 1300 figures, 443 x 220', ROSS_WALL, 1300, 443, 220, 443 * 360, 0, 0],
    ['ROSS, 1000 figures, 443 x 220, eye 400 low', ROSS_WALL, 1000, 443, 220, 443 * 360, -400, 300],
  ] as const)('%s', (_, wall, count, width, height, viewportPx, dy, dx) => {
    const figures = smallFigures(wall, count);
    const base = freeSceneOf({ wall, frame: { width, height }, viewportPx });
    const budget = { ...base.budget, counts: wall.cabinets.map((_c, cab) => figures.filter((f) => f.cab === cab).length), figures: () => figures };
    const project = projector(budget);
    const p0 = poseOf(base.base);
    const from = { ...p0, x: p0.x + dx, y: p0.y + dy };
    const margin = Math.max(...base.boxes.map((b) => b.z1)) + EYE_MARGIN_MM;
    const kept = project(withPose(base.base, from)).cost.meshS;
    let figureS = freeTexelScale(withPose(base.base, from), budget.span);
    let steps = 0;
    let keptOver = 0;
    for (let z = Math.round(from.z) - 5; z >= margin; z -= 5) {
      const camera = withPose(base.base, { ...from, z });
      const need = freeTexelScale(camera, budget.span);
      if (need < STEP_RATIO * figureS) continue;
      figureS = need;
      steps++;
      const { vp, cost } = project(camera);
      // the fit's own walk is under the ceiling at every step-up
      expect(vp, `fit at z ${z}`).toBeLessThanOrEqual(SCENE_CEILING_VIEWPORTS);
      const meshMm2 = cost.mesh / (cost.meshS * cost.meshS);
      const drawnAt = (meshS: number) => vp + (meshMm2 * meshS * meshS - cost.mesh) / budget.viewportPx;
      expect(drawnAt(stepMeshS(kept, cost.meshS)), `step-up at z ${z}`).toBeLessThanOrEqual(SCENE_CEILING_VIEWPORTS);
      if (drawnAt(kept) > SCENE_CEILING_VIEWPORTS) keptOver++;
    }
    expect(steps).toBeGreaterThan(1);
    // the walk is one where keeping the sharper mesh would have drawn over it
    expect(keptOver).toBeGreaterThan(0);
  });
});
