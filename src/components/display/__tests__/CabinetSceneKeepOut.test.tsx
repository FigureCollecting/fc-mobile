import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/preact';
import type { Figure } from '@figurecollecting/fc-shared';
import { CabinetScene } from '../CabinetScene';
import { DEFAULT_CASE_PREFS, type CasePrefs } from '../casePrefs';
import { __clearAlphaMarginCache } from '../alphaMargin';
import { NAV_KEEP_BELOW_PX } from '../navTuning';

// NAVCOVER (option A), in the scene: the controls' columns are two empty boxes the scene measures (navVars' NAV_KEEP_CSS:
// their widths are the controls' CSS sizes, 0 from NAV_KEEP_BELOW_PX of scene height up); on a short scene the camera's
// frame is cropped to the room between them and stands there, its lens kept. jsdom lays nothing out: the host's size and
// the boxes' widths are set here.

const sized = (i: number): Figure => ({ _id: `s${i}`, name: `Figure ${i}`, dimensions: { heightMm: 200, widthMm: 100 } }) as Figure;
const FIGURES = Array.from({ length: 120 }, (_, i) => sized(i));
const prefs = (patch: Partial<CasePrefs> = {}): CasePrefs => ({ ...DEFAULT_CASE_PREFS, clearanceMm: 0, ...patch });
const host = () => document.querySelector('.cabinet-scene') as HTMLElement;
const frameBox = () => document.querySelector('.cabinet-scene__frame') as HTMLElement;
const cam = () => JSON.parse(host().dataset.camera!) as { x: number; y: number; z: number; focalPx: number; width: number; height: number };

let size = { width: 616, height: 217 };
let columns = { left: 70, right: 191 };
const observed: Element[] = [];
const proto = Element.prototype;
const saved = {
  w: Object.getOwnPropertyDescriptor(proto, 'clientWidth')!,
  h: Object.getOwnPropertyDescriptor(proto, 'clientHeight')!,
  rect: proto.getBoundingClientRect,
  ro: globalThis.ResizeObserver,
};

beforeEach(() => {
  __clearAlphaMarginCache();
  vi.useFakeTimers();
  observed.length = 0;
  Object.defineProperty(proto, 'clientWidth', { configurable: true, get(this: HTMLElement) { return this.classList.contains('cabinet-scene') ? size.width : 0; } });
  Object.defineProperty(proto, 'clientHeight', { configurable: true, get(this: HTMLElement) { return this.classList.contains('cabinet-scene') ? size.height : 0; } });
  proto.getBoundingClientRect = function (this: Element) {
    const width = this.classList.contains('cabinet-scene__keep-l') ? columns.left : this.classList.contains('cabinet-scene__keep-r') ? columns.right : 0;
    return { x: 0, y: 0, left: 0, top: 0, right: width, bottom: 0, width, height: 0, toJSON: () => ({}) } as DOMRect;
  };
  globalThis.ResizeObserver = class {
    observe(el: Element) {
      observed.push(el);
    }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Object.defineProperty(proto, 'clientWidth', saved.w);
  Object.defineProperty(proto, 'clientHeight', saved.h);
  proto.getBoundingClientRect = saved.rect;
  globalThis.ResizeObserver = saved.ro;
});

const scene = () => render(<CabinetScene figures={FIGURES} onSelect={vi.fn()} prefs={prefs()} frameFallback={size} />);
const resize = () =>
  act(() => {
    window.dispatchEvent(new Event('resize'));
  });

describe('NAVCOVER: the scene measures the controls\' columns and stands its frame between them', () => {
  it('holds the two columns first in the scene, under the picture, drawn nowhere, and watches them for a change of their own', () => {
    scene();
    const keep = host().firstElementChild as HTMLElement;
    expect(keep.className).toBe('cabinet-scene__keep');
    expect(keep.getAttribute('aria-hidden')).toBe('true');
    expect([...keep.children].map((c) => c.className)).toEqual(['cabinet-scene__keep-l', 'cabinet-scene__keep-r']);
    expect(observed.map((e) => e.className)).toEqual(['cabinet-scene', 'cabinet-scene__keep-l', 'cabinet-scene__keep-r']);
  });

  it('a short scene: the frame is the room between the columns, standing at the left column\'s edge, at the whole scene\'s lens', () => {
    size = { width: 616, height: 217 };
    columns = { left: 70, right: 191 };
    scene();
    const c = cam();
    expect(c.width).toBe(616 - 70 - 191);
    expect(c.height).toBe(217);
    expect(frameBox().style.width).toBe(`${616 - 70 - 191}px`);
    expect(frameBox().style.left).toBe('70px');
    const lens = c.focalPx;
    // the same scene with no columns: the whole width, at the same lens and distance
    cleanup();
    columns = { left: 0, right: 0 };
    scene();
    expect(cam().width).toBe(616);
    expect(cam().focalPx).toBe(lens);
    expect(frameBox().style.left).toBe('0px');
  });

  it(`a tall scene (${NAV_KEEP_BELOW_PX} px and up): a column the scene still read changes nothing`, () => {
    size = { width: 616, height: NAV_KEEP_BELOW_PX };
    columns = { left: 70, right: 191 };
    scene();
    expect(cam().width).toBe(616);
    expect(frameBox().style.left).toBe('0px');
  });

  it('a resize across the line re-frames: cropped below it, whole at it, cropped again, the pose kept', () => {
    size = { width: 616, height: NAV_KEEP_BELOW_PX - 1 };
    columns = { left: 70, right: 191 };
    scene();
    const opened = cam();
    expect(opened.width).toBe(616 - 261);
    size = { width: 616, height: NAV_KEEP_BELOW_PX };
    resize();
    expect(cam().width).toBe(616);
    expect(frameBox().style.left).toBe('0px');
    size = { width: 616, height: NAV_KEEP_BELOW_PX - 1 };
    resize();
    expect(cam().width).toBe(616 - 261);
    expect(frameBox().style.left).toBe('70px');
    expect([cam().x, cam().y, cam().z]).toEqual([opened.x, opened.y, opened.z]);
  });

  it('a fractional column (the mouse scale) is read up to whole px: the frame stands on a whole px', () => {
    size = { width: 616, height: 217 };
    columns = { left: 63.7, right: 171.5 };
    scene();
    expect(frameBox().style.left).toBe('64px');
    expect(cam().width).toBe(616 - 64 - 172);
  });

  it('a column that changes by itself (the controls\' sizes) is read again; the same widths again re-render nothing new', () => {
    size = { width: 616, height: 217 };
    columns = { left: 70, right: 191 };
    scene();
    columns = { left: 60, right: 171 };
    resize();
    expect(cam().width).toBe(616 - 60 - 171);
    expect(frameBox().style.left).toBe('60px');
    resize();
    expect(cam().width).toBe(616 - 60 - 171);
  });
});
