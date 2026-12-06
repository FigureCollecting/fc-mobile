import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/preact';
import type { FigureArt } from '../figureArt';
import { PLATE_AFTER_FRAMES, PLATE_AFTER_MS, useReturningPicture, type ReturningPicture } from '../useReturningPicture';

// CASE-BLANK-RETURN: a figure whose alpha was read before its element was made gets its plate only where its picture is still
// not in after a short wait (time and frames both); one in before that shows no plate, not for one render. A masked one's
// picture is asked for by the hook alone, and the request ends as its figure leaves.

const PHOTO = 'https://images.test/a.webp';
const MASK = 'https://images.test/a-mask.png';
const MASKED: FigureArt = { kind: 'masked', url: PHOTO, maskUrl: MASK, alphaUrl: MASK };
const CUTOUT: FigureArt = { kind: 'cutout', url: PHOTO, alphaUrl: PHOTO };

/** An image the browser has (`complete`) or is fetching, loaded or failed when the test says; `ended`: its src was taken away. */
class FakeImage extends EventTarget {
  crossOrigin: string | null = null;
  fetchPriority = 'auto';
  src = '';
  ended = false;
  complete = images.held;
  naturalWidth = images.held ? 550 : 0;
  constructor() {
    super();
    images.asked.push(this);
  }
  removeAttribute(name: string) {
    if (name === 'src') this.ended = true;
  }
  /** decode() refused, or never answered: nothing may wait on it. */
  decode = () => Promise.reject(new Error('undecoded'));
  /** In, its event not told yet. */
  arrive() {
    Object.assign(this, { complete: true, naturalWidth: 550 });
  }
  land() {
    this.arrive();
    this.dispatchEvent(new Event('load'));
  }
  fail() {
    this.complete = true;
    this.dispatchEvent(new Event('error'));
  }
}
const images = { held: false, asked: [] as FakeImage[] };
/** The frame clock: `frames(n, ms)` draws n frames, ms apart. */
const clock = { now: 0, waiting: new Map<number, () => void>(), id: 0 };
const frames = (n: number, ms: number) =>
  act(() => {
    for (let i = 0; i < n; i++) {
      clock.now += ms;
      const due = [...clock.waiting.values()];
      clock.waiting.clear();
      due.forEach((f) => f());
    }
  });
/** Past the wait, at 60 frames a second. */
const pastTheWait = () => frames(Math.max(PLATE_AFTER_FRAMES, Math.ceil(PLATE_AFTER_MS / 16)), 17);
const told = (answer: () => void) => act(answer);

function waits(art: FigureArt, { read = true, late = false, img = undefined as FakeImage | undefined } = {}) {
  const box = { current: { querySelector: () => img } as unknown as HTMLElement };
  const renders: ReturningPicture[] = [];
  const hook = renderHook(
    (p: { art: FigureArt; read: boolean; late: boolean }) => {
      const state = useReturningPicture(p.art, p.read, p.late, box);
      renders.push(state);
      return state;
    },
    { initialProps: { art, read, late } },
  );
  return { ...hook, renders };
}

