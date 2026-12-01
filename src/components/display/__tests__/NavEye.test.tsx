import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { NavHat } from '../NavHat';
import { EYE_HIT_PX, EYE_SLOT_DEG, EYE_TAP, HAT_DOUBLE_TAP, HAT_KNOB_PX } from '../navTuning';
import { EYE as SHAPE } from '../navEyeShape';
import { JOG_DEAD_PX } from '../casePose';
import { useNavMode } from '../../../stores/navMode';
import type { JogTarget, LookDrive } from '../../../stores/jog';
import { hapticLight } from '../../../utils/haptics';

vi.mock('../../../utils/haptics', () => ({ hapticLight: vi.fn() }));

// NAV-EYE (handoff FINAL 11-17 B; Ross NAVLOOK 1a 2a 3b): the eye fused to the hat's upper-left shoulder. One tap
// latches the hat Move <-> Look (the hat then drives the Look drive, by rate); the mode is read when the hat is pressed,
// so a toggle while a thumb holds it waits for the next press. 2a: the eye pressed and slid onto the hat is a Look for
// as long as that finger stays down; the lift goes back to the latched mode. NAV-1127 N1: two short, still taps on the
// hat's centre reset the view (no longer toggle). A stationary hold on the hat never does anything.

type Fn = ReturnType<typeof vi.fn>;
type Look = { [K in 'start' | 'aim' | 'stop']: Fn } & LookDrive;
type Jog = { [K in 'start' | 'aim' | 'stop' | 'reset']: Fn } & JogTarget & { look: Look };
const lookOf = (): Look => ({ start: vi.fn(() => true), aim: vi.fn(), stop: vi.fn() }) as Look;
const jogOf = (patch: Partial<JogTarget> = {}): Jog => ({ start: vi.fn(() => true), aim: vi.fn(), stop: vi.fn(), reset: vi.fn(), look: lookOf(), ...patch }) as Jog;

const hat = () => document.querySelector('[data-nav="hat"]') as HTMLElement;
const eye = () => document.querySelector('[data-nav="eye"]') as HTMLButtonElement;
type P = { x: number; y: number };
const ev = (p: P, id: number) => ({ pointerId: id, clientX: p.x, clientY: p.y, button: 0 });
const hatDown = (p: P, id = 1) => fireEvent.pointerDown(hat(), ev(p, id));
const hatMove = (p: P, id = 1) => fireEvent.pointerMove(hat(), ev(p, id));
const hatUp = (p: P, id = 1) => fireEvent.pointerUp(hat(), ev(p, id));
const eyeDown = (p: P, id = 2) => fireEvent.pointerDown(eye(), ev(p, id));
const eyeMove = (p: P, id = 2) => fireEvent.pointerMove(eye(), ev(p, id));
const eyeUp = (p: P, id = 2) => fireEvent.pointerUp(eye(), ev(p, id));
const wait = (ms: number) => vi.advanceTimersByTime(ms);
const latched = () => useNavMode.getState().latched;

// jsdom lays nothing out: the hat's box is placed here as the page would place it (a 104 px ring, its centre at
// (152, 452)), and the eye's bubble (at least EYE_HIT_PX across) outside the ring at 135 degrees
const HAT = { x: 152, y: 452, r: 52 };
/** The hat's box is 100 units across (navEyeShape): px per unit here. */
const UNIT = (HAT.r * 2) / 100;
const EYE_AT = Math.hypot(SHAPE.x - 50, SHAPE.y - 50) * UNIT;
const EYE = { x: HAT.x + EYE_AT * Math.cos((EYE_SLOT_DEG * Math.PI) / 180), y: HAT.y - EYE_AT * Math.sin((EYE_SLOT_DEG * Math.PI) / 180) };
const EYE_PX = 2 * SHAPE.r * UNIT;
const rect = (cx: number, cy: number, size: number) => ({ left: cx - size / 2, top: cy - size / 2, right: cx + size / 2, bottom: cy + size / 2, width: size, height: size, x: cx - size / 2, y: cy - size / 2, toJSON: () => ({}) }) as DOMRect;
function place() {
  expect(EYE_PX).toBeGreaterThanOrEqual(EYE_HIT_PX);
  hat().getBoundingClientRect = () => rect(HAT.x, HAT.y, HAT.r * 2);
  eye().getBoundingClientRect = () => rect(EYE.x, EYE.y, EYE_PX);
}
const C = { x: HAT.x, y: HAT.y };

