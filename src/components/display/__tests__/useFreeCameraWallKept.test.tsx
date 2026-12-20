import { describe, it, expect, afterEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/preact';
import { JOG_FULL_PX, PITCH, SPRING_MS, poseOf, withPose, type Pose } from '../casePose';
import { WALL_KEEP_FRAME, pitchCap, wallAway, wallShown } from '../caseWallView';
import { figuresSeen } from './figuresSeen';
import { IKEA_DETOLF, IKEA_KLINGSBO } from '../cabinetPresets';
import { wallLayout } from '../packCabinets';
import { lookCone, useFreeCamera, type FreeScene } from '../useFreeCamera';
import { freeDom, freeSceneOf, handFrames } from './freeDrivesScene';

// NAV-EMPTY (Ross 11-22: at the room's top or bottom, after a "zoom away", "everything just becomes the backcolor/empty
// room until I switch to card view and back"): the Free camera's drives (the Z rail, the hat) and its Look never take
// the wall out of a frame that shows it. On 299682e the rail carried an eye at the room's top over the cabinets to the
// back wall, and a Look up from there (or down from the room's bottom) rested on the ceiling (or the floor).

vi.mock('../../../utils/haptics', () => ({ hapticLight: vi.fn() }));

const DEG = Math.PI / 180;
const DESKTOP = { width: 1536, height: 730 };
const FOLD_OPEN = { width: 870, height: 475 };
/** Where Ross's desktop stood at the room's top (DIAG, CHECK: y = ceiling - 50, the framing's depth of the 6-cabinet wall). */
const TOP = { y: 2388.4, z: 3639.8 };

afterEach(() => {
  vi.restoreAllMocks();
});

function mount(scene: FreeScene) {
  const frames = handFrames(1000, true);
  const dom = freeDom();
  const ref = { current: scene };
  const hook = renderHook(() => useFreeCamera(ref, dom, { current: null }, () => {}));
  const fc = () => hook.result.current;
  const pose = (): Pose => poseOf(hook.result.current.camera(ref.current.base));
  /**
   * NEAR-STOP R1 (S2): the invariant, independent of the wall check: the frame with the eye at `p` shows some figure
   * (figuresSeen: the reference figures on every surface), and the eye is never over a cabinet (z <= 0 within the
   * wall's span). Never a copy of the rule.
   */
  const holds = (p: Pose = pose()): boolean =>
    figuresSeen(withPose(scene.base, p), scene.wall) > 0 && !(p.z <= 0 && p.x >= scene.wall.leftMm && p.x <= scene.wall.rightMm);
  /** No figure at all in the frame with the eye at `p`: the 11-22 "empty room". */
  const bare = (p: Pose = pose()): boolean => figuresSeen(withPose(scene.base, p), scene.wall) === 0;
  /**
   * The rule's own boundary (the code's wallShown, `inset` in from the frame's edges): only to say a drive or a Look
   * stopped exactly where the rule refuses, never as the oracle for the invariant.
   */
  const rule = (p: Pose, inset: number): boolean => wallShown(withPose(scene.base, p), scene.wall, inset);
  const shows = (p: Pose = pose()): boolean => rule(p, WALL_KEEP_FRAME);
  const atEdge = (p: Pose = pose()): boolean => rule(p, 0);
  const run = (n: number, each?: () => void) => {
    for (let i = 0; i < n; i++) {
      frames.tick(16);
      each?.();
    }
  };
  const at = (p: Partial<Pose>): Pose => {
    const to = { ...poseOf(scene.base), ...p };
    fc().hold(to);
    return to;
  };
  const stop = (which: 'lookStop' | 'depthStop' | 'jogStop'): Pose | null => {
    let left: Pose | null = null;
    act(() => {
      left = fc()[which]();
    });
    return left;
  };
  return { scene, dom, frames, fc, pose, holds, bare, shows, atEdge, run, at, stop, unmount: hook.unmount };
}

/** 4 s of frames: longer than any drive here takes to reach where it stops. */
const HELD = 250;

describe.each([
  ['1536x730', DESKTOP],
  ['870x475', FOLD_OPEN],
])('NAV-EMPTY at %s: the Z rail never leaves the wall behind', (_name, frame) => {
  it('from the room\'s top (y 2388.4, z 3639.8, level) pushed forward 4 s: a front shows every frame, and the eye stops at the last place one does', () => {
    const m = mount(freeSceneOf({ frame }));
    const start = m.at(TOP);
    expect(m.holds()).toBe(true);
    // what the rail did before: over the cabinets' tops, where the frame holds the back wall and the ceiling alone
    expect(m.bare({ ...start, z: 0 })).toBe(true);
    expect(m.fc().depthStart(1)).toBe(true);
    m.run(HELD, () => expect(m.holds()).toBe(true));
    const end = m.stop('depthStop')!;
    expect(end.z).toBeLessThan(start.z - 1000);
    expect(end.z).toBeGreaterThan(0);
    expect([end.x, end.y, end.yaw, end.pitch]).toEqual([start.x, start.y, 0, 0]);
    // the last place: a few millimetres on, the rule refuses
    expect(m.shows({ ...end, z: end.z - 5 })).toBe(false);
    m.unmount();
  });

  it('stopped there, the rail still backs the eye away, and forward again stops at the same place', () => {
    const m = mount(freeSceneOf({ frame }));
    m.at(TOP);
    m.fc().depthStart(1);
    m.run(HELD);
    const stopped = m.stop('depthStop')!;
    m.fc().depthStart(-1);
    m.run(60, () => expect(m.holds()).toBe(true));
    const back = m.stop('depthStop')!;
    expect(back.z).toBeGreaterThan(stopped.z + 300);
    m.fc().depthStart(1);
    m.run(HELD, () => expect(m.holds()).toBe(true));
    expect(m.stop('depthStop')!.z).toBeCloseTo(stopped.z, -1);
    m.unmount();
  });

  it('a frame that shows no front already is never trapped: the rail moves the eye both ways, and back brings the wall in', () => {
    const m = mount(freeSceneOf({ frame }));
    const start = m.at({ ...TOP, z: 300 });
    expect(m.atEdge()).toBe(false);
    expect(m.bare()).toBe(true);
    m.fc().depthStart(1);
    m.run(30);
    const nearer = m.stop('depthStop')!;
    expect(nearer.z).toBeLessThan(start.z - 100);
    m.fc().depthStart(-1);
    m.run(HELD);
    expect(m.stop('depthStop')!.z).toBeGreaterThan(start.z + 1000);
    expect(m.holds()).toBe(true);
    m.unmount();
  });

  it('a frame with a front only at its edge (a swipe left it so) keeps that much: forward stops where the last of it would go, and back is free', () => {
    const m = mount(freeSceneOf({ frame }));
    // between where the wall leaves the frame's middle and where it leaves the frame
    let z = TOP.z;
    while (m.shows({ ...poseOf(m.scene.base), ...TOP, z })) z -= 20;
    const start = m.at({ ...TOP, z: z - 100 });
    expect([m.shows(), m.atEdge()]).toEqual([false, true]);
    m.fc().depthStart(1);
    m.run(HELD, () => expect(m.holds()).toBe(true));
    const end = m.stop('depthStop')!;
    expect(end.z).toBeLessThan(start.z - 50);
    expect(m.atEdge({ ...end, z: end.z - 5 })).toBe(false);
    m.fc().depthStart(-1);
    m.run(HELD);
    expect(m.stop('depthStop')!.z).toBeGreaterThan(start.z + 1000);
    expect(m.holds()).toBe(true);
    m.unmount();
  });
});

describe.each([
  ['1536x730', DESKTOP],
  ['870x475', FOLD_OPEN],
])('NEAR-STOP at %s: data-dolly-held tells the wall check from the furniture', (_name, frame) => {
  it('held by the wall check at the room\'s top it reads "wall"; held at a shelf by the furniture margin it reads "room"', () => {
    const m = mount(freeSceneOf({ frame }));
    m.at(TOP);
    m.fc().depthStart(1);
    m.run(HELD);
    expect(m.dom.hostEl.dataset.dollyHeld).toBe('wall');
    m.stop('depthStop');
    m.at({ y: 1000, z: 600 });
    m.fc().depthStart(1);
    m.run(HELD);
    expect(m.pose().z).toBeCloseTo(150, 6);
    expect(m.dom.hostEl.dataset.dollyHeld).toBe('room');
    m.stop('depthStop');
    m.unmount();
  });
});

describe.each([
  ['1536x730', DESKTOP],
  ['870x475', FOLD_OPEN],
])('NAV-EMPTY at %s: the hat never leaves the wall behind', (_name, frame) => {
  it('close to the cabinets, the hat held up 4 s raises the eye only as far as a front still shows', () => {
    const m = mount(freeSceneOf({ frame }));
    const start = m.at({ y: 1000, z: 600 });
    expect(m.holds()).toBe(true);
    // the room's top from here looks over the cabinets
    expect(m.shows({ ...start, y: m.scene.space.y1 })).toBe(false);
    expect(m.fc().jogStart()).toBe(true);
    m.fc().jogAim(0, -JOG_FULL_PX);
    m.run(HELD, () => expect(m.holds()).toBe(true));
    const end = m.stop('jogStop')!;
    expect(end.y).toBeGreaterThan(start.y + 300);
    expect(end.y).toBeLessThan(m.scene.space.y1);
    m.unmount();
  });

  it('from a frame that shows no front the hat moves the eye freely, back down to the wall', () => {
    const m = mount(freeSceneOf({ frame }));
    const start = m.at({ y: m.scene.space.y1, z: 600 });
    expect(m.atEdge()).toBe(false);
    m.fc().jogStart();
    m.fc().jogAim(0, JOG_FULL_PX);
    m.run(HELD);
    const end = m.stop('jogStop')!;
    expect(end.y).toBeLessThan(start.y - 300);
    expect(m.holds()).toBe(true);
    m.unmount();
  });
});

describe.each([
  ['1536x730', DESKTOP],
  ['870x475', FOLD_OPEN],
])('NAV-EMPTY at %s: a Look never turns the wall out of the frame', (_name, frame) => {
  /** The hat's Look held `dy` for 4 s, let go, and its ease back run: the pose it rests at. */
  const lookTo = (m: ReturnType<typeof mount>, dy: number): Pose => {
    expect(m.fc().lookStart()).toBe(true);
    m.fc().lookAim(0, dy);
    m.run(HELD);
    const rest = m.stop('lookStop')!;
    m.frames.tick(SPRING_MS);
    expect(m.pose()).toEqual(rest);
    return rest;
  };

  it('at the room\'s top a Look up rests where a front still shows, short of the 30 degrees that showed the ceiling alone', () => {
    const m = mount(freeSceneOf({ frame }));
    const start = m.at(TOP);
    expect(m.bare({ ...start, pitch: -PITCH.upSoft })).toBe(true);
    const rest = lookTo(m, -JOG_FULL_PX);
    expect(rest.pitch).toBeLessThan(-5 * DEG);
    expect(rest.pitch).toBeGreaterThan(-PITCH.upSoft);
    expect(m.holds(rest)).toBe(true);
    // the furthest: half a degree more and the rule refuses
    expect(m.shows({ ...rest, pitch: rest.pitch - 0.5 * DEG })).toBe(false);
    m.unmount();
  });

  it('at the room\'s bottom a Look down rests where a front still shows, short of the 45 degrees that showed the floor alone', () => {
    const m = mount(freeSceneOf({ frame }));
    const start = m.at({ y: 300, z: TOP.z });
    expect(m.bare({ ...start, pitch: PITCH.downSoft })).toBe(true);
    const rest = lookTo(m, JOG_FULL_PX);
    expect(rest.pitch).toBeGreaterThan(5 * DEG);
    expect(rest.pitch).toBeLessThan(PITCH.downSoft);
    expect(m.holds(rest)).toBe(true);
    expect(m.shows({ ...rest, pitch: rest.pitch + 0.5 * DEG })).toBe(false);
    m.unmount();
  });

  it('a scene Look (a right drag) up from the room\'s top rests where a front still shows too', () => {
    const m = mount(freeSceneOf({ frame }));
    m.at(TOP);
    act(() => m.fc().press({ pointerId: 1, clientX: 400, clientY: 100, button: 2 }, { x: 400, y: 100 }));
    act(() => m.fc().drag(1, { x: 400, y: 100 + frame.height }, 'y'));
    // held past the limit the view is in its band, short of the hard limit
    expect(m.pose().pitch).toBeGreaterThan(-PITCH.upHard);
    act(() => {
      m.fc().release(1, true);
    });
    m.frames.tick(SPRING_MS);
    expect(m.pose().pitch).toBeLessThan(-5 * DEG);
    expect(m.pose().pitch).toBeGreaterThan(-PITCH.upSoft);
    expect(m.holds()).toBe(true);
    m.unmount();
  });

  it('looking up at the limit, the rail backing away 4 s keeps a front in every frame', () => {
    const m = mount(freeSceneOf({ frame }));
    m.at(TOP);
    lookTo(m, -JOG_FULL_PX);
    m.fc().depthStart(-1);
    m.run(HELD, () => expect(m.holds()).toBe(true));
    m.unmount();
  });

  it('at the framing, where 30 degrees up still shows the wall, a Look up rests at the 30 degrees it always did', () => {
    const m = mount(freeSceneOf({ frame }));
    expect(m.holds({ ...poseOf(m.scene.base), pitch: -PITCH.upSoft })).toBe(true);
    expect(lookTo(m, -JOG_FULL_PX).pitch).toBe(-PITCH.upSoft);
    m.unmount();
  });
});

/** A scene Look (a right drag from the frame's centre by dx, dy), let go, and its ease back run. */
function sceneLook(m: ReturnType<typeof mount>, id: number, dx: number, dy: number): Pose {
  const { width, height } = m.scene.base.frame;
  const c = { x: width / 2, y: height / 2 };
  act(() => m.fc().press({ pointerId: id, clientX: c.x, clientY: c.y, button: 2 }, c));
  act(() => m.fc().drag(id, { x: c.x + dx, y: c.y + dy }, Math.abs(dx) > Math.abs(dy) ? 'x' : 'y'));
  act(() => {
    m.fc().release(id, true);
  });
  m.frames.tick(SPRING_MS);
  m.frames.tick(16);
  return m.pose();
}

describe.each([
  ['1536x730', DESKTOP],
  ['870x475', FOLD_OPEN],
])('NAV-EMPTY at %s: a diagonal Look (yaw and pitch together) never turns the wall out of the frame', (_name, frame) => {
  for (const [where, from, aim] of [
    ['top, up and left', TOP, [-JOG_FULL_PX, -JOG_FULL_PX]],
    ['top, up and right', TOP, [JOG_FULL_PX, -JOG_FULL_PX]],
    ['bottom, down and left', { y: 300, z: TOP.z }, [-JOG_FULL_PX, JOG_FULL_PX]],
  ] as const) {
    it(`the hat's Look held at the room's ${where}, let go every 0.4 s for 4 s: each rests with a front an eighth in, and the yaw still turns`, () => {
      const m = mount(freeSceneOf({ frame }));
      m.at(from);
      // (held, the view may stand in the rubber band past where it rests: CHALLENGE-1 N2, a known limit)
      for (let k = 0; k < 10; k++) {
        expect(m.fc().lookStart()).toBe(true);
        m.fc().lookAim(aim[0], aim[1]);
        m.run(HELD / 10);
        const rest = m.stop('lookStop')!;
        m.frames.tick(SPRING_MS);
        expect(m.pose()).toEqual(rest);
        expect(m.holds(), `let go ${k + 1}`).toBe(true);
        expect(m.shows(), `let go ${k + 1}: the rule's eighth in`).toBe(true);
      }
      expect(Math.abs(m.pose().yaw)).toBeGreaterThan(5 * DEG);
      m.unmount();
    });
  }

  it('a scene Look dragged to the frame\'s corner from the room\'s top rests with a front an eighth in', () => {
    const m = mount(freeSceneOf({ frame }));
    m.at(TOP);
    const rest = sceneLook(m, 1, -0.45 * frame.width, 0.45 * frame.height);
    expect(rest.pitch).toBeLessThan(0);
    expect(m.holds()).toBe(true);
    expect(m.shows()).toBe(true);
    m.unmount();
  });

  /** How far the frame at `p` is turned from the wall (wallAway). */
  const away = (m: ReturnType<typeof mount>, p: Pose) => wallAway(withPose(m.scene.base, p), m.scene.wall);

  it('from a frame that shows no front, a Look up and round turns it no further from the wall; one back toward it brings a front in', () => {
    const m = mount(freeSceneOf({ frame }));
    const bare = m.at({ ...TOP, yaw: -30 * DEG, pitch: -28 * DEG });
    expect(m.atEdge()).toBe(false);
    // up and further left: the drag carries the world right and down
    const rest = sceneLook(m, 1, 0.3 * frame.width, 0.3 * frame.height);
    expect(away(m, rest)).toBeLessThanOrEqual(away(m, bare) + 1e-9);
    sceneLook(m, 2, -0.45 * frame.width, -0.45 * frame.height);
    expect(m.atEdge()).toBe(true);
    m.unmount();
  });

  it('from a frame that shows no front, the hat\'s Look held up and left turns it no further from the wall, and held down and right brings a front in', () => {
    const m = mount(freeSceneOf({ frame }));
    const bare = m.at({ ...TOP, yaw: -30 * DEG, pitch: -28 * DEG });
    expect(m.atEdge()).toBe(false);
    expect(m.fc().lookStart()).toBe(true);
    m.fc().lookAim(-JOG_FULL_PX, -JOG_FULL_PX);
    m.run(60);
    const held = m.stop('lookStop')!;
    m.frames.tick(SPRING_MS);
    expect(m.pose()).toEqual(held);
    expect(away(m, held)).toBeLessThanOrEqual(away(m, bare) + 1e-9);
    expect(m.fc().lookStart()).toBe(true);
    m.fc().lookAim(JOG_FULL_PX, JOG_FULL_PX);
    m.run(HELD);
    m.stop('lookStop');
    m.frames.tick(SPRING_MS);
    expect(m.atEdge()).toBe(true);
    m.unmount();
  });
});

describe.each([
  ['1536x730', DESKTOP],
  ['870x475', FOLD_OPEN],
  ['443x558', { width: 443, height: 558 }],
])('NAV-EMPTY at %s: a level Look round is the cone\'s alone, as before', (_name, frame) => {
  it('the cone a Look takes from the room\'s top carries the pitch cap worked out there (its rubber band starts at it)', () => {
    const m = mount(freeSceneOf({ frame }));
    const start = m.at(TOP);
    const cone = lookCone(m.scene, start, null, () => {});
    expect(cone.pitch?.lo).toBeDefined();
    expect(cone.pitch).toEqual(pitchCap(withPose(m.scene.base, start), m.scene.wall));
    m.unmount();
  });

  it('at the framing, from the wall\'s first cabinet, a Look round past the wall\'s end rests at the cone\'s soft limit', () => {
    const m = mount(freeSceneOf({ frame }));
    const start = m.at({ x: (m.scene.wall.cabinets[0].leftMm + m.scene.wall.cabinets[0].rightMm) / 2 });
    const cone = lookCone(m.scene, start, null, () => {});
    // from the frame's left edge to its right: the drag carries the world right, so the eye turns left past the end
    const y = frame.height / 2;
    act(() => m.fc().press({ pointerId: 1, clientX: 10, clientY: y, button: 2 }, { x: 10, y }));
    act(() => m.fc().drag(1, { x: frame.width - 10, y }, 'x'));
    act(() => {
      m.fc().release(1, true);
    });
    m.frames.tick(SPRING_MS);
    expect(m.pose().yaw).toBeCloseTo(-(cone.left ?? cone).soft, 9);
    expect(m.pose().pitch).toBe(start.pitch);
    m.unmount();
  });
});

describe.each([
  ['desk top', DESKTOP, 2388.4, [[190, 352], [43, 134], [538, -122], [-183, 214]]],
  ['desk bottom', DESKTOP, 300, [[198, -247], [-109, -244]]],
  ['cover top', { width: 443, height: 558 }, 2388.4, [[55, -188], [176, 144], [-140, 183]]],
  ['phone bottom', { width: 412, height: 915 }, 300, [[52, -142], [-96, 304], [7, -161], [-163, -39], [-100, -220], [-67, -193]]],
] as const)('NAV-EMPTY, %s: a Look up or down and round rests with a front an eighth in wherever its yaw looking level holds one there', (_name, frame, y, steps) => {
  it('after every Look', () => {
    const m = mount(freeSceneOf({ frame }));
    m.at({ y });
    steps.forEach(([dx, dy], k) => {
      const rest = sceneLook(m, k + 1, dx, dy);
      if (m.shows({ ...rest, pitch: 0 })) expect(m.shows(rest), `after Look ${k + 1} (${dx}, ${dy})`).toBe(true);
    });
    m.unmount();
  });
});

describe.each([
  ['desk top (fuzz seq 50)', DESKTOP, 2388.4, [[220, 13], [404, 26], [-501, 159], [664, 73], [244, 294], [-448, 212]]],
  ['desk bottom (fuzz seq 17)', DESKTOP, 300, [[200, 18], [-510, -136], [-491, -333], [320, -97], [570, -360], [-406, -225]]],
  ['open top (fuzz seq 50)', FOLD_OPEN, 2388.4, [[124, 8], [229, 17], [-284, 104], [376, 48], [138, 191], [-253, 138]]],
  ['phone top (fuzz seq 34)', { width: 412, height: 915 }, 2388.4, [[56, -397], [127, 405], [4, 233], [-191, 405], [8, 442]]],
] as const)('NAV-EMPTY LOOK-HOLE (CHALLENGE-1): scene Looks alone never leave a frame with no front, %s', (_name, frame, y, steps) => {
  it('a front is in the frame after every Look', () => {
    const m = mount(freeSceneOf({ frame }));
    m.at({ y });
    expect(m.atEdge()).toBe(true);
    steps.forEach(([dx, dy], k) => {
      sceneLook(m, k + 1, dx, dy);
      expect(m.atEdge(), `after Look ${k + 1} (${dx}, ${dy})`).toBe(true);
      expect(m.holds(), `after Look ${k + 1} (${dx}, ${dy}): figures in the frame`).toBe(true);
    });
    m.unmount();
  });
});

const PAIR_WALL = wallLayout([IKEA_DETOLF, IKEA_DETOLF]);
const ONE_WALL = wallLayout([IKEA_KLINGSBO]);
const COVER = { width: 443, height: 558 };
/** The orb's tilt at the source's caps (NAV-LOGPOSE): 12 deg round, 8 deg up or down. */
const TILT_YAW = 12 * DEG;
const TILT_PITCH = 8 * DEG;
/** The same pose to 1e-9 (a tilt held where its fold then rests, not in the band past it). */
const samePose = (a: Pose, b: Pose) => (['x', 'y', 'z', 'yaw', 'pitch'] as const).every((k) => Math.abs(a[k] - b[k]) < 1e-9);

describe.each([
  ['a pair of cabinets at 870x475', PAIR_WALL, FOLD_OPEN],
  ['one cabinet at 870x475', ONE_WALL, FOLD_OPEN],
  ['a pair of cabinets at 443x558', PAIR_WALL, COVER],
  ['the 6-cabinet wall at 443x558', undefined, COVER],
] as const)('NAV-EMPTY (CHALLENGE r0-1124 B1), %s: the orb\'s tilt, held and folded, keeps the wall as the other Looks do', (_name, wall, frame) => {
  for (const [end, y, up] of [
    ['top', TOP.y, -1],
    ['bottom', 300, 1],
  ] as const) {
    for (const side of [-1, 1]) {
      it(`at the room's ${end}, tilted ${side < 0 ? 'left' : 'right'} toward the ${end === 'top' ? 'ceiling' : 'floor'} and folded 5 times, then the rail back 3 s: a front in every frame where its yaw looking level has one`, () => {
        const m = mount(freeSceneOf({ wall, frame }));
        m.at({ y });
        expect(m.atEdge()).toBe(true);
        /** Where the yaw drawn looking level holds a front, the frame drawn does too (the yaw cone itself is N3's). */
        const kept = (what: string, p: Pose = m.pose()) => {
          if (m.atEdge({ ...p, pitch: 0 })) expect(m.atEdge(p), `${what}: yaw ${p.yaw / DEG}, pitch ${p.pitch / DEG}`).toBe(true);
        };
        expect(m.fc().tiltSet(0, 0)).toBe(false); // hold(): a new neutral
        for (let k = 0; k < 5; k++) {
          expect(m.fc().tiltSet(side * TILT_YAW, up * TILT_PITCH)).toBe(true);
          const held = m.pose();
          act(() => {
            m.fc().tiltFold();
          });
          m.frames.tick(SPRING_MS);
          m.frames.tick(16);
          expect(m.fc().tiltSet(0, 0)).toBe(false);
          kept(`tilt ${k + 1} folded`);
          // held where it rests (not in the band past it: CHALLENGE-1 N2, a known limit for every Look), it drew a front
          if (samePose(held, m.pose())) kept(`tilt ${k + 1} held`, held);
        }
        expect(m.fc().depthStart(-1)).toBe(true);
        m.run(188, () => kept('rail back'));
        m.stop('depthStop');
        m.unmount();
      });
    }
  }
});

describe.each([
  ['1536x730', DESKTOP],
  ['870x475', FOLD_OPEN],
])('NAV-EMPTY (CHALLENGE r0-1124 S1) at %s: a small Look from a frame pitched off the wall moves about as far as asked, no jump', (_name, frame) => {
  for (const startPitch of [-30, -20]) {
    it(`from the room's top pitched ${startPitch} degrees (no front, though its yaw looking level has one): 12 px away from the wall stays put, 12 px toward it turns under 2 degrees`, () => {
      const m = mount(freeSceneOf({ frame }));
      const start = m.at({ ...TOP, pitch: startPitch * DEG });
      expect(m.atEdge()).toBe(false);
      expect(m.atEdge({ ...start, pitch: 0 })).toBe(true);
      // a drag grabs the scene: 12 px down looks up (away), 12 px up looks down (toward)
      const away = sceneLook(m, 1, 12, 12);
      expect(Math.abs(away.pitch - start.pitch)).toBeLessThan(0.5 * DEG);
      const toward = sceneLook(m, 2, 0, -12);
      expect(toward.pitch).toBeGreaterThan(away.pitch);
      expect(toward.pitch - away.pitch).toBeLessThan(2 * DEG);
      m.unmount();
    });
  }
});
