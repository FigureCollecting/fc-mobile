import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/preact';
import type { FigureArt } from '../figureArt';
import { PLATE_AFTER_FRAMES, PLATE_AFTER_MS, useReturningPicture } from '../useReturningPicture';

// CASE-BLANK-RETURN: a figure whose alpha was read before its element was made gets its plate only where its picture is still
// not in after a short wait (time and frames both); one in before that shows no plate, not for one render.

const PHOTO = 'https://images.test/a.webp';
const MASK = 'https://images.test/a-mask.png';
const MASKED: FigureArt = { kind: 'masked', url: PHOTO, maskUrl: MASK, alphaUrl: MASK };
const CUTOUT: FigureArt = { kind: 'cutout', url: PHOTO, alphaUrl: PHOTO };

/** An image the browser has (`complete`) or is fetching, decoded or failed when the test says. */
class FakeImage {
  crossOrigin: string | null = null;
  src = '';
  complete = images.held;
  naturalWidth = images.held ? 550 : 0;
  land!: () => void;
  fail!: () => void;
  decode = () =>
    new Promise<void>((resolve, reject) => {
      this.land = resolve;
      this.fail = () => {
        this.complete = true;
        reject(new Error('undecoded'));
      };
    });
  constructor() {
    images.asked.push(this);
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
/** `answer`, and all that waits on its promises. */
const settled = (answer: () => void) =>
  act(async () => {
    answer();
    await new Promise((r) => setTimeout(r, 0));
  });

function waits(art: FigureArt, { read = true, late = false, img = undefined as FakeImage | undefined } = {}) {
  const box = { current: { querySelector: () => img } as unknown as HTMLElement };
  const renders: boolean[] = [];
  const hook = renderHook(
    (p: { art: FigureArt; read: boolean; late: boolean }) => {
      const waiting = useReturningPicture(p.art, p.read, p.late, box);
      renders.push(waiting);
      return waiting;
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
  it('a masked figure past the wait has its plate until both its photo and its mask are in, each asked for as CSS asks', async () => {
    const { result } = waits(MASKED);
    expect(images.asked.map((i) => [i.src, i.crossOrigin])).toEqual([
      [PHOTO, null],
      [MASK, 'anonymous'],
    ]);
    expect(result.current).toBe(false);
    pastTheWait();
    expect(result.current).toBe(true);
    await settled(() => images.asked[0].land());
    expect(result.current, 'the mask not in yet').toBe(true);
    await settled(() => images.asked[1].land());
    expect(result.current).toBe(false);
  });

  it('a cut-out waits for its own image, and asks for no other', async () => {
    const img = new FakeImage();
    images.asked.length = 0;
    const { result } = waits(CUTOUT, { img });
    pastTheWait();
    expect(images.asked).toEqual([]);
    expect(result.current).toBe(true);
    await settled(() => img.land());
    expect(result.current).toBe(false);
  });

  it('a picture in within the wait shows no plate, then or later', async () => {
    const { renders } = waits(MASKED);
    frames(PLATE_AFTER_FRAMES - 1, 17);
    await settled(() => images.asked.forEach((i) => i.land()));
    pastTheWait();
    expect(renders).not.toContain(true);
    expect(clock.waiting.size, 'no frame asked for any more').toBe(0);
  });

  it('a picture loaded within the wait shows no plate, however long its decode() takes', async () => {
    const { renders } = waits(MASKED);
    images.asked.forEach((i) => Object.assign(i, { complete: true, naturalWidth: 550 }));
    pastTheWait();
    pastTheWait();
    expect(clock.waiting.size).toBe(0);
    await settled(() => images.asked.forEach((i) => i.land()));
    expect(renders).not.toContain(true);
  });

  it('neither a few long frames nor many short ones are the wait: it takes the time and the frames', () => {
    const slow = waits(MASKED);
    frames(PLATE_AFTER_FRAMES - 1, 1000);
    expect(slow.result.current).toBe(false);
    frames(1, 1000);
    expect(slow.result.current).toBe(true);
    const fast = waits(MASKED);
    frames(2 * PLATE_AFTER_FRAMES - 3, 8);
    expect(fast.result.current, '120 frames a second').toBe(false);
    frames(3, 8);
    expect(fast.result.current).toBe(true);
  });

  it('a picture the browser still has is drawn at once, and nothing is waited for', () => {
    images.held = true;
    const masked = waits(MASKED);
    const cutout = waits(CUTOUT, { img: new FakeImage() });
    expect(clock.waiting.size).toBe(0);
    expect([...masked.renders, ...cutout.renders]).not.toContain(true);
  });

  it('one not read yet, framed or a plate waits for nothing, and asks for nothing', () => {
    const cases: [FigureArt, boolean][] = [
      [MASKED, false],
      [{ kind: 'framed', url: PHOTO }, true],
      [{ kind: 'plate' }, true],
    ];
    const all = cases.map(([art, read]) => waits(art, { read }));
    pastTheWait();
    for (const { result } of all) expect(result.current).toBe(false);
    expect(images.asked).toEqual([]);
  });

  it('one read while its element stands is not asked for again', () => {
    const { result, rerender } = waits(MASKED, { read: false });
    rerender({ art: MASKED, read: true, late: false });
    pastTheWait();
    expect(result.current).toBe(false);
    expect(images.asked).toEqual([]);
  });

  it('one that fails gets its plate, until its photo loads after all', async () => {
    const { result, rerender } = waits(MASKED);
    await settled(() => images.asked.forEach((i) => i.fail()));
    pastTheWait();
    expect(result.current).toBe(true);
    images.held = true;
    rerender({ art: MASKED, read: true, late: true });
    expect(result.current).toBe(false);
  });

  it('a picture that changes is waited for anew, whatever the one before does', async () => {
    const { result, rerender } = waits(MASKED);
    const before = [...images.asked];
    rerender({ art: { ...MASKED, url: 'https://images.test/b.webp' }, read: true, late: false });
    pastTheWait();
    await settled(() => before.forEach((i) => i.land()));
    expect(result.current).toBe(true);
    await settled(() => images.asked.slice(2).forEach((i) => i.land()));
    expect(result.current).toBe(false);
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
    await settled(() => images.asked.forEach(answer));
    images.asked = [];
    setFlagsFromString('--expose-gc');
    const gc = runInNewContext('gc') as () => void;
    for (let i = 0; i < 3; i++) {
      await new Promise((r) => setTimeout(r, 0));
      gc();
    }
    expect(held.map((w) => w.deref())).toEqual([undefined, undefined]);
    expect(typeof result.current).toBe('boolean');
  });

  it('one that leaves the view while it waits asks for no more frames', () => {
    const { unmount } = waits(MASKED);
    frames(2, 17);
    unmount();
    expect(clock.waiting.size).toBe(0);
  });
});
