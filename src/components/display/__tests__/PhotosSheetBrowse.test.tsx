// PHOTOS-FIND-1, items 6-8 (Ross 10-31: "our gallery card is slideable and they can inspect the tapped image behind by using the
// slider"): a photo tapped in the Photos sheet is the large picture behind it; the sheet slides down to a peek strip and back up;
// next and previous step through the photos, by buttons and by a swipe on the picture behind.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { signal } from '@preact/signals';
import userEvent from '@testing-library/user-event';
import type { Figure } from '@figurecollecting/fc-shared';
import type { CachedImage } from '../../../media/keptImages';
import { __resetPhotoChoices } from '../../../media/photoChoice';
import { localSession } from '../../../local/session';

const photosOf = vi.hoisted(() => ({ data: undefined as unknown, isLoading: false }));
vi.mock('../../../hooks/useProductPhotos', () => ({ useProductPhotos: () => ({ data: photosOf.data, isLoading: photosOf.isLoading }) }));

import { PhotosSheet } from '../PhotosSheet';

const D = 'https://images.figurecollecting.com/d';
const url = (c: string) => `${D}/${c.repeat(64)}`;
const HEAD = '00000000-0000-4000-8000-000000000001';
const photo = (c: string, primary = false): CachedImage => ({ url: url(c), width: 600, height: 800, role: 'gallery', primary });
const FIVE = [photo('a', true), photo('b'), photo('c'), photo('d'), photo('e')];
const figure = { _id: HEAD, name: 'Kurumi', manufacturer: 'M', scale: '1/7', userId: 'u', createdAt: '', updatedAt: '', local: { headId: HEAD, kind: 'owned', copies: [{ occ_id: 'o0' }] } } as unknown as Figure;

let scrolled: Element[];
beforeEach(() => {
  localStorage.clear();
  __resetPhotoChoices();
  localSession.value = { sub: () => 'user-a', status: signal('signed-in'), current: () => true, engine: { write: () => new Promise(() => undefined) } } as unknown as NonNullable<
    typeof localSession.value
  >;
  photosOf.data = { photos: FIVE, refreshFailed: false };
  photosOf.isLoading = false;
  scrolled = [];
  Element.prototype.scrollIntoView = vi.fn(function (this: Element) {
    scrolled.push(this);
  });
});
afterEach(() => {
  cleanup();
  localSession.value = undefined;
  vi.restoreAllMocks();
});

const open = (onAim = vi.fn(), onClose = vi.fn()) => ({ onAim, onClose, ...render(<PhotosSheet figure={figure} open onClose={onClose} onAim={onAim} />) });
const tiles = () => screen.getAllByRole('button', { name: /^Photo \d/ });
const pressed = () => tiles().findIndex((t) => t.getAttribute('aria-pressed') === 'true');
const backdrop = () => document.querySelector<HTMLElement>('.photos-sheet__backdrop')!;
const sheet = () => document.querySelector<HTMLElement>('.photos-sheet')!;
const swipe = (dx: number, dy = 0) => {
  fireEvent.pointerDown(backdrop(), { pointerId: 7, clientX: 200, clientY: 300, button: 0 });
  fireEvent.pointerUp(backdrop(), { pointerId: 7, clientX: 200 + dx, clientY: 300 + dy, button: 0 });
  fireEvent.click(backdrop());
};

describe('PhotosSheet: the picture behind it follows the photo picked', () => {
  it('a tap on a photo presses it and hands it to the host as the large picture; opening alone hands nothing', () => {
    const { onAim } = open();
    expect(onAim).not.toHaveBeenCalled();
    fireEvent.click(tiles()[2]!);
    expect(pressed()).toBe(2);
    expect(onAim).toHaveBeenLastCalledWith(expect.objectContaining({ url: url('c') }));
  });

  it('closing hands the host nothing: its own picture stands again', () => {
    const { onAim, rerender, onClose } = open();
    fireEvent.click(tiles()[3]!);
    rerender(<PhotosSheet figure={figure} open={false} onClose={onClose} onAim={onAim} />);
    expect(onAim).toHaveBeenLastCalledWith(undefined);
  });
});

