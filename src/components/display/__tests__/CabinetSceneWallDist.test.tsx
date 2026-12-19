import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/preact';
import type { Figure } from '@figurecollecting/fc-shared';
import { CabinetScene } from '../CabinetScene';
import { DEFAULT_CASE_PREFS, type CasePrefs } from '../casePrefs';
import { __clearAlphaMarginCache } from '../alphaMargin';
import { useJogStore } from '../../../stores/jog';

// NAV-1218-W (Ross 12-18, WALLDIST) in the scene: the eye backs off no further than the wall's height plus its margin,
// 5 m of width, the "Furthest back" setting and the room allow, never nearer than the opening view (W1); every depth
// move respects it, and an eye already past it is never pulled in (W5); a new frame works it out again (W7); a back drive
// held against it shows the far cue. The expected distances are the P1 table's (~/tmp/nav-w/PREMISE.md: measured in
// Chromium, worked out by an independent script), pasted, never computed here by the helper under test.

/** The Fold8 cover's case frame (P1) and the Fold8 open panel's in the browser. */
const COVER = { width: 443, height: 418 };
const OPEN = { width: 870, height: 335 };
/** P1, 12.5 % margin: the cover's d_max (the height binds) and opening z; the open panel's opening z (it binds: the floor). */
const COVER_DMAX = 2360.918;
const COVER_OPEN = 2075.69991;
const OPEN_DMAX = 3696.347818;

const sized = (i: number): Figure => ({ _id: `s${i}`, name: `Figure ${i}`, dimensions: { heightMm: 200, widthMm: 100 } }) as Figure;
const FIGURES = Array.from({ length: 120 }, (_, i) => sized(i));
const prefs = (patch: Partial<CasePrefs> = {}): CasePrefs => ({ ...DEFAULT_CASE_PREFS, clearanceMm: 0, ...patch });
const host = () => document.querySelector('.cabinet-scene') as HTMLElement;
const tick = (ms = 16) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });
const z = () => (JSON.parse(host().dataset.camera!) as { z: number }).z;
const farMm = () => Number(host().dataset.farMm);
const depth = () => useJogStore.getState().target!.depth!;
const hold = (r: number) => {
  act(() => {
    expect(depth().start(r)).toBe(true);
  });
  tick();
};
const lift = () => act(() => depth().stop());

let onFurthest = vi.fn();
function scene(patch: Partial<CasePrefs> = {}, frame = COVER) {
  onFurthest = vi.fn();
  const props = { figures: FIGURES, onSelect: vi.fn(), prefs: prefs(patch), frameFallback: frame, onFurthest };
  const utils = render(<CabinetScene {...props} />);
  const again = (next: Partial<CasePrefs>, nextFrame = frame) => utils.rerender(<CabinetScene {...props} prefs={prefs({ ...patch, ...next })} frameFallback={nextFrame} />);
  return { ...utils, again };
}

