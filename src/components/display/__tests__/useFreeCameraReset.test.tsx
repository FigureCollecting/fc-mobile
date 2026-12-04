import { describe, it, expect, afterEach, vi } from 'vitest';
import { renderHook } from '@testing-library/preact';
import fc from 'fast-check';
import { JOG_FULL_PX, SPRING_MS, poseOf, springBack, type Pose } from '../casePose';
import { useFreeCamera, type FreeScene } from '../useFreeCamera';
import { freeDom, freeSceneOf, handFrames } from './freeDrivesScene';

// NAV-1127 N3 (Ross 11-27): one reset, the hat's centre double-tap and the Reset view chip alike: the eye stays where it
// stands and faces front (yaw 0, pitch 0: the Free framings are level), the tilt's offset dropped and its source given a
// new neutral, any ease stopped; with a drive running the drive goes on from the reset pose, never back to the old one.
// N4: a Move or a depth start first eases the facing to front over SPRING_MS (at once under reduced motion), the drive
// walking along the front axis from its first frame; never under a held Look (U5 c: Z under a held Look keeps it).

vi.mock('../../../utils/haptics', () => ({ hapticLight: vi.fn() }));

const DEG = Math.PI / 180;

afterEach(() => vi.restoreAllMocks());

function mount(scene: FreeScene = freeSceneOf()) {
  const frames = handFrames(1000, true);
  const dom = freeDom();
  const ref = { current: scene };
  let renders = 0;
  const hook = renderHook(() => useFreeCamera(ref, dom, { current: null }, () => renders++));
  const fcam = () => hook.result.current;
  /** What the scene shows now: its data-camera. */
  const shown = (): Pose => {
    const c = JSON.parse(dom.hostEl.dataset.camera!) as Pose;
    return { x: c.x, y: c.y, z: c.z, yaw: c.yaw, pitch: c.pitch };
  };
  const drawn = (): Pose => poseOf(fcam().camera(ref.current.base));
  const run = (n: number, ms = 16, each?: () => void) => {
    for (let i = 0; i < n; i++) {
      frames.tick(ms);
      each?.();
    }
  };
  return { ref, dom, frames, fc: fcam, shown, drawn, run, renders: () => renders };
}

/** A turned pose at the framing's place: yaw 15 deg right, pitch 8 deg down. */
function turned(m: ReturnType<typeof mount>, yaw = 15 * DEG, pitch = 8 * DEG): Pose {
  const p0 = poseOf(m.ref.current.base);
  const p = { ...p0, yaw, pitch };
  m.fc().hold(p);
  m.fc().sync();
  return p;
}
const near = (a: Pose, b: Pose, digits = 5) => {
  for (const k of ['x', 'y', 'z', 'yaw', 'pitch'] as const) expect(a[k], k).toBeCloseTo(b[k], digits);
};
const front = (p: Pose): Pose => ({ ...p, yaw: 0, pitch: 0 });

