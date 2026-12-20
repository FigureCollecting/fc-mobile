import { describe, it, expect, vi } from 'vitest';
import { renderHook, act } from '@testing-library/preact';
import { IKEA_DETOLF, IKEA_KLINGSBO, OPEN_STEEL_RACK } from '../cabinetPresets';
import type { CabinetProfile } from '../cabinetProfile';
import { type Frame } from '../caseCamera';
import { dollyStep } from '../caseDepth';
import { frameCase, roomBox } from '../caseFraming';
import { eyeSpace, poseOf, withPose, type Pose } from '../casePose';
import { WALL_KEEP_FRAME, wallHeld, wallKept, wallShown } from '../caseWallView';
import { wallLayout, type WallLayout } from '../packCabinets';
import { jogOk, useFreeCamera, type FreeScene } from '../useFreeCamera';
import { figuresSeen } from './figuresSeen';
import { CEILING_MM, ROSS_WALL, freeDom, freeSceneOf, handFrames } from './freeDrivesScene';

// NEAR-STOP round 1 (B1): the challenger's probes, kept as tests, then the invariants they stand for, checked by an oracle
// that shares nothing with the wall check (figuresSeen): the level Z rail never ends with the eye over a cabinet (z <= 0
// within the wall's span), and the frame it stops at always shows figures (owner 11-22: never "the empty room").

// CHALLENGER probes (NEAR-STOP round 1). Each drives the real hook (jogOk, dollyStep) and asserts the invariant the unit
// promised: above a top the rail stops IN FRONT of the cabinets (z > 0, the fronts' plane), never over a top.
vi.mock('../../../utils/haptics', () => ({ hapticLight: vi.fn() }));

const COVER_APP: Frame = { width: 443, height: 474 };
const COVER_FULL: Frame = { width: 444, height: 701 };

function mount(scene: FreeScene) {
  const frames = handFrames(1000, true);
  const dom = freeDom();
  const ref = { current: scene };
  const hook = renderHook(() => useFreeCamera(ref, dom, { current: null }, () => {}));
  const fc = () => hook.result.current;
  const pose = (): Pose => poseOf(hook.result.current.camera(ref.current.base));
  const run = (n: number) => {
    for (let i = 0; i < n; i++) frames.tick(16);
  };
  const at = (p: Partial<Pose>) => fc().hold({ ...poseOf(scene.base), ...p });
  const stop = (which: 'lookStop' | 'depthStop') => act(() => void fc()[which]());
  return { dom, fc, pose, run, at, stop, unmount: hook.unmount };
}

describe('P1: the Z rail alone (level), the eye 400-460 mm over the mixed wall\'s DETOLF, on its rack side', () => {
  // ROSS_WALL: KLINGSBO, DETOLF, rack, KLINGSBO, DETOLF (#4: x 2399.6..2829.6), rack, KLINGSBO; 300 mm headroom
  const rows: [string, Frame, number, number][] = [
    ['443x474', COVER_APP, 2644.6, 400],
    ['443x474', COVER_APP, 2704.6, 420],
    ['444x701', COVER_FULL, 2734.6, 400],
    ['444x701', COVER_FULL, 2734.6, 460],
  ];
  for (const [name, frame, x, d] of rows) {
    it(`${name}, x ${x}, ${d} mm over the board: the rail stops in front of the fronts' plane`, () => {
      const m = mount(freeSceneOf({ frame, wall: ROSS_WALL, focus: 4 }));
      const H = ROSS_WALL.cabinets[4].profile.outer.heightMm;
      m.at({ x, y: H + d, z: 3000 });
      expect(m.fc().depthStart(1)).toBe(true);
      m.run(700);
      const end = m.pose();
      m.stop('depthStop');
      m.unmount();
      expect(end.z).toBeGreaterThan(0);
    });
  }
});

