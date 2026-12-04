import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/preact';
import { PHOTO_LANDING_BATCH_MS, usePhotosLoaded } from '../usePhotosLoaded';
import { imageKept } from '../../../media/keptImages';

// NAV-SHADE cast: a masked photo that failed its first load (a weak link) is asked for again when its mask would be: the link
// back, the app shown again, an image sync starting, ending or storing it; and when its figure comes back into view, as the
// browser asks for its background again. Never of itself.

const A = 'https://images.test/a.webp';
const B = 'https://images.test/b.webp';
const images = { asked: [] as string[], waiting: [] as FakeImage[] };
class FakeImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  #src = '';
  get src() {
    return this.#src;
  }
  set src(url: string) {
    this.#src = url;
    images.asked.push(url);
    images.waiting.push(this);
  }
}
/** Every photo asked for and not yet answered: loads, or fails. */
const answer = (how: 'load' | 'fail', only?: string) =>
  act(() => {
    for (const img of images.waiting.splice(0)) {
      if (only !== undefined && img.src !== only) images.waiting.push(img);
      else if (how === 'load') img.onload?.();
      else img.onerror?.();
    }
    vi.advanceTimersByTime(PHOTO_LANDING_BATCH_MS);
  });
const fire = (on: EventTarget, type: string) => act(() => void on.dispatchEvent(new Event(type)));
const visibility = (state: DocumentVisibilityState) => vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);

/** A garbage collection, once this job and its weak references' hold are over. */
async function collected() {
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as () => void;
  for (let i = 0; i < 3; i++) {
    await new Promise((r) => setTimeout(r, 0));
    gc();
  }
}

function photos(urls: readonly string[], imagesComplete = true) {
  return renderHook((p: { urls: readonly string[]; imagesComplete: boolean }) => new Map(usePhotosLoaded(p.urls, p.imagesComplete)), {
    initialProps: { urls, imagesComplete },
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('Image', FakeImage);
  Object.assign(images, { asked: [], waiting: [] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('usePhotosLoaded: a photo that failed is asked for again', () => {
  const TRIGGERS: Record<string, (rerender: (p: { urls: readonly string[]; imagesComplete: boolean }) => void) => void> = {
    'the link comes back (online)': () => fire(window, 'online'),
    'the app is shown again': () => {
      visibility('visible');
      fire(document, 'visibilitychange');
    },
    'an image sync starts or ends': (rerender) => rerender({ urls: [A, B], imagesComplete: false }),
    'the image sync stores it': () => act(() => imageKept(A)),
  };
  it.each(Object.entries(TRIGGERS))('%s: once, the loaded one never again, and then it has loaded', (_name, trigger) => {
    const { result, rerender } = photos([A, B]);
    answer('load', B);
    answer('fail', A);
    expect([...result.current]).toEqual([[B, false]]);
    expect(images.asked).toEqual([A, B]);
    trigger(rerender);
    expect(images.asked).toEqual([A, B, A]);
    answer('load');
    // (true: its background failed in view, so its element is to be made anew)
    expect([...result.current]).toEqual([[B, false], [A, true]]);
    // all loaded: nothing is asked for again
    trigger(rerender);
    fire(window, 'online');
    expect(images.asked).toEqual([A, B, A]);
  });

  it('a dead photo costs one request a trigger: none of itself, none while one is in flight, none as others come and go', () => {
    const { result, rerender } = photos([A]);
    // in flight: a trigger asks nothing more
    fire(window, 'online');
    expect(images.asked).toEqual([A]);
    answer('fail');
    act(() => void vi.advanceTimersByTime(10 * 60_000));
    rerender({ urls: [A, B], imagesComplete: true });
    rerender({ urls: [B, A], imagesComplete: true });
    expect(images.asked).toEqual([A, B]);
    for (let n = 1; n <= 3; n++) {
      answer('fail');
      fire(window, 'online');
      expect(images.asked.filter((u) => u === A)).toHaveLength(1 + n);
    }
    expect(result.current.size).toBe(0);
  });

  it('hidden, or another image stored: nothing is asked', () => {
    photos([A]);
    answer('fail');
    visibility('hidden');
    fire(document, 'visibilitychange');
    act(() => imageKept(B));
    expect(images.asked).toEqual([A]);
  });

  it('its figure leaves the view and comes back: asked again once, as the browser asks for its background; out of view, no trigger asks for it', () => {
    const { result, rerender } = photos([A]);
    answer('fail');
    rerender({ urls: [], imagesComplete: true });
    fire(window, 'online');
    act(() => imageKept(A));
    expect(images.asked).toEqual([A]);
    rerender({ urls: [A], imagesComplete: true });
    expect(images.asked).toEqual([A, A]);
    answer('load');
    expect([...result.current]).toEqual([[A, false]]);
  });

  it('one that fails once its figure has left the view is asked again when it comes back, and not before', () => {
    const { rerender } = photos([A]);
    rerender({ urls: [B], imagesComplete: true });
    answer('fail', A);
    fire(window, 'online');
    expect(images.asked).toEqual([A, B]);
    rerender({ urls: [A, B], imagesComplete: true });
    expect(images.asked).toEqual([A, B, A]);
  });

  it('once a photo loads or fails, its image is let go: no element held, no handler on it, however many the walk has passed', async () => {
    const { rerender } = photos([]);
    let handlers = 0;
    // weakly, so that what a garbage collection leaves is what the hook holds
    const made: WeakRef<FakeImage>[] = [];
    // (a function of its own, so this test's frame keeps none of them)
    const pass = (i: number) => {
      rerender({ urls: [`https://images.test/${i}.webp`], imagesComplete: true });
      const [img] = images.waiting;
      made.push(new WeakRef(img));
      answer(i % 2 ? 'load' : 'fail');
      handlers += Number(img.onload !== null) + Number(img.onerror !== null);
    };
    for (let i = 0; i < 20; i++) pass(i);
    // the last one is still in flight: that one is held, so the collection below can tell
    rerender({ urls: [A], imagesComplete: true });
    made.push(new WeakRef(images.waiting.pop()!));
    vi.useRealTimers();
    await collected();
    const alive = made.flatMap((r) => r.deref()?.src ?? []);
    expect({ handlers, alive }).toEqual({ handlers: 0, alive: [A] });
    // and what loaded is remembered all the same: back in view, it is not asked for again
    rerender({ urls: ['https://images.test/1.webp'], imagesComplete: true });
    expect(images.asked).toHaveLength(21);
  });

  it('the case left: its listeners are gone, and a photo answering late does nothing', () => {
    const { unmount } = photos([A, B]);
    answer('fail', A);
    const late = [...images.waiting];
    unmount();
    expect(late).toHaveLength(1);
    for (const img of late) expect([img.onload, img.onerror]).toEqual([null, null]);
    visibility('visible');
    fire(window, 'online');
    fire(document, 'visibilitychange');
    act(() => imageKept(A));
    expect(images.asked).toEqual([A, B]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
