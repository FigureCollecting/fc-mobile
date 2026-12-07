import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/preact';
import { NavHat } from '../NavHat';
import { HAT_DOUBLE_TAP, LATCH_SLOT_DEG } from '../navTuning';
import { EYE as SHAPE, LATCH as LSHAPE } from '../navEyeShape';
import { DEPTH_DEAD, DEPTH_FULL_PX } from '../caseDepth';
import { JOG_DEAD_PX, JOG_FULL_PX } from '../casePose';
import { toggleNavMode, useNavMode } from '../../../stores/navMode';
import type { DepthDrive, JogTarget, LookDrive } from '../../../stores/jog';
import { hapticLight } from '../../../utils/haptics';

vi.mock('../../../utils/haptics', () => ({ hapticLight: vi.fn() }));

// NAV-1127 N2 (Ross 11-27): the temporary depth latch on the hat's lower-left shoulder. Pressed and slid onto the hat
// (the eye's drag latch, never a tap toggle), the hat drives depth for as long as that finger is down: dy only, through
// the Z rail's own scale (DEPTH_FULL_PX, DEPTH_DEAD), up = closer, dx ignored; the left rail's shape is drawn over the
// dial; every way the finger ends restores the latched mode. The depth half already held (the Z rail) refuses it, visibly.

type Fn = ReturnType<typeof vi.fn>;
type Look = { [K in 'start' | 'aim' | 'stop']: Fn } & LookDrive;
type Depth = { [K in 'start' | 'rate' | 'stop']: Fn } & DepthDrive;
type Jog = { [K in 'start' | 'aim' | 'stop' | 'reset']: Fn } & JogTarget & { look: Look; depth: Depth };
const jogOf = (patch: Partial<JogTarget> = {}): Jog =>
  ({
    start: vi.fn(() => true),
    aim: vi.fn(),
    stop: vi.fn(),
    reset: vi.fn(),
    look: { start: vi.fn(() => true), aim: vi.fn(), stop: vi.fn() },
    depth: { start: vi.fn(() => true), rate: vi.fn(), stop: vi.fn() },
    ...patch,
  }) as Jog;

const hat = () => document.querySelector('[data-nav="hat"]') as HTMLElement;
const latch = () => document.querySelector('[data-nav="latch"]') as HTMLElement;
const eye = () => document.querySelector('[data-nav="eye"]') as HTMLElement;
const overlay = () => hat().querySelector('.nav-hat__zrail');
type P = { x: number; y: number };
const ev = (p: P, id: number) => ({ pointerId: id, clientX: p.x, clientY: p.y, button: 0 });
const hatDown = (p: P, id = 1) => fireEvent.pointerDown(hat(), ev(p, id));
const hatMove = (p: P, id = 1) => fireEvent.pointerMove(hat(), ev(p, id));
const hatUp = (p: P, id = 1) => fireEvent.pointerUp(hat(), ev(p, id));
const latchDown = (p: P, id = 2) => fireEvent.pointerDown(latch(), ev(p, id));
const latchMove = (p: P, id = 2) => fireEvent.pointerMove(latch(), ev(p, id));
const latchUp = (p: P, id = 2) => fireEvent.pointerUp(latch(), ev(p, id));
const eyeDown = (p: P, id = 3) => fireEvent.pointerDown(eye(), ev(p, id));
const eyeUp = (p: P, id = 3) => fireEvent.pointerUp(eye(), ev(p, id));
const mode = () => hat().dataset.mode;
const temp = () => useNavMode.getState().temp;
const latched = () => useNavMode.getState().latched;

