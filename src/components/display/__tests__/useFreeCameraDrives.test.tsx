import { describe, it, expect, afterEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/preact';
import * as depth from '../caseDepth';
import * as camera from '../caseCamera';
import { EYE_MARGIN_MM, JOG_FULL_PX, poseOf, withPose, type Pose } from '../casePose';
import { SCENE_CEILING_VIEWPORTS, projector } from '../caseBudget';
import { capSpanMm, frameSpanMm, type Box } from '../caseFraming';
import { DRAWN_CABINETS_LIMIT, figureTexelScale, freeTexelScale, type CullView } from '../caseCull';
import { REST_RENDER_MS, REST_SLOP, STEP_RATIO, STEP_RENDER_MS, restShiftPx, useFreeCamera, type FreeScene } from '../useFreeCamera';
import { COVER, COVER_PX, KLINGSBO_WALL, LONG_WALL, freeDom, freeSceneOf, handFrames } from './freeDrivesScene';

// NAV-DEPTH-2 (Ross 11-13): the hat (the bottom-centre button's jog) and the depth rocker are two drives of one eye, held
// at once: each frame the hat walks the eye, then the depth dollies it along its horizontal heading (dollyStep, through
// the jog's own rules and the scene's GPU budget), and the pose is written once. A finger on the scene waits for both;
// the window losing focus or the page hidden stops both where they are.

vi.mock('../caseDepth', async (importOriginal) => {
  const real = await importOriginal<typeof import('../caseDepth')>();
  return { ...real, dollyStep: vi.fn(real.dollyStep) };
});
const dollyStep = vi.mocked(depth.dollyStep);
/**
 * NAV-DOLLY: the scene fits the ceiling at every depth (sceneFit), so the dolly's budget is a safety net. A budget
 * marked `overFrom` (overAt, below) is projected as a scene nothing fits: its cost a viewport more every 100 mm the eye
 * is nearer than that z.
 */
vi.mock('../caseBudget', async (importOriginal) => {
  const real = await importOriginal<typeof import('../caseBudget')>();
  const projector: typeof real.projector = (budget) => {
    const project = real.projector(budget);
    const from = (budget as { overFrom?: number }).overFrom;
    if (from === undefined) return project;
    return (camera, unturned) => {
      const at = project(camera, unturned);
      return { ...at, vp: at.vp + Math.max(0, from - camera.z) / 100 };
    };
  };
  return { ...real, projector };
});
vi.mock('../caseCamera', async (importOriginal) => {
  const real = await importOriginal<typeof import('../caseCamera')>();
  return { ...real, cssSceneTransform: vi.fn(real.cssSceneTransform) };
});
/** Every write of the scene root's transform (useFreeCamera's write). */
const writes = vi.mocked(camera.cssSceneTransform);

const DEG = Math.PI / 180;

afterEach(() => {
  vi.restoreAllMocks();
  dollyStep.mockClear();
  writes.mockClear();
});

/** The hook at `scene`, its DOM, frames by hand, and what it wrote. */
function mount(scene: FreeScene = freeSceneOf(), clock = false) {
  const frames = handFrames(1000, clock);
  const dom = freeDom();
  const ref = { current: scene };
  let renders = 0;
  const hook = renderHook(() => useFreeCamera(ref, dom, { current: null }, () => renders++));
  const fc = () => hook.result.current;
  /** The pose drawn now (the framing's while none is held). */
  const pose = (): Pose => poseOf(hook.result.current.camera(ref.current.base));
  const run = (n: number, ms = 16, each?: () => void) => {
    for (let i = 0; i < n; i++) {
      frames.tick(ms);
      each?.();
    }
  };
  return { ref, dom, frames, fc, pose, run, renders: () => renders, unmount: hook.unmount };
}

/** `scene`, its budget one nothing fits nearer than z = `from` (the mock above). */
const overAt = (scene: FreeScene, from: number): FreeScene => ({ ...scene, budget: { ...scene.budget, overFrom: from } as FreeScene['budget'] });

describe('NAV-DEPTH-2: the hat and the depth drive the eye at the same time', () => {
  it('hat and depth held 30 frames move both x and z; the hat alone moves x only, the depth alone z only', () => {
    const both = mount();
    const p0 = both.pose();
    expect(both.fc().jogStart()).toBe(true);
    expect(both.fc().depthStart(1)).toBe(true);
    both.fc().jogAim(JOG_FULL_PX, 0);
    both.run(1);
    // each frame both drives move the eye, and the pose is written once
    let before = writes.mock.calls.length;
    both.run(30, 16, () => {
      expect(writes.mock.calls.length).toBe(before + 1);
      before = writes.mock.calls.length;
    });
    const p1 = both.pose();
    expect(both.dom.rootEl.style.transform).toBe(camera.cssSceneTransform(withPose(both.ref.current.base, p1), both.ref.current.s, both.ref.current.reach));
    expect(p1.x).toBeGreaterThan(p0.x + 100);
    expect(p1.z).toBeLessThan(p0.z - 100);
    expect([p1.yaw, p1.pitch]).toEqual([p0.yaw, p0.pitch]);
    both.unmount();

    const hat = mount();
    hat.fc().jogStart();
    hat.fc().jogAim(JOG_FULL_PX, 0);
    hat.run(31);
    // both runs reach the wall's right end (jogOk); the hat at the nearer depth in finer steps, so closer to it (B1 pins
    // the joined hat's step)
    const right = hat.ref.current.wall.rightMm;
    expect(hat.pose().x).toBeLessThanOrEqual(right);
    expect(p1.x).toBeLessThanOrEqual(right);
    expect(p1.x).toBeGreaterThan(hat.pose().x);
    expect(hat.pose().z).toBe(p0.z);
    hat.unmount();

    const dep = mount();
    dep.fc().depthStart(1);
    dep.run(31);
    expect(dep.pose().x).toBe(p0.x);
    expect(dep.pose().z).toBeLessThan(p0.z - 100);
    expect(dep.dom.hostEl.dataset.gesture).toBe('depth');
    dep.unmount();
  });

  it('back (r < 0) retreats; inside the dead zone nothing moves; depthRate changes the reach of a running drive only', () => {
    const m = mount();
    const p0 = m.pose();
    m.fc().depthRate(1);
    m.run(5);
    expect(m.fc().live()).toBe(false);
    expect(m.fc().depthStart(0.05)).toBe(true);
    m.run(10);
    expect(m.pose()).toEqual(p0);
    expect(m.fc().live()).toBe(true);
    m.fc().depthRate(-1);
    m.run(10);
    expect(m.pose().z).toBeGreaterThan(p0.z);
    const back = m.pose().z;
    m.fc().depthRate(0.5);
    m.run(10);
    expect(m.pose().z).toBeLessThan(back);
  });

  it('depthStop leaves the hat running; jogStop leaves the depth running; the last stop holds the pose and returns it', () => {
    const m = mount();
    m.fc().jogStart();
    m.fc().depthStart(1);
    m.fc().jogAim(JOG_FULL_PX, 0);
    m.run(11);
    let left: Pose | null = poseOf(m.ref.current.base);
    act(() => {
      left = m.fc().depthStop();
    });
    // another drive still moves the eye: its own stop returns the pose
    expect(left).toBeNull();
    expect(m.fc().depthStop()).toBeNull();
    expect(m.dom.hostEl.dataset.gesture).toBe('jog');
    const a = m.pose();
    m.run(10);
    expect(m.pose().x).toBeGreaterThan(a.x);
    expect(m.pose().z).toBe(a.z);

    m.fc().depthStart(1);
    m.run(1);
    act(() => {
      left = m.fc().jogStop();
    });
    expect(left).toBeNull();
    expect(m.fc().jogStop()).toBeNull();
    expect(m.dom.hostEl.dataset.gesture).toBe('depth');
    const b = m.pose();
    m.run(10);
    expect(m.pose().x).toBe(b.x);
    expect(m.pose().z).toBeLessThan(b.z);
    // the hat's thumb moving after its lift steers nothing
    m.fc().jogAim(-JOG_FULL_PX, 0);
    m.run(5);
    expect(m.pose().x).toBe(b.x);

    act(() => {
      left = m.fc().depthStop();
    });
    const c = m.pose();
    expect(left).toEqual(c);
    expect(m.fc().held()).toEqual(c);
    expect(m.fc().live()).toBe(false);
    expect(m.dom.hostEl.dataset.gesture).toBeUndefined();
    expect(m.frames.pending()).toBe(0);
    m.run(10);
    expect(m.pose()).toEqual(c);
  });

  it('a second start of a running drive is refused; a hat joining a depth drive starts from where the depth has got', () => {
    const m = mount();
    expect(m.fc().depthStart(1)).toBe(true);
    expect(m.fc().depthStart(1)).toBe(false);
    m.run(11);
    const at = m.pose();
    expect(m.fc().jogStart()).toBe(true);
    expect(m.fc().jogStart()).toBe(false);
    expect(m.dom.hostEl.dataset.gesture).toBe('jog');
    // the hat's first frame only takes the time: the depth alone moves it
    m.fc().jogAim(JOG_FULL_PX, 0);
    m.run(1);
    expect(m.pose().x).toBe(at.x);
    m.run(1);
    expect(m.pose().x).toBeGreaterThan(at.x);
  });

  it('B1: a hat joined to a depth drive walks at the depth the eye is at now: after the depth closes in, as a fresh hat there (within 25 %)', () => {
    const scene = freeSceneOf({ figures: 0 });
    const m = mount(scene);
    m.fc().jogStart();
    m.fc().depthStart(1);
    m.run(121);
    const near = m.pose();
    expect(poseOf(scene.base).z - near.z).toBeGreaterThan(1000);
    m.fc().depthStop();
    m.fc().jogAim(JOG_FULL_PX, 0);
    m.run(1);
    const a0 = m.pose().x;
    m.run(5);
    const joined = (m.pose().x - a0) / 5;
    m.unmount();

    const f = mount(scene);
    f.fc().hold(near);
    f.fc().jogStart();
    f.fc().jogAim(JOG_FULL_PX, 0);
    f.run(2);
    const b0 = f.pose().x;
    f.run(5);
    const fresh = (f.pose().x - b0) / 5;
    expect(fresh).toBeGreaterThan(0);
    expect(joined / fresh).toBeLessThan(1.25);
    expect(joined / fresh).toBeGreaterThan(0.8);
  });

  it('blur stops every drive and holds the pose: no drift after', () => {
    const m = mount();
    m.fc().jogStart();
    m.fc().depthStart(1);
    m.fc().jogAim(JOG_FULL_PX, 0);
    m.run(11);
    act(() => {
      window.dispatchEvent(new Event('blur'));
    });
    const at = m.pose();
    expect(m.fc().live()).toBe(false);
    expect(m.fc().held()).toEqual(at);
    expect(m.dom.hostEl.dataset.gesture).toBeUndefined();
    m.run(30);
    expect(m.pose()).toEqual(at);
    // the first lift after the halt returns where it held (CabinetScene sets the focus from it), once; the rocker moving
    // finds nothing to steer
    let left: Pose | null = null;
    act(() => {
      left = m.fc().jogStop();
    });
    expect(left).toEqual(at);
    m.fc().depthRate(1);
    expect(m.fc().depthStop()).toBeNull();
    expect(m.fc().jogStop()).toBeNull();
    m.run(5);
    expect(m.pose()).toEqual(at);
  });

  it('B2: blur mid hat-only jog: the eye holds, and the lift returns the halted pose once (the focus follows it)', () => {
    const m = mount();
    m.fc().jogStart();
    m.fc().jogAim(JOG_FULL_PX, 0);
    m.run(11);
    act(() => void window.dispatchEvent(new Event('blur')));
    const at = m.pose();
    expect(at.x).toBeGreaterThan(poseOf(m.ref.current.base).x);
    m.run(5);
    expect(m.pose()).toEqual(at);
    // the depth was not running: its stop has nothing to return
    expect(m.fc().depthStop()).toBeNull();
    let left: Pose | null = null;
    act(() => {
      left = m.fc().jogStop();
    });
    expect(left).toEqual(at);
    expect(m.fc().jogStop()).toBeNull();
  });

  it('B2: a halted depth drive\'s stop returns the pose once; a drive begun after a halt forgets it', () => {
    const m = mount();
    m.fc().depthStart(1);
    m.run(6);
    act(() => void window.dispatchEvent(new Event('blur')));
    const at = m.pose();
    expect(m.fc().jogStop()).toBeNull();
    expect(m.fc().depthStop()).toEqual(at);
    expect(m.fc().depthStop()).toBeNull();

    // halted again, then a new drive: the old halt is no lift's to return
    m.fc().depthStart(1);
    m.run(3);
    act(() => void window.dispatchEvent(new Event('blur')));
    expect(m.fc().jogStart()).toBe(true);
    m.fc().jogAim(JOG_FULL_PX, 0);
    m.run(4);
    expect(m.fc().depthStop()).toBeNull();
    const now = m.pose();
    let left: Pose | null = null;
    act(() => {
      left = m.fc().jogStop();
    });
    expect(left).toEqual(now);
  });

  describe('round 2: the halted pose goes back to a lift only while the eye still stands there', () => {
    /** A hat-only jog halted by a blur: the hook, and where it held the eye. */
    const halted = () => {
      const m = mount();
      m.fc().jogStart();
      m.fc().jogAim(JOG_FULL_PX, 0);
      m.run(20);
      act(() => void window.dispatchEvent(new Event('blur')));
      return { m, at: m.pose() };
    };
    const lift = (m: ReturnType<typeof mount>) => {
      let left: Pose | null = poseOf(m.ref.current.base);
      act(() => {
        left = m.fc().jogStop();
      });
      return left;
    };

    it('a press that never became a drag left the eye where it was: the lift still gets the pose', () => {
      const { m, at } = halted();
      act(() => m.fc().press({ pointerId: 5, clientX: 400, clientY: 200, button: 0 }, { x: 400, y: 200 }));
      act(() => void m.fc().release(5, true));
      expect(lift(m)).toEqual(at);
    });

    it('a swipe walked the eye on: the lift gets nothing (the swipe set its own focus)', () => {
      const { m, at } = halted();
      act(() => m.fc().press({ pointerId: 5, clientX: 400, clientY: 200, button: 0 }, { x: 400, y: 200 }));
      for (const x of [380, 340, 300, 260, 220]) {
        act(() => m.fc().drag(5, { x, y: 200 }, 'x'));
        m.run(1);
      }
      act(() => void m.fc().release(5, true));
      expect(m.pose().x).not.toBe(at.x);
      expect(lift(m)).toBeNull();
    });

    it('a swipe still under the finger at the lift: nothing', () => {
      const { m } = halted();
      act(() => m.fc().press({ pointerId: 5, clientX: 400, clientY: 200, button: 0 }, { x: 400, y: 200 }));
      act(() => m.fc().drag(5, { x: 300, y: 200 }, 'x'));
      expect(lift(m)).toBeNull();
    });

    it('Reset view (hold(null), the framing) or another pose held: nothing; the same pose held again: the pose', () => {
      const reset = halted();
      reset.m.fc().hold(null);
      expect(lift(reset.m)).toBeNull();
      const other = halted();
      other.m.fc().hold({ ...other.at, x: other.at.x - 300 });
      expect(lift(other.m)).toBeNull();
      const same = halted();
      same.m.fc().hold({ ...same.at });
      expect(lift(same.m)).toEqual(same.at);
    });

    it('a look turned the eye (lifted past its soft limit, easing back, and once it rests): nothing', () => {
      for (const wait of [0, 2000]) {
        const { m } = halted();
        act(() => m.fc().press({ pointerId: 1, clientX: 400, clientY: 200, button: 2 }, { x: 400, y: 200 }));
        act(() => m.fc().drag(1, { x: 860, y: 200 }, 'x'));
        act(() => void m.fc().release(1, true));
        m.run(wait / 16);
        expect(m.pose().yaw).not.toBe(0);
        expect(lift(m)).toBeNull();
      }
    });

    it('a drive begun after the halt ends with its own lift: the halted hat\'s late lift then gets nothing', () => {
      const { m, at } = halted();
      expect(m.fc().depthStart(0.05)).toBe(true);
      m.run(3);
      expect(m.fc().depthStop()).toEqual(at);
      expect(lift(m)).toBeNull();
    });

    it('a second blur leaves it as it was (one pose, then nothing); unmounted, nothing', () => {
      const twice = halted();
      act(() => void window.dispatchEvent(new Event('blur')));
      expect(lift(twice.m)).toEqual(twice.at);
      expect(lift(twice.m)).toBeNull();
      const gone = halted();
      const fc = gone.m.fc();
      gone.m.unmount();
      let left: Pose | null = gone.at;
      act(() => {
        left = fc.jogStop();
      });
      expect(left).toBeNull();
    });
  });

  it('N1: visibilitychange to hidden stops every drive and holds the pose (no drift after); to visible it stops nothing', () => {
    const state = (v: 'hidden' | 'visible') => Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v });
    try {
      const m = mount();
      m.fc().depthStart(-1);
      m.fc().jogStart();
      m.fc().jogAim(0, -JOG_FULL_PX);
      m.run(11);
      state('visible');
      act(() => void document.dispatchEvent(new Event('visibilitychange')));
      expect(m.fc().live()).toBe(true);
      state('hidden');
      act(() => void document.dispatchEvent(new Event('visibilitychange')));
      const at = m.pose();
      expect(m.fc().live()).toBe(false);
      expect(m.fc().held()).toEqual(at);
      m.run(30);
      expect(m.pose()).toEqual(at);
    } finally {
      delete (document as unknown as Record<string, unknown>).visibilityState;
    }
  });

  it('with no drive running, blur and a hidden page change nothing; unmounted, they are not heard (a drive the late target starts runs on)', () => {
    const hide = Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    try {
      const m = mount();
      const before = m.renders();
      act(() => {
        window.dispatchEvent(new Event('blur'));
        hide.dispatchEvent(new Event('visibilitychange'));
      });
      expect(m.renders()).toBe(before);
      expect(m.fc().held()).toBeNull();
      expect(m.fc().jogStop()).toBeNull();
      m.fc().depthStart(1);
      m.run(3);
      const fc = m.fc();
      m.unmount();
      expect(m.frames.pending()).toBe(0);
      // a withdrawn target's late start (N2, NAV-DEPTH-3) runs a drive no listener may stop
      fc.depthStart(1);
      m.run(1);
      window.dispatchEvent(new Event('blur'));
      expect(fc.live()).toBe(true);
      document.dispatchEvent(new Event('visibilitychange'));
      expect(fc.live()).toBe(true);
      fc.depthStop();
    } finally {
      delete (document as unknown as Record<string, unknown>).visibilityState;
    }
  });

  it('a press on the scene while any drive runs is ignored (no gesture of its own); a drive is refused while a finger owns the scene', () => {
    const m = mount();
    m.fc().depthStart(1);
    m.run(3);
    act(() => m.fc().press({ pointerId: 7, clientX: 400, clientY: 200, button: 0 }, { x: 400, y: 200 }));
    act(() => m.fc().drag(7, { x: 300, y: 200 }, 'x'));
    expect(m.dom.hostEl.dataset.gesture).toBe('depth');
    const a = m.pose();
    m.run(5);
    // only the depth moved it
    expect(m.pose().x).toBe(a.x);
    expect(m.fc().release(7, true)).toBeNull();
    m.fc().depthStop();

    // a finger down first owns the scene: neither drive starts
    act(() => m.fc().press({ pointerId: 8, clientX: 400, clientY: 200, button: 0 }, { x: 400, y: 200 }));
    expect(m.fc().depthStart(1)).toBe(false);
    expect(m.fc().jogStart()).toBe(false);
    m.fc().release(8, true);
    expect(m.fc().depthStart(1)).toBe(true);
  });

  it('a depth drive started while a look eases back starts from where it is drawn, easing to front (NAV-1127 N4) and dollying straight ahead (NAV-LOOKDRIVE: no jump)', () => {
    // (the ease is timed on the frames' clock here)
    const m = mount(freeSceneOf(), true);
    const p0 = m.pose();
    act(() => m.fc().press({ pointerId: 1, clientX: 400, clientY: 200, button: 2 }, { x: 400, y: 200 }));
    // a right drag looks at once: far right, past the soft limit, then let go: it eases back
    act(() => m.fc().drag(1, { x: 860, y: 200 }, 'x'));
    act(() => {
      m.fc().release(1, true);
    });
    const rest = m.fc().held()!;
    expect(rest.yaw).not.toBe(0);
    const shown = m.pose().yaw;
    expect(Math.abs(shown)).toBeGreaterThan(Math.abs(rest.yaw));
    expect(m.fc().depthStart(1)).toBe(true);
    // the eye is drawn where the ease had it, and eases to front under the drive, SPRING_MS from the start
    expect(m.pose().yaw).toBe(shown);
    m.run(11);
    expect(Math.abs(m.pose().yaw)).toBeGreaterThan(0);
    expect(Math.abs(m.pose().yaw)).toBeLessThan(Math.abs(shown));
    m.run(2);
    const p = m.pose();
    expect([p.yaw, p.pitch]).toEqual([0, 0]);
    // along the front axis from the first frame: never sideways
    expect(p.z).toBeLessThan(p0.z);
    expect(p.x).toBeCloseTo(p0.x, 6);
  });
});

