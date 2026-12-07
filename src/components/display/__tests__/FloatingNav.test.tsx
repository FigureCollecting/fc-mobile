import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { useRef } from 'preact/hooks';
import { FloatingNav } from '../FloatingNav';
import { EYE, EYE_GLYPH_BOX, EYE_HIT, LATCH, LATCH_HIT, LATCH_OVERHANG } from '../navEyeShape';
import { DEPTH_RAIL_PX, EYE_HIT_PX, HAT_KNOB_PX, HAT_RING_PX, LATCH_CLEAR_PX, NAV_BLUE, NAV_CHIP_GAP_PX, NAV_EDGE_PX, NAV_GLYPH, NAV_LIFT_PX, NAV_MOUSE_SCALE, NAV_OPACITY, NAV_REFUSED, NAV_TEAL, ORB_PX, THUMB_EDGE_PX } from '../navTuning';
import { JOG_FULL_PX } from '../casePose';
import { DEPTH_FULL_PX } from '../caseDepth';
import { offerJog, useJogStore, type DepthDrive, type JogTarget } from '../../../stores/jog';
import { setResettable } from '../../../stores/navHint';
import { NAV_HINT } from '../navTuning';

// NAV-FLOAT (handoff FINAL 11-17): the two controls float over the case, in document.body: the right XY hat and the left Z
// rail, shown only while a Free camera case offers its jog. The layer takes no touch; only the hat's circle and the
// rail's box do. Idle they are largely transparent (Ross 11-17): the opacities are navTuning's named values.