// jsdom lays nothing out: the hat's box placed as the page would (a 104 px ring, its centre at (152, 452)), the eye at
// 135 degrees and the latch at LATCH_SLOT_DEG, each outside the ring
const HAT = { x: 152, y: 452, r: 52 };
const UNIT = (HAT.r * 2) / 100;
const at = (deg: number, s: { x: number; y: number }) => {
  const k = Math.hypot(s.x - 50, s.y - 50) * UNIT;
  return { x: HAT.x + k * Math.cos((deg * Math.PI) / 180), y: HAT.y - k * Math.sin((deg * Math.PI) / 180) };
};
const EYE = at(135, SHAPE);
const L = at(LATCH_SLOT_DEG, LSHAPE);
const BUB_PX = 2 * SHAPE.r * UNIT;
const rect = (cx: number, cy: number, size: number) => ({ left: cx - size / 2, top: cy - size / 2, right: cx + size / 2, bottom: cy + size / 2, width: size, height: size, x: cx - size / 2, y: cy - size / 2, toJSON: () => ({}) }) as DOMRect;
function place() {
  hat().getBoundingClientRect = () => rect(HAT.x, HAT.y, HAT.r * 2);
  latch().getBoundingClientRect = () => rect(L.x, L.y, BUB_PX);
  eye().getBoundingClientRect = () => rect(EYE.x, EYE.y, BUB_PX);
}
const C = { x: HAT.x, y: HAT.y };
/** Where the latch's finger comes onto the hat, clear of the latch's bubble: the hat's centre. */
const ON = C;

/** Press the latch and slide onto the hat: the hat holds a temporary depth from ON. */
function slideOn(id = 2) {
  latchDown(L, id);
  latchMove({ x: L.x + 6, y: L.y - 3 }, id);
  latchMove(ON, id);
}