describe('PhotosSheet: next and previous', () => {
  it('Next photo and Previous photo step through the photos; the one aimed is pressed, handed on and scrolled into view', async () => {
    const user = userEvent.setup();
    const { onAim } = open();
    const prev = screen.getByRole('button', { name: 'Previous photo' });
    const next = screen.getByRole('button', { name: 'Next photo' });
    expect(prev).toBeDisabled();
    await user.click(next);
    expect(pressed()).toBe(1);
    expect(onAim).toHaveBeenLastCalledWith(expect.objectContaining({ url: url('b') }));
    expect(scrolled.at(-1)).toBe(tiles()[1]);
    await user.click(next);
    await user.click(next);
    await user.click(next);
    expect(pressed()).toBe(4);
    expect(next).toBeDisabled();
    await user.click(prev);
    expect(pressed()).toBe(3);
    expect(onAim).toHaveBeenLastCalledWith(expect.objectContaining({ url: url('d') }));
    expect(scrolled.at(-1)).toBe(tiles()[3]);
  });

  it('steps from the photo in use when nothing is picked yet', async () => {
    const user = userEvent.setup();
    localStorage.clear();
    const { setPhotoChoice } = await import('../../../media/photoChoice');
    setPhotoChoice('user-a', HEAD, url('c'));
    open();
    await user.click(screen.getByRole('button', { name: 'Next photo' }));
    expect(pressed()).toBe(3);
  });

  it('a swipe on the picture behind steps too: to the left is the next, to the right the previous, and neither closes the sheet', () => {
    const { onAim, onClose } = open();
    // re-pinned for PHOTOS-ZOOM U2: at the strip the picture is the host's (its swipe steps through the stepper, below); all
    // up, the dimmed backdrop over it still steps
    fireEvent.click(screen.getByRole('button', { name: 'Show all photos' }));
    swipe(-80);
    expect(pressed()).toBe(1);
    swipe(-80);
    expect(pressed()).toBe(2);
    swipe(90);
    expect(pressed()).toBe(1);
    expect(onAim).toHaveBeenLastCalledWith(expect.objectContaining({ url: url('b') }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('a swipe past either end steps nowhere', () => {
    const { onAim } = open();
    // re-pinned for PHOTOS-ZOOM U2: the backdrop's swipe is all up only
    fireEvent.click(screen.getByRole('button', { name: 'Show all photos' }));
    swipe(90);
    expect(pressed()).toBe(0);
    expect(onAim).not.toHaveBeenCalled();
    for (let i = 0; i < 4; i++) swipe(-80);
    swipe(-80);
    expect(pressed()).toBe(4);
    expect(onAim).toHaveBeenCalledTimes(4);
  });

  it('a short or an upright move on the picture behind is no swipe; a tap there still closes the sheet', () => {
    const { onAim, onClose } = open();
    // re-pinned for PHOTOS-PEEK-USE: it opens at the strip, where a tap behind it closes nothing; raised first
    fireEvent.click(screen.getByRole('button', { name: 'Show all photos' }));
    fireEvent.pointerDown(backdrop(), { pointerId: 3, clientX: 200, clientY: 300, button: 0 });
    fireEvent.pointerUp(backdrop(), { pointerId: 3, clientX: 230, clientY: 300, button: 0 });
    fireEvent.pointerDown(backdrop(), { pointerId: 4, clientX: 200, clientY: 300, button: 0 });
    fireEvent.pointerUp(backdrop(), { pointerId: 4, clientX: 260, clientY: 400, button: 0 });
    fireEvent.pointerDown(backdrop(), { pointerId: 5, clientX: 200, clientY: 300, button: 0 });
    fireEvent.pointerCancel(backdrop(), { pointerId: 5 });
    fireEvent.pointerUp(backdrop(), { pointerId: 5, clientX: 100, clientY: 300, button: 0 });
    expect(onAim).not.toHaveBeenCalled();
    fireEvent.click(backdrop());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('one photo: nothing to step to, so no Previous or Next', () => {
    photosOf.data = { photos: [photo('a', true)], refreshFailed: false };
    open();
    expect(screen.queryByRole('button', { name: 'Next photo' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Previous photo' })).toBeNull();
  });
});

// PHOTOS-FIT U3 item 3: the sheet tells its host how much of the screen's bottom the strip covers, measured once the strip is
// laid out (never in the settle callback, where the all-up grid's taller first tile still stands: 220, not 182)
describe('PhotosSheet: the strip\'s cover, for the host to fit its picture above', () => {
  /** A 500 px sheet; its first tile ends 170 px down as the strip (it covers 182) and 208 px down all up (the grid's taller tile). */
  function laidOut() {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('photos-sheet') ? 500 : 0;
    });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (!this.classList.contains('photos-sheet__tile')) return { top: 0, bottom: 0 } as DOMRect;
      const strip = this.closest('.photos-sheet')?.getAttribute('data-detent') === 'peek';
      return { top: 0, bottom: strip ? 170 : 208 } as DOMRect;
    });
  }

  it('at the strip it tells 182; all up it tells nothing new; back at the strip 182 again, never the all-up 220; a resize tells again; closed, 0', async () => {
    laidOut();
    const onCover = vi.fn();
    const { rerender } = render(<PhotosSheet figure={figure} open onClose={vi.fn()} onCover={onCover} />);
    expect(sheet().dataset.detent).toBe('peek');
    expect(onCover).toHaveBeenLastCalledWith(182);
    const told = onCover.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Show all photos' }));
    expect(sheet().dataset.detent).toBe('all');
    expect(onCover).toHaveBeenCalledTimes(told);
    fireEvent.click(screen.getByRole('button', { name: 'Show the large picture' }));
    expect(sheet().dataset.detent).toBe('peek');
    expect(onCover.mock.calls.slice(told).map((c) => c[0])).toEqual([182]);
    const before = onCover.mock.calls.length;
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    await waitFor(() => expect(onCover.mock.calls.length).toBeGreaterThan(before));
    expect(onCover).toHaveBeenLastCalledWith(182);
    expect(onCover.mock.calls.flat()).not.toContain(220);
    rerender(<PhotosSheet figure={figure} open={false} onClose={vi.fn()} onCover={onCover} />);
    expect(onCover).toHaveBeenLastCalledWith(0);
  });

  it('a strip covering a fractional height is told rounded up, so the picture above never reaches under it', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('photos-sheet') ? 500 : 0;
    });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return { top: 0, bottom: this.classList.contains('photos-sheet__tile') ? 169.8 : 0 } as DOMRect;
    });
    const onCover = vi.fn();
    render(<PhotosSheet figure={figure} open onClose={vi.fn()} onCover={onCover} />);
    expect(onCover).toHaveBeenLastCalledWith(182);
  });

  // review S1 (p02): rounded UP, never to the nearest: 181.2 is 182 (rounding to the nearest would say 181, a fraction under it)
  it('a cover of 181.2 is told as 182, not rounded to the nearest', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('photos-sheet') ? 500 : 0;
    });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return { top: 0, bottom: this.classList.contains('photos-sheet__tile') ? 169.2 : 0 } as DOMRect;
    });
    const onCover = vi.fn();
    render(<PhotosSheet figure={figure} open onClose={vi.fn()} onCover={onCover} />);
    expect(onCover).toHaveBeenLastCalledWith(182);
  });

  // review B2: a pick that brings or takes away the "No cut-out yet" note under the strip changes the sheet's height (the
  // strip rises or falls with it) though no detent changes: the cover is told again, from the sheet's own size; all up, never
  it('the sheet growing or shrinking at the strip (the note under it comes or goes) tells the cover again; all up it does not', () => {
    const observers: { cb: ResizeObserverCallback; targets: Element[] }[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        private readonly entry: { cb: ResizeObserverCallback; targets: Element[] };
        constructor(cb: ResizeObserverCallback) {
          this.entry = { cb, targets: [] };
          observers.push(this.entry);
        }
        observe(el: Element) {
          this.entry.targets.push(el);
        }
        unobserve() {}
        disconnect() {
          this.entry.targets = [];
        }
      },
    );
    const resized = () =>
      act(() => {
        for (const o of observers) if (o.targets.includes(sheet())) o.cb([], o as unknown as ResizeObserver);
      });
    // the strip alone (no note): the sheet is 183 px and stands 2 px down (its detent's floor), 181 of it on the screen
    let height = 183;
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('photos-sheet') ? height : 0;
    });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return { top: 0, bottom: this.classList.contains('photos-sheet__tile') ? 170 : 0 } as DOMRect;
    });
    try {
      const onCover = vi.fn();
      render(<PhotosSheet figure={figure} open onClose={vi.fn()} onCover={onCover} />);
      expect(onCover).toHaveBeenLastCalledWith(181);
      // the note comes: the sheet is 200 px, its strip detent 18 down, 182 of it on the screen
      height = 200;
      resized();
      expect(onCover).toHaveBeenLastCalledWith(182);
      // and goes again
      height = 183;
      resized();
      expect(onCover).toHaveBeenLastCalledWith(181);
      // all up: the sheet's size changes tell nothing (the picture keeps its strip fit behind the dimmed sheet)
      fireEvent.click(screen.getByRole('button', { name: 'Show all photos' }));
      const told = onCover.mock.calls.length;
      height = 400;
      resized();
      expect(onCover).toHaveBeenCalledTimes(told);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('with no photo to strip (still loading, or none), it tells nothing until there is a strip', () => {
    laidOut();
    photosOf.data = undefined;
    photosOf.isLoading = true;
    const onCover = vi.fn();
    render(<PhotosSheet figure={figure} open onClose={vi.fn()} onCover={onCover} />);
    expect(onCover).not.toHaveBeenCalled();
  });
});