type Drive = { [K in keyof DepthDrive]: ReturnType<typeof vi.fn> } & DepthDrive;
const drive = (): Drive => ({ start: vi.fn(() => true), rate: vi.fn(), stop: vi.fn() }) as Drive;
const jogOf = (depth?: DepthDrive): JogTarget => ({ start: vi.fn(() => true), aim: vi.fn(), stop: vi.fn(), depth });
const offer = (target: JogTarget) => {
  let withdraw = () => {};
  act(() => {
    withdraw = offerJog(target);
  });
  return () => act(() => withdraw());
};
const layer = () => document.body.querySelector(':scope > .floating-nav') as HTMLElement | null;
const hat = () => document.querySelector('[data-nav="hat"]') as HTMLElement | null;
const rail = () => document.querySelector('[data-nav="depth"]') as HTMLElement | null;
const css = () => Array.from(document.querySelectorAll('style')).map((s) => s.textContent ?? '').join('\n').replace(/\/\*.*?\*\//gs, '');
/** The declarations of the first rule whose selector is exactly `selector`. */
const rule = (selector: string) => {
  const at = css().split('}').find((r) => r.split('{')[0].trim() === selector);
  expect(at, `a rule for ${selector}`).toBeDefined();
  return at!.split('{')[1];
};

beforeEach(() => useJogStore.setState({ target: null }));
afterEach(() => cleanup());

describe('the floating controls: when they show', () => {
  it('nothing offered (the tiles, the old camera): nothing floats', () => {
    render(<FloatingNav />);
    expect(layer()).toBeNull();
    expect(document.querySelector('[data-nav]')).toBeNull();
  });

  it('a jog offered: the hat; with its depth, the Z rail left of it too; withdrawn, both go', () => {
    const { container } = render(<FloatingNav />);
    const withdraw = offer(jogOf());
    expect(hat()).not.toBeNull();
    expect(rail()).toBeNull();
    withdraw();
    expect(layer()).toBeNull();
    offer(jogOf(drive()));
    // NAV-1127 N2: with its depth, the hat carries the depth latch
    expect(Array.from(layer()!.querySelectorAll<HTMLElement>('[data-nav]')).map((n) => n.dataset.nav)).toEqual(['depth', 'hat', 'latch']);
    // in document.body, like the case tabs: the scene never sees a pointer of theirs, so two thumbs never pinch
    expect(container.querySelector('.floating-nav')).toBeNull();
    // the layer itself is no control: a screenshot's mask over [data-nav] covers the two controls, not the scene
    expect(layer()!.hasAttribute('data-nav')).toBe(false);
  });

  it('the two controls are one named landmark, "Camera controls" (axe region: no page content outside a landmark)', () => {
    render(<FloatingNav />);
    offer(jogOf(drive()));
    expect(screen.getByRole('region', { name: 'Camera controls' })).toBe(layer());
  });

  it('a card of the page lies over the case (hidden): both go, a drive held then is stopped once; the card closed, they are back', () => {
    const d = drive();
    const t = jogOf(d) as JogTarget & { stop: ReturnType<typeof vi.fn> };
    const { rerender } = render(<FloatingNav />);
    offer(t);
    fireEvent.pointerDown(hat()!, { pointerId: 1, clientX: 400, clientY: 500, button: 0 });
    fireEvent.pointerMove(hat()!, { pointerId: 1, clientX: 440, clientY: 500 });
    fireEvent.pointerDown(rail()!, { pointerId: 2, clientX: 300, clientY: 480, button: 0 });
    fireEvent.pointerMove(rail()!, { pointerId: 2, clientX: 300, clientY: 440 });
    rerender(<FloatingNav hidden />);
    expect(layer()).toBeNull();
    expect(document.querySelector('[data-nav]')).toBeNull();
    expect(t.stop).toHaveBeenCalledTimes(1);
    expect(d.stop).toHaveBeenCalledTimes(1);
    rerender(<FloatingNav hidden={false} />);
    expect(hat()).not.toBeNull();
    expect(rail()).not.toBeNull();
    expect(hat()!.hasAttribute('data-jogging')).toBe(false);
  });

  // NAV-1127 N1 hint: a part of the floating controls, so it is never shown while they are hidden (a card over the case)
  it('the reset hint floats with the controls: shown with them once resettable; never while they are hidden', () => {
    vi.useFakeTimers();
    try {
      const hint = () => document.querySelector('[data-nav="hint"]');
      // a jog that offers no reset has no hint to give
      render(<FloatingNav />);
      const bare = offer(jogOf());
      act(() => setResettable(true));
      act(() => void vi.advanceTimersByTime(NAV_HINT.afterMs * 2));
      expect(hint()).toBeNull();
      bare();
      cleanup();
      const { rerender } = render(<FloatingNav hidden />);
      offer({ ...jogOf(), reset: vi.fn() });
      act(() => void vi.advanceTimersByTime(NAV_HINT.afterMs * 2));
      expect(hint()).toBeNull();
      rerender(<FloatingNav hidden={false} />);
      act(() => void vi.advanceTimersByTime(NAV_HINT.afterMs));
      expect(hint()).not.toBeNull();
      expect(layer()!.contains(hint())).toBe(true);
      rerender(<FloatingNav hidden />);
      expect(hint()).toBeNull();
    } finally {
      act(() => setResettable(false));
      vi.useRealTimers();
    }
  });
});

describe('the floating controls: what takes a touch, and how they look', () => {
  beforeEach(() => {
    render(<FloatingNav />);
    offer(jogOf(drive()));
  });

  it('their wrapper has no box (nothing lies across the scene between them); only the hat\'s circle and the rail\'s box, each fixed by itself, take a touch', () => {
    expect(rule('.floating-nav')).toMatch(/display:\s*contents;/);
    expect(rule('.floating-nav')).not.toMatch(/position|inset|z-index/);
    for (const control of ['.nav-hat', '.nav-depth']) expect(rule(control), control).toMatch(/position:\s*fixed;\s*z-index:\s*98;/);
    expect(rule('.nav-hat')).toMatch(/pointer-events:\s*auto;/);
    expect(rule('.nav-hat')).toMatch(/border-radius:\s*50%;/);
    expect(rule('.nav-hat')).toMatch(/touch-action:\s*none;/);
    expect(rule('.nav-depth')).toMatch(/pointer-events:\s*auto;/);
    expect(rule('.nav-depth')).toMatch(/touch-action:\s*none;/);
    // what is drawn inside them takes none of its own
    for (const part of ['.nav-hat__knob', '.nav-hat__arrow', '.nav-hat__glyph', '.nav-eye__glyph', '.nav-depth__knob', '.nav-depth__end']) {
      expect(rule(part), part).toMatch(/pointer-events:\s*none;/);
    }
    // NAV-EYE: the eye's box is its bubble (round, for the focus ring), above the ring; it takes no touch itself
    expect(rule('.nav-eye')).toMatch(/position:\s*absolute;\s*z-index:\s*1;/);
    expect(rule('.nav-eye')).toMatch(/pointer-events:\s*none;/);
    expect(rule('.nav-eye')).toMatch(/border-radius:\s*50%;/);
    expect(rule('.nav-eye')).toMatch(/touch-action:\s*none;/);
    // chal2 SHOULD-1 (ruling 11-22): its hit area is its ::before, navEyeShape's EYE_HIT: the bubble outside the ring,
    // padded outward into the scene; a press inside the ring (the hat's side of the seam) is the hat's
    const hit = rule('.nav-eye::before');
    const of = (n: number) => `${((100 * n) / (2 * EYE.r)).toFixed(3)}%`;
    expect(hit).toMatch(/content:\s*'';/);
    expect(hit).toMatch(/position:\s*absolute;/);
    expect(hit).toMatch(/pointer-events:\s*auto;/);
    expect(hit).toMatch(/touch-action:\s*none;/);
    expect(hit).toContain(`left: ${of(EYE_HIT.box.x - (EYE.x - EYE.r))};`);
    expect(hit).toContain(`top: ${of(EYE_HIT.box.y - (EYE.y - EYE.r))};`);
    expect(hit).toContain(`width: ${of(EYE_HIT.box.w)};`);
    expect(hit).toContain(`height: ${of(EYE_HIT.box.h)};`);
    expect(hit).toContain(`clip-path: ${EYE_HIT.clip};`);
    // it draws nothing: the bubble is the hat's outline's
    expect(hit).not.toMatch(/background|border|box-shadow|outline/);
    // NAV-EYE shape (Ross 11-22): the eye's box is the bubble, outside the ring, a share of the hat's box like it
    const at = (n: number) => `${n.toFixed(3)}%`;
    expect(rule('.nav-eye')).toContain(`left: ${at(EYE.x - EYE.r)};`);
    expect(rule('.nav-eye')).toContain(`top: ${at(EYE.y - EYE.r)};`);
    expect(rule('.nav-eye')).toContain(`width: ${at(2 * EYE.r)};`);
    expect(rule('.nav-eye')).toContain(`height: ${at(2 * EYE.r)};`);
    expect(rule('.nav-eye__glyph')).toContain(`width: ${at((100 * EYE_GLYPH_BOX.w) / (2 * EYE.r))};`);
    expect(rule('.nav-eye__glyph')).toContain(`height: ${at((100 * EYE_GLYPH_BOX.h) / (2 * EYE.r))};`);
    // the outline is drawn, and takes no touch: the hat's circle and the eye's are what take it
    expect(rule('.nav-hat__shell')).toMatch(/position:\s*absolute;\s*inset:\s*0;/);
    expect(rule('.nav-hat__shell')).toMatch(/overflow:\s*visible;/);
    expect(rule('.nav-hat__shell')).toMatch(/pointer-events:\s*none;/);
  });

  it('NAV-EYE: Look is a thin teal outline on the ring and the eye (latched or held), never a fill; the glyph is dark, never white', () => {
    expect(rule('.floating-nav')).toContain(`--nav-teal: hsl(${NAV_TEAL} / ${NAV_OPACITY.look});`);
    // one fused outline, the bubble's arc with it: Look is teal on the whole of it (the hat is in Look exactly while the
    // eye is pressed or held)
    expect(rule(".nav-hat[data-mode='look'] .nav-hat__outline, .nav-hat[data-mode='look'] .nav-hat__seam")).toMatch(/^\s*stroke:\s*var\(--nav-teal\);\s*$/);
    // the seam under the eye: the ring's own stroke, no fill
    expect(rule('.nav-hat__seam')).toMatch(/^\s*fill:\s*none;\s*stroke:\s*var\(--nav-line\);\s*stroke-width:\s*1\.5px;\s*vector-effect:\s*non-scaling-stroke;\s*$/);
    expect(rule(".nav-eye[aria-pressed='true'], .nav-eye[data-held]")).toMatch(/^\s*color:\s*var\(--nav-teal\);\s*$/);
    expect(rule('.nav-hat__glyph')).toContain(`color: ${NAV_GLYPH};`);
    expect(NAV_GLYPH).not.toMatch(/#fff|white|100%\s*\//i);
    expect(EYE_HIT_PX).toBeGreaterThanOrEqual(48);
  });

  it('subdued blue, largely transparent at rest: fill, ring and rail, knob and active are navTuning\'s opacities', () => {
    expect(NAV_OPACITY.fill).toBeLessThan(NAV_OPACITY.line);
    expect(NAV_OPACITY.line).toBeLessThan(NAV_OPACITY.knob);
    expect(NAV_OPACITY.knob).toBeLessThan(NAV_OPACITY.active);
    expect(NAV_OPACITY.fill).toBeLessThanOrEqual(0.18);
    expect(NAV_OPACITY.active).toBeLessThan(1);
    const root = rule('.floating-nav');
    expect(root).toContain(`--nav-fill: hsl(${NAV_BLUE} / ${NAV_OPACITY.fill});`);
    expect(root).toContain(`--nav-line: hsl(${NAV_BLUE} / ${NAV_OPACITY.line});`);
    expect(root).toContain(`--nav-knob: hsl(${NAV_BLUE} / ${NAV_OPACITY.knob});`);
    expect(root).toContain(`--nav-active: hsl(${NAV_BLUE} / ${NAV_OPACITY.active});`);
    // NAV-EYE shape: the hat's fill and ring are its outline's (the ring and the eye's bubble as one), not its box's
    expect(rule('.nav-hat')).not.toMatch(/background|border:/);
    expect(rule('.nav-hat__outline')).toMatch(/fill:\s*var\(--nav-fill\);/);
    expect(rule('.nav-hat__outline')).toMatch(/stroke:\s*var\(--nav-line\);/);
    expect(rule('.nav-hat__outline')).toMatch(/stroke-width:\s*1\.5px;/);
    expect(rule('.nav-hat__outline')).toMatch(/vector-effect:\s*non-scaling-stroke;/);
    expect(rule('.nav-hat__knob')).toMatch(/background:\s*var\(--nav-knob\);/);
    expect(rule('.nav-hat[data-jogging] .nav-hat__knob')).toMatch(/background:\s*var\(--nav-active\);/);
    expect(rule('.nav-depth::before')).toMatch(/background:\s*var\(--nav-fill\);/);
    expect(rule('.nav-depth__knob')).toMatch(/background:\s*var\(--nav-knob\);/);
    expect(rule('.nav-depth[data-rocking] .nav-depth__knob')).toMatch(/background:\s*var\(--nav-active\);/);
    // never white arrows: they are the line's blue
    expect(rule('.nav-hat')).toMatch(/color:\s*var\(--nav-knob\);/);
    expect(rule('.nav-depth')).toMatch(/color:\s*var\(--nav-knob\);/);
  });

  it('composites cheaply over the scene: no backdrop-filter and no drop shadow anywhere in its sheet', () => {
    const own = css().split('\n').filter((line) => /nav-hat|nav-depth|floating-nav/.test(line)).join('\n');
    expect(own.length).toBeGreaterThan(200);
    const sheet = css().slice(css().indexOf('.floating-nav'));
    expect(sheet).not.toMatch(/backdrop-filter/);
    expect(sheet).not.toMatch(/box-shadow|drop-shadow|filter:/);
  });

  it('each control is a compositing layer of its own (chal1 item 2): Chromium never squashes the hat, the rail and the tabs into one box', () => {
    for (const control of ['.nav-hat', '.nav-depth']) expect(rule(control), control).toMatch(/will-change:\s*transform;/);
  });

  it('sizes and anchors: the ring 104 px (120 once the case\'s shorter side reaches 600 px), the rail 28 x 92 in a 56 x 132 target, both 16 px above the case tabs, 20 px in from the safe area', () => {
    expect([HAT_RING_PX.compact, HAT_RING_PX.wide, HAT_RING_PX.wideFrom, HAT_KNOB_PX]).toEqual([104, 120, 600, 36]);
    expect(DEPTH_RAIL_PX).toEqual({ width: 28, height: 92, hitWidth: 56, hitHeight: 132, knob: 24, travel: 34 });
    expect([NAV_EDGE_PX, NAV_LIFT_PX, NAV_MOUSE_SCALE]).toEqual([20, 16, 0.85]);
    // the sizes are the page's while the controls float, so the scene's chips can stand clear of them
    const root = rule(':root');
    expect(root).toContain('--nav-k: 1;');
    // the ring is the one the case's column chose by its shorter side (below); none chosen, the compact one
    expect(root).toContain('--hat-size: calc(var(--hat-ring, 104px) * var(--nav-k));');
    expect(root).toContain('--nav-base: calc(var(--bottom-nav-height) + var(--safe-area-bottom, 0px) + 32px + 16px);');
    // no longer by the window's width alone (chal1: a wide, short scene got the big ring over its figures)
    expect(css()).not.toMatch(/@media \(min-width/);
    // a mouse-only desktop: both shown, smaller
    expect(css()).toMatch(/@media \(hover: hover\) and \(pointer: fine\)\s*\{\s*:root\s*\{\s*--nav-k: 0\.85;/);
    // NAV-1127 N7: the hat stands in by --hat-right (20 px, or more so a right drag reaches full speed)
    expect(rule('.nav-hat')).toContain('right: calc(max(var(--safe-area-right, 0px), var(--nav-right, 0px)) + var(--hat-right));');
    expect(rule('.nav-hat')).toContain('bottom: var(--nav-base);');
    expect(rule('.nav-hat')).toContain('width: var(--hat-size);');
    // the rail's drawn box starts 20 px in and 16 px up; its larger target reaches round it
    expect(rule('.nav-depth')).toContain('left: calc(max(var(--safe-area-left, 0px), var(--nav-left, 0px)) + 20px - 14px * var(--nav-k));');
    expect(rule('.nav-depth')).toContain('bottom: calc(var(--nav-base) - 20px * var(--nav-k));');
    expect(rule('.nav-depth')).toContain('width: calc(56px * var(--nav-k));');
    expect(rule('.nav-depth')).toContain('height: calc(132px * var(--nav-k));');
    expect(rule('.nav-depth::before')).toContain('inset: calc(20px * var(--nav-k)) calc(14px * var(--nav-k));');
    // the knobs travel what the ring and the rail leave them
    expect(rule('.nav-hat__knob')).toContain('translate(calc(var(--hat-x, 0) * var(--hat-reach)), calc(var(--hat-y, 0) * var(--hat-reach)))');
    expect(root).toContain('--hat-reach: calc((var(--hat-size) - 36px * var(--nav-k)) / 2);');
    expect(rule('.nav-depth__knob')).toContain('translateY(calc(var(--depth-k, 0) * 34px * var(--nav-k)))');
  });

  // NAV-1127 N7 (Ross 11-27): the right set nudged left, so a drag to the right reaches the top speed a drag to the left
  // does: the hat's centre stands JOG_FULL_PX (full speed) + THUMB_EDGE_PX (what a thumb's contact loses at the screen's
  // edge, until H0 measures it) in from the safe area's right, on every ring and scale; never nearer the edge than 20 px
  it('N7: --hat-right keeps the hat centre JOG_FULL_PX + THUMB_EDGE_PX in from the right, never less than NAV_EDGE_PX; the hint and the Reset chip move with it', () => {
    expect(THUMB_EDGE_PX).toBe(24);
    expect(rule(':root')).toContain(`--hat-right: max(${NAV_EDGE_PX}px, ${JOG_FULL_PX + THUMB_EDGE_PX}px - var(--hat-size) / 2);`);
    // the numbers, as the browser works them out: compact 104, wide 120, and both at the mouse scale
    const centreIn = (ring: number, k: number) => Math.max(NAV_EDGE_PX, JOG_FULL_PX + THUMB_EDGE_PX - (ring * k) / 2) + (ring * k) / 2;
    for (const ring of [HAT_RING_PX.compact, HAT_RING_PX.wide]) {
      for (const k of [1, NAV_MOUSE_SCALE]) expect(centreIn(ring, k), `${ring} at ${k}`).toBeGreaterThanOrEqual(JOG_FULL_PX + THUMB_EDGE_PX);
    }
    expect(centreIn(HAT_RING_PX.compact, 1)).toBe(88);
    // (the hint is drawn for a jog that offers the reset)
    offer({ ...jogOf(), reset: vi.fn() });
    expect(rule('.nav-hint')).toContain('right: calc(max(var(--safe-area-right, 0px), var(--nav-right, 0px)) + var(--hat-right));');
  });

  it('the scene\'s own low chips stand inboard of the two controls while they float, so neither is covered', () => {
    expect(NAV_CHIP_GAP_PX).toBe(12);
    // NAV-1127 N7: the Reset chip's anchor goes through the hat's own --hat-right (failure class 6: never the old 20 px)
    // NAV-1127 N2: and inboard of the depth latch's hit area too (it reaches LATCH_OVERHANG units left of the hat's box), by
    // Chromium's touch-adjustment reach (LATCH_CLEAR_PX) past the chip's own 4 px target pad
    expect(LATCH_CLEAR_PX).toBeGreaterThanOrEqual(ORB_PX.clear);
    expect(rule('.cabinet-scene .cabinet-scene__reset')).toContain(
      `right: calc(var(--safe-area-right, 0px) + var(--hat-right) + var(--hat-size) * ${(1 + LATCH_OVERHANG / 100).toFixed(4)} + ${LATCH_CLEAR_PX + 4}px);`,
    );
    expect(rule('.cabinet-scene .cabinet-scene__misfit')).toContain('left: calc(var(--safe-area-left, 0px) + 20px + 42px * var(--nav-k) + 12px);');
  });
});

// NAV-1127 N2 (Ross 11-27): the depth latch on the hat's lower-left shoulder, the Z rail's shape over the dial while it is
// held, and the refused cue; all in the layer's one sheet (CSSOM / <Style>, never a style attribute: the CSP)
describe('NAV-1127 N2: the depth latch and the Z overlay', () => {
  beforeEach(() => {
    render(<FloatingNav />);
    offer(jogOf(drive()));
  });
  const at = (n: number) => `${n.toFixed(3)}%`;

  it('the latch is a [data-nav] part (screenshots mask it); its box is its bubble at LATCH, its hit area LATCH_HIT padded outward', () => {
    expect(Array.from(layer()!.querySelectorAll<HTMLElement>('[data-nav]')).map((n) => n.dataset.nav)).toEqual(['depth', 'hat', 'latch']);
    const box = rule('.nav-latch');
    expect(box).toMatch(/position:\s*absolute;\s*z-index:\s*1;/);
    expect(box).toMatch(/pointer-events:\s*none;/);
    expect(box).toMatch(/touch-action:\s*none;/);
    expect(box).toContain(`left: ${at(LATCH.x - LATCH.r)};`);
    expect(box).toContain(`top: ${at(LATCH.y - LATCH.r)};`);
    expect(box).toContain(`width: ${at(2 * LATCH.r)};`);
    expect(box).toContain(`height: ${at(2 * LATCH.r)};`);
    const hit = rule('.nav-latch::before');
    const of = (n: number) => `${((100 * n) / (2 * LATCH.r)).toFixed(3)}%`;
    expect(hit).toMatch(/pointer-events:\s*auto;/);
    expect(hit).toContain(`left: ${of(LATCH_HIT.box.x - (LATCH.x - LATCH.r))};`);
    expect(hit).toContain(`top: ${of(LATCH_HIT.box.y - (LATCH.y - LATCH.r))};`);
    expect(hit).toContain(`width: ${of(LATCH_HIT.box.w)};`);
    expect(hit).toContain(`height: ${of(LATCH_HIT.box.h)};`);
    expect(hit).toContain(`clip-path: ${LATCH_HIT.clip};`);
    expect(hit).not.toMatch(/background|border|box-shadow|outline/);
    expect(rule('.nav-latch__glyph')).toMatch(/pointer-events:\s*none;/);
    // held: the eye's teal, as the eye's held cue
    expect(rule('.nav-latch[data-held]')).toMatch(/^\s*color:\s*var\(--nav-teal\);\s*$/);
    // its fill under the ring's outline and its arc in the ring's stroke (Look's teal with the rest)
    expect(rule('.nav-hat__latch-fill')).toMatch(/^\s*fill:\s*var\(--nav-fill\);\s*stroke:\s*none;\s*$/);
    expect(rule('.nav-hat__latch-arc')).toMatch(/^\s*fill:\s*none;\s*stroke:\s*var\(--nav-line\);\s*stroke-width:\s*1\.5px;\s*vector-effect:\s*non-scaling-stroke;\s*$/);
    expect(css()).toContain(".nav-hat[data-mode='look'] .nav-hat__latch-arc");
  });

  it('the Z overlay: the rail\'s pill and chevrons over the dial, its own size scaled with the controls; the side arrows go while it shows; no touch', () => {
    const z = rule('.nav-hat__zrail');
    expect(z).toMatch(/position:\s*absolute;/);
    expect(z).toMatch(/pointer-events:\s*none;/);
    expect(z).toContain(`width: calc(${DEPTH_RAIL_PX.width}px * var(--nav-k));`);
    expect(z).toContain(`height: calc(${DEPTH_RAIL_PX.height}px * var(--nav-k));`);
    expect(rule('.nav-hat__zrail::before')).toMatch(/border:\s*1\.5px solid var\(--nav-line\);/);
    expect(rule(".nav-hat[data-mode='depth'] .nav-hat__arrow")).toMatch(/^\s*visibility:\s*hidden;\s*$/);
  });

  it('the refused cue (the Z rail holds the depth): the overlay and the latch turn NAV_REFUSED and the overlay is struck through', () => {
    expect(NAV_REFUSED).not.toBe(NAV_TEAL);
    expect(NAV_REFUSED).not.toBe(NAV_BLUE);
    expect(rule('.nav-hat[data-refused] .nav-hat__zrail, .nav-hat[data-refused] .nav-latch')).toMatch(new RegExp(`^\\s*color:\\s*hsl\\(${NAV_REFUSED} / ${NAV_OPACITY.look}\\);\\s*$`));
    expect(rule('.nav-hat[data-refused] .nav-hat__zrail::after')).toMatch(/content:\s*'';/);
    expect(rule('.nav-hat[data-refused] .nav-hat__zrail::before')).toMatch(/border-color:\s*currentColor;/);
  });
});

describe('the floating controls: beside a pane', () => {
  function Host() {
    const within = useRef<HTMLDivElement>(null);
    return (
      <div>
        <div ref={within} data-testid="col" />
        <FloatingNav within={within} />
      </div>
    );
  }
  let box = { left: 0, right: 870, height: 400 };
  beforeEach(() => {
    box = { left: 0, right: 870, height: 400 };
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return (this.dataset.testid === 'col' ? { left: box.left, right: box.right, top: 0, bottom: box.height, width: box.right - box.left, height: box.height, x: box.left, y: 0 } : { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 }) as DOMRect;
    });
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(870);
  });
  afterEach(() => vi.restoreAllMocks());

  it('they keep to the column the case is in: its left and right insets are the layer\'s, re-read when the window changes', () => {
    render(<Host />);
    offer(jogOf(drive()));
    expect([layer()!.style.getPropertyValue('--nav-left'), layer()!.style.getPropertyValue('--nav-right')]).toEqual(['0px', '0px']);
    // the Info pane opens beside the case (Fold open): the hat stays over the case, not over the pane
    box = { left: 0, right: 510, height: 400 };
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect([layer()!.style.getPropertyValue('--nav-left'), layer()!.style.getPropertyValue('--nav-right')]).toEqual(['0px', '360px']);
    // a column that runs past the window's edges insets nothing
    box = { left: -12, right: 900, height: 400 };
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect([layer()!.style.getPropertyValue('--nav-left'), layer()!.style.getPropertyValue('--nav-right')]).toEqual(['0px', '0px']);
  });

  it('the column\'s own resize re-reads it (the pane opening changes no window); gone, nothing listens on', () => {
    const observed: Element[] = [];
    let fire = () => {};
    const disconnect = vi.fn();
    class RO {
      constructor(cb: () => void) {
        fire = cb;
      }
      observe(el: Element) {
        observed.push(el);
      }
      disconnect = disconnect;
    }
    vi.stubGlobal('ResizeObserver', RO);
    const { unmount } = render(<Host />);
    const withdraw = offer(jogOf(drive()));
    expect(observed.map((el) => (el as HTMLElement).dataset.testid)).toEqual(['col']);
    box = { left: 40, right: 510, height: 400 };
    act(() => fire());
    expect([layer()!.style.getPropertyValue('--nav-left'), layer()!.style.getPropertyValue('--nav-right')]).toEqual(['40px', '360px']);
    withdraw();
    expect(disconnect).toHaveBeenCalledTimes(1);
    unmount();
    vi.unstubAllGlobals();
  });

  it('no column given: the layer keeps to the window, with nothing measured', () => {
    render(<FloatingNav />);
    offer(jogOf(drive()));
    expect(layer()!.style.getPropertyValue('--nav-left')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--hat-ring')).toBe('');
  });

  // chal1 item 4: the ring is chosen by the case column's SHORTER side, not the window's width: the cover held sideways
  // (616 x 217) and the open panel (870 x 335) are wide but short, and the 120 px ring lay wholly over figures there
  it('the ring is chosen by the column\'s shorter side: the wide one only when both sides reach wideFrom; re-chosen as it resizes; gone, the choice goes too', () => {
    const ring = () => document.documentElement.style.getPropertyValue('--hat-ring');
    const resize = (next: typeof box) => {
      box = next;
      act(() => {
        window.dispatchEvent(new Event('resize'));
      });
    };
    const { unmount } = render(<Host />);
    const withdraw = offer(jogOf(drive()));
    // 870 x 400: wide, but short
    expect(ring()).toBe(`${HAT_RING_PX.compact}px`);
    resize({ left: 0, right: 616, height: 217 });
    expect(ring()).toBe(`${HAT_RING_PX.compact}px`);
    // both sides at wideFrom: the wide ring; one px short on either side: the compact one
    resize({ left: 0, right: HAT_RING_PX.wideFrom, height: HAT_RING_PX.wideFrom });
    expect(ring()).toBe(`${HAT_RING_PX.wide}px`);
    resize({ left: 0, right: HAT_RING_PX.wideFrom - 1, height: 900 });
    expect(ring()).toBe(`${HAT_RING_PX.compact}px`);
    resize({ left: 0, right: 900, height: HAT_RING_PX.wideFrom - 1 });
    expect(ring()).toBe(`${HAT_RING_PX.compact}px`);
    resize({ left: 0, right: 1536, height: 700 });
    expect(ring()).toBe(`${HAT_RING_PX.wide}px`);
    // the controls go (the case does): the page keeps no ring of theirs
    withdraw();
    expect(ring()).toBe('');
    offer(jogOf(drive()));
    expect(ring()).toBe(`${HAT_RING_PX.wide}px`);
    unmount();
    expect(ring()).toBe('');
  });
});

describe('the rail and the hat held together (NAV-DEPTH-2: two fingers, two drives)', () => {
  it('each keeps its own finger: the hat\'s lift stops the hat alone; the rail\'s lift stops the depth', () => {
    render(<FloatingNav />);
    const d = drive();
    const t = jogOf(d) as JogTarget & { start: ReturnType<typeof vi.fn>; aim: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> };
    offer(t);
    fireEvent.pointerDown(hat()!, { pointerId: 1, clientX: 400, clientY: 500, button: 0 });
    fireEvent.pointerMove(hat()!, { pointerId: 1, clientX: 440, clientY: 500 });
    fireEvent.pointerDown(rail()!, { pointerId: 2, clientX: 300, clientY: 480, button: 0 });
    fireEvent.pointerMove(rail()!, { pointerId: 2, clientX: 300, clientY: 480 - DEPTH_FULL_PX });
    expect(t.start).toHaveBeenCalledTimes(1);
    expect(t.aim).toHaveBeenLastCalledWith(40, 0);
    expect(d.start).toHaveBeenCalledWith(1);
    // the hat moves on while the rail is held
    fireEvent.pointerMove(hat()!, { pointerId: 1, clientX: 400, clientY: 460 });
    expect(t.aim).toHaveBeenLastCalledWith(0, -40);
    fireEvent.pointerUp(hat()!, { pointerId: 1, clientX: 400, clientY: 460 });
    expect(t.stop).toHaveBeenCalledTimes(1);
    expect(d.stop).not.toHaveBeenCalled();
    fireEvent.pointerMove(rail()!, { pointerId: 2, clientX: 300, clientY: 480 - DEPTH_FULL_PX / 2 });
    expect(d.rate).toHaveBeenLastCalledWith(0.5);
    fireEvent.pointerUp(rail()!, { pointerId: 2, clientX: 300, clientY: 480 - DEPTH_FULL_PX / 2 });
    expect(d.stop).toHaveBeenCalledTimes(1);
    expect(t.stop).toHaveBeenCalledTimes(1);
  });

  it('withdrawn while both are held (the case goes): each drive is stopped, once', () => {
    render(<FloatingNav />);
    const d = drive();
    const t = jogOf(d) as JogTarget & { stop: ReturnType<typeof vi.fn> };
    const withdraw = offer(t);
    fireEvent.pointerDown(hat()!, { pointerId: 1, clientX: 400, clientY: 500, button: 0 });
    fireEvent.pointerMove(hat()!, { pointerId: 1, clientX: 440, clientY: 500 });
    fireEvent.pointerDown(rail()!, { pointerId: 2, clientX: 300, clientY: 480, button: 0 });
    fireEvent.pointerMove(rail()!, { pointerId: 2, clientX: 300, clientY: 440 });
    withdraw();
    expect(layer()).toBeNull();
    expect(t.stop).toHaveBeenCalledTimes(1);
    expect(d.stop).toHaveBeenCalledTimes(1);
  });
});