beforeEach(() => {
  vi.useFakeTimers();
  useNavMode.setState({ latched: 'move', temp: null });
  vi.mocked(hapticLight).mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('NAV-1127 N2: what the latch is', () => {
  it('a part of the hat on its lower-left shoulder, not a button (no tap toggle), with no keyboard action; absent when no depth is offered', () => {
    render(<NavHat jog={jogOf()} />);
    expect(hat().contains(latch())).toBe(true);
    expect(latch().tagName).not.toBe('BUTTON');
    expect(latch().getAttribute('role')).not.toBe('button');
    expect(latch().getAttribute('aria-label')).toMatch(/depth/i);
    expect(latch().hasAttribute('data-held')).toBe(false);
    // its fill and arc beside the ring's outline
    expect(hat().querySelector('.nav-hat__latch-fill')).not.toBeNull();
    expect(hat().querySelector('.nav-hat__latch-arc')).not.toBeNull();
    cleanup();
    render(<NavHat jog={jogOf({ depth: undefined })} />);
    expect(latch()).toBeNull();
    expect(hat().querySelector('.nav-hat__latch-arc')).toBeNull();
  });
});

describe('NAV-1127 N2 acceptance 1: latch held, the hat\'s dy drives depth; x never moves', () => {
  it('up = closer through DEPTH_FULL_PX and DEPTH_DEAD (never JOG_*); dx ignored; the knob moves vertically only; never the jog or Look', () => {
    const t = jogOf();
    render(<NavHat jog={t} />);
    place();
    slideOn();
    expect(temp()).toBe('depth');
    expect(mode()).toBe('depth');
    expect(hat().getAttribute('aria-label')).toMatch(/closer or back/i);
    expect(latch().hasAttribute('data-held')).toBe(true);
    // inside DEPTH_DEAD of DEPTH_FULL_PX: nothing (wider than the jog's dead zone, or sideways: still nothing)
    const dead = DEPTH_DEAD * DEPTH_FULL_PX;
    const inside = Math.floor(dead);
    hatMove({ x: ON.x, y: ON.y - inside }, 2);
    hatMove({ x: ON.x + JOG_FULL_PX, y: ON.y - inside }, 2);
    hatMove({ x: ON.x - JOG_FULL_PX, y: ON.y + inside }, 2);
    expect(dead).toBeLessThan(JOG_DEAD_PX);
    expect(inside).toBeGreaterThan(0);
    expect(t.depth.start).not.toHaveBeenCalled();
    // up past it: the depth starts at r = travel / DEPTH_FULL_PX, + = closer
    hatMove({ x: ON.x + 40, y: ON.y - 12 }, 2);
    expect(t.depth.start).toHaveBeenCalledTimes(1);
    expect(t.depth.start).toHaveBeenLastCalledWith(12 / DEPTH_FULL_PX);
    expect(hapticLight).toHaveBeenCalledTimes(1);
    expect(hat().hasAttribute('data-jogging')).toBe(true);
    // its rate from then on; down = back; clamped to [-1, 1]; dx never counts
    hatMove({ x: ON.x - 50, y: ON.y + 18 }, 2);
    expect(t.depth.rate).toHaveBeenLastCalledWith(-18 / DEPTH_FULL_PX);
    hatMove({ x: ON.x + 90, y: ON.y - 3 * DEPTH_FULL_PX }, 2);
    expect(t.depth.rate).toHaveBeenLastCalledWith(1);
    // the knob shows the reach on the vertical only: up is -1, as the rail's
    expect(hat().style.getPropertyValue('--hat-y')).toBe('-1');
    expect(hat().style.getPropertyValue('--hat-x')).toBe('');
    hatMove({ x: ON.x + 90, y: ON.y + DEPTH_FULL_PX / 2 }, 2);
    expect(hat().style.getPropertyValue('--hat-y')).toBe('0.5');
    expect(hat().style.getPropertyValue('--hat-x')).toBe('');
    // never the jog nor Look
    for (const f of [t.start, t.aim, t.stop, t.look.start, t.look.aim, t.look.stop]) expect(f).not.toHaveBeenCalled();
    hatUp({ x: ON.x, y: ON.y }, 2);
    expect(t.depth.stop).toHaveBeenCalledTimes(1);
    expect(hat().style.getPropertyValue('--hat-y')).toBe('');
  });

  it('the left rail\'s shape is drawn over the dial only while the latch is held (acceptance 7)', () => {
    render(<NavHat jog={jogOf()} />);
    place();
    expect(overlay()).toBeNull();
    slideOn();
    expect(overlay()).not.toBeNull();
    expect(overlay()!.getAttribute('aria-hidden')).toBe('true');
    expect(overlay()!.querySelectorAll('svg polyline')).toHaveLength(2);
    hatUp(ON, 2);
    expect(overlay()).toBeNull();
  });
});

describe('NAV-1127 N2 acceptance 2: the release restores the latched mode', () => {
  it('Move latched: Move again; the next plain press is a Move', () => {
    const t = jogOf();
    render(<NavHat jog={t} />);
    place();
    slideOn();
    hatMove({ x: ON.x, y: ON.y - 20 }, 2);
    hatUp({ x: ON.x, y: ON.y - 20 }, 2);
    expect(temp()).toBeNull();
    expect(mode()).toBe('move');
    expect(latch().hasAttribute('data-held')).toBe(false);
    hatDown(C);
    hatMove({ x: C.x + 30, y: C.y });
    expect(t.start).toHaveBeenCalledTimes(1);
    expect(t.depth.start).toHaveBeenCalledTimes(1);
    hatUp({ x: C.x + 30, y: C.y });
  });

  it('Look latched: Look again; and the eye toggled while the latch is held: the mode latched NOW', () => {
    useNavMode.setState({ latched: 'look' });
    render(<NavHat jog={jogOf()} />);
    place();
    slideOn();
    expect(mode()).toBe('depth');
    hatUp(ON, 2);
    expect(mode()).toBe('look');
    slideOn();
    // the eye tapped by another finger meanwhile: Look -> Move
    eyeDown(EYE);
    eyeUp(EYE);
    expect(latched()).toBe('move');
    expect(mode()).toBe('depth');
    hatUp(ON, 2);
    expect(mode()).toBe('move');
  });
});

describe('NAV-1127 N2 acceptance 3: every cancel path restores the latched mode and stops the depth', () => {
  const held = () => {
    const t = jogOf();
    const r = render(<NavHat jog={t} />);
    place();
    useNavMode.setState({ latched: 'look' });
    slideOn();
    hatMove({ x: ON.x, y: ON.y - 20 }, 2);
    expect(t.depth.start).toHaveBeenCalledTimes(1);
    return { t, ...r };
  };
  const restored = (t: Jog) => {
    expect(t.depth.stop).toHaveBeenCalledTimes(1);
    expect(temp()).toBeNull();
    expect(latched()).toBe('look');
    expect(mode()).toBe('look');
    expect(overlay()).toBeNull();
    expect(hat().hasAttribute('data-jogging')).toBe(false);
    expect(hat().style.getPropertyValue('--hat-y')).toBe('');
  };

  it('pointercancel', () => {
    const { t } = held();
    fireEvent.pointerCancel(hat(), ev(ON, 2));
    restored(t);
  });

  it('the capture lost (the hat\'s own; one bubbled up from a part of it is not)', () => {
    const { t } = held();
    fireEvent.lostPointerCapture(latch(), ev(ON, 2));
    fireEvent.lostPointerCapture(hat().querySelector('.nav-hat__knob')!, ev(ON, 2));
    expect(t.depth.stop).not.toHaveBeenCalled();
    fireEvent.lostPointerCapture(hat(), ev(ON, 2));
    restored(t);
  });

  it('the window blurred', () => {
    const { t } = held();
    act(() => void window.dispatchEvent(new Event('blur')));
    restored(t);
    // the finger's later moves and lift are nothing
    hatMove({ x: ON.x, y: ON.y - 30 }, 2);
    hatUp(ON, 2);
    expect(t.depth.rate).not.toHaveBeenCalled();
    expect(t.depth.stop).toHaveBeenCalledTimes(1);
  });

  it('the page hidden (a visible page changes nothing)', () => {
    const { t } = held();
    const vis = vi.spyOn(document, 'visibilityState', 'get');
    vis.mockReturnValue('visible');
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    expect(t.depth.stop).not.toHaveBeenCalled();
    vis.mockReturnValue('hidden');
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    restored(t);
    vis.mockRestore();
  });

  it('unmounted (the case gone): the listeners go with it', () => {
    const { t, unmount } = held();
    const off = vi.spyOn(window, 'removeEventListener');
    unmount();
    expect(t.depth.stop).toHaveBeenCalledTimes(1);
    expect(temp()).toBeNull();
    expect(off.mock.calls.map((c) => c[0])).toContain('blur');
    off.mockRestore();
  });

  it('a blur with no temporary drive held leaves a plain Move running (the hat\'s own drive is not the latch\'s)', () => {
    const t = jogOf();
    render(<NavHat jog={t} />);
    hatDown(C);
    hatMove({ x: C.x + 30, y: C.y });
    act(() => void window.dispatchEvent(new Event('blur')));
    expect(t.stop).not.toHaveBeenCalled();
    hatUp({ x: C.x + 30, y: C.y });
    expect(t.stop).toHaveBeenCalledTimes(1);
  });

  it('the eye\'s temporary Look ends on a blur too (the same rule for both latches)', () => {
    const t = jogOf();
    render(<NavHat jog={t} />);
    place();
    fireEvent.pointerDown(eye(), ev(EYE, 4));
    fireEvent.pointerMove(eye(), ev(C, 4));
    expect(temp()).toBe('look');
    hatMove({ x: C.x + 30, y: C.y }, 4);
    act(() => void window.dispatchEvent(new Event('blur')));
    expect(t.look.stop).toHaveBeenCalledTimes(1);
    expect(temp()).toBeNull();
  });
});

describe('NAV-1127 N2 acceptance 4: the depth half already held (the Z rail) refuses the latch, visibly', () => {
  it('a refused start: the hat carries data-refused (the cue) while that finger stays; nothing drives; the lift clears it', () => {
    const t = jogOf({ depth: { start: vi.fn(() => false), rate: vi.fn(), stop: vi.fn() } });
    render(<NavHat jog={t} />);
    place();
    slideOn();
    hatMove({ x: ON.x, y: ON.y - 20 }, 2);
    expect(t.depth.start).toHaveBeenCalledTimes(1);
    expect(hat().hasAttribute('data-refused')).toBe(true);
    expect(hat().hasAttribute('data-jogging')).toBe(false);
    // the knob stays at rest: nothing moves it
    expect(hat().style.getPropertyValue('--hat-y')).toBe('');
    hatMove({ x: ON.x, y: ON.y - 30 }, 2);
    expect(t.depth.rate).not.toHaveBeenCalled();
    expect(t.depth.start).toHaveBeenCalledTimes(1);
    hatUp({ x: ON.x, y: ON.y - 30 }, 2);
    expect(t.depth.stop).not.toHaveBeenCalled();
    expect(hat().hasAttribute('data-refused')).toBe(false);
    expect(temp()).toBeNull();
    expect(mode()).toBe('move');
  });

  it('refused, then a pointercancel: the cue clears too', () => {
    const t = jogOf({ depth: { start: vi.fn(() => false), rate: vi.fn(), stop: vi.fn() } });
    render(<NavHat jog={t} />);
    place();
    slideOn();
    hatMove({ x: ON.x, y: ON.y - 20 }, 2);
    fireEvent.pointerCancel(hat(), ev(ON, 2));
    expect(hat().hasAttribute('data-refused')).toBe(false);
  });
});

describe('NAV-1127 N2 acceptance 5: no tap toggle', () => {
  it('a tap, a long still press, and a slide off away from the hat do nothing lasting', () => {
    const t = jogOf();
    render(<NavHat jog={t} />);
    place();
    latchDown(L);
    vi.advanceTimersByTime(60);
    latchUp(L);
    latchDown(L);
    vi.advanceTimersByTime(700);
    latchUp({ x: L.x + 2, y: L.y });
    latchDown(L);
    latchMove({ x: L.x - 40, y: L.y + 10 });
    latchUp({ x: L.x - 40, y: L.y + 10 });
    // a keyboard-style click (detail 0) on it: nothing either
    fireEvent.click(latch(), { detail: 0 });
    expect(latched()).toBe('move');
    expect(temp()).toBeNull();
    expect(mode()).toBe('move');
    for (const f of [t.start, t.look.start, t.depth.start, t.reset]) expect(f).not.toHaveBeenCalled();
    expect(hapticLight).not.toHaveBeenCalled();
  });

  it('the latch\'s pointers are its own: none reaches the hat beneath until the slide hands it over', () => {
    const t = jogOf();
    render(<NavHat jog={t} />);
    place();
    latchDown(L);
    latchMove({ x: L.x + 12, y: L.y });
    expect(t.start).not.toHaveBeenCalled();
    expect(temp()).toBeNull();
    latchUp({ x: L.x + 12, y: L.y });
  });

  it('one finger at a time: a second press on the latch, and another pointer\'s move, are not its slide', () => {
    const t = jogOf();
    render(<NavHat jog={t} />);
    place();
    latchDown(L, 2);
    latchDown(L, 5);
    latchMove(ON, 5);
    expect(temp()).toBeNull();
    latchMove(ON, 2);
    expect(temp()).toBe('depth');
    hatUp(ON, 2);
    latchUp(L, 5);
    expect(temp()).toBeNull();
  });

  it('a second finger dragged on the hat during a latch drive never drives the depth (chal SHOULD-1, mutant C3)', () => {
    const t = jogOf();
    render(<NavHat jog={t} />);
    place();
    slideOn(2);
    hatMove({ x: ON.x, y: ON.y - 12 }, 2);
    expect(t.depth.start).toHaveBeenCalledWith(12 / DEPTH_FULL_PX);
    const knob = hat().style.getPropertyValue('--hat-y');
    // another finger (id 7) on the hat, dragged down: a hijack would back the eye away
    hatMove({ x: ON.x + 20, y: ON.y + 30 }, 7);
    hatMove({ x: ON.x + 20, y: ON.y + 60 }, 7);
    for (const [r] of t.depth.rate.mock.calls as [number][]) expect(r).toBeGreaterThanOrEqual(0);
    expect(t.depth.start).toHaveBeenCalledTimes(1);
    expect(hat().style.getPropertyValue('--hat-y')).toBe(knob);
    hatUp(ON, 2);
  });

  it('a slide\'s press never counts as half of the hat\'s double tap', () => {
    const t = jogOf();
    render(<NavHat jog={t} />);
    place();
    slideOn();
    hatUp(ON, 2);
    vi.advanceTimersByTime(60);
    hatDown(C);
    hatUp(C);
    expect(HAT_DOUBLE_TAP.gapMs).toBeGreaterThan(60);
    expect(t.reset).not.toHaveBeenCalled();
  });

  it('a hat already held by another thumb does not take the slide', () => {
    const t = jogOf();
    render(<NavHat jog={t} />);
    place();
    hatDown(C, 1);
    hatMove({ x: C.x + 30, y: C.y }, 1);
    slideOn(2);
    expect(temp()).toBeNull();
    expect(mode()).toBe('move');
    hatUp({ x: C.x + 30, y: C.y }, 1);
    expect(t.depth.start).not.toHaveBeenCalled();
  });

  it('a toggle of the store while nothing holds the hat never leaves a stale depth', () => {
    render(<NavHat jog={jogOf()} />);
    act(() => toggleNavMode());
    expect(mode()).toBe('look');
    act(() => useNavMode.setState({ temp: 'depth' }));
    expect(mode()).toBe('depth');
    // a temporary depth with no depth on offer is not drawn as depth
    cleanup();
    render(<NavHat jog={jogOf({ depth: undefined })} />);
    expect(mode()).toBe('look');
  });
});
