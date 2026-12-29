// TAP-FIRST: whole photos, many MB each, share the connection. The Photos sheet lets two of its tiles load one at a time, those on
// the screen first, and starts none while a photo that was tapped is on its way. Tiles of small copies are not held to it.
// A tile that waits has no <img> yet; jsdom loads nothing, so each ends when the test says.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/preact';
import type { Figure } from '@figurecollecting/fc-shared';
import { pictureSizes } from '../../../config/serverFeatures';
import { PLACE_MS } from '../../../hooks/useTilePlaces';
import type { CachedImage } from '../../../media/keptImages';

const photosOf = vi.hoisted(() => ({ data: undefined as unknown }));
vi.mock('../../../hooks/useProductPhotos', () => ({ useProductPhotos: () => ({ data: photosOf.data, isLoading: false }) }));

import { PhotosSheet } from '../PhotosSheet';

const HEAD = '00000000-0000-4000-8000-000000000001';
const figure = { _id: HEAD, name: 'Kurumi', local: { headId: HEAD, kind: 'owned', copies: [] } } as unknown as Figure;
const photos = (n: number, over: Partial<CachedImage> = {}): CachedImage[] =>
  Array.from({ length: n }, (_, i) => ({ url: `https://images.figurecollecting.com/d/${(i + 1).toString(16).padStart(64, '0')}`, width: 3000, height: 4000, role: 'gallery', primary: i === 0, ...over }));

const TILE = 80;
/** How far the strip is swiped, in tiles; it has room for five. */
let swiped = 0;
/** How far down the whole sheet still is (it opens from below the screen), and whether its tiles stand in a column. */
let down = 0;
let column = false;
beforeEach(() => {
  swiped = 0;
  down = 0;
  column = false;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(false);
  vi.stubGlobal('innerWidth', 5 * TILE);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const top = 500 + down;
    if (!this.matches('.photos-sheet__tile')) return { left: 0, right: window.innerWidth, top, bottom: top + 120 } as DOMRect;
    const at = [...this.parentElement!.children].indexOf(this) - swiped;
    if (column) return { left: 0, right: TILE, top: top + at * 120, bottom: top + (at + 1) * 120 } as DOMRect;
    const left = at * TILE - this.parentElement!.scrollLeft;
    return { left, right: left + TILE, top, bottom: top + 120 } as DOMRect;
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  pictureSizes.value = false;
});

const open = (list: CachedImage[]) => {
  photosOf.data = { photos: list, refreshFailed: false };
  return render(<PhotosSheet figure={figure} open onClose={vi.fn()} />);
};
// by class: a look by role at 70 tiles, a hundred times over, takes seconds
const tiles = () => [...document.querySelectorAll<HTMLElement>('.photos-sheet__tile')];
const img = (n: number) => tiles()[n - 1]!.querySelector('img')!;
/** The tiles whose photo has been asked for, by their number. */
const asked = () => tiles().flatMap((t, i) => (t.querySelector('img') === null ? [] : [i + 1]));
const comes = (...ns: number[]) => ns.forEach((n) => fireEvent.load(img(n)));
const tap = (n: number) => fireEvent.click(tiles()[n - 1]!);

