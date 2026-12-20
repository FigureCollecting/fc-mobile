import { describe, it, expect } from 'vitest';
import { IKEA_DETOLF, IKEA_KLINGSBO, OPEN_STEEL_RACK } from '../cabinetPresets';
import type { CabinetProfile } from '../cabinetProfile';
import type { Frame } from '../caseCamera';
import { frontShown } from '../caseCull';
import { dollyStep } from '../caseDepth';
import { cabinetBox, frameCase, roomBox, shelfSteps, type FramingInput } from '../caseFraming';
import { EYE_MARGIN_MM, eyeSpace, poseOf, withPose, type Pose } from '../casePose';
import { TOP_BAND_MM, WALL_KEEP_FRAME, wallHeld, wallShown } from '../caseWallView';
import { wallLayout, type WallLayout } from '../packCabinets';
import { CEILING_MM, ROSS_WALL } from './freeDrivesScene';

// NEAR-STOP (Ross 12-19: "Top shelf: I think I am not able to depth move nearly close enough"): above a cabinet's top the
// Z rail stopped where the cabinet's FRONT left the frame's middle (NAV-EMPTY's wall check), 2-7 times further out than
// the furniture margin every other shelf gets. The top board the figures stand on now counts as the cabinet too.

const COVER_APP: Frame = { width: 443, height: 474 };
const FOLD_OPEN: Frame = { width: 870, height: 475 };
const HEADROOM = 300;
const PROFILES: [string, CabinetProfile][] = [
  ['KLINGSBO', IKEA_KLINGSBO],
  ['DETOLF', IKEA_DETOLF],
  ['open rack', OPEN_STEEL_RACK],
];
const sevenOf = (p: CabinetProfile) => wallLayout(Array.from({ length: 7 }, () => p));

/** The drive's world as CabinetScene builds it: the room, the furniture (300 mm headroom a cabinet). */
function world(wall: WallLayout) {
  return { space: eyeSpace(roomBox(wall, CEILING_MM), CEILING_MM), boxes: wall.cabinets.map((slot) => cabinetBox(slot, HEADROOM)) };
}

function goTo(wall: WallLayout, frame: Frame, focus: number, shelf: number) {
  const input: FramingInput = { frame, wall, headroomMm: wall.cabinets.map(() => HEADROOM), view: 'shelf', focus, shelf, level: true, ceilingMm: CEILING_MM };
  return { camera: frameCase(input).camera, steps: shelfSteps(input) };
}

/** The Z rail held fully forward `ms` (16 ms frames): dollyStep through the drive's wall rule, asked from each frame's pose (jogOk's). */
function push(wall: WallLayout, frame: Frame, from: Pose, ms = 10_000): Pose {
  const { space, boxes } = world(wall);
  const base = goTo(wall, frame, 0, 0).camera;
  let pose = from;
  for (let t = 0; t < ms; t += 16) pose = dollyStep(pose, 1, 16, { space, boxes, ok: wallHeld(base, pose, wall) }).pose;
  return pose;
}

/** The furniture margin's stop in front of the fronts' plane: 100 mm off the cabinet's box (its feet's overhang in front). */
const marginOf = (p: CabinetProfile) => (p.footprint?.frontOverhangMm ?? 0) + EYE_MARGIN_MM;

/**
 * Where the push stops, worked out: the furniture margin, or above the top (eye `delta` over the board, level) where the
 * board's back edge (depth D) sinks to the frame's bottom eighth: f delta / (z + D) = 3h/8.
 */
function expectedStop(p: CabinetProfile, frame: Frame, focalPx: number, delta: number): number {
  const wallStop = delta > 0 ? (8 * focalPx * delta) / (3 * frame.height) - p.outer.depthMm : 0;
  return Math.max(marginOf(p), wallStop);
}

describe('wallShown above a top: the board the figures stand on counts as the cabinet', () => {
  it.each(PROFILES)('%s: level, 200 mm over the board, where the front has left the frame\'s middle but the board has not', (_n, profile) => {
    const wall = sevenOf(profile);
    const { camera } = goTo(wall, COVER_APP, 3, 0);
    const H = profile.outer.heightMm;
    const delta = 200;
    const front = (8 * camera.focalPx * delta) / (3 * COVER_APP.height);
    const cam = withPose(camera, { ...poseOf(camera), y: H + delta, z: front - profile.outer.depthMm / 2 });
    const { width, height } = COVER_APP;
    const middle = { x0: width / 8, x1: (width * 7) / 8, y0: height / 8, y1: (height * 7) / 8 };
    expect(wall.cabinets.some((slot) => frontShown({ camera: cam, panPx: 0 }, slot, middle))).toBe(false);
    expect(wallShown(cam, wall, WALL_KEEP_FRAME)).toBe(true);
    // further in still, the board's back edge sinks out of the middle too: no cabinet there
    expect(wallShown(withPose(cam, { ...poseOf(cam), z: front - profile.outer.depthMm - 20 }), wall, WALL_KEEP_FRAME)).toBe(false);
  });

  it('the band above the board (option b) is one parameter, 0 by default: a band counts the front up to that height', () => {
    expect(TOP_BAND_MM).toBe(0);
    const wall = sevenOf(OPEN_STEEL_RACK);
    const { camera } = goTo(wall, COVER_APP, 3, 0);
    const near = withPose(camera, { ...poseOf(camera), y: OPEN_STEEL_RACK.outer.heightMm + 300, z: 100 });
    expect(wallShown(near, wall, WALL_KEEP_FRAME)).toBe(false);
    expect(wallShown(near, wall, WALL_KEEP_FRAME, TOP_BAND_MM)).toBe(false);
    expect(wallShown(near, wall, WALL_KEEP_FRAME, 400)).toBe(true);
  });
});

