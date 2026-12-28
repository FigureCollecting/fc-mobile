// LOAD-BOLT: the case says whether something has arrived that its wall has not laid out yet, each time a picture is measured
// too (a sign of progress), and no more once it is gone.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/preact';
import type { Figure } from '@figurecollecting/fc-shared';
import { CabinetScene } from '../CabinetScene';
import { DEFAULT_CASE_PREFS } from '../casePrefs';
import type { FigureImageRef } from '../figureArt';
import type { AlphaMargins } from '../alphaMargin';
import { QUIET_MS, REVEAL_MAX_MS } from '../layoutBasis';

const measured = vi.hoisted(() => ({ margins: new Map<string, AlphaMargins>(), last: null as null | { key: string; map: Map<string, AlphaMargins> } }));
vi.mock('../alphaMargin', async (importOriginal) => {
  const real = await importOriginal<typeof import('../alphaMargin')>();
  return {
    ...real,
    useAlphaMarginsOf: (urls: readonly string[]) => {
      const known = urls.filter((u) => measured.margins.has(u));
      const key = known.join('|');
      if (measured.last?.key !== key) measured.last = { key, map: new Map(known.map((u) => [u, measured.margins.get(u)!])) };
      return measured.last.map;
    },
    useContactBand: () => null,
    alphaPictureLoaded: () => undefined,
  };
});

const FIGURES = [0, 1, 2].map((n) => ({ _id: `f${n}`, name: `Figure ${n}`, manufacturer: 'M', scale: '1/7', userId: 'u', createdAt: '', updatedAt: '', dimensions: { heightMm: 200 } }) as Figure);
const mask = (f: Figure) => `/mask-${f._id}.png`;
const imageFor = (f: Figure): FigureImageRef => ({ url: `/c-${f._id}.png`, maskUrl: mask(f), width: 550, height: 800 });
const arrive = (f: Figure) => measured.margins.set(mask(f), { top: 0, bottom: 0, left: 0, right: 0 });
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  measured.margins.clear();
  measured.last = null;
  vi.useRealTimers();
});

describe('CabinetScene, onWallWaiting', () => {
  it('from the first figures until all of them are measured and laid out, a word for each measured; false once the case goes', () => {
    const words: boolean[] = [];
    const onWallWaiting = (waits: boolean) => void words.push(waits);
    const props = { figures: FIGURES, onSelect: vi.fn(), prefs: DEFAULT_CASE_PREFS, steadyLayout: true, imagesComplete: false, imageFor, onWallWaiting };
    const { rerender, unmount } = render(<CabinetScene {...props} />);
    expect(words).toEqual([true]);
    wait(REVEAL_MAX_MS);
    for (const f of FIGURES) {
      arrive(f);
      rerender(<CabinetScene {...props} />);
    }
    expect(words).toEqual([true, true, true, true]);
    // one picture never comes (imagesComplete stays false): the wall is laid out after a quiet spell, and waits no more
    wait(QUIET_MS);
    expect(words).toEqual([true, true, true, true, false]);
    unmount();
    expect(words.at(-1)).toBe(false);
  });

  it('gone while it waits: it waits no more', () => {
    const words: boolean[] = [];
    const { unmount } = render(<CabinetScene figures={FIGURES} onSelect={vi.fn()} prefs={DEFAULT_CASE_PREFS} steadyLayout imagesComplete={false} imageFor={imageFor} onWallWaiting={(w) => void words.push(w)} />);
    unmount();
    expect(words).toEqual([true, false]);
  });
});