describe('PhotosSheet: it slides down to a peek strip and back up', () => {
  /** jsdom lays nothing out: the sheet is 500 px tall and its first row of photos ends 200 px down it. */
  function laidOut() {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('photos-sheet') ? 500 : 0;
    });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return { top: 0, bottom: this.classList.contains('photos-sheet__tile') ? 200 : 0 } as DOMRect;
    });
  }
  const PEEK_Y = 500 - 200 - 12;

  // re-pinned for PHOTOS-PEEK-USE: it opens at the strip now, so the handle raises it first, then lowers it again
  it('its handle raises it from the strip and lowers it again, by tap and by key; at the strip a tap on the picture does not close it', async () => {
    laidOut();
    const user = userEvent.setup();
    const { onClose } = open();
    await user.click(screen.getByRole('button', { name: 'Show all photos' }));
    const handle = screen.getByRole('button', { name: 'Show the large picture' });
    expect(handle).toHaveAttribute('aria-expanded', 'true');
    expect(sheet().dataset.detent).toBe('all');
    await waitFor(() => expect(['none', 'translateY(0px)']).toContain(sheet().style.transform));
    await user.click(handle);
    expect(sheet().dataset.detent).toBe('peek');
    await waitFor(() => expect(sheet().style.transform).toBe(`translateY(${PEEK_Y}px)`));
    const raise = screen.getByRole('button', { name: 'Show all photos' });
    expect(raise).toHaveAttribute('aria-expanded', 'false');
    // re-pinned for PHOTOS-ZOOM U2: at the strip nothing lies over the picture to tap (the host's own picture takes it)
    expect(document.querySelector('.photos-sheet__backdrop')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    // a strip: the photos stay, the next and previous with them
    expect(tiles()).toHaveLength(5);
    raise.focus();
    await user.keyboard('{Enter}');
    expect(sheet().dataset.detent).toBe('all');
    await waitFor(() => expect(['none', 'translateY(0px)']).toContain(sheet().style.transform));
    fireEvent.click(backdrop());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('at the strip, a sideways move along the photos is the strip\'s own, kept from the sheet; an upright one still reaches it', async () => {
    laidOut();
    const user = userEvent.setup();
    open();
    const body = document.querySelector<HTMLElement>('.photos-sheet__body')!;
    const grid = document.querySelector<HTMLElement>('.photos-sheet__grid')!;
    const heard = vi.fn();
    body.addEventListener('touchmove', heard);
    // re-pinned for PHOTOS-PEEK-USE: it opens at the strip, so it is raised first
    await user.click(screen.getByRole('button', { name: 'Show all photos' }));
    // all up, the grid scrolls with the body: its moves reach the sheet whichever way they go
    fireEvent.touchStart(grid, { touches: [{ clientX: 100, clientY: 50 }] });
    fireEvent.touchMove(grid, { touches: [{ clientX: 60, clientY: 48 }] });
    expect(heard).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Show the large picture' }));
    fireEvent.touchStart(grid, { touches: [{ clientX: 100, clientY: 50 }] });
    fireEvent.touchMove(grid, { touches: [{ clientX: 60, clientY: 48 }] });
    expect(heard).toHaveBeenCalledTimes(1);
    fireEvent.touchStart(grid, { touches: [{ clientX: 100, clientY: 50 }] });
    fireEvent.touchMove(grid, { touches: [{ clientX: 98, clientY: 20 }] });
    expect(heard).toHaveBeenCalledTimes(2);
    fireEvent.touchStart(grid, { touches: [] });
    fireEvent.touchMove(grid, { touches: [{ clientX: 10, clientY: 20 }] });
    expect(heard).toHaveBeenCalledTimes(3);
  });

  // PHOTOS-PEEK-USE (Ross 12-19: "image card should default to single row view vs multi, since that covers more of the image ...
  // Also the 1 row of images doesn't have the Use this image button at all"): it opens at the strip, Use for me in its head
  describe('it opens at the strip, "Use for me" in its head', () => {
    const head = () => document.querySelector<HTMLElement>('.photos-sheet__head')!;

    /** As a browser lays it out: all up 500 px; at the strip only as tall as its head and one row (the e2e found it opened all up). */
    function laidOutByDetent() {
      vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
        if (!this.classList.contains('photos-sheet')) return 0;
        return this.dataset.detent === 'peek' ? 200 + 12 : 500;
      });
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        return { top: 0, bottom: this.classList.contains('photos-sheet__tile') ? 200 : 0 } as DOMRect;
      });
    }

    it('opens at the strip when the strip is all the sheet there is (nothing below it to slide away); its handle still raises and lowers it', async () => {
      laidOutByDetent();
      open();
      await waitFor(() => expect(sheet().dataset.detent).toBe('peek'));
      expect(screen.getByRole('button', { name: 'Show all photos' })).toHaveAttribute('aria-expanded', 'false');
      // the handle still raises it, and lowers it again to the strip
      fireEvent.click(screen.getByRole('button', { name: 'Show all photos' }));
      expect(sheet().dataset.detent).toBe('all');
      fireEvent.click(screen.getByRole('button', { name: 'Show the large picture' }));
      expect(sheet().dataset.detent).toBe('peek');
    });

    // review S3: at the strip the sheet can be the strip and nothing more; a drag down there must not tie with all up
    it('a drag down on its handle at the strip leaves it at the strip, short or long; a drag up raises it', async () => {
      laidOutByDetent();
      open();
      expect(sheet().dataset.detent).toBe('peek');
      // opened, it comes to rest near the top (it rises from below the screen)
      await waitFor(() => expect(sheet().style.transform).toMatch(/^(none|translateY\([0-2]px\))$/));
      const handle = sheet().querySelector<HTMLElement>('.photos-sheet__handle')!;
      const pointer = (type: string, clientY: number) => new PointerEvent(type, { bubbles: true, pointerId: 1, pointerType: 'touch', button: 0, clientY });
      const drag = (from: number, to: number) => {
        act(() => {
          handle.dispatchEvent(pointer('pointerdown', from));
          window.dispatchEvent(pointer('pointermove', from + Math.sign(to - from) * 10));
          window.dispatchEvent(pointer('pointermove', to));
          window.dispatchEvent(pointer('pointerup', to));
        });
      };
      // from that rest a drag up raises it
      drag(100, 20);
      expect(sheet().dataset.detent).toBe('all');
      // lowered again by its handle; from there a drag down, short or long, leaves it at the strip (wherever it stands, the
      // strip's detent is the nearer: with the two detents tied at 0, as without the 2 px, it would rise all up)
      fireEvent.click(handle);
      expect(sheet().dataset.detent).toBe('peek');
      drag(100, 130);
      expect(sheet().dataset.detent).toBe('peek');
      drag(100, 400);
      expect(sheet().dataset.detent).toBe('peek');
      // and rests on the strip's own detent, 2 px down (nothing below the strip to slide away)
      await waitFor(() => expect(sheet().style.transform).toBe('translateY(2px)'));
    });

    // review S4: the guard matters only when the photos go and come back within one opening (a refresh, another head)
    it('raised by the member, it stays up when its photos go (loading again) and come back', () => {
      laidOutByDetent();
      const { rerender, onClose, onAim } = open();
      expect(sheet().dataset.detent).toBe('peek');
      fireEvent.click(screen.getByRole('button', { name: 'Show all photos' }));
      expect(sheet().dataset.detent).toBe('all');
      photosOf.data = undefined;
      photosOf.isLoading = true;
      act(() => rerender(<PhotosSheet figure={{ ...figure }} open onClose={onClose} onAim={onAim} />));
      expect(screen.getByText('Loading photos')).toBeInTheDocument();
      photosOf.data = { photos: FIVE, refreshFailed: false };
      photosOf.isLoading = false;
      act(() => rerender(<PhotosSheet figure={{ ...figure }} open onClose={onClose} onAim={onAim} />));
      expect(tiles()).toHaveLength(5);
      expect(sheet().dataset.detent).toBe('all');
    });

    // review S2: fourteen photos, the twelfth in use; the strip opens on it, not on photos 1-5 (instant, no smooth scroll)
    it('the strip opens with the photo in use in view along it', async () => {
      // a photo's address names its bytes' hex digest: fourteen hex characters
      const FOURTEEN = [...'0123456789abcd'].map((c, i) => photo(c, i === 0));
      photosOf.data = { photos: FOURTEEN, refreshFailed: false };
      const { setPhotoChoice } = await import('../../../media/photoChoice');
      setPhotoChoice('user-a', HEAD, url('b'));
      // a strip 420 px wide; tile i stands at 80 i along it, less what the strip has scrolled
      vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
        if (!this.classList.contains('photos-sheet')) return 0;
        return this.dataset.detent === 'peek' ? 212 : 500;
      });
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        const grid = document.querySelector('.photos-sheet__grid');
        if (this === grid) return { top: 100, bottom: 200, left: 0, right: 420 } as DOMRect;
        if (this.classList.contains('photos-sheet__tile')) {
          const left = [...grid!.children].indexOf(this) * 80 - grid!.scrollLeft;
          return { top: 100, bottom: 200, left, right: left + 72 } as DOMRect;
        }
        return { top: 0, bottom: 0, left: 0, right: 0 } as DOMRect;
      });
      open();
      await waitFor(() => expect(sheet().dataset.detent).toBe('peek'));
      const inUse = tiles()[11]!;
      expect(inUse).toHaveAttribute('aria-label', 'Photo 12 of 14, in use');
      expect(inUse).toHaveAttribute('aria-pressed', 'true');
      const t = inUse.getBoundingClientRect();
      expect(t.left, 'its left edge in the strip').toBeGreaterThanOrEqual(0);
      expect(t.right, 'its right edge in the strip').toBeLessThanOrEqual(420);
      // no smooth scroll on open: the strip is set, not animated
      expect(scrolled).toEqual([]);
      // scrolled on past it, then raised and lowered again: back in view from the other side
      const strip = document.querySelector<HTMLElement>('.photos-sheet__grid')!;
      strip.scrollLeft = 1000;
      fireEvent.click(screen.getByRole('button', { name: 'Show all photos' }));
      fireEvent.click(screen.getByRole('button', { name: 'Show the large picture' }));
      expect(sheet().dataset.detent).toBe('peek');
      const back = inUse.getBoundingClientRect();
      expect(back.left, 'its left edge in the strip again').toBe(0);
      expect(back.right).toBeLessThanOrEqual(420);
    });

    // review S1: at 130 % text the X kept its 36 px only if it may not shrink beside Use for me (which may not either)
    it('neither the X nor Use for me gives up its width in the head', () => {
      open();
      const rules = [...document.querySelectorAll('style')].map((s) => s.textContent ?? '').join('\n');
      expect(rules).toMatch(/\.photos-sheet__close \{[^}]*flex-shrink: 0;/);
      expect(rules).toMatch(/\.photos-sheet__use \{[^}]*flex-shrink: 0;/);
    });

    it('opened while loading, as a browser lays it out, it still settles at the strip once the photos arrive', async () => {
      laidOutByDetent();
      photosOf.data = undefined;
      photosOf.isLoading = true;
      const { rerender, onClose, onAim } = open();
      expect(sheet().dataset.detent).toBe('all');
      photosOf.data = { photos: FIVE, refreshFailed: false };
      photosOf.isLoading = false;
      act(() => rerender(<PhotosSheet figure={{ ...figure }} open onClose={onClose} onAim={onAim} />));
      await waitFor(() => expect(sheet().dataset.detent).toBe('peek'));
    });

    it('with its photos known, it opens at the strip, not all up', async () => {
      laidOut();
      open();
      expect(sheet().dataset.detent).toBe('peek');
      expect(screen.getByRole('button', { name: 'Show all photos' })).toHaveAttribute('aria-expanded', 'false');
      await waitFor(() => expect(sheet().style.transform).toBe(`translateY(${PEEK_Y}px)`));
    });

    it('opened while its photos load, it rests all up with its note, then settles at the strip once they arrive', async () => {
      laidOut();
      photosOf.data = undefined;
      photosOf.isLoading = true;
      const { rerender, onClose, onAim } = open();
      expect(screen.getByText('Loading photos')).toBeInTheDocument();
      expect(sheet().dataset.detent).toBe('all');
      photosOf.data = { photos: FIVE, refreshFailed: false };
      photosOf.isLoading = false;
      // the photos hook's own update, as the app sees it: the portaled sheet draws again (a copy of the figure, as props)
      act(() => rerender(<PhotosSheet figure={{ ...figure }} open onClose={onClose} onAim={onAim} />));
      expect(screen.queryByText('Loading photos')).toBeNull();
      await waitFor(() => expect(sheet().dataset.detent).toBe('peek'));
      await waitFor(() => expect(sheet().style.transform).toBe(`translateY(${PEEK_Y}px)`));
    });

    it('with no photo to strip (none, or none kept and the ask failed), it rests all up with its note', () => {
      laidOut();
      photosOf.data = { photos: [], refreshFailed: false };
      open();
      expect(screen.getByText('No photos of this figure yet.')).toBeInTheDocument();
      expect(sheet().dataset.detent).toBe('all');
      cleanup();
      photosOf.data = { photos: [], refreshFailed: true };
      open();
      expect(screen.getByText("No photos saved on this phone; couldn't refresh.")).toBeInTheDocument();
      expect(sheet().dataset.detent).toBe('all');
    });

    it('raised by the member, it stays up when the list changes later (it settles at the strip once per opening)', async () => {
      laidOut();
      const user = userEvent.setup();
      const { rerender, onClose, onAim } = open();
      await user.click(screen.getByRole('button', { name: 'Show all photos' }));
      expect(sheet().dataset.detent).toBe('all');
      photosOf.data = { photos: [...FIVE, photo('f')], refreshFailed: false };
      act(() => rerender(<PhotosSheet figure={{ ...figure }} open onClose={onClose} onAim={onAim} />));
      expect(tiles()).toHaveLength(6);
      expect(sheet().dataset.detent).toBe('all');
    });

    it('"Use for me" stands in the head, beside Next and the X, and keeps the photo picked at the strip', async () => {
      laidOut();
      const user = userEvent.setup();
      // with and without a cut-out in turn: it is offered on those with one only (photosSheetUsable.test.tsx)
      photosOf.data = { photos: FIVE.map((p, i) => (i % 2 === 0 ? { ...p, maskUrl: url('f') } : p)), refreshFailed: false };
      const { onClose } = open();
      const use = () => screen.queryByRole('button', { name: 'Use for me' });
      expect(head().contains(use())).toBe(true);
      expect(sheet().dataset.detent).toBe('peek');
      expect(use()).toBeDisabled();
      await user.click(screen.getByRole('button', { name: 'Next photo' }));
      expect(use()).toBeNull();
      await user.click(screen.getByRole('button', { name: 'Next photo' }));
      expect(tiles()[2]).toHaveAttribute('aria-pressed', 'true');
      expect(use()).toBeEnabled();
      await user.click(use()!);
      const { readPhotoChoices } = await import('../../../media/photoChoice');
      expect(readPhotoChoices('user-a').get(HEAD)).toBe(url('c'));
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('"For all N copies" stands in the head with it; nothing of copies for one', () => {
      const three = { ...figure, local: { headId: HEAD, kind: 'owned', copies: [{ occ_id: 'o0' }, { occ_id: 'o1' }, { occ_id: 'o2' }] } } as unknown as Figure;
      render(<PhotosSheet figure={three} open onClose={vi.fn()} />);
      expect(head().contains(screen.getByText('For all 3 copies'))).toBe(true);
      cleanup();
      open();
      expect(screen.queryByText(/For all/)).toBeNull();
    });

    it('the strip hides only the note below the grid, never the head\'s "Use for me"', () => {
      open();
      const rules = [...document.querySelectorAll('style')].map((s) => s.textContent ?? '').join('\n');
      expect(rules).toMatch(/\.photos-sheet\[data-detent='peek'\] \.photos-sheet__grid ~ \*\s*\{\s*visibility: hidden;/);
      expect(document.querySelector('.photos-sheet__grid ~ .photos-sheet__foot')).toBeNull();
    });
  });

  // PHOTOS-ZOOM U2: at the strip nothing lies over the picture (it zooms, and its own gestures step); all up the dimmed backdrop
  // stays, and a tap on it closes the sheet
  describe('U2: at the strip the picture is the host\'s; the host steps the sheet', () => {
    it('at the strip there is no backdrop over the picture; all up there is, and a tap on it closes the sheet', () => {
      const { onClose } = open();
      expect(sheet().dataset.detent).toBe('peek');
      expect(document.querySelector('.photos-sheet__backdrop')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Show all photos' }));
      expect(backdrop()).not.toBeNull();
      fireEvent.click(backdrop());
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('the host steps it: from the photo picked, handed on and scrolled into view; nothing past either end; gone once closed', () => {
      const stepper: { current: ((by: 1 | -1) => void) | null } = { current: null };
      const onAim = vi.fn();
      const onClose = vi.fn();
      const { rerender } = render(<PhotosSheet figure={figure} open onClose={onClose} onAim={onAim} stepper={stepper} />);
      expect(stepper.current).toBeTypeOf('function');
      act(() => stepper.current!(1));
      expect(pressed()).toBe(1);
      expect(onAim).toHaveBeenLastCalledWith(expect.objectContaining({ url: url('b') }));
      expect(scrolled.at(-1)).toBe(tiles()[1]);
      act(() => stepper.current!(-1));
      act(() => stepper.current!(-1));
      expect(pressed()).toBe(0);
      expect(onAim).toHaveBeenCalledTimes(2);
      rerender(<PhotosSheet figure={figure} open={false} onClose={onClose} onAim={onAim} stepper={stepper} />);
      expect(stepper.current).toBeNull();
    });

    it('with a chosen photo in use and nothing picked, the host steps from the one in use', async () => {
      const { setPhotoChoice } = await import('../../../media/photoChoice');
      setPhotoChoice('user-a', HEAD, url('c'));
      const stepper: { current: ((by: 1 | -1) => void) | null } = { current: null };
      const onAim = vi.fn();
      render(<PhotosSheet figure={figure} open onClose={vi.fn()} onAim={onAim} stepper={stepper} />);
      act(() => stepper.current!(1));
      expect(onAim).toHaveBeenLastCalledWith(expect.objectContaining({ url: url('d') }));
    });
  });

  it('a photo picked at the strip is still handed on, and scrolled into view along it', async () => {
    laidOut();
    const stepper: { current: ((by: 1 | -1) => void) | null } = { current: null };
    const onAim = vi.fn();
    render(<PhotosSheet figure={figure} open onClose={vi.fn()} onAim={onAim} stepper={stepper} />);
    // re-pinned for PHOTOS-PEEK-USE: it opens at the strip; no handle tap to get there
    expect(sheet().dataset.detent).toBe('peek');
    // re-pinned for PHOTOS-ZOOM U2: at the strip a swipe on the picture is the host's, which steps the sheet
    await act(async () => {
      stepper.current!(1);
    });
    expect(onAim).toHaveBeenLastCalledWith(expect.objectContaining({ url: url('b') }));
    expect(scrolled.at(-1)).toBe(tiles()[1]);
  });
});