describe('P2: a Look held down 35 degrees while the Z rail runs at the room\'s top', () => {
  const rows: [string, Frame, WallLayout][] = [
    ['443x474 mixed wall', COVER_APP, ROSS_WALL],
    ['444x701 seven KLINGSBOs', COVER_FULL, wallLayout(Array.from({ length: 7 }, () => IKEA_KLINGSBO))],
  ];
  for (const [name, frame, wall] of rows) {
    it(`${name}: the rail stops in front of the fronts' plane`, () => {
      const m = mount(freeSceneOf({ frame, wall, focus: 3 }));
      const y1 = eyeSpace(roomBox(wall, CEILING_MM), CEILING_MM).y1;
      m.at({ x: wall.cabinets[3].centerMm, y: y1, z: 1500 });
      expect(m.fc().lookStart()).toBe(true);
      m.fc().lookAim(0, 30);
      for (let i = 0; i < 2000 && (m.pose().pitch * 180) / Math.PI < 35; i++) m.run(1);
      m.fc().lookAim(0, 0);
      expect(m.fc().depthStart(1)).toBe(true);
      m.run(500);
      const end = m.pose();
      m.stop('depthStop');
      m.stop('lookStop');
      m.unmount();
      expect(end.z).toBeGreaterThan(0);
    });
  }
});

const FOLD_OPEN: Frame = { width: 870, height: 475 };
const DESKTOP: Frame = { width: 1536, height: 730 };
const FRAMES: [string, Frame][] = [
  ['443x474', COVER_APP],
  ['444x701', COVER_FULL],
  ['870x475', FOLD_OPEN],
  ['1536x730', DESKTOP],
];
const sevenOf = (p: CabinetProfile) => wallLayout(Array.from({ length: 7 }, () => p));
const WALLS: [string, WallLayout][] = [
  ['the mixed wall', ROSS_WALL],
  ['seven KLINGSBOs', sevenOf(IKEA_KLINGSBO)],
  ['seven DETOLFs', sevenOf(IKEA_DETOLF)],
  ['seven open racks', sevenOf(OPEN_STEEL_RACK)],
];

/** Where the eye stands over a cabinet: z at or behind the fronts' plane within the wall's span. */
const overCabinet = (wall: WallLayout, p: Pose) => p.z <= 0 && p.x >= wall.leftMm && p.x <= wall.rightMm;

describe('B1 path 2: a Look held 25-45 degrees down while the Z rail runs at the room\'s top', () => {
  describe.each(FRAMES)('%s', (_f, frame) => {
    it.each(WALLS.slice(0, 2))('%s: at 25, 35 and 45 degrees the eye never crosses the fronts\' plane, and figures stay in the frame', (_w, wall) => {
      for (const deg of [25, 35, 45]) {
        const m = mount(freeSceneOf({ frame, wall, focus: 3 }));
        const y1 = eyeSpace(roomBox(wall, CEILING_MM), CEILING_MM).y1;
        m.at({ x: wall.cabinets[3].centerMm, y: y1, z: 1500 });
        expect(m.fc().lookStart()).toBe(true);
        m.fc().lookAim(0, 30);
        for (let i = 0; i < 2000 && (m.pose().pitch * 180) / Math.PI < deg; i++) m.run(1);
        m.fc().lookAim(0, 0);
        expect(m.fc().depthStart(1)).toBe(true);
        let crossed = false;
        for (let i = 0; i < 500; i++) {
          m.run(1);
          if (m.pose().z <= 0) crossed = true;
        }
        const end = m.pose();
        m.stop('depthStop');
        m.stop('lookStop');
        m.unmount();
        expect(crossed, `${deg} deg: crossed z = 0`).toBe(false);
        expect(end.z, `${deg} deg`).toBeGreaterThan(0);
        expect(figuresSeen(withPose(freeSceneOf({ frame, wall }).base, end), wall), `${deg} deg: figures at the stop`).toBeGreaterThan(0);
      }
    });
  });
});

/**
 * The level Z rail held 10 s (16 ms frames) from `from`, as the depth drive runs it: dollyStep through jogOk (the
 * wall's ends, the Classic cap, the wall check), asked from each frame's pose. Stops early once the eye stays put.
 */
function push(s: FreeScene, from: Pose): Pose {
  let pose = from;
  for (let t = 0; t < 10_000; t += 16) {
    const next = dollyStep(pose, 1, 16, { space: s.space, boxes: s.boxes, ok: jogOk(s, pose, Infinity) }).pose;
    if (next.z === pose.z && next.x === pose.x) return next;
    pose = next;
  }
  return pose;
}