describe('NAV-DEPTH-2: the depth drive keeps to the GPU budget, carrying the cost from frame to frame', () => {
  const v0s = () => dollyStep.mock.calls.map((c) => c[4]);

  it('v0 is carried while the scene and pose stand; dropped (undefined) on the next dollyStep after a resize', () => {
    const m = mount(freeSceneOf({ figures: 120 }));
    m.fc().depthStart(1);
    m.run(4);
    // the first frame only takes the time; the first dolly asks the cost itself; then the cost is carried
    expect(v0s()[0]).toBeUndefined();
    expect(v0s().slice(1).every((v) => typeof v === 'number' && Number.isFinite(v))).toBe(true);
    expect(v0s().length).toBe(3);
    m.ref.current = freeSceneOf({ figures: 120, frame: { width: 412, height: 780 } });
    m.run(2);
    expect(v0s()[3]).toBeUndefined();
    expect(typeof v0s()[4]).toBe('number');
  });

  it('v0 is dropped after a scene change (a new render: a new budget), however alike, and after the hat moved the eye this frame', () => {
    const m = mount(freeSceneOf({ figures: 120 }));
    m.fc().depthStart(1);
    m.run(3);
    expect(typeof v0s()[1]).toBe('number');
    m.ref.current = { ...m.ref.current, budget: { ...m.ref.current.budget } };
    m.run(2);
    expect(v0s()[2]).toBeUndefined();
    expect(typeof v0s()[3]).toBe('number');
    // the hat walks the eye before the dolly: the cost carried was the old place's
    m.fc().jogStart();
    m.fc().jogAim(JOG_FULL_PX, 0);
    m.run(1);
    expect(typeof v0s()[4]).toBe('number');
    const x = m.pose().x;
    m.run(3);
    expect(m.pose().x).toBeGreaterThan(x);
    expect(v0s().slice(5)).toEqual([undefined, undefined, undefined]);
  });

  it('the dolly gets the jog\'s rules: the scene\'s room and boxes, an ok, and a budget projected at the scene\'s px per mm (its unturned camera)', () => {
    const m = mount(freeSceneOf({ figures: 120 }));
    m.fc().depthStart(1);
    m.run(2);
    const [pose, r, dt, scene] = dollyStep.mock.calls[0];
    expect(r).toBe(1);
    expect(dt).toBe(16);
    expect(scene.space).toBe(m.ref.current.space);
    expect(scene.boxes).toBe(m.ref.current.boxes);
    expect(scene.ok).toBeTypeOf('function');
    const project = projector(m.ref.current.budget);
    const at: [number, number, number] = [pose.x, pose.y, pose.z - 500];
    expect(scene.vp!(at)).toBe(project(withPose(m.ref.current.base, { ...pose, x: at[0], y: at[1], z: at[2] })).vp);
  });

  it('turned, the budget is projected at the px per mm held from where the turn left yaw 0 (the camera the scene renders with)', () => {
    const m = mount(freeSceneOf({ figures: 120 }));
    const p0 = m.pose();
    act(() => m.fc().press({ pointerId: 1, clientX: 400, clientY: 200, button: 2 }, { x: 400, y: 200 }));
    act(() => m.fc().drag(1, { x: 600, y: 200 }, 'x'));
    act(() => {
      m.fc().release(1, true);
    });
    m.fc().hold(m.fc().held());
    const turned = m.fc().held()!;
    expect(turned.yaw).not.toBe(0);
    const unturned = m.fc().unturned(m.ref.current.base)!;
    expect(unturned.yaw ?? 0).toBe(0);
    expect([unturned.x, unturned.z]).toEqual([p0.x, p0.z]);
    // NAV-1127 R2: turned, the depth goes along the turn only under a held Look (alone it faces front first: N4)
    m.fc().lookStart();
    m.fc().depthStart(1);
    m.run(2);
    const [pose, , , scene] = dollyStep.mock.calls[0];
    const project = projector(m.ref.current.budget);
    const at: [number, number, number] = [pose.x + 200, pose.y, pose.z - 900];
    const camera = withPose(m.ref.current.base, { ...pose, x: at[0], y: at[1], z: at[2] });
    expect(scene.vp!(at)).toBe(project(camera, unturned).vp);
    expect(scene.vp!(at)).not.toBe(project(camera).vp);
  });

  describe('NAV-DOLLY (Ross 11-22): the scene coarsens to fit, so the budget never stops the walk in short of the shelves', () => {
    const grown = (b: Box, p: Pose) =>
      p.x > b.x0 - EYE_MARGIN_MM && p.x < b.x1 + EYE_MARGIN_MM && p.y > b.y0 - EYE_MARGIN_MM && p.y < b.y1 + EYE_MARGIN_MM && p.z > b.z0 - EYE_MARGIN_MM && p.z < b.z1 + EYE_MARGIN_MM;
    const SCENES: Record<string, () => FreeScene> = {
      '622 real figures on 7 KLINGSBOs, the cover': () => freeSceneOf({ wall: KLINGSBO_WALL, frame: COVER, viewportPx: COVER_PX, figures: 622, real: true }),
      '622 stand-ins on the mixed wall, a small screen': () => freeSceneOf({ figures: 622, viewportPx: 180_000 }),
    };
    for (const [name, sceneOf] of Object.entries(SCENES)) {
      for (const [ms, dy] of [
        [16, 0],
        [16, -100],
        [16, -200],
        [8, -200],
        [50, -200],
      ]) {
        it(`${name}, held at r = 1 for 4 s of ${ms} ms frames, the eye ${dy} mm off the framing's height: it reaches the shelves' margin, the cost never over the ceiling`, () => {
          const scene = sceneOf();
          const project = projector(scene.budget);
          const vpAt = (p: Pose) => project(withPose(scene.base, p)).vp;
          const m = mount(scene);
          const p0 = poseOf(scene.base);
          m.fc().hold({ ...p0, y: p0.y + dy });
          expect(vpAt(m.pose())).toBeLessThanOrEqual(SCENE_CEILING_VIEWPORTS);
          m.fc().depthStart(1);
          let worst = 0;
          m.run(Math.ceil(4000 / ms), ms, () => {
            const p = m.pose();
            worst = Math.max(worst, vpAt(p));
            for (const b of scene.boxes) expect(grown(b, p)).toBe(false);
          });
          expect(worst).toBeLessThanOrEqual(SCENE_CEILING_VIEWPORTS);
          // the room (the furniture's margin), not the budget, stopped it: where a dolly with no budget ends
          let free: Pose = { ...p0, y: p0.y + dy };
          for (let i = 0; i < Math.ceil(4000 / ms); i++) free = depth.dolly(free, 1, ms, { space: scene.space, boxes: scene.boxes });
          const margin = Math.max(...scene.boxes.map((b) => b.z1)) + EYE_MARGIN_MM;
          expect(free.z).toBeCloseTo(margin, 6);
          expect(m.pose().z).toBeCloseTo(margin, 6);
          expect(m.dom.hostEl.dataset.dollyHeld).toBe('room');
          // some 500 projections of 622 figures (Vitest's default is 5 s; under coverage on a loaded runner it took over 5 s)
        }, 30_000);
      }
    }

    it('data-dolly-held tells what the last depth frame met: ok while the eye moves, room at the shelves or the Classic cap, budget where the safety net holds; it stays after the lift', () => {
      const m = mount(freeSceneOf({ figures: 622 }));
      expect(m.dom.hostEl.dataset.dollyHeld).toBeUndefined();
      m.fc().depthStart(1);
      m.run(3);
      expect(m.dom.hostEl.dataset.dollyHeld).toBe('ok');
      m.run(250);
      expect(m.dom.hostEl.dataset.dollyHeld).toBe('room');
      // backing away it moves again
      m.fc().depthRate(-1);
      m.run(2);
      expect(m.dom.hostEl.dataset.dollyHeld).toBe('ok');
      m.fc().depthStop();
      expect(m.dom.hostEl.dataset.dollyHeld).toBe('ok');
      m.unmount();
      // a scene nothing fits nearer than 1.4 m: the budget holds it, short of the shelves
      const over = mount(overAt(freeSceneOf({ figures: 622 }), 1400));
      over.fc().depthStart(1);
      over.run(250);
      expect(over.pose().z).toBeGreaterThan(1000);
      expect(over.dom.hostEl.dataset.dollyHeld).toBe('budget');
      over.fc().depthStop();
      expect(over.dom.hostEl.dataset.dollyHeld).toBe('budget');
      over.unmount();
      // the Classic cap (the jog's ok) backing away on a long wall: the room's rules, not the budget
      const long = freeSceneOf({ wall: LONG_WALL, focus: 20 });
      const capped = mount(long);
      capped.fc().hold({ ...poseOf(long.base), yaw: 25 * DEG });
      capped.fc().depthStart(-1);
      capped.run(625);
      expect(capped.dom.hostEl.dataset.dollyHeld).toBe('room');
      capped.unmount();
      // the scene's host gone mid-drive (it unmounts between frames): the eye still moves, nothing is written
      const gone = mount(freeSceneOf({ figures: 0 }));
      gone.fc().depthStart(1);
      gone.run(2);
      const z = gone.pose().z;
      gone.dom.host.current = null;
      gone.fc().depthRate(-1);
      gone.run(3);
      expect(gone.pose().z).toBeGreaterThan(z);
      expect(gone.dom.hostEl.dataset.dollyHeld).toBe('ok');
    });
  });

  it('turned 25 deg and backing away 10 s on a wall longer than the case draws at once, the depth stops at the Classic cap (the jog\'s ok), where the room would let it go on', () => {
    const scene = freeSceneOf({ wall: LONG_WALL, focus: 20 });
    const start: Pose = { ...poseOf(scene.base), yaw: 25 * DEG };
    const span = Math.max(capSpanMm(LONG_WALL, DRAWN_CABINETS_LIMIT), frameSpanMm(withPose(scene.base, start), scene.fronts));
    expect(span).toBeLessThan(Infinity);
    const m = mount(scene);
    m.fc().hold(start);
    // NAV-1127 R2: turned, the depth goes along the turn only under a held Look (alone it faces front first: N4)
    m.fc().lookStart();
    m.fc().depthStart(-1);
    let worst = 0;
    m.run(625, 16, () => {
      worst = Math.max(worst, frameSpanMm(withPose(scene.base, m.pose()), scene.fronts));
      expect(worst).toBeLessThanOrEqual(span);
    });
    // it reached the cap, and the cap, not the room, held it
    expect(worst).toBeGreaterThan(span * 0.99);
    const held = m.pose();
    expect(held.z).toBeGreaterThan(start.z + 500);
    let free = start;
    for (let i = 0; i < 625; i++) free = depth.dolly(free, -1, 16, { space: scene.space, boxes: scene.boxes });
    expect(frameSpanMm(withPose(scene.base, free), scene.fronts)).toBeGreaterThan(span);
    expect(free.z).toBeGreaterThan(held.z + 50);
  });

  it('M05: the budget swapped mid-drive for a tighter one (a new render, a smaller screen): the dolly keeps to the new one, never the old projection', () => {
    const loose = freeSceneOf({ figures: 622 });
    const tight = overAt(loose, 1400);
    const project = projector(tight.budget);
    const vpAt = (p: Pose) => project(withPose(tight.base, p)).vp;
    const m = mount(loose);
    m.fc().depthStart(1);
    m.run(3);
    expect(vpAt(m.pose())).toBeLessThanOrEqual(SCENE_CEILING_VIEWPORTS);
    m.ref.current = tight;
    let worst = 0;
    m.run(125, 16, () => (worst = Math.max(worst, vpAt(m.pose()))));
    expect(worst).toBeLessThanOrEqual(SCENE_CEILING_VIEWPORTS);
    // the loose budget would have let it on past the tight ceiling
    const lone = mount(loose);
    lone.fc().depthStart(1);
    let looseWorst = 0;
    lone.run(128, 16, () => (looseWorst = Math.max(looseWorst, vpAt(lone.pose()))));
    expect(looseWorst).toBeGreaterThan(SCENE_CEILING_VIEWPORTS);
  });

  it('turned toward the wall\'s end, the depth never takes the eye farther past it than it stood (the jog\'s ok)', () => {
    const scene = freeSceneOf({ figures: 0 });
    const right = scene.wall.rightMm;
    const m = mount(scene);
    m.fc().hold({ ...poseOf(scene.base), x: right - 50, yaw: 70 * DEG });
    // NAV-1127 R2: turned, the depth goes along the turn only under a held Look (alone it faces front first: N4)
    m.fc().lookStart();
    m.fc().depthStart(1);
    m.run(60, 16, () => expect(m.pose().x).toBeLessThanOrEqual(right));
    expect(m.pose().x).toBeGreaterThan(right - 50);
    expect(depth.dolly(m.pose(), 1, 16, { space: scene.space, boxes: scene.boxes }).x).toBeGreaterThan(right);
  });

  describe('item 7: held still against a limit, the depth asks nothing more until the pose, the rate\'s sign or the scene changes', () => {
    /** Depth at r = 1 over 622 figures where nothing fits nearer than 1.4 m, 2 s: held at the ceiling. */
    const atCeiling = () => {
      const m = mount(overAt(freeSceneOf({ figures: 622 }), 1400));
      m.fc().depthStart(1);
      m.run(125);
      const held = m.pose();
      m.run(2);
      expect(m.pose()).toEqual(held);
      return { m, held };
    };
    const calls = () => dollyStep.mock.calls.length;

    it('held at the ceiling: no dolly (no projection) while nothing changes; a new reach is asked once, then held again', () => {
      const { m, held } = atCeiling();
      const n = calls();
      m.run(20);
      expect(calls()).toBe(n);
      // a weaker push the same way: asked (it is a new input), held, then not asked again
      m.fc().depthRate(0.5);
      m.run(5);
      expect(calls()).toBe(n + 1);
      // inside the dead zone it asks for nothing, so it is never a hold: asked every frame (no projection: no travel)
      m.fc().depthRate(0.05);
      m.run(5);
      expect(calls()).toBe(n + 6);
      m.fc().depthRate(1);
      m.run(5);
      expect(calls()).toBe(n + 7);
      expect(m.pose()).toEqual(held);
    });

    it('the rate turned back: asked again at once, and the eye backs away', () => {
      const { m, held } = atCeiling();
      const n = calls();
      m.fc().depthRate(-1);
      m.run(1);
      expect(calls()).toBe(n + 1);
      m.run(5);
      expect(m.pose().z).toBeGreaterThan(held.z);
    });

    it('the hat moving the eye: asked again every frame', () => {
      const { m } = atCeiling();
      const n = calls();
      m.fc().jogStart();
      m.fc().jogAim(JOG_FULL_PX, 0);
      m.run(1);
      expect(calls()).toBe(n);
      m.run(4);
      expect(calls()).toBe(n + 4);
    });

    it('a resize or a new budget is a new scene: asked again; a tighter one never lets the cost rise, a looser one lets the eye on', () => {
      const { m, held } = atCeiling();
      const n = calls();
      // the same budget, a new render: asked again (its cost asked afresh: no v0), and held as before
      m.ref.current = { ...m.ref.current, budget: { ...m.ref.current.budget } };
      m.run(1);
      expect(calls()).toBe(n + 1);
      expect(dollyStep.mock.calls[n][4]).toBeUndefined();
      expect(m.pose()).toEqual(held);
      // a heavier scene: the eye stands over the new ceiling; frame by frame its cost never rises
      const tight = overAt(freeSceneOf({ figures: 622 }), 2200);
      const project = projector(tight.budget);
      const vpAt = (p: Pose) => project(withPose(tight.base, p)).vp;
      m.ref.current = tight;
      let last = vpAt(m.pose());
      expect(last).toBeGreaterThan(SCENE_CEILING_VIEWPORTS);
      const before = calls();
      m.run(30, 16, () => {
        const v = vpAt(m.pose());
        expect(v).toBeLessThanOrEqual(last);
        last = v;
      });
      expect(calls()).toBeGreaterThan(before);
      // a scene that fits: the eye goes on in
      const z = m.pose().z;
      m.ref.current = freeSceneOf({ figures: 622 });
      m.run(10);
      expect(m.pose().z).toBeLessThan(z);
    });

    it('a push from the dead zone is never taken for a hold: the eye moves as soon as the rocker leaves it', () => {
      const m = mount(freeSceneOf({ figures: 622, viewportPx: 180_000 }));
      const z = m.pose().z;
      m.fc().depthStart(0.05);
      m.run(6);
      expect(m.pose().z).toBe(z);
      m.fc().depthRate(1);
      m.run(2);
      expect(m.pose().z).toBeLessThan(z);
    });

    it('a frame with no time (two frames at one instant) is never taken for a hold', () => {
      const m = mount(freeSceneOf({ figures: 0 }));
      m.fc().depthStart(1);
      m.run(2);
      const z = m.pose().z;
      m.frames.tick(0);
      expect(m.pose().z).toBe(z);
      m.run(1);
      expect(m.pose().z).toBeLessThan(z);
    });

    it('K3: a push a hair past the dead zone (it asks less than a mm) is never taken for a hold: pushed hard, the eye moves', () => {
      for (const r0 of [0.1 + 1e-9, 0.1 + 1e-7, 0.1 + 1e-6]) {
        const m = mount(freeSceneOf({ figures: 0 }));
        m.fc().depthStart(r0);
        m.run(4);
        const z = m.pose().z;
        m.fc().depthRate(1);
        m.run(5);
        expect(m.pose().z).toBeLessThan(z - 10);
        m.unmount();
      }
    });

    it('a longer frame than any the hold was proved at asks again (seed 16: a 120 ms frame backing off a hold moves)', () => {
      const { m, held } = atCeiling();
      m.fc().depthRate(-1);
      m.run(1);
      // backing away is asked and moves; turned forward again it holds at the ceiling at 16 ms frames
      m.fc().depthRate(1);
      m.run(130);
      const at = m.pose();
      expect(at.z).toBeLessThanOrEqual(held.z + 1);
      const n = calls();
      m.run(3);
      expect(calls()).toBe(n);
      // a 120 ms frame was never proved held: the dolly is asked (it is capped at 100 ms, a longer step than 16 ms)
      m.frames.tick(120);
      expect(calls()).toBe(n + 1);
      // and a 100 ms frame is the same capped step: proved now, not asked again
      m.frames.tick(100);
      expect(calls()).toBe(n + 1);
    });

    it('K4: skipped frames still pass time: turned back after a long hold, the first frame steps as a fresh 16 ms frame', () => {
      const { m, held } = atCeiling();
      m.run(62);
      m.fc().depthRate(-1);
      m.run(1);
      const back = m.pose().z - held.z;
      const f = mount(m.ref.current);
      f.fc().hold(held);
      f.fc().depthStart(-1);
      f.run(2);
      const fresh = f.pose().z - held.z;
      expect(back).toBeGreaterThan(0);
      expect(back).toBe(fresh);
    });

    it('equivalence: 24 seeded runs (rates past and inside the dead zone, NaN and Infinity, dt spikes, scene swaps, the hat, blur) land on the very poses of a hook that never skips', () => {
      const RATES = [1, 1, 1, 0.6, 0.3, -1, -0.5, 0.05, 2, 0.1 + 1e-9, 0.1 + 1e-7, Number.NaN, Infinity, -Infinity];
      const DTS = [16, 16, 16, 16, 16.6, 16.7, 8, 33, 0, -5, 3, 100, 120, 500, 1e6];
      const pool = [
        overAt(freeSceneOf({ figures: 622 }), 1400),
        overAt(freeSceneOf({ figures: 622 }), 1700),
        overAt(freeSceneOf({ figures: 622 }), 900),
        overAt(freeSceneOf({ figures: 622, frame: { width: 412, height: 780 } }), 1500),
        freeSceneOf({ wall: LONG_WALL, focus: 20, figures: 0 }),
      ];
      /** One seeded run; `never` clones the scene before every frame, so no hold is ever trusted (the reference). */
      const run = (seed: number, never: boolean) => {
        let a = seed >>> 0;
        const rand = () => {
          a = (a + 0x6d2b79f5) >>> 0;
          let t = a;
          t = Math.imul(t ^ (t >>> 15), t | 1);
          t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
        const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];
        // (on the frames' clock: a turned start now eases to front first, NAV-1127 N4, and the ease is timed)
        const m = mount({ ...pool[seed % 2 === 0 ? 0 : 4] }, true);
        if (seed % 3 === 0) m.fc().hold({ ...m.pose(), yaw: (seed % 2 ? -25 : 15) * DEG, pitch: -15 * DEG });
        m.fc().depthStart(seed % 2 === 0 ? 1 : -1);
        const tick = (dt: number) => {
          if (never) m.ref.current = { ...m.ref.current };
          m.frames.tick(dt);
        };
        for (let i = 0; i < 150; i++) tick(16);
        const out: number[][] = [];
        const c0 = calls();
        for (let step = 0; step < 300; step++) {
          const op = rand();
          if (op < 0.08) m.fc().depthRate(pick(RATES));
          else if (op < 0.1) m.fc().depthStop();
          else if (op < 0.13) m.fc().depthStart(pick(RATES));
          else if (op < 0.16) m.fc().jogStart();
          else if (op < 0.2) m.fc().jogAim((rand() - 0.5) * 160, (rand() - 0.5) * 160);
          else if (op < 0.22) m.fc().jogStop();
          else if (op < 0.26) m.ref.current = { ...pick(pool) };
          else if (op < 0.27) act(() => void window.dispatchEvent(new Event('blur')));
          else tick(pick(DTS));
          const p = m.pose();
          out.push([step, p.x, p.y, p.z, p.yaw, p.pitch]);
        }
        const asked = calls() - c0;
        m.unmount();
        return { out, asked };
      };
      let skipped = 0;
      for (let seed = 1; seed <= 24; seed++) {
        const real = run(seed, false);
        const ref = run(seed, true);
        expect(real.out, `seed ${seed}`).toEqual(ref.out);
        skipped += ref.asked - real.asked;
      }
      // the skip did engage (a vacuous comparison would prove nothing)
      expect(skipped).toBeGreaterThan(50);
    }, 120_000);

    it('held at the Classic cap backing away: no dolly while nothing changes', () => {
      const scene = freeSceneOf({ wall: LONG_WALL, focus: 20 });
      const m = mount(scene);
      m.fc().hold({ ...poseOf(scene.base), yaw: 25 * DEG });
      m.fc().lookStart();
      m.fc().depthStart(-1);
      m.run(625);
      const held = m.pose();
      m.run(1);
      const n = calls();
      m.run(10);
      expect(calls()).toBe(n);
      expect(m.pose()).toEqual(held);
    });
  });

  it('the hat alone never asks the budget (no dolly runs)', () => {
    const m = mount(freeSceneOf({ figures: 120 }));
    m.fc().jogStart();
    m.fc().jogAim(JOG_FULL_PX, JOG_FULL_PX);
    m.run(20);
    expect(dollyStep).not.toHaveBeenCalled();
  });
});

