import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/preact';
import { CabinetScene } from '../CabinetScene';
import { DEFAULT_CASE_PREFS } from '../casePrefs';
import { FIXTURE_FIGURES } from '../../../dev-fixtures/fixtures';
import type { PictureMargins } from '../figureArt';
import type { AlphaMask } from '../alphaMargin';
import { CAST_LIGHT, __clearCastCache, castShown } from '../castShadow';

// NAV-SHADE cast (Ross 11-24): every figure drawn as its own shape casts its silhouette's shadow, on by default; the
// figures of one surface share one back element and one surface element; the figures' own pictures are untouched.

const read = vi.hoisted(() => ({ margins: null as PictureMargins | null, mask: null as AlphaMask | null }));

vi.mock('../alphaMargin', async (importOriginal) => {
  const real = await importOriginal<typeof import('../alphaMargin')>();
  return {
    ...real,
    useAlphaMarginsOf: (urls: readonly string[]) => new Map(read.margins ? urls.map((u) => [u, read.margins!] as const) : []),
    useContactBand: () => null,
    getAlphaMask: () => read.mask,
  };
});

function fullMask(w: number, h: number): AlphaMask {
  return { width: w, height: h, bits: new Uint8Array(Math.ceil((w * h) / 8)).fill(255), drawn: w * h };
}

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () =>
      ({
        createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(4 * w * h) }),
        putImageData: () => undefined,
      }) as unknown as CanvasRenderingContext2D,
  );
  let n = 0;
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(() => `data:image/png;base64,S${n++}`);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  __clearCastCache();
  read.margins = null;
  read.mask = null;
  history.replaceState(null, '', '/');
});

function scene() {
  const { container } = render(<CabinetScene figures={FIXTURE_FIGURES} onSelect={vi.fn()} prefs={DEFAULT_CASE_PREFS} />);
  return container;
}

const castsOf = (c: ParentNode) => Array.from(c.querySelectorAll<HTMLElement>('.cab-cast'));
const layersOf = (el: HTMLElement) => (el.style.backgroundImage.match(/url\(/g) ?? []).length;
/** Every figure's element as drawn (its matrix, its picture box and clip), keyed by id. */
const figuresOf = (c: ParentNode) => new Map(Array.from(c.querySelectorAll<HTMLElement>('button.cab-figure')).map((b) => [b.dataset.figureId!, b.outerHTML]));

describe('CabinetScene: the cast shadow (NAV-SHADE cast), on by default', () => {
  it('read figures drawn as their own shape cast on their back plane and their surface: one element of each per surface, a layer per figure', () => {
    read.margins = { top: 0.1, bottom: 0.05, left: 0.1, right: 0.1 };
    read.mask = fullMask(16, 32);
    const c = scene();
    const figs = c.querySelectorAll('button.cab-figure[data-art="cutout"], button.cab-figure[data-art="masked"]');
    expect(figs.length).toBeGreaterThan(1);
    const backs = castsOf(c).filter((e) => e.classList.contains('cab-cast--back'));
    const floors = castsOf(c).filter((e) => e.classList.contains('cab-cast--floor'));
    expect(backs.length).toBeGreaterThan(0);
    expect(floors.length).toBeGreaterThan(0);
    // fewer elements than figures (figures share their surface's), every figure a layer of each
    expect(backs.length + floors.length).toBeLessThan(2 * figs.length);
    // the LOD rung: a figure whose layer is drawn under CAST_MIN_PX tall casts nothing (the fixture's 54 mm one here)
    const tall = Array.from(figs).filter((f) => {
      const b = f as HTMLElement;
      const w = JSON.parse(b.dataset.world!) as { y0: number; y1: number };
      return castShown(w.y1 - w.y0, Number(b.style.getPropertyValue('--s')));
    });
    expect(tall.length).toBeGreaterThan(1);
    expect(tall.length).toBeLessThan(figs.length);
    expect(floors.reduce((s, e) => s + layersOf(e), 0)).toBe(tall.length);
    for (const e of [...backs, ...floors]) {
      expect(e.classList.contains('q')).toBe(true);
      expect(e.style.transform).toMatch(/^matrix3d\(/);
      expect(layersOf(e)).toBeGreaterThan(0);
      // each layer its own size and place
      expect(e.style.backgroundSize.split(',')).toHaveLength(layersOf(e));
      expect(e.style.backgroundPosition.split(',')).toHaveLength(layersOf(e));
    }
    expect(Number(backs[0].style.opacity)).toBe(CAST_LIGHT.back);
    expect(Number(floors[0].style.opacity)).toBe(CAST_LIGHT.floor);
    // one bitmap pair per picture, shared: never more data URLs made than two per figure
    expect(vi.mocked(HTMLCanvasElement.prototype.toDataURL).mock.calls.length).toBeLessThanOrEqual(2 * figs.length);
  });

  it("the figures' own elements are the same with the cast on and off (the picture is never touched)", () => {
    read.margins = { top: 0.1, bottom: 0.05, left: 0.1, right: 0.1 };
    read.mask = fullMask(16, 32);
    const on = figuresOf(scene());
    expect(castsOf(document).length).toBeGreaterThan(0);
    cleanup();
    history.replaceState(null, '', '/?cast=0');
    const off = scene();
    expect(castsOf(off)).toHaveLength(0);
    expect(figuresOf(off)).toEqual(on);
  });

  it('a look projects the shadows\' cost with the rest (the figures\' budget spends them), and publishes it', () => {
    read.margins = { top: 0.1, bottom: 0.05, left: 0.1, right: 0.1 };
    read.mask = fullMask(16, 32);
    const c = scene();
    const host = c.querySelector<HTMLElement>('.cabinet-scene')!;
    const at = { pointerId: 1, clientX: 200, clientY: 200, button: 2, pointerType: 'mouse' };
    fireEvent.pointerDown(host, at);
    for (let i = 1; i <= 6; i++) fireEvent.pointerMove(host, { ...at, clientX: 200 + 30 * i });
    fireEvent.pointerUp(host, { ...at, clientX: 380 });
    const budget = JSON.parse(host.dataset.yawBudget!) as { start: { px: { casts: number } } };
    expect(budget.start.px.casts).toBeGreaterThan(0);
    cleanup();
    // off: none projected
    history.replaceState(null, '', '/?cast=0');
    const off = scene().querySelector<HTMLElement>('.cabinet-scene')!;
    fireEvent.pointerDown(off, at);
    for (let i = 1; i <= 6; i++) fireEvent.pointerMove(off, { ...at, clientX: 200 + 30 * i });
    fireEvent.pointerUp(off, { ...at, clientX: 380 });
    expect((JSON.parse(off.dataset.yawBudget!) as { start: { px: { casts: number } } }).start.px.casts).toBe(0);
  });

  it('nothing cast by a figure still being read, or one whose picture has no mask (framed, plate)', () => {
    // being read: drawn as its plate
    read.mask = fullMask(16, 32);
    expect(castsOf(scene())).toHaveLength(0);
    cleanup();
    // read, but no mask (draws nothing, or no canvas)
    read.margins = { top: 0.1, bottom: 0.05, left: 0.1, right: 0.1 };
    read.mask = null;
    expect(castsOf(scene())).toHaveLength(0);
  });
});