describe('two whole photos at a time', () => {
  it('asks for the first two, and for the next as each one stands', () => {
    open(photos(9));
    expect(asked()).toEqual([1, 2]);
    comes(2);
    expect(asked()).toEqual([1, 2, 3]);
    comes(1, 3);
    expect(asked()).toEqual([1, 2, 3, 4, 5]);
    // one that waits says it is loading, as one under way does
    expect(tiles()[8]).toHaveAttribute('data-state', 'loading');
    expect(tiles()[8]).toHaveAttribute('aria-busy', 'true');
    for (let n = 4; n <= 9; n++) comes(n);
    expect(tiles().map((t) => t.getAttribute('data-state'))).toEqual(Array(9).fill('loaded'));
  });

  it('those on the screen first, wherever it is swiped to', () => {
    open(photos(20));
    swiped = 10;
    comes(1, 2);
    expect(asked()).toEqual([1, 2, 11, 12]);
  });

  /** Lets every photo asked for come, until no more is asked for; how many that were. */
  const allCome = () => {
    for (let n = 1; asked().includes(n); n++) comes(n);
    return asked().length;
  };

  it('one more than 600 px along the strip is not asked for until it is swiped near', () => {
    open(photos(60));
    // five on the screen, and eight that begin within 600 px of it
    expect(allCome()).toBe(13);
    swiped = 40;
    fireEvent.scroll(tiles()[0]!.parentElement!);
    expect(asked().slice(13)).toEqual([41, 42]);
  });

  it('nor one more than 1200 px down the grid', () => {
    column = true;
    open(photos(60));
    expect(allCome()).toBe(11);
  });

  it('a window made wider asks for those it now shows', () => {
    open(photos(60));
    expect(allCome()).toBe(13);
    vi.stubGlobal('innerWidth', 30 * TILE);
    fireEvent(window, new Event('resize'));
    expect(asked().slice(13)).toEqual([14, 15]);
  });

  it('the photo in use far along: those around it first, though the sheet is still below the screen', () => {
    down = 768;
    open(photos(14).map((p, i) => ({ ...p, primary: i === 11 })));
    expect(asked()).toEqual([8, 9]);
  });

  it('opening from far below, on a tall screen, they are asked for all the same', () => {
    down = 2160;
    open(photos(9));
    expect(asked()).toEqual([1, 2]);
  });

  it('one that has its place is not left to the browser to put off', () => {
    open(photos(9));
    expect(img(1).getAttribute('loading')).toBe('eager');
  });

  it('one that fails gives its place on; tried again, it waits its turn', () => {
    open(photos(6));
    fireEvent.error(img(1));
    expect(tiles()[0]).toHaveAttribute('data-state', 'failed');
    expect(asked()).toEqual([2, 3]);
    comes(2, 3, 4);
    expect(asked()).toEqual([2, 3, 4, 5, 6]);
    tap(1);
    expect(asked()).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('one without a result for a minute gives its place on, and is still drawn if it comes', () => {
    open(photos(6));
    act(() => void vi.advanceTimersByTime(PLACE_MS - 1000));
    expect(asked()).toEqual([1, 2]);
    act(() => void vi.advanceTimersByTime(1000));
    expect(asked()).toEqual([1, 2, 3, 4]);
    comes(1);
    expect(tiles()[0]).toHaveAttribute('data-state', 'loaded');
    expect(asked()).toEqual([1, 2, 3, 4]);
    comes(3);
    expect(asked()).toEqual([1, 2, 3, 4, 5]);
  });
});

describe('a photo tapped', () => {
  it('is asked for at once, and no other starts until it stands', () => {
    open(photos(9));
    tap(6);
    expect(asked()).toEqual([1, 2, 6]);
    comes(1, 2);
    expect(asked()).toEqual([1, 2, 6]);
    comes(6);
    expect(asked()).toEqual([1, 2, 3, 4, 6]);
  });

  it('one already on its way is not asked for anew: the others hold for it', () => {
    open(photos(9));
    const under = img(2);
    tap(2);
    comes(1);
    expect(asked()).toEqual([1, 2]);
    expect(img(2)).toBe(under);
    comes(2);
    expect(asked()).toEqual([1, 2, 3, 4]);
  });

  it('failing, or without a result for a minute, holds the others no longer', () => {
    open(photos(9));
    tap(6);
    comes(1, 2);
    fireEvent.error(img(6));
    expect(asked()).toEqual([1, 2, 3, 4]);
    tap(7);
    comes(3, 4);
    expect(asked()).toEqual([1, 2, 3, 4, 7]);
    act(() => void vi.advanceTimersByTime(PLACE_MS));
    expect(asked()).toEqual([1, 2, 3, 4, 5, 6, 7].filter((n) => n !== 6).concat(8));
  });

  it('that stands already holds nothing up', () => {
    open(photos(9));
    comes(1);
    tap(1);
    expect(asked()).toEqual([1, 2, 3]);
  });

  it('the sheet closed and opened again: nothing holds', () => {
    const { rerender } = open(photos(9));
    tap(6);
    rerender(<PhotosSheet figure={figure} open={false} onClose={vi.fn()} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(<PhotosSheet figure={figure} open onClose={vi.fn()} />);
    expect(asked()).toEqual([1, 2]);
    comes(1);
    expect(asked()).toEqual([1, 2, 3]);
  });
});

describe('small copies', () => {
  it('are all asked for at once and left to the browser, as before', () => {
    pictureSizes.value = true;
    open(photos(9));
    expect(asked()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(img(9).getAttribute('src')).toMatch(/\/512$/);
    expect(img(9).getAttribute('loading')).toBe('lazy');
  });

  it('take no place from the whole photos among them; one whose copy failed waits for a place', () => {
    pictureSizes.value = true;
    const list = photos(9);
    for (const n of [2, 4, 6, 8]) list[n - 1] = { ...list[n - 1]!, width: 0, height: 0 };
    open(list);
    expect(asked()).toEqual([1, 2, 3, 4, 5, 7, 9]);
    fireEvent.error(img(9));
    expect(asked()).toEqual([1, 2, 3, 4, 5, 7]);
    comes(2, 4);
    expect(asked()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    comes(6);
    expect(img(9).getAttribute('src')).toBe(list[8]!.url);
  });
});