describe('NAV-DEPTH-2: turned drives', () => {
  it('turned 20 deg under a held Look (NAV-1127 R2), the depth moves along the turned heading and keeps the turn', () => {
    const m = mount(freeSceneOf({ figures: 0 }));
    const p0 = poseOf(m.ref.current.base);
    m.fc().hold({ ...p0, yaw: 20 * DEG });
    m.fc().lookStart();
    m.fc().depthStart(1);
    m.run(6);
    const p = m.pose();
    expect(p.yaw).toBeCloseTo(20 * DEG, 6);
    const dx = p.x - p0.x;
    const dz = p.z - p0.z;
    expect(dx).toBeGreaterThan(0);
    expect(dz).toBeLessThan(0);
    expect(Math.atan2(dx, -dz)).toBeCloseTo(20 * DEG, 6);
  });
});

// LOD-HOLD (Ross 11-22): a held control that has stopped moving the eye asks for one render, so the figure layers are
// drawn at the px per mm of where the eye now stands while the thumb or finger is still down. The scene re-renders
// with a new FreeScene and syncs the pose back (CabinetScene's layout effect); that sync must never ask again.
describe('LOD-HOLD: a held control at rest asks for one render', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /**
   * The hook as CabinetScene drives it: each render keeps the cull at the drawn camera, builds a new scene and syncs.
   * `scaled`: the new scene's px per mm as CabinetScene works it out too (the eye's own, freeTexelScale, its figures'
   * figureTexelScale; a step-up's render keeps the room's), with every render's kind kept in `kinds`.
   */
  function mountScene(scene: FreeScene = freeSceneOf(), scaled = false) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const frames = handFrames(1000, true);
    const dom = freeDom();
    const ref = { current: scene };
    const culled: { current: CullView | null } = { current: { camera: ref.current.base, panPx: 0 } };
    let renders = 0;
    const kinds: { at: number; figuresOnly: boolean; s: number; figureS: number }[] = [];
    const hook = renderHook(() =>
      useFreeCamera(ref, dom, culled, () => {
        renders++;
        const fc = hook.result.current;
        const camera = fc.camera(ref.current.base);
        culled.current = { camera, panPx: 0 };
        if (scaled) {
          const unturned = fc.unturned(ref.current.base);
          const figuresOnly = fc.live() && fc.stepping();
          const s = figuresOnly ? ref.current.s : freeTexelScale(camera, ref.current.budget.span, unturned);
          ref.current = { ...ref.current, s, figureS: figureTexelScale(camera, ref.current.budget.span, unturned) };
          kinds.push({ at: performance.now(), figuresOnly, s, figureS: ref.current.figureS! });
        } else ref.current = { ...ref.current };
        fc.sync();
      }),
    );
    const fc = () => hook.result.current;
    const pose = (): Pose => poseOf(fc().camera(ref.current.base));
    /** n frames of 16 ms, the timers moved on with them (the frame last). */
    const run = (n: number) => {
      for (let i = 0; i < n; i++) {
        vi.advanceTimersByTime(16);
        frames.tick(16);
      }
    };
    const wait = (ms: number) => vi.advanceTimersByTime(ms);
    return { ref, dom, fc, pose, run, wait, renders: () => renders, kinds, unmount: hook.unmount };
  }

  it('the depth: moving, step-ups only; at rest one full render after REST_RENDER_MS and none after; pushed and rested, one more; the lift its own', () => {
    const m = mountScene(freeSceneOf(), true);
    const full = () => m.kinds.filter((k) => !k.figuresOnly).length;
    m.fc().depthStart(1);
    m.run(60);
    // a straight approach keeps the cull: only its step-ups (LOD-STEP) render while the eye moves
    const n0 = m.renders();
    expect(full()).toBe(0);
    const z = m.pose().z;
    m.fc().depthRate(0);
    m.run(1);
    expect(m.pose().z).toBe(z);
    m.wait(REST_RENDER_MS - 17);
    expect(m.renders()).toBe(n0);
    m.wait(1);
    expect(m.renders()).toBe(n0 + 1);
    expect(full()).toBe(1);
    // held still 2 s: no storm (the render's own sync writes the same pose)
    m.run(125);
    expect(m.renders()).toBe(n0 + 1);
    expect(m.dom.hostEl.dataset.gesture).toBe('depth');
    // the drive goes on from the new scene
    m.fc().depthRate(1);
    m.run(20);
    expect(m.pose().z).toBeLessThan(z);
    m.fc().depthRate(0);
    m.run(125);
    expect(full()).toBe(2);
    const n1 = m.renders();
    act(() => void m.fc().depthStop());
    expect(m.renders()).toBe(n1 + 1);
    expect(full()).toBe(3);
    m.run(125);
    expect(m.renders()).toBe(n1 + 1);
  });

  it('the hat: at rest one render, none more while held; the lift adds only its own', () => {
    // a long wall: the hat never reaches its end (where it would rest against it)
    const m = mountScene(freeSceneOf({ wall: LONG_WALL }));
    m.fc().jogStart();
    m.fc().jogAim(JOG_FULL_PX, 0);
    m.run(29);
    const x = m.pose().x;
    m.run(1);
    expect(m.pose().x).toBeGreaterThan(x);
    const r0 = m.renders();
    m.fc().jogAim(0, 0);
    m.run(125);
    expect(m.renders()).toBe(r0 + 1);
    m.fc().jogAim(JOG_FULL_PX, 0);
    m.run(10);
    const r1 = m.renders();
    m.fc().jogAim(0, 0);
    m.run(125);
    expect(m.renders()).toBe(r1 + 1);
    act(() => void m.fc().jogStop());
    expect(m.renders()).toBe(r1 + 2);
    m.wait(2000);
    expect(m.renders()).toBe(r1 + 2);
  });

  it('the hat stopped before it rests: the lift renders once, no rest render after it', () => {
    const m = mountScene();
    m.fc().jogStart();
    m.fc().jogAim(JOG_FULL_PX, 0);
    m.run(10);
    const r0 = m.renders();
    act(() => void m.fc().jogStop());
    m.wait(2000);
    expect(m.renders()).toBe(r0 + 1);
  });

  it('a finger MOVE resting: one render; a move that walks nothing asks nothing; the lift its own', () => {
    const m = mountScene();
    act(() => m.fc().press({ pointerId: 5, clientX: 400, clientY: 200, button: 0 }, { x: 400, y: 200 }));
    for (const x of [380, 340, 300]) {
      act(() => m.fc().drag(5, { x, y: 200 }, 'x'));
      m.run(1);
    }
    expect(m.dom.hostEl.dataset.gesture).toBe('move');
    const r0 = m.renders();
    m.run(10);
    expect(m.renders()).toBe(r0 + 1);
    m.run(125);
    expect(m.renders()).toBe(r0 + 1);
    // the finger stirs without walking the eye: the same pose drawn again
    act(() => m.fc().drag(5, { x: 300, y: 200 }, 'x'));
    m.run(125);
    expect(m.renders()).toBe(r0 + 1);
    act(() => m.fc().drag(5, { x: 260, y: 200 }, 'x'));
    m.run(125);
    expect(m.renders()).toBe(r0 + 2);
    act(() => void m.fc().release(5, true));
    expect(m.renders()).toBe(r0 + 3);
    m.run(125);
    expect(m.renders()).toBe(r0 + 3);
  });

  it('a MOVE cancelled, the drives halted by a blur, or the hook gone before the rest: no rest render follows', () => {
    const cancelled = mountScene();
    act(() => cancelled.fc().press({ pointerId: 5, clientX: 400, clientY: 200, button: 0 }, { x: 400, y: 200 }));
    act(() => cancelled.fc().drag(5, { x: 300, y: 200 }, 'x'));
    cancelled.run(1);
    const c0 = cancelled.renders();
    act(() => void cancelled.fc().release(5, false));
    expect(vi.getTimerCount()).toBe(0);
    cancelled.wait(2000);
    expect(cancelled.renders()).toBe(c0 + 1);
    cancelled.unmount();

    const blurred = mountScene();
    blurred.fc().depthStart(1);
    blurred.run(10);
    act(() => void window.dispatchEvent(new Event('blur')));
    expect(blurred.renders()).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    blurred.wait(2000);
    expect(blurred.renders()).toBe(1);
    blurred.unmount();

    const gone = mountScene();
    gone.fc().depthStart(1);
    gone.run(10);
    gone.unmount();
    gone.wait(2000);
    expect(gone.renders()).toBe(0);

    // a new press takes the scene over from a drag that never lifted: nothing is held by the time the timer runs
    const replaced = mountScene();
    act(() => replaced.fc().press({ pointerId: 5, clientX: 400, clientY: 200, button: 0 }, { x: 400, y: 200 }));
    act(() => replaced.fc().drag(5, { x: 300, y: 200 }, 'x'));
    replaced.run(1);
    const p0 = replaced.renders();
    act(() => replaced.fc().press({ pointerId: 6, clientX: 400, clientY: 200, button: 0 }, { x: 400, y: 200 }));
    replaced.wait(REST_RENDER_MS);
    expect(replaced.fc().live()).toBe(false);
    expect(replaced.renders()).toBe(p0);
  });

  // the timer itself is cleared, not only refused by the live check when it runs: a control pressed at once after a lift
  // is held (the check would pass), so a timer left over from the lift would render again with the eye unmoved
  it('a lift clears the rest timer: the hat pressed at once after the depth or a MOVE lifts and held centred renders nothing', () => {
    const depth = mountScene();
    depth.fc().depthStart(1);
    depth.run(20);
    act(() => void depth.fc().depthStop());
    // no timer left behind (the rest check at the lift's own pose would refuse it, but none is due at all)
    expect(vi.getTimerCount()).toBe(0);
    const d0 = depth.renders();
    depth.fc().jogStart();
    depth.fc().jogAim(0, 0);
    depth.run(60);
    expect(depth.dom.hostEl.dataset.gesture).toBe('jog');
    expect(depth.renders()).toBe(d0);
    depth.unmount();

    const moved = mountScene();
    act(() => moved.fc().press({ pointerId: 5, clientX: 400, clientY: 200, button: 0 }, { x: 400, y: 200 }));
    act(() => moved.fc().drag(5, { x: 300, y: 200 }, 'x'));
    moved.run(1);
    act(() => void moved.fc().release(5, true));
    expect(vi.getTimerCount()).toBe(0);
    const m0 = moved.renders();
    moved.fc().jogStart();
    moved.fc().jogAim(0, 0);
    moved.run(60);
    expect(moved.renders()).toBe(m0);
  });

  it('gone mid-drag, the finger still down: the timer is cleared, no render is asked after the unmount', () => {
    const m = mountScene();
    act(() => m.fc().press({ pointerId: 5, clientX: 400, clientY: 200, button: 0 }, { x: 400, y: 200 }));
    act(() => m.fc().drag(5, { x: 300, y: 200 }, 'x'));
    m.run(1);
    const r0 = m.renders();
    m.unmount();
    m.wait(2000);
    expect(m.renders()).toBe(r0);
  });

  // CHALLENGE-1 S1: a finger resting on the glass still reports a pixel now and then; past the rest render, a wobble that
  // leaves the picture where it was drawn (and the px per mm the eye needs the same) asks for nothing
  it('a resting finger\'s 1 px wobble every 200 ms for 5 s, MOVE or LOOK: nothing renders past the rest render; a real move does', () => {
    for (const button of [0, 2]) {
      const m = mountScene();
      act(() => m.fc().press({ pointerId: 5, clientX: 400, clientY: 200, button }, { x: 400, y: 200 }));
      for (const x of [380, 340, 300]) {
        act(() => m.fc().drag(5, { x, y: 200 }, 'x'));
        m.run(1);
      }
      expect(m.dom.hostEl.dataset.gesture).toBe(button ? 'look' : 'move');
      m.run(20);
      const r0 = m.renders();
      const p0 = m.pose();
      let stirred = 0;
      for (let k = 0; k < 25; k++) {
        act(() => m.fc().drag(5, { x: 300 + ((k + 1) % 2), y: 200 }, 'x'));
        m.run(1);
        if (JSON.stringify(m.pose()) !== JSON.stringify(p0)) stirred++;
        m.run(11);
      }
      // the wobble moved the eye (or its aim): it is no same-pose stir
      expect(stirred).toBeGreaterThan(10);
      m.run(20);
      expect(m.renders()).toBe(r0);
      act(() => m.fc().drag(5, { x: 270, y: 200 }, 'x'));
      m.run(20);
      expect(m.renders()).toBe(r0 + 1);
      m.unmount();
    }
  });

  it('a small push that rests inside the slop renders nothing, unless it crossed into a finer quarter octave', () => {
    const s0 = freeSceneOf();
    const { span } = s0.budget;
    const c = s0.base;
    // level, the nearest the room is its front (z1); the depth at which the next finer quarter octave begins
    expect(c.pitch).toBe(0);
    const k = Math.ceil(4 * Math.log2(c.focalPx / (c.z - span.z1)));
    const edge = span.z1 + c.focalPx / 2 ** (k / 4);
    for (const [ahead, crossed] of [
      [6, false],
      [1, true],
    ] as const) {
      const scene = { ...s0, base: { ...c, z: edge + ahead } };
      const m = mountScene(scene);
      // the scene's first render drew at the framing
      m.fc().sync();
      const p0 = m.pose();
      m.fc().depthStart(0.2);
      for (let i = 0; i < 200 && m.pose().z > p0.z - 3; i++) m.run(1);
      m.fc().depthRate(0);
      m.run(1);
      const p1 = m.pose();
      expect(p0.z - p1.z).toBeGreaterThanOrEqual(3);
      expect(restShiftPx(p0, p1, c)).toBeLessThan(REST_SLOP * Math.min(c.frame.width, c.frame.height));
      const need = (p: Pose) => freeTexelScale(withPose(c, p), span);
      expect(need(p1) !== need(p0)).toBe(crossed);
      m.wait(REST_RENDER_MS);
      expect(m.renders()).toBe(crossed ? 1 : 0);
      m.unmount();
    }
  });

  // LOD-STEP (Ross 11-24): on a long approach the figures sharpen on the way in, not only once the control rests: a
  // render each time the eye needs the figures 1.5x (STEP_RATIO) or more as sharp as they are drawn, at most every
  // STEP_RENDER_MS; it draws the figures at the eye's px per mm and leaves the room's (no re-raster of every face)
  it('LOD-STEP: the rocker held on a long approach: figure-only step-ups on the way in, throttled, then one full rest render', () => {
    const m = mountScene(freeSceneOf(), true);
    const s0 = m.ref.current.s;
    m.fc().depthStart(1);
    m.run(60);
    const steps = m.kinds.filter((k) => k.figuresOnly);
    expect(m.kinds.length).toBe(steps.length);
    expect(steps.length).toBeGreaterThanOrEqual(2);
    let drawn = s0;
    let last = -Infinity;
    for (const k of steps) {
      // the room keeps its px per mm; the figures at the eye's, 1.5x or more what they were drawn at
      expect(k.s).toBe(s0);
      expect(k.figureS).toBeGreaterThanOrEqual(STEP_RATIO * drawn);
      expect(k.at - last).toBeGreaterThanOrEqual(STEP_RENDER_MS);
      drawn = k.figureS;
      last = k.at;
    }
    // the eye's need now is under 1.5x the last step's: no more step-ups while it closes the rest of the way
    const n = m.renders();
    m.fc().depthRate(0);
    m.run(1);
    m.wait(REST_RENDER_MS);
    expect(m.renders()).toBe(n + 1);
    const rest = m.kinds[m.kinds.length - 1];
    expect(rest.figuresOnly).toBe(false);
    expect(rest.s).toBeGreaterThan(drawn / STEP_RATIO);
    expect(rest.s).toBe(rest.figureS);
    m.run(125);
    expect(m.renders()).toBe(n + 1);
    act(() => void m.fc().depthStop());
    expect(m.kinds[m.kinds.length - 1].figuresOnly).toBe(false);
  });

  // SHARP-2: close up the figures go past the scene's 1 px per mm, so a hold's rest there renders once the eye crosses a
  // notch of theirs (it did not before: the scene's stays 1)
  it('a small push inside the slop that crosses a finer quarter octave of the figures above 1 px per mm renders', () => {
    const s0 = freeSceneOf();
    const { span } = s0.budget;
    const c = s0.base;
    const edge = span.z1 + c.focalPx / 2 ** (2 / 4);
    for (const [ahead, crossed] of [
      [6, false],
      [1, true],
    ] as const) {
      const base = { ...c, z: edge + ahead };
      const m = mountScene({ ...s0, base, s: 1, figureS: figureTexelScale(base, span) });
      m.fc().sync();
      const p0 = m.pose();
      m.fc().depthStart(0.2);
      for (let i = 0; i < 200 && m.pose().z > p0.z - 3; i++) m.run(1);
      m.fc().depthRate(0);
      m.run(1);
      const p1 = m.pose();
      expect(restShiftPx(p0, p1, c)).toBeLessThan(REST_SLOP * Math.min(c.frame.width, c.frame.height));
      expect(freeTexelScale(withPose(c, p1), span)).toBe(1);
      const need = (p: Pose) => figureTexelScale(withPose(c, p), span);
      expect(need(p1) !== need(p0)).toBe(crossed);
      m.wait(REST_RENDER_MS);
      expect(m.renders()).toBe(crossed ? 1 : 0);
      m.unmount();
    }
  });

  it('LOD-STEP: the rocker rested a frame after a step-up: the rest render still draws the room at the eye\'s px per mm', () => {
    const m = mountScene(freeSceneOf(), true);
    m.fc().depthStart(1);
    for (let i = 0; i < 120 && m.kinds.length === 0; i++) m.run(1);
    expect(m.kinds.map((k) => k.figuresOnly)).toEqual([true]);
    m.fc().depthRate(0);
    m.run(1);
    m.wait(REST_RENDER_MS);
    expect(m.kinds.map((k) => k.figuresOnly)).toEqual([true, false]);
    expect(m.ref.current.s).toBe(freeTexelScale(m.fc().camera(m.ref.current.base), m.ref.current.budget.span));
    expect(m.ref.current.s).toBeGreaterThan(m.kinds[0].s);
  });

  it('LOD-STEP: a scene whose renders never catch the figures up (still drawn coarse) is asked at most every STEP_RENDER_MS', () => {
    // the plain harness keeps the scene's px per mm: every frame of the approach needs the figures 1.5x as sharp or more
    const m = mountScene();
    const at: number[] = [];
    m.fc().depthStart(1);
    for (let i = 0; i < 60; i++) {
      const n = m.renders();
      m.run(1);
      if (m.renders() > n) at.push(performance.now());
    }
    expect(at.length).toBe(Math.floor((at[at.length - 1] - at[0]) / STEP_RENDER_MS) + 1);
    expect(at.length).toBeGreaterThanOrEqual(3);
    at.slice(1).forEach((t, i) => expect(t - at[i]).toBeGreaterThanOrEqual(STEP_RENDER_MS));
    at.slice(1).forEach((t, i) => expect(t - at[i]).toBeLessThan(STEP_RENDER_MS + 17));
  });

  it('LOD-STEP: the hat walking along the wall at one depth, or pulled back, never steps up', () => {
    const along = mountScene(freeSceneOf({ wall: LONG_WALL }), true);
    along.fc().jogStart();
    along.fc().jogAim(JOG_FULL_PX, 0);
    along.run(120);
    expect(along.kinds.filter((k) => k.figuresOnly)).toEqual([]);
    along.unmount();

    const back = mountScene(freeSceneOf(), true);
    back.fc().depthStart(-1);
    back.run(60);
    expect(back.kinds.filter((k) => k.figuresOnly)).toEqual([]);
  });

  it('a look let go easing back with nothing held is no held control: only the lift and the ease end render', () => {
    const m = mountScene();
    act(() => m.fc().press({ pointerId: 1, clientX: 400, clientY: 200, button: 2 }, { x: 400, y: 200 }));
    act(() => m.fc().drag(1, { x: 860, y: 200 }, 'x'));
    m.run(1);
    const r0 = m.renders();
    act(() => void m.fc().release(1, true));
    expect(m.fc().live()).toBe(true);
    m.run(125);
    expect(m.fc().live()).toBe(false);
    expect(m.renders()).toBe(r0 + 2);
  });
});