describe('N3: resetView: the place kept, facing front', () => {
  it('the framings are level and straight: front-facing is yaw 0, pitch 0 (D4)', () => {
    for (const focus of [0, 2, 5]) {
      const base = freeSceneOf({ focus }).base;
      expect(base.yaw ?? 0).toBe(0);
      expect(base.pitch).toBe(0);
    }
  });

  it('from yaw 15, pitch 8 with a held 10 deg tilt offset: shown yaw 0 and pitch 0 at once, x/y/z kept, held, rendered', () => {
    const m = mount();
    const p = turned(m);
    expect(m.fc().tiltSet(10 * DEG, 0)).toBe(false); // the hold's new neutral
    expect(m.fc().tiltSet(10 * DEG, 0)).toBe(true);
    expect(m.shown().yaw).toBeGreaterThan(20 * DEG);
    const r0 = m.renders();
    const left = m.fc().resetView();
    near(left!, front(p));
    near(m.shown(), front(p));
    near(m.fc().held()!, front(p));
    near(m.drawn(), front(p));
    expect(m.renders()).toBeGreaterThan(r0);
    expect(m.fc().live()).toBe(false);
    // the tilt's offset is gone and its source takes a new neutral: its next sample is refused once, then applies
    expect(m.fc().tiltSet(10 * DEG, 0)).toBe(false);
    near(m.shown(), front(p));
    m.run(20);
    near(m.shown(), front(p));
  });

  it('at the framing, nothing held: nothing to turn; it stays the framing (a fold re-fits it), written', () => {
    const m = mount();
    const p0 = poseOf(m.ref.current.base);
    expect(m.fc().resetView()).toEqual(p0);
    expect(m.fc().held()).toBeNull();
    near(m.shown(), p0);
  });

  it('property: any place, facing and tilt offset: after it, yaw 0 and pitch 0 at the same x/y/z', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -2000, max: 2000, noNaN: true }),
        fc.double({ min: 400, max: 2000, noNaN: true }),
        fc.double({ min: 800, max: 3000, noNaN: true }),
        fc.double({ min: -40, max: 40, noNaN: true }),
        fc.double({ min: -30, max: 30, noNaN: true }),
        fc.double({ min: -8, max: 8, noNaN: true }),
        fc.double({ min: -8, max: 8, noNaN: true }),
        (x, y, z, yaw, pitch, ty, tp) => {
          const m = mount();
          const p = { x, y, z, yaw: yaw * DEG, pitch: pitch * DEG };
          m.fc().hold(p);
          m.fc().tiltSet(ty * DEG, tp * DEG);
          m.fc().tiltSet(ty * DEG, tp * DEG);
          m.fc().resetView();
          near(m.shown(), front(p), 4);
          vi.restoreAllMocks();
        },
      ),
      { numRuns: 60 },
    );
  });

  it('a look let go easing back: the ease stops, the reset stands on every frame after', () => {
    const m = mount();
    const p = turned(m, 0, 0);
    // a hat Look past its soft limit, let go: an ease back begins
    m.fc().lookStart();
    m.fc().lookAim(JOG_FULL_PX, 0);
    m.run(200);
    m.fc().lookStop();
    expect(m.fc().live()).toBe(true);
    m.fc().resetView();
    near(m.shown(), front(p));
    expect(m.fc().live()).toBe(false);
    m.run(30);
    near(m.shown(), front(p));
  });

  it('(c) the left thumb on Z: the reset faces front now, the dolly goes on straight ahead, and the lift keeps it (no overwrite)', () => {
    const m = mount();
    const p = turned(m);
    expect(m.fc().depthStart(1)).toBe(true);
    m.run(SPRING_MS / 16 + 4);
    m.fc().resetView();
    const at = m.shown();
    expect(at.yaw).toBe(0);
    expect(at.pitch).toBe(0);
    m.run(20);
    const later = m.shown();
    expect(later.yaw).toBe(0);
    expect(later.pitch).toBe(0);
    expect(later.x).toBeCloseTo(at.x, 6);
    expect(later.z).toBeLessThan(at.z - 10);
    const left = m.fc().depthStop()!;
    expect([left.yaw, left.pitch]).toEqual([0, 0]);
    near(m.shown(), left);
    near(m.fc().held()!, left);
    m.run(20);
    near(m.shown(), left);
    expect(p.yaw).not.toBe(0);
  });

  it('R1: a hat Look held, then Z, the Look lifted (the view stays turned while Z runs): the reset faces front at once, under Z, and the Z lift keeps it', () => {
    const m = mount();
    turned(m, 0, 0);
    m.fc().lookStart();
    m.fc().lookAim(JOG_FULL_PX, 0);
    m.run(40);
    expect(m.fc().depthStart(1)).toBe(true);
    m.fc().lookStop();
    m.run(SPRING_MS / 16 + 4);
    const before = m.shown();
    expect(Math.abs(before.yaw), 'precondition: really turned while Z runs').toBeGreaterThan(3 * DEG);
    m.fc().resetView();
    expect([m.shown().yaw, m.shown().pitch]).toEqual([0, 0]);
    m.run(20);
    expect([m.shown().yaw, m.shown().pitch], 'front on every frame after').toEqual([0, 0]);
    expect(m.shown().z).toBeLessThan(before.z);
    const left = m.fc().depthStop()!;
    expect([left.yaw, left.pitch]).toEqual([0, 0]);
    near(m.shown(), left);
    m.run(20);
    expect([m.shown().yaw, m.shown().pitch], 'no overwrite at the lift').toEqual([0, 0]);
  });

  it('a hat Move running: it walks on from the reset pose, along the front axis', () => {
    const m = mount();
    turned(m);
    m.fc().jogStart();
    m.fc().jogAim(JOG_FULL_PX, 0);
    m.run(3);
    m.fc().resetView();
    const at = m.shown();
    m.run(10);
    expect(m.shown().yaw).toBe(0);
    expect(m.shown().z).toBeCloseTo(at.z, 6);
    expect(m.shown().x).toBeGreaterThan(at.x);
    expect(m.fc().jogStop()!.yaw).toBe(0);
  });

  it('a hat Look held (the chip tapped with another finger): the Look goes on from front', () => {
    const m = mount();
    turned(m, 0, 0);
    m.fc().lookStart();
    m.fc().lookAim(JOG_FULL_PX / 2, 0);
    m.run(10);
    expect(m.shown().yaw).toBeGreaterThan(1 * DEG);
    m.fc().resetView();
    expect(m.shown().yaw).toBe(0);
    m.fc().lookAim(0, 0);
    m.run(5);
    expect(m.shown().yaw).toBe(0);
    m.fc().lookAim(JOG_FULL_PX / 2, 0);
    m.run(1);
    // the first frame after the re-aim is within one frame's turn of front, not a jump back to the old facing
    expect(m.shown().yaw).toBeGreaterThan(0);
    expect(m.shown().yaw).toBeLessThan(1 * DEG);
    m.run(2);
    expect(m.shown().yaw).toBeLessThan(5 * DEG);
  });

  it('a finger on the scene has the view: refused (null), nothing changed; its own lift decides', () => {
    const m = mount();
    const p = turned(m);
    m.fc().press({ pointerId: 7, clientX: 100, clientY: 100, button: 0, pointerType: 'touch' }, { x: 100, y: 100 });
    expect(m.fc().resetView()).toBeNull();
    near(m.shown(), p);
    m.fc().release(7, true);
    near(m.fc().held()!, p);
  });
});