beforeEach(() => {
  __clearAlphaMarginCache();
  vi.useFakeTimers();
  useJogStore.setState({ target: null });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('NAV-1218-W: the furthest back in the scene', () => {
  it('W1: the cover publishes the P1 d_max (the height binds) and tells its owner; the opening view is inside it', () => {
    scene();
    expect(z()).toBeCloseTo(COVER_OPEN, 2);
    expect(farMm()).toBeCloseTo(COVER_DMAX, 2);
    expect(onFurthest).toHaveBeenLastCalledWith(expect.closeTo(COVER_DMAX, 2));
  });

  it('W5/W6: the Z rail held full back stops at d_max: every frame further or level, never past it, no bounce; the cue shows only there', () => {
    scene();
    hold(-1);
    let last = z();
    let cueFrom = -1;
    for (let i = 0; i < 400; i++) {
      tick();
      const now = z();
      expect(now, `frame ${i}`).toBeGreaterThanOrEqual(last);
      expect(now, `frame ${i}`).toBeLessThanOrEqual(COVER_DMAX + 1);
      if (host().dataset.farLimit === '1' && cueFrom < 0) cueFrom = i;
      last = now;
    }
    // the drive got there (a test that never reached the cap would prove nothing)
    expect(z()).toBeGreaterThan(COVER_DMAX - 1);
    expect(cueFrom).toBeGreaterThan(0);
    expect(host().dataset.farLimit).toBe('1');
    // a forward reach: the cue goes at once
    act(() => depth().rate(1));
    tick();
    expect(host().dataset.farLimit).toBeUndefined();
    act(() => depth().rate(-1));
    for (let i = 0; i < 100; i++) tick();
    expect(host().dataset.farLimit).toBe('1');
    lift();
    expect(host().dataset.farLimit).toBeUndefined();
  });

  it('the far cue: one quiet label in the scene, for the eye only (it carries no control), shown by the host\'s data-far-limit', () => {
    scene();
    const cue = host().querySelector<HTMLElement>('.cabinet-scene__far-cue')!;
    expect(cue.textContent).toBe('Furthest back');
    expect(cue.getAttribute('aria-hidden')).toBe('true');
    expect(cue.querySelector('button, a, input')).toBeNull();
  });

  it('the far cue never sticks on: a window blur mid-hold (the halt path) clears it', () => {
    scene();
    hold(-1);
    for (let i = 0; i < 400; i++) tick();
    expect(host().dataset.farLimit).toBe('1');
    act(() => {
      window.dispatchEvent(new Event('blur'));
    });
    tick();
    expect(host().dataset.farLimit).toBeUndefined();
  });

  it('the far cue never sticks on: letting go of the depth clears it while the hat still drives', () => {
    scene();
    hold(-1);
    for (let i = 0; i < 400; i++) tick();
    expect(host().dataset.farLimit).toBe('1');
    const hat = useJogStore.getState().target!;
    act(() => {
      expect(hat.start()).toBe(true);
      hat.aim(30, 0);
    });
    for (let i = 0; i < 10; i++) tick();
    lift();
    for (let i = 0; i < 10; i++) tick();
    expect(host().dataset.farLimit).toBeUndefined();
    act(() => hat.stop());
    tick();
  });

  it('W4: a nearer setting binds; one nearer than the opening leaves the opening (no back-off, cue at once); the opening never moves', () => {
    const s = scene({ furthestMm: 2250 });
    expect(farMm()).toBe(2250);
    s.again({ furthestMm: 1000 });
    expect(farMm()).toBeCloseTo(COVER_OPEN, 2);
    expect(z()).toBeCloseTo(COVER_OPEN, 2);
    hold(-1);
    for (let i = 0; i < 30; i++) tick();
    expect(z()).toBeCloseTo(COVER_OPEN, 2);
    expect(host().dataset.farLimit).toBe('1');
    lift();
  });

  it('W5: an eye past a limit lowered under it is never pulled in: it stays, may come closer, never goes further', () => {
    const s = scene();
    hold(-1);
    for (let i = 0; i < 400; i++) tick();
    lift();
    const at = z();
    expect(at).toBeGreaterThan(COVER_DMAX - 1);
    s.again({ furthestMm: 1000 });
    tick(200);
    expect(z()).toBe(at);
    hold(-1);
    for (let i = 0; i < 30; i++) tick();
    expect(z()).toBe(at);
    expect(host().dataset.farLimit).toBe('1');
    act(() => depth().rate(1));
    for (let i = 0; i < 30; i++) tick();
    expect(z()).toBeLessThan(at);
    lift();
  });

  it('W7: a new frame works d_max out again (cover -> open panel -> cover), the eye never yanked', () => {
    let size = COVER;
    const proto = Element.prototype;
    const w = Object.getOwnPropertyDescriptor(proto, 'clientWidth');
    const h = Object.getOwnPropertyDescriptor(proto, 'clientHeight');
    Object.defineProperty(proto, 'clientWidth', { configurable: true, get(this: HTMLElement) { return this.classList.contains('cabinet-scene') ? size.width : 0; } });
    Object.defineProperty(proto, 'clientHeight', { configurable: true, get(this: HTMLElement) { return this.classList.contains('cabinet-scene') ? size.height : 0; } });
    const fold = (next: typeof COVER) => {
      size = next;
      act(() => {
        window.dispatchEvent(new Event('resize'));
      });
    };
    try {
      scene();
      expect(farMm()).toBeCloseTo(COVER_DMAX, 2);
      // unfolded: the open panel's own limit; back off to it there
      fold(OPEN);
      expect(farMm()).toBeCloseTo(OPEN_DMAX, 2);
      expect(onFurthest).toHaveBeenLastCalledWith(expect.closeTo(OPEN_DMAX, 2));
      hold(-1);
      for (let i = 0; i < 400; i++) tick();
      lift();
      const at = z();
      expect(at).toBeGreaterThan(COVER_DMAX + 1000);
      // folded again: the cover's limit, nearer than the eye stands: the eye stays, and backs no further
      fold(COVER);
      expect(farMm()).toBeCloseTo(COVER_DMAX, 2);
      expect(onFurthest).toHaveBeenLastCalledWith(expect.closeTo(COVER_DMAX, 2));
      tick(200);
      expect(z()).toBe(at);
      hold(-1);
      for (let i = 0; i < 30; i++) tick();
      expect(z()).toBe(at);
      lift();
    } finally {
      Object.defineProperty(proto, 'clientWidth', w!);
      Object.defineProperty(proto, 'clientHeight', h!);
    }
  });
});