beforeEach(() => {
  vi.useFakeTimers();
  useNavMode.setState({ latched: 'move', temp: false });
  vi.mocked(hapticLight).mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('the eye: what it is', () => {
  it('a button named "Look mode" on the hat, pressed while Look is latched; the hat says which it drives', () => {
    render(<NavHat jog={jogOf()} />);
    const b = screen.getByRole('button', { name: 'Look mode' });
    expect(b).toBe(eye());
    expect(hat().contains(b)).toBe(true);
    expect(b.getAttribute('aria-pressed')).toBe('false');
    expect(hat().dataset.mode).toBe('move');
    expect(hat().getAttribute('aria-label')).toMatch(/move the camera/i);
    // NAV-1127 R7 a: the knob carries the reset arrow; Move's straight chevrons say the mode
    expect(hat().querySelector('.nav-hat__knob [data-glyph="reset"]')).not.toBeNull();
    expect(hat().querySelectorAll('.nav-hat__arrow[data-shape="chevron"]')).toHaveLength(4);
  });

  it('no Look offered: no eye, and the hat drives the jog whatever was latched', () => {
    useNavMode.setState({ latched: 'look' });
    const t = jogOf({ look: undefined });
    render(<NavHat jog={t} />);
    expect(eye()).toBeNull();
    hatDown(C);
    hatMove({ x: C.x + 30, y: C.y });
    expect(t.start).toHaveBeenCalledTimes(1);
    hatUp({ x: C.x + 30, y: C.y });
    expect(t.stop).toHaveBeenCalledTimes(1);
  });
});

describe('NAV-EYE (a): one tap on the eye latches Look', () => {
  it('a tap sets aria-pressed, the teal cue, the curved arrows (NAV-1127 R7 a), the Look label and a light haptic; the next hat drag turns (the Look drive), not moves', () => {
    const t = jogOf();
    render(<NavHat jog={t} />);
    eyeDown(EYE);
    wait(120);
    eyeUp({ x: EYE.x + 3, y: EYE.y - 2 });
    expect(eye().getAttribute('aria-pressed')).toBe('true');
    expect(latched()).toBe('look');
    expect(hat().dataset.mode).toBe('look');
    expect(hat().getAttribute('aria-label')).toMatch(/look around/i);
    expect(hat().querySelectorAll('.nav-hat__arrow[data-shape="curve"]')).toHaveLength(4);
    expect(hapticLight).toHaveBeenCalledTimes(1);
    hatDown(C);
    hatMove({ x: C.x + 30, y: C.y });
    hatMove({ x: C.x + 30, y: C.y - 20 });
    expect(t.look.start).toHaveBeenCalledTimes(1);
    expect(t.look.aim).toHaveBeenLastCalledWith(30, -20);
    expect(t.start).not.toHaveBeenCalled();
    expect(t.aim).not.toHaveBeenCalled();
    hatUp({ x: C.x + 30, y: C.y - 20 });
    expect(t.look.stop).toHaveBeenCalledTimes(1);
    expect(t.stop).not.toHaveBeenCalled();
    // a second tap: Move again
    eyeDown(EYE);
    eyeUp(EYE);
    expect(eye().getAttribute('aria-pressed')).toBe('false');
    hatDown(C);
    hatMove({ x: C.x + 30, y: C.y });
    expect(t.start).toHaveBeenCalledTimes(1);
    hatUp({ x: C.x + 30, y: C.y });
  });

  it(`a press that travels more than ${EYE_TAP.slopPx} px or lasts more than ${EYE_TAP.ms} ms is no tap`, () => {
    render(<NavHat jog={jogOf()} />);
    place();
    eyeDown(EYE);
    eyeMove({ x: EYE.x - EYE_TAP.slopPx - 1, y: EYE.y });
    eyeUp(EYE);
    expect(latched()).toBe('move');
    eyeDown(EYE);
    wait(EYE_TAP.ms + 1);
    eyeUp(EYE);
    expect(latched()).toBe('move');
    expect(hapticLight).not.toHaveBeenCalled();
    // and exactly at the bounds it is one
    eyeDown(EYE);
    eyeMove({ x: EYE.x - EYE_TAP.slopPx, y: EYE.y });
    wait(EYE_TAP.ms);
    eyeUp({ x: EYE.x - EYE_TAP.slopPx, y: EYE.y });
    expect(latched()).toBe('look');
  });

  it('a pointercancel or a lost capture is no tap; another finger\'s lift is not this press\'s', () => {
    render(<NavHat jog={jogOf()} />);
    eyeDown(EYE);
    fireEvent.pointerCancel(eye(), ev(EYE, 2));
    expect(latched()).toBe('move');
    eyeDown(EYE);
    fireEvent.lostPointerCapture(eye(), ev(EYE, 2));
    eyeUp(EYE);
    expect(latched()).toBe('move');
    eyeDown(EYE, 2);
    eyeUp(EYE, 3);
    expect(latched()).toBe('move');
    eyeUp(EYE, 2);
    expect(latched()).toBe('look');
  });

  it('a second finger on the eye while one presses it is not a press of its own; another finger\'s moves are not this press\'s travel', () => {
    render(<NavHat jog={jogOf()} />);
    place();
    eyeDown(EYE, 2);
    eyeDown({ x: EYE.x + 4, y: EYE.y }, 3);
    eyeMove({ x: EYE.x - 40, y: EYE.y }, 3);
    eyeUp({ x: EYE.x - 40, y: EYE.y }, 3);
    expect(latched()).toBe('move');
    eyeUp(EYE, 2);
    expect(latched(), 'the first finger\'s tap').toBe('look');
  });

  it('a keyboard\'s click (Enter, Space: detail 0) toggles; a pointer\'s click after its tap does not toggle twice', () => {
    render(<NavHat jog={jogOf()} />);
    fireEvent.click(eye(), { detail: 0 });
    expect(latched()).toBe('look');
    eyeDown(EYE);
    eyeUp(EYE);
    fireEvent.click(eye(), { detail: 1 });
    expect(latched()).toBe('move');
  });

  it('the eye\'s press is its own: the hat under it starts nothing', () => {
    const t = jogOf();
    render(<NavHat jog={t} />);
    place();
    eyeDown(EYE);
    eyeMove({ x: EYE.x + 5, y: EYE.y });
    eyeUp({ x: EYE.x + 5, y: EYE.y });
    expect(t.start).not.toHaveBeenCalled();
    expect(t.look.start).not.toHaveBeenCalled();
  });
});

describe('NAV-EYE (b): no stationary-hold trigger on the hat', () => {
  it('a 600 ms still press on the hat centre toggles nothing and starts nothing', () => {
    const t = jogOf();
    render(<NavHat jog={t} />);
    hatDown(C);
    wait(600);
    hatMove({ x: C.x + 2, y: C.y + 1 });
    hatUp({ x: C.x + 2, y: C.y + 1 });
    expect(latched()).toBe('move');
    expect(t.start).not.toHaveBeenCalled();
    expect(t.look.start).not.toHaveBeenCalled();
    expect(hapticLight).not.toHaveBeenCalled();
  });
});

describe('NAV-EYE (d): the mode is read at the press', () => {
  it('an eye tap while a thumb holds the hat leaves the running drive as it is; the next press drives the other', () => {
    const t = jogOf();
    render(<NavHat jog={t} />);
    hatDown(C, 1);
    hatMove({ x: C.x + 30, y: C.y }, 1);
    expect(t.start).toHaveBeenCalledTimes(1);
    eyeDown(EYE, 2);
    eyeUp(EYE, 2);
    expect(latched()).toBe('look');
    // the drive held is still the jog, and the hat still shows Move until it lets go
    hatMove({ x: C.x + 40, y: C.y }, 1);
    expect(t.aim).toHaveBeenLastCalledWith(40, 0);
    expect(t.look.start).not.toHaveBeenCalled();
    expect(t.look.aim).not.toHaveBeenCalled();
    hatUp({ x: C.x + 40, y: C.y }, 1);
    expect(t.stop).toHaveBeenCalledTimes(1);
    expect(t.look.stop).not.toHaveBeenCalled();
    hatDown(C, 3);
    hatMove({ x: C.x, y: C.y + 30 }, 3);
    expect(t.look.start).toHaveBeenCalledTimes(1);
    expect(t.look.aim).toHaveBeenLastCalledWith(0, 30);
    hatUp({ x: C.x, y: C.y + 30 }, 3);
    expect(t.look.stop).toHaveBeenCalledTimes(1);
  });
});

describe('NAVLOOK 2a: the eye pressed and slid onto the hat is a Look while held', () => {
  it('off the eye onto the hat: the hat takes the finger, anchored where it came on; it Looks; the lift goes back to Move', () => {
    const t = jogOf();
    render(<NavHat jog={t} />);
    place();
    eyeDown(EYE);
    // still inside the eye's bubble: nothing yet
    eyeMove({ x: EYE.x + 10, y: EYE.y + 10 });
    expect(hat().dataset.mode).toBe('move');
    // onto the hat, clear of the eye: the temporary Look begins, anchored here
    const on = { x: EYE.x + 30, y: EYE.y + 30 };
    eyeMove(on);
    expect(hat().dataset.mode).toBe('look');
    expect(useNavMode.getState().temp).toBe(true);
    expect(eye().getAttribute('aria-pressed'), 'the latched mode is still Move').toBe('false');
    expect(t.look.start).not.toHaveBeenCalled();
    // the hat now has the finger (its capture): its moves drive the Look from the anchor
    hatMove({ x: on.x + 4, y: on.y }, 2);
    expect(t.look.start).not.toHaveBeenCalled();
    hatMove({ x: on.x + 30, y: on.y - 10 }, 2);
    expect(t.look.start).toHaveBeenCalledTimes(1);
    expect(t.look.aim).toHaveBeenLastCalledWith(30, -10);
    expect(t.start).not.toHaveBeenCalled();
    // the eye's lost capture (the hat took it) ends nothing, nor does one that bubbles up from any other part of the hat
    fireEvent.lostPointerCapture(eye(), ev(on, 2));
    fireEvent.lostPointerCapture(hat().querySelector('.nav-hat__knob')!, ev(on, 2));
    hatMove({ x: on.x + 36, y: on.y - 10 }, 2);
    expect(t.look.aim).toHaveBeenLastCalledWith(36, -10);
    expect(t.look.stop).not.toHaveBeenCalled();
    hatUp({ x: on.x + 36, y: on.y - 10 }, 2);
    expect(t.look.stop).toHaveBeenCalledTimes(1);
    expect(hat().dataset.mode).toBe('move');
    expect(useNavMode.getState().temp).toBe(false);
    expect(latched()).toBe('move');
    // the next plain press is a Move
    hatDown(C);
    hatMove({ x: C.x + 30, y: C.y });
    expect(t.start).toHaveBeenCalledTimes(1);
    hatUp({ x: C.x + 30, y: C.y });
  });

  it('a pointercancel on the hat ends the temporary Look too; with Look latched the slide Looks and the lift keeps Look', () => {
    const t = jogOf();
    render(<NavHat jog={t} />);
    place();
    eyeDown(EYE);
    eyeMove({ x: EYE.x + 30, y: EYE.y + 30 });
    hatMove({ x: EYE.x + 60, y: EYE.y + 30 }, 2);
    fireEvent.pointerCancel(hat(), ev({ x: EYE.x + 60, y: EYE.y + 30 }, 2));
    expect(t.look.stop).toHaveBeenCalledTimes(1);
    expect(useNavMode.getState().temp).toBe(false);
    useNavMode.setState({ latched: 'look' });
    eyeDown(EYE);
    eyeMove({ x: EYE.x + 30, y: EYE.y + 30 });
    hatUp({ x: EYE.x + 30, y: EYE.y + 30 }, 2);
    expect(latched()).toBe('look');
    expect(hat().dataset.mode).toBe('look');
  });

  it('slid away from the hat, or released on the eye after a slide, it is nothing: no Look, no toggle', () => {
    const t = jogOf();
    render(<NavHat jog={t} />);
    place();
    eyeDown(EYE);
    eyeMove({ x: EYE.x - 40, y: EYE.y - 40 });
    eyeMove({ x: EYE.x - 80, y: EYE.y });
    eyeUp({ x: EYE.x - 80, y: EYE.y });
    expect(latched()).toBe('move');
    expect(useNavMode.getState().temp).toBe(false);
    expect(t.look.start).not.toHaveBeenCalled();
    eyeDown(EYE);
    eyeMove({ x: EYE.x - 20, y: EYE.y });
    eyeUp(EYE);
    expect(latched()).toBe('move');
  });

  it('a hat already held by another thumb does not take the slide', () => {
    const t = jogOf();
    render(<NavHat jog={t} />);
    place();
    hatDown(C, 1);
    hatMove({ x: C.x + 30, y: C.y }, 1);
    eyeDown(EYE, 2);
    eyeMove({ x: EYE.x + 30, y: EYE.y + 30 }, 2);
    expect(useNavMode.getState().temp).toBe(false);
    expect(hat().dataset.mode).toBe('move');
    eyeUp({ x: EYE.x + 30, y: EYE.y + 30 }, 2);
    hatUp({ x: C.x + 30, y: C.y }, 1);
    expect(t.look.start).not.toHaveBeenCalled();
  });

  it('withdrawn mid-slide (the case gone): the Look it began stops and the mode goes back', () => {
    const t = jogOf();
    const { unmount } = render(<NavHat jog={t} />);
    place();
    eyeDown(EYE);
    eyeMove({ x: EYE.x + 30, y: EYE.y + 30 });
    hatMove({ x: EYE.x + 60, y: EYE.y + 30 }, 2);
    expect(t.look.start).toHaveBeenCalledTimes(1);
    unmount();
    expect(t.look.stop).toHaveBeenCalledTimes(1);
    expect(useNavMode.getState().temp).toBe(false);
  });
});

// NAV-1127 N1 (Ross 11-27): two short, still taps on the hat's CENTRE (within the knob's radius) reset the view (the
// offered jog's reset) and no longer toggle the mode; the eye keeps its tap toggle and its drag latch. The 3b guards stay:
// a tap that starts a jog never counts, a slide's press never counts, a third quick tap starts a new pair.
describe('NAV-1127 N1: a double tap on the hat centre resets the view; the mode is unchanged', () => {
  const tap = (p: P = C, ms = 60, id = 1) => {
    hatDown(p, id);
    wait(ms);
    hatUp(p, id);
  };
  /** The knob laid out at the hat's centre, `size` px across (HAT_KNOB_PX times the scale). */
  const knobAt = (size = HAT_KNOB_PX) => {
    const k = hat().querySelector('.nav-hat__knob') as HTMLElement;
    k.getBoundingClientRect = () => rect(C.x, C.y, size);
  };
  const mount = (t: Jog = jogOf()) => {
    render(<NavHat jog={t} />);
    knobAt();
    return t;
  };

  it('two short, still taps on the centre reset, with the haptic; the mode, the eye and the drives untouched', () => {
    const t = mount();
    tap();
    expect(t.reset).not.toHaveBeenCalled();
    wait(120);
    tap({ x: C.x + 3, y: C.y + 2 });
    expect(t.reset).toHaveBeenCalledTimes(1);
    expect(latched()).toBe('move');
    expect(hat().dataset.mode).toBe('move');
    expect(eye().getAttribute('aria-pressed')).toBe('false');
    expect(hapticLight).toHaveBeenCalledTimes(1);
    expect(t.start).not.toHaveBeenCalled();
    expect(t.look.start).not.toHaveBeenCalled();
  });

  it('in Look: the reset leaves Look latched (the eye still pressed)', () => {
    useNavMode.setState({ latched: 'look' });
    const t = mount();
    tap();
    wait(80);
    tap();
    expect(t.reset).toHaveBeenCalledTimes(1);
    expect(latched()).toBe('look');
    expect(hat().dataset.mode).toBe('look');
    expect(eye().getAttribute('aria-pressed')).toBe('true');
  });

  it(`the centre is the knob's radius (HAT_KNOB_PX / 2 at the hat's scale): at it, a reset; a px past it, or on the ring 8 px inside its edge, nothing`, () => {
    const t = mount();
    const r = HAT_KNOB_PX / 2;
    tap({ x: C.x + r, y: C.y });
    wait(80);
    tap({ x: C.x, y: C.y - r });
    expect(t.reset).toHaveBeenCalledTimes(1);
    wait(400);
    tap({ x: C.x + r + 1, y: C.y });
    wait(80);
    tap({ x: C.x + r + 1, y: C.y });
    const ring = HAT.r - 8;
    wait(400);
    tap({ x: C.x - ring, y: C.y });
    wait(80);
    tap({ x: C.x - ring, y: C.y });
    expect(t.reset).toHaveBeenCalledTimes(1);
    // one tap in the centre and one out of it is no pair either way round
    wait(400);
    tap();
    wait(80);
    tap({ x: C.x, y: C.y + ring });
    wait(400);
    tap({ x: C.x, y: C.y + ring });
    wait(80);
    tap();
    expect(t.reset).toHaveBeenCalledTimes(1);
    expect(latched()).toBe('move');
  });

  it('the mouse scale: the knob drawn smaller, the centre with it', () => {
    const t = jogOf();
    render(<NavHat jog={t} />);
    const size = HAT_KNOB_PX * 0.85;
    knobAt(size);
    tap({ x: C.x + size / 2 + 0.5, y: C.y });
    wait(80);
    tap({ x: C.x + size / 2 + 0.5, y: C.y });
    expect(t.reset).not.toHaveBeenCalled();
    wait(400);
    tap({ x: C.x + size / 2 - 0.5, y: C.y });
    wait(80);
    tap({ x: C.x + size / 2 - 0.5, y: C.y });
    expect(t.reset).toHaveBeenCalledTimes(1);
  });

  it('the knob not laid out (no box): no centre, no reset', () => {
    const t = jogOf();
    render(<NavHat jog={t} />);
    tap();
    wait(80);
    tap();
    expect(t.reset).not.toHaveBeenCalled();
  });

  // chal1 SHOULD-2 (the challenger's probe): a slide's press is never half of a pair
  it('a slide adopted and lifted still, then one quick hat tap: no reset', () => {
    const t = mount();
    place();
    eyeDown(EYE);
    eyeMove({ x: EYE.x + 30, y: EYE.y + 30 });
    expect(useNavMode.getState().temp).toBe(true);
    hatUp({ x: EYE.x + 30, y: EYE.y + 30 }, 2);
    wait(60);
    tap();
    expect(t.reset).not.toHaveBeenCalled();
    expect(latched()).toBe('move');
    expect(useNavMode.getState().temp).toBe(false);
  });

  it('a third quick tap starts a new pair: it never resets twice', () => {
    const t = mount();
    tap();
    wait(80);
    tap();
    wait(80);
    tap();
    expect(t.reset).toHaveBeenCalledTimes(1);
    wait(80);
    tap();
    expect(t.reset).toHaveBeenCalledTimes(2);
  });

  it(`taps more than ${HAT_DOUBLE_TAP.gapMs} ms apart do not reset; at ${HAT_DOUBLE_TAP.gapMs} they do`, () => {
    const t = mount();
    tap();
    wait(HAT_DOUBLE_TAP.gapMs + 1);
    tap();
    expect(t.reset).not.toHaveBeenCalled();
    wait(HAT_DOUBLE_TAP.gapMs);
    tap();
    expect(t.reset).toHaveBeenCalledTimes(1);
  });

  it(`a tap held more than ${HAT_DOUBLE_TAP.tapMs} ms is no tap (either of the two)`, () => {
    const t = mount();
    tap(C, HAT_DOUBLE_TAP.tapMs + 1);
    wait(50);
    tap();
    expect(t.reset).not.toHaveBeenCalled();
    wait(50);
    tap(C, HAT_DOUBLE_TAP.tapMs + 1);
    expect(t.reset).not.toHaveBeenCalled();
  });

  it('two 320 ms presses 150 ms apart on the centre reset the view (a phone-speed double tap)', () => {
    const t = mount();
    tap(C, 320);
    wait(150);
    tap(C, 320);
    expect(t.reset).toHaveBeenCalledTimes(1);
  });

  it('a 450 ms press is a hold, not a tap: it never pairs, before or after a tap', () => {
    const t = mount();
    tap(C, 450);
    wait(100);
    tap();
    wait(100);
    tap(C, 450);
    expect(t.reset).not.toHaveBeenCalled();
  });

  it('a slow drag past the dead zone never counts, even under the tap time', () => {
    const t = mount();
    const far = { x: C.x + JOG_DEAD_PX + 2, y: C.y };
    for (let i = 0; i < 2; i++) {
      hatDown(C);
      hatMove(far);
      wait(300);
      hatUp(far);
      wait(100);
    }
    expect(t.reset).not.toHaveBeenCalled();
  });

  it('a 350 ms hold that moves 5 px stays inside the dead zone: it starts no jog and still counts as a tap', () => {
    const t = mount();
    for (let i = 0; i < 2; i++) {
      hatDown(C);
      hatMove({ x: C.x + 5, y: C.y });
      wait(350);
      hatUp({ x: C.x + 5, y: C.y });
      wait(100);
    }
    expect(t.start).not.toHaveBeenCalled();
    expect(t.reset).toHaveBeenCalledTimes(1);
  });

  it('two taps with more than 10 px of travel (a steering correction) do not reset: each started a jog', () => {
    const t = mount();
    for (let i = 0; i < 2; i++) {
      hatDown(C);
      hatMove({ x: C.x + 11, y: C.y });
      wait(40);
      hatUp({ x: C.x + 11, y: C.y });
      wait(60);
    }
    expect(t.reset).not.toHaveBeenCalled();
    expect(t.start).toHaveBeenCalledTimes(2);
  });

  it('a tap that starts a jog never counts: a jog flick then one tap does not reset; nor a tap then a flick', () => {
    const t = mount();
    hatDown(C);
    hatMove({ x: C.x + JOG_DEAD_PX + 2, y: C.y });
    wait(30);
    hatUp({ x: C.x + JOG_DEAD_PX + 2, y: C.y });
    wait(60);
    tap();
    expect(t.reset).not.toHaveBeenCalled();
    wait(400);
    tap();
    wait(60);
    hatDown(C);
    hatMove({ x: C.x + JOG_DEAD_PX + 2, y: C.y });
    hatUp({ x: C.x + JOG_DEAD_PX + 2, y: C.y });
    expect(t.reset).not.toHaveBeenCalled();
    // a refused jog (the scene busy) is still a press that moved: not a tap
    const busy = jogOf({ start: vi.fn(() => false) });
    cleanup();
    mount(busy);
    hatDown(C);
    hatMove({ x: C.x + JOG_DEAD_PX + 2, y: C.y });
    hatUp({ x: C.x + JOG_DEAD_PX + 2, y: C.y });
    wait(50);
    tap();
    expect(busy.reset).not.toHaveBeenCalled();
  });

  it('a pointercancel between them breaks the pair; with no reset offered a double tap does nothing; with no Look offered it still resets', () => {
    const t = mount();
    tap();
    hatDown(C);
    fireEvent.pointerCancel(hat(), ev(C, 1));
    tap();
    expect(t.reset).not.toHaveBeenCalled();
    cleanup();
    mount(jogOf({ reset: undefined }));
    tap();
    wait(50);
    tap();
    expect(latched()).toBe('move');
    expect(hapticLight).not.toHaveBeenCalled();
    cleanup();
    const bare = mount(jogOf({ look: undefined }));
    tap();
    wait(50);
    tap();
    expect(bare.reset).toHaveBeenCalledTimes(1);
  });
});

// NAVEYE-TAPTIME: the eye's tap is timed by its inputs' own times (the events' timeStamp), as the hat's (HAT-TAPTIME),
// not by when the handlers ran: a busy main thread (the 3D scene under a running drive) runs them late, and a real tap
// must still count.
describe('the eye: a tap is timed by its inputs, not by its handlers', () => {
  const at = (type: string, ts: number, id: number) => {
    const e = new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: id, clientX: EYE.x, clientY: EYE.y, button: 0 });
    Object.defineProperty(e, 'timeStamp', { value: ts });
    return e;
  };
  let clock = 0;
  /** A handler run `late` ms after the last (Date.now), for an input made at `ts` (its timeStamp). */
  const input = (type: string, ts: number, late: number, id = 2) => {
    clock += late;
    vi.setSystemTime(clock);
    fireEvent(eye(), at(type, ts, id));
  };
  beforeEach(() => {
    clock = 1_000_000;
    render(<NavHat jog={jogOf()} />);
    place();
  });

  it(`a 100 ms press toggles, though its lift's handler ran ${EYE_TAP.ms + 100} ms after its press's`, () => {
    input('pointerdown', 1000, 0);
    input('pointerup', 1100, EYE_TAP.ms + 100);
    expect(latched()).toBe('look');
    expect(hapticLight).toHaveBeenCalledTimes(1);
  });

  it(`a press whose inputs span ${EYE_TAP.ms + 100} ms is no tap, though its handlers ran 50 ms apart`, () => {
    input('pointerdown', 1000, 0);
    input('pointerup', 1000 + EYE_TAP.ms + 100, 50);
    expect(latched()).toBe('move');
    expect(hapticLight).not.toHaveBeenCalled();
  });

  it(`two quick taps, every handler ${EYE_TAP.ms + 100} ms late, latch Look and then Move again`, () => {
    input('pointerdown', 1000, 0);
    input('pointerup', 1080, EYE_TAP.ms + 100);
    expect(latched()).toBe('look');
    input('pointerdown', 1200, EYE_TAP.ms + 100, 3);
    input('pointerup', 1280, EYE_TAP.ms + 100, 3);
    expect(latched()).toBe('move');
    expect(hapticLight).toHaveBeenCalledTimes(2);
  });
});
