import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/preact';
import type { Figure } from '@figurecollecting/fc-shared';
import { CabinetScene } from '../CabinetScene';
import { DEFAULT_CASE_PREFS } from '../casePrefs';
import { __clearAlphaMarginCache } from '../alphaMargin';
import { useJogStore } from '../../../stores/jog';
import { FIGURE_TEXEL_MAX } from '../caseCull';

// SHARP-2 (Ross 11-24, "raise limit"): walked up close, a figure is drawn at the px per mm the screen shows it, up to
// FIGURE_TEXEL_MAX, where the scene (its faces, its mesh shelves) stays at 1; at the opening nothing changes.

const COVER = { width: 443, height: 418 };
const sized = (i: number): Figure => ({ _id: `s${i}`, name: `Figure ${i}`, dimensions: { heightMm: 200, widthMm: 100 } }) as Figure;
const FIGURES = Array.from({ length: 40 }, (_, i) => sized(i));
const host = () => document.querySelector('.cabinet-scene') as HTMLElement;
const tick = (ms = 16) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });
const figureScales = () => Array.from(host().querySelectorAll<HTMLElement>('button.cab-figure')).map((b) => Number(b.style.getPropertyValue('--s')));
const depth = () => useJogStore.getState().target!.depth!;

/** The depth rocker held forward `frames` frames, then let go: the eye walks toward the wall and the scene rests there. */
function walkIn(frames: number) {
  act(() => {
    depth().start(1);
  });
  for (let i = 0; i < frames; i++) tick();
  act(() => depth().stop());
  tick(500);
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

describe('SHARP-2: close figures drawn sharper than the scene', () => {
  it('at the opening the figures are drawn at the scene\'s px per mm, no finer', () => {
    render(<CabinetScene figures={FIGURES} onSelect={vi.fn()} prefs={{ ...DEFAULT_CASE_PREFS, clearanceMm: 0 }} frameFallback={COVER} />);
    const s = Number(host().dataset.pxPerMm);
    expect(s).toBeLessThan(1);
    expect(Number(host().dataset.figurePxPerMm)).toBe(s);
    expect(Math.max(...figureScales())).toBe(s);
  });

  it('walked up close (the scene at its 1 px per mm), the nearest figures are drawn finer than 1, up to the ceiling, never past it', () => {
    render(<CabinetScene figures={FIGURES} onSelect={vi.fn()} prefs={{ ...DEFAULT_CASE_PREFS, clearanceMm: 0 }} frameFallback={COVER} />);
    const z0 = JSON.parse(host().dataset.camera!).z as number;
    walkIn(240);
    expect(JSON.parse(host().dataset.camera!).z).toBeLessThan(z0);
    expect(Number(host().dataset.pxPerMm)).toBe(1);
    const scales = figureScales();
    expect(scales.length).toBeGreaterThan(0);
    // the nearest figure: finer than the scene's 1 px per mm (today capped at it)
    expect(Math.max(...scales)).toBeGreaterThan(1);
    const fs = Number(host().dataset.figurePxPerMm);
    expect(fs).toBeLessThanOrEqual(FIGURE_TEXEL_MAX);
    expect(Math.max(...scales)).toBe(fs);
  });
});