describe.each([
  ['443x474 (cover, installed app)', COVER_APP],
  ['870x475 (open, sideways)', FOLD_OPEN],
])('the Z rail held forward 10 s from each Go to level, at %s', (_name, frame) => {
  // NEAR-STOP R1 (a): only the board of the cabinet the eye stands over counts, so on the mixed wall too the stop is that
  // cabinet's own (a neighbour's board never brings it nearer)
  const walls: [string, WallLayout, number][] = [
    ...PROFILES.map(([n, p]): [string, WallLayout, number] => [`seven ${n}s`, sevenOf(p), 3]),
    ['the mixed wall, on its KLINGSBO', ROSS_WALL, 3],
    ['the mixed wall, on its DETOLF', ROSS_WALL, 4],
    ['the mixed wall, on its rack', ROSS_WALL, 5],
  ];
  describe.each(walls)('%s', (_w, wall, focus) => {
    const profile = wall.cabinets[focus].profile;
    const H = profile.outer.heightMm;
    const steps = goTo(wall, frame, focus, 0).steps;
    it.each(Array.from({ length: steps }, (_, i) => i))('level %i stops at the margin, or over the top where the board leaves the frame\'s middle', (level) => {
      const { camera } = goTo(wall, frame, focus, level);
      const end = push(wall, frame, poseOf(camera));
      const expected = expectedStop(profile, frame, camera.focalPx, camera.y - H);
      if (Math.abs(end.z - expected) > 1) {
        // nearer only where a taller neighbour's FRONT (it counted on develop too) still reaches the frame's middle
        const { width, height } = frame;
        const middle = { x0: width / 8, x1: (width * 7) / 8, y0: height / 8, y1: (height * 7) / 8 };
        const view = { camera: withPose(camera, end), panPx: 0 };
        expect(wall.cabinets.some((slot, i) => i !== focus && frontShown(view, slot, middle))).toBe(true);
        expect(end.z).toBeGreaterThanOrEqual(marginOf(profile));
        expect(end.z).toBeLessThan(expected);
      }
      if (camera.y <= H) expect(end.z).toBe(marginOf(profile));
      expect([end.x, end.y]).toEqual([camera.x, camera.y]);
    });

    it('the top, the eye 150 mm over the board: the furniture margin', () => {
      const { camera } = goTo(wall, frame, focus, 0);
      const end = push(wall, frame, { ...poseOf(camera), y: H + 150 });
      expect(Math.abs(end.z - marginOf(profile))).toBeLessThanOrEqual(1);
    });
  });
});

describe('the stop does not depend on where the push starts', () => {
  it.each([
    ['seven KLINGSBOs', sevenOf(IKEA_KLINGSBO), 3],
    ['the mixed wall, on its rack', ROSS_WALL, 5],
  ] as [string, WallLayout, number][])('%s, cover: from Go to top and from 1 m further back, the same stop', (_n, wall, focus) => {
    const { camera } = goTo(wall, COVER_APP, focus, 0);
    const near = push(wall, COVER_APP, poseOf(camera));
    const far = push(wall, COVER_APP, { ...poseOf(camera), z: camera.z + 1000 });
    expect(Math.abs(near.z - far.z)).toBeLessThanOrEqual(1);
  });
});

describe('NAV-EMPTY kept: at the room\'s top the rail still stops in front of the cabinets', () => {
  it.each([
    ['443x474', COVER_APP],
    ['870x475', FOLD_OPEN],
  ] as [string, Frame][])('%s, every wall: level under the ceiling, pushed 10 s, the eye stays in front, the tops an eighth in', (_n, frame) => {
    for (const wall of [...PROFILES.map(([, p]) => sevenOf(p)), ROSS_WALL]) {
      const { space } = world(wall);
      const { camera } = goTo(wall, frame, 3, 0);
      const start = { ...poseOf(camera), y: space.y1, z: 3639.8 };
      const end = push(wall, frame, start);
      expect(end.z).toBeGreaterThan(0);
      expect(end.z).toBeLessThan(start.z - 1000);
      const base = goTo(wall, frame, 0, 0).camera;
      expect(wallShown(withPose(base, end), wall, WALL_KEEP_FRAME)).toBe(true);
      expect(wallShown(withPose(base, { ...end, z: end.z - 5 }), wall, WALL_KEEP_FRAME)).toBe(false);
    }
  });
});