describe('N4: a Move or a depth start eases the facing to front first', () => {
  it('(d) a Move from yaw 15, pitch 8: no snap at the start, front within SPRING_MS, z within 1 mm while x moves, an ease frame by frame', () => {
    const m = mount();
    const p = turned(m);
    const before = m.shown();
    expect(m.fc().jogStart()).toBe(true);
    // the start itself draws what was drawn: no snap
    near(m.shown(), before);
    m.fc().jogAim(JOG_FULL_PX, 0);
    let last = m.shown();
    let t = 0;
    for (let i = 0; i < 20; i++) {
      m.run(1);
      t += 16;
      const s = m.shown();
      // the eye walks along the front axis from the first frame: z never moves
      expect(Math.abs(s.z - p.z)).toBeLessThanOrEqual(1);
      // the facing is the ease's, never past it either way
      const yaw = springBack(p.yaw, 0, t);
      if (t < SPRING_MS) {
        expect(s.yaw).toBeCloseTo(yaw, 6);
        expect(s.yaw).toBeLessThan(last.yaw);
        expect(s.yaw).toBeGreaterThan(0);
      } else {
        expect(s.yaw).toBe(0);
        expect(s.pitch).toBe(0);
      }
      last = s;
    }
    expect(last.x).toBeGreaterThan(p.x + 10);
    // the lift leaves it where it stands, front: no jump
    const lifted = m.fc().jogStop()!;
    near(m.shown(), lifted);
    expect([lifted.yaw, lifted.pitch]).toEqual([0, 0]);
  });

  it('a lift mid-ease: the ease runs on to front where the Move left the eye', () => {
    const m = mount();
    turned(m);
    m.fc().jogStart();
    m.fc().jogAim(JOG_FULL_PX, 0);
    m.run(3);
    const left = m.fc().jogStop()!;
    expect([left.yaw, left.pitch]).toEqual([0, 0]);
    expect(m.shown().yaw).toBeGreaterThan(0);
    m.run(SPRING_MS / 16 + 2);
    near(m.shown(), left);
  });

  it('reduced motion: front at once', () => {
    const m = mount({ ...freeSceneOf(), reducedMotion: true });
    const p = turned(m);
    m.fc().jogStart();
    near(m.shown(), front(p));
  });

  it('a depth start alone from a turned view: eases front, then dollies straight ahead (x kept)', () => {
    const m = mount();
    const p = turned(m);
    expect(m.fc().depthStart(1)).toBe(true);
    m.run(SPRING_MS / 16 + 2);
    const s = m.shown();
    expect([s.yaw, s.pitch]).toEqual([0, 0]);
    expect(s.x).toBeCloseTo(p.x, 6);
    expect(s.z).toBeLessThan(p.z - 10);
  });

  it('(e) R2: a depth start under a held hat Look keeps the Look (U5 c): the facing stays the Look\'s', () => {
    const m = mount();
    turned(m, 0, 0);
    m.fc().lookStart();
    m.fc().lookAim(JOG_FULL_PX / 2, 0);
    m.run(10);
    const looked = m.shown().yaw;
    expect(looked).toBeGreaterThan(1 * DEG);
    m.fc().lookAim(0, 0);
    expect(m.fc().depthStart(1)).toBe(true);
    m.run(20);
    expect(m.shown().yaw).toBeCloseTo(looked, 6);
  });

  it('R2: Z under a held Look that goes on turning, both let go inside SPRING_MS: the lift shows where the Look got (no ease back to the facing at the Z start)', () => {
    const m = mount();
    turned(m, 0, 0);
    m.fc().lookStart();
    m.fc().lookAim(JOG_FULL_PX / 2, 0);
    m.run(6);
    const atZ = m.shown().yaw;
    expect(m.fc().depthStart(1)).toBe(true);
    m.run(6);
    const got = m.shown().yaw;
    expect(got).toBeGreaterThan(atZ + 0.5 * DEG);
    m.fc().lookStop();
    const left = m.fc().depthStop()!;
    expect(left.yaw).toBeCloseTo(got, 6);
    expect(m.shown().yaw).toBeCloseTo(got, 6);
    m.run(SPRING_MS / 16 + 2);
    expect(m.shown().yaw).toBeCloseTo(got, 6);
  });

  it('already front: no ease at all; a Move joining a depth already eased starts no second ease', () => {
    const m = mount();
    const p0 = poseOf(m.ref.current.base);
    m.fc().jogStart();
    m.fc().jogAim(JOG_FULL_PX, 0);
    m.run(5);
    expect(m.shown().yaw).toBe(0);
    m.fc().jogStop();
    const n = mount();
    turned(n);
    n.fc().depthStart(1);
    n.run(SPRING_MS / 16 + 2);
    n.fc().jogStart();
    n.run(1);
    expect(n.shown().yaw).toBe(0);
    expect(p0.yaw).toBe(0);
  });

  it('a Look start is a turn: it never resets the facing', () => {
    const m = mount();
    const p = turned(m);
    m.fc().lookStart();
    m.run(5);
    near(m.shown(), p);
  });

  it('the orb ON with a held 10 deg tilt: the Move starts from the tilted view drawn (no jump) and eases to front', () => {
    const m = mount();
    const p = turned(m, 0, 0);
    m.fc().tiltSet(10 * DEG, 0);
    m.fc().tiltSet(10 * DEG, 0);
    const before = m.shown();
    expect(before.yaw).toBeCloseTo(10 * DEG, 3);
    m.fc().jogStart();
    near(m.shown(), before);
    m.run(1);
    expect(m.shown().yaw).toBeLessThan(before.yaw);
    expect(m.shown().yaw).toBeGreaterThan(before.yaw - 5 * DEG);
    m.run(SPRING_MS / 16 + 2);
    expect(m.shown().yaw).toBe(0);
    expect(p.yaw).toBe(0);
  });
});
