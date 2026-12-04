import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/preact';
import type { Figure } from '@figurecollecting/fc-shared';
import { CabinetScene } from '../CabinetScene';
import { DEFAULT_CASE_PREFS } from '../casePrefs';
import { __clearAlphaMarginCache } from '../alphaMargin';
import { useJogStore } from '../../../stores/jog';
import { FIGURE_TEXEL_MAX } from '../caseCull';
import { project, type Camera } from '../caseCamera';

// SHARP-2 (Ross 11-24, "raise limit"): walked up close, a figure is drawn at the px per mm the screen shows it, up to
// FIGURE_TEXEL_MAX, where the scene (its faces, its mesh shelves) stays at 1; at the opening nothing changes.

const PC = { width: 1280, height: 660 };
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
    render(<CabinetScene figures={FIGURES} onSelect={vi.fn()} prefs={{ ...DEFAULT_CASE_PREFS, clearanceMm: 0 }} frameFallback={PC} />);
    const s = Number(host().dataset.pxPerMm);
    expect(s).toBeLessThan(1);
    expect(Number(host().dataset.figurePxPerMm)).toBe(s);
    expect(Math.max(...figureScales())).toBe(s);
  });

  it('walked up close (the scene at its 1 px per mm), the nearest figures are drawn finer than 1, up to the ceiling, never past it', () => {
    render(<CabinetScene figures={FIGURES} onSelect={vi.fn()} prefs={{ ...DEFAULT_CASE_PREFS, clearanceMm: 0 }} frameFallback={PC} />);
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

  it('LOD-STEP: while the rocker is still held, the step-ups go past 1 too, each finer than the last; at its rest nothing steps back', () => {
    render(<CabinetScene figures={FIGURES} onSelect={vi.fn()} prefs={{ ...DEFAULT_CASE_PREFS, clearanceMm: 0 }} frameFallback={PC} />);
    const seen: number[] = [Number(host().dataset.figurePxPerMm)];
    act(() => {
      depth().start(1);
    });
    for (let i = 0; i < 240; i++) {
      tick();
      const fs = Number(host().dataset.figurePxPerMm);
      if (fs !== seen.at(-1)) seen.push(fs);
    }
    // still held: the nearest the centre is drawn past the scene's 1, the room's faces kept till the rest
    expect(seen.at(-1)).toBeGreaterThan(1);
    expect(Math.max(...figureScales())).toBe(seen.at(-1));
    act(() => depth().stop());
    tick(500);
    seen.push(Number(host().dataset.figurePxPerMm));
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    // at most one full render draws at 1 or under on the way and nothing toggles: few steps, not one a frame
    expect(new Set(seen).size).toBeLessThanOrEqual(10);
  });

  it('walked sideways close up with the hat still held, the scene renders again and no figure in view is drawn softer, then sharper', () => {
    render(<CabinetScene figures={Array.from({ length: 300 }, (_, i) => sized(i))} onSelect={vi.fn()} prefs={{ ...DEFAULT_CASE_PREFS, clearanceMm: 0 }} frameFallback={PC} />);
    walkIn(90);
    const seen = new Map<string, number[]>();
    let renders = 0;
    let last = '';
    const note = () => {
      const now = host().dataset.cullX!;
      if (now === last) return;
      last = now;
      renders++;
      const camera = JSON.parse(host().dataset.camera!) as Camera;
      for (const b of host().querySelectorAll<HTMLElement>('button.cab-figure')) {
        const w = JSON.parse(b.dataset.world!) as { x0: number; x1: number; y0: number; y1: number; z: number };
        const q = project({ ...camera, frame: PC }, [(w.x0 + w.x1) / 2, (w.y0 + w.y1) / 2, w.z]);
        if (q.x < 0 || q.x > PC.width || q.y < 0 || q.y > PC.height) continue;
        const id = b.getAttribute('aria-label')!;
        seen.set(id, [...(seen.get(id) ?? []), Number(b.style.getPropertyValue('--s'))]);
      }
    };
    const jog = useJogStore.getState().target!;
    act(() => void jog.start());
    act(() => jog.aim(60, 0));
    for (let i = 0; i < 200; i++) {
      tick();
      note();
    }
    act(() => jog.stop());
    expect(renders).toBeGreaterThan(3);
    const tracks = [...seen.values()];
    expect(Math.max(...tracks.flat())).toBeGreaterThan(1);
    for (const ks of tracks) {
      const turns = ks.slice(1).map((k, i) => Math.sign(k - ks[i])).filter((d) => d !== 0);
      expect(turns.some((d, i) => i > 0 && turns[i - 1] < 0 && d > 0), ks.join(' ')).toBe(false);
      // and once drawn finer than the scene's 1 it stays so while it is in view
      const first = ks.findIndex((k) => k > 1);
      if (first >= 0) expect(Math.min(...ks.slice(first)), ks.join(' ')).toBeGreaterThan(1);
    }
  });
});