beforeEach(() => {
  Object.assign(images, { held: false, asked: [] });
  clock.waiting.clear();
  vi.stubGlobal('Image', FakeImage);
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => (clock.waiting.set(++clock.id, f), clock.id));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => void clock.waiting.delete(id));
  vi.spyOn(performance, 'now').mockImplementation(() => clock.now);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('useReturningPicture', () => {
  it('a masked figure past the wait has its plate until both its photo and its mask are in, each asked for as CSS asks, ahead of what is in no view', () => {
    const { result, renders } = waits(MASKED);
    expect(images.asked.map((i) => [i.src, i.crossOrigin, i.fetchPriority])).toEqual([
      [PHOTO, null, 'high'],
      [MASK, 'anonymous', 'high'],
    ]);
    expect(renders, 'CSS never draws it, so never asks for it, before it is in').not.toContain('in');
    expect(result.current).toBe('asked');
    pastTheWait();
    expect(result.current).toBe('plate');
    told(() => images.asked[0].land());
    expect(result.current, 'the mask not in yet').toBe('plate');
    told(() => images.asked[1].land());
    expect(result.current).toBe('in');
    expect(images.asked.map((i) => i.ended)).toEqual([false, false]);
  });

  it('a cut-out waits for its own image, asks for no other and never takes its src away', () => {
    const img = new FakeImage();
    images.asked.length = 0;
    const { result, renders, unmount } = waits(CUTOUT, { img });
    expect(renders).not.toContain('asked');
    pastTheWait();
    expect(images.asked).toEqual([]);
    expect(result.current).toBe('plate');
    told(() => img.land());
    expect(result.current).toBe('in');
    unmount();
    const left = new FakeImage();
    waits(CUTOUT, { img: left }).unmount();
    expect([img.ended, left.ended]).toEqual([false, false]);
  });

  it('a picture in within the wait shows no plate, then or later', () => {
    const { result, renders } = waits(MASKED);
    frames(PLATE_AFTER_FRAMES - 1, 17);
    told(() => images.asked.forEach((i) => i.land()));
    expect(result.current).toBe('in');
    pastTheWait();
    expect(renders).not.toContain('plate');
    expect(clock.waiting.size, 'no frame asked for any more').toBe(0);
  });

  // CASE-PLATE-FLAKE: the race between the wait and a picture that comes back slowly (a storage stall in the service worker),
  // the load landing just inside or just past the wait. Inside: never a plate, not for one render. Past: the plate, then in.
  // the measured wait as numbers, not the constants: a change to either is seen here (#167 measured them)
  it.each([
    ['9 frames in 153 ms: the frames not yet passed', 9, 17, false],
    ['10 frames in 149 ms: the time not yet passed', 10, 14.9, false],
    ['10 frames in 150 ms: both passed, the load a frame later', 10, 15, true],
  ])('a picture that lands after %s', (_, n, ms, plated) => {
    const { result, renders } = waits(MASKED);
    frames(n, ms);
    expect(result.current).toBe(plated ? 'plate' : 'asked');
    if (plated) frames(1, 17);
    told(() => images.asked.forEach((i) => i.land()));
    expect(result.current).toBe('in');
    expect(renders.includes('plate')).toBe(plated);
    frames(2, 17);
    expect(clock.waiting.size, 'no frame asked for any more').toBe(0);
    expect(result.current).toBe('in');
  });

  it('a plate clears in the same turn its picture loads, no frame asked for while it stands', () => {
    const { result } = waits(MASKED);
    pastTheWait();
    expect(result.current).toBe('plate');
    expect(clock.waiting.size, 'the plate waits on the load, not on a frame').toBe(0);
    told(() => images.asked.forEach((i) => i.land()));
    expect(result.current).toBe('in');
    frames(2, 17);
    expect(clock.waiting.size).toBe(0);
  });

  it('a picture that has arrived as the wait ends, its load not told yet, shows no plate', () => {
    const { result, renders } = waits(MASKED);
    images.asked.forEach((i) => i.arrive());
    pastTheWait();
    told(() => images.asked.forEach((i) => i.land()));
    expect(result.current).toBe('in');
    expect(renders).not.toContain('plate');
  });

  it('neither a few long frames nor many short ones are the wait: it takes the time and the frames', () => {
    const slow = waits(MASKED);
    frames(PLATE_AFTER_FRAMES - 1, 1000);
    expect(slow.result.current).toBe('asked');
    frames(1, 1000);
    expect(slow.result.current).toBe('plate');
    const fast = waits(MASKED);
    frames(2 * PLATE_AFTER_FRAMES - 3, 8);
    expect(fast.result.current, '120 frames a second').toBe('asked');
    frames(3, 8);
    expect(fast.result.current).toBe('plate');
  });

  it('a picture the browser still has is drawn at once, and held until CSS has it, two frames on', () => {
    images.held = true;
    const masked = waits(MASKED);
    const cutout = waits(CUTOUT, { img: new FakeImage() });
    expect([masked.result.current, cutout.result.current]).toEqual(['in', 'in']);
    expect([...masked.renders, ...cutout.renders]).not.toContain('plate');
    frames(1, 17);
    expect(clock.waiting.size).toBe(2);
    frames(1, 17);
    expect(clock.waiting.size).toBe(0);
  });

  it('one not read yet, framed or a plate waits for nothing, and asks for nothing', () => {
    const cases: [FigureArt, boolean][] = [
      [MASKED, false],
      [{ kind: 'framed', url: PHOTO }, true],
      [{ kind: 'plate' }, true],
    ];
    const all = cases.map(([art, read]) => waits(art, { read }));
    pastTheWait();
    for (const { renders } of all) expect(new Set(renders)).toEqual(new Set(['in']));
    expect(images.asked).toEqual([]);
  });

  it('one read while its element stands is not asked for again', () => {
    const { result, rerender } = waits(MASKED, { read: false });
    rerender({ art: MASKED, read: true, late: false });
    pastTheWait();
    expect(result.current).toBe('in');
    expect(images.asked).toEqual([]);
  });

  it('one that fails gets its plate at once, its other request ended, until its photo loads after all', () => {
    const { result, rerender } = waits(MASKED);
    told(() => images.asked[0].fail());
    expect(result.current).toBe('plate');
    expect(images.asked[1].ended).toBe(true);
    told(() => images.asked[1].fail());
    pastTheWait();
    expect(result.current).toBe('plate');
    images.held = true;
    rerender({ art: MASKED, read: true, late: true });
    expect(result.current).toBe('in');
  });

  it('a picture that changes is waited for anew, whatever the one before does', () => {
    const { result, rerender } = waits(MASKED);
    const before = [...images.asked];
    rerender({ art: { ...MASKED, url: 'https://images.test/b.webp' }, read: true, late: false });
    expect(before.map((i) => i.ended)).toEqual([true, true]);
    pastTheWait();
    told(() => before.forEach((i) => i.land()));
    expect(result.current).toBe('plate');
    told(() => images.asked.slice(2).forEach((i) => i.land()));
    expect(result.current).toBe('in');
  });

  it.each([
    ['in within the wait', false, (i: FakeImage) => i.land()],
    ['in after its plate came', true, (i: FakeImage) => i.land()],
    ['failed', true, (i: FakeImage) => i.fail()],
  ])('the images it asked with are let go, the figure still drawn: %s', async (_, past, answer) => {
    const { result } = waits(MASKED);
    const held = images.asked.map((i) => new WeakRef(i));
    frames(1, 17);
    if (past) pastTheWait();
    told(() => images.asked.forEach(answer));
    frames(2, 17);
    images.asked = [];
    setFlagsFromString('--expose-gc');
    const gc = runInNewContext('gc') as () => void;
    for (let i = 0; i < 3; i++) {
      await new Promise((r) => setTimeout(r, 0));
      gc();
    }
    expect(held.map((w) => w.deref())).toEqual([undefined, undefined]);
    expect(result.current).not.toBe('asked');
  });

  it.each([
    ['within the wait', 2],
    ['its plate up', PLATE_AFTER_FRAMES],
  ])('one that leaves the view ends the requests not answered yet, and asks for no more frames: %s', (_, n) => {
    const { unmount } = waits(MASKED);
    frames(n, 17);
    told(() => images.asked[0].land());
    unmount();
    expect(images.asked.map((i) => i.ended)).toEqual([false, true]);
    expect(clock.waiting.size).toBe(0);
  });
});