describe('B1 invariants: from Go to on each top, the hat across the cabinet and up, the level rail forward', () => {
  describe.each(FRAMES)('%s', (_f, frame) => {
    it.each(WALLS)('%s: never ends over a cabinet, and the frame it stops at shows figures', (_w, wall) => {
      const s = freeSceneOf({ frame, wall });
      const bad: string[] = [];
      let kept = 0;
      for (const focus of [2, 3, 4]) {
        const slot = wall.cabinets[focus];
        const go = frameCase({ frame, wall, headroomMm: wall.cabinets.map(() => 300), view: 'shelf', focus, shelf: 0, level: true, ceilingMm: CEILING_MM }).camera;
        for (const x of [slot.leftMm + 40, slot.centerMm, slot.rightMm - 40]) {
          for (const up of [0, 13, 60, 150, 250, 400]) {
            const start = { ...poseOf(go), x, y: Math.min(go.y + up, s.space.y1), z: Math.max(go.z, 900) };
            // a start whose frame holds no wall at all moves anywhere (NAV-EMPTY's "never trapped", N2: a follow-up on
            // develop's behaviour, not this unit's)
            if (wallKept(withPose(s.base, start), wall) === undefined) continue;
            kept++;
            const end = push(s, start);
            const seen = figuresSeen(withPose(s.base, end), wall);
            if (overCabinet(wall, end) || seen === 0) bad.push(`focus ${focus} x ${x} y ${start.y}: z ${end.z.toFixed(1)}, ${seen} figures`);
          }
        }
      }
      expect(kept).toBeGreaterThanOrEqual(27);
      expect(bad.join('\n')).toBe('');
    });
  });
});

describe('S1: data-dolly-held\'s priority: a place the wall\'s ends or the Classic cap refuse reads "room", never "wall"', () => {
  const s = freeSceneOf({ frame: FOLD_OPEN });
  const pose: Pose = { ...poseOf(s.base), y: 2388.4, z: 3639.8 };
  /** Over the cabinets' tops: a place the wall check refuses from `pose`. */
  const over = (x: number) => [x, pose.y, -500];

  it('the wall check alone refuses over the tops: held.wall is set', () => {
    expect(wallHeld(s.base, pose, s.wall)(over(pose.x))).toBe(false);
    const held = { wall: false };
    expect(jogOk(s, pose, Infinity, held)(over(pose.x))).toBe(false);
    expect(held.wall).toBe(true);
  });

  it('past the wall\'s end the ends refuse first, though the wall check would too: held.wall stays unset', () => {
    const p = over(s.wall.rightMm + 1000);
    expect(wallHeld(s.base, pose, s.wall)(p)).toBe(false);
    const held = { wall: false };
    expect(jogOk(s, pose, Infinity, held)(p)).toBe(false);
    expect(held.wall).toBe(false);
  });

  it('where the Classic cap refuses (a span of 1 mm), though the wall check would too: held.wall stays unset', () => {
    // nearer than where the wall leaves the frame's middle: a front still at the frame's edge, so the cap has a stretch
    // of fronts to measure (over the tops it has none, and lets the place by)
    let z = pose.z;
    while (wallShown(withPose(s.base, { ...pose, z }), s.wall, WALL_KEEP_FRAME)) z -= 20;
    const p = [pose.x, pose.y, z - 20];
    expect(wallShown(withPose(s.base, { ...pose, z: p[2] }), s.wall)).toBe(true);
    expect(wallHeld(s.base, pose, s.wall)(p)).toBe(false);
    const held = { wall: false };
    expect(jogOk(s, pose, 1, held)(p)).toBe(false);
    expect(held.wall).toBe(false);
    // the same place without the cap: the wall check refuses it and says so
    expect(jogOk(s, pose, Infinity, held)(p)).toBe(false);
    expect(held.wall).toBe(true);
  });

  it('a place every rule lets by leaves held.wall unset', () => {
    const held = { wall: false };
    expect(jogOk(s, pose, Infinity, held)([pose.x, pose.y, pose.z - 10])).toBe(true);
    expect(held.wall).toBe(false);
  });
});
