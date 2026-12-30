// PHOTO-USABLE: which photos have a cut-out is seen at once and read out; "Use for me" is offered on those only; a switch shows
// only those; and a photo without one that was chosen before stays chosen until its member chooses another.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { signal } from '@preact/signals';
import type { Figure } from '@figurecollecting/fc-shared';
import { localSession } from '../../../local/session';
import type { CachedImage } from '../../../media/keptImages';
import { __resetPhotoChoices, readPhotoChoices, setPhotoChoice } from '../../../media/photoChoice';
import { USABLE_ONLY_KEY } from '../../../stores/usablePhotos';

const photosOf = vi.hoisted(() => ({ data: undefined as unknown }));
vi.mock('../../../hooks/useProductPhotos', () => ({ useProductPhotos: () => ({ data: photosOf.data, isLoading: false }) }));

import { PhotosSheet } from '../PhotosSheet';

const url = (c: string) => `https://images.figurecollecting.com/d/${c.repeat(64)}`;
const HEAD = '00000000-0000-4000-8000-000000000001';
const photo = (c: string, over: Partial<CachedImage> = {}): CachedImage => ({ url: url(c), width: 600, height: 800, role: 'gallery', primary: false, ...over });
/** The default and the third have a cut-out, the second and the fourth none. */
const MIXED = [photo('a', { primary: true, maskUrl: url('e') }), photo('b'), photo('c', { maskUrl: url('f') }), photo('d')];
const figure = { _id: HEAD, name: 'Kurumi', local: { headId: HEAD, kind: 'owned', copies: [] } } as unknown as Figure;

beforeEach(() => {
  localStorage.clear();
  __resetPhotoChoices();
  localSession.value = { sub: () => 'user-a', status: signal('signed-in'), current: () => true, engine: { write: () => new Promise(() => undefined) } } as unknown as NonNullable<typeof localSession.value>;
  photosOf.data = { photos: MIXED, refreshFailed: false };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localSession.value = undefined;
});

const open = (onAim?: (p: unknown) => void) => {
  const onClose = vi.fn();
  render(<PhotosSheet figure={figure} open onClose={onClose} onAim={onAim} />);
  return onClose;
};
const tiles = () => screen.queryAllByRole('button', { name: /^Photo \d/ });
const labels = () => tiles().map((t) => t.getAttribute('aria-label'));
const use = () => screen.queryByRole('button', { name: 'Use for me' });
const allUp = () => fireEvent.click(screen.getByRole('button', { name: 'Show all photos' }));
const filter = () => screen.getByRole('switch', { name: 'Only photos with a cut-out' });
const chosen = () => readPhotoChoices('user-a').get(HEAD);

describe('which photos have a cut-out', () => {
  it('those have a mark of their own and say so; the others have neither', () => {
    open();
    expect(labels()).toEqual(['Photo 1 of 4, the default, in use, with a cut-out', 'Photo 2 of 4', 'Photo 3 of 4, with a cut-out', 'Photo 4 of 4']);
    expect(tiles().map((t) => t.querySelector('.photos-sheet__cutout') !== null)).toEqual([true, false, true, false]);
    // a shape, not a colour alone; the words are the label's
    expect(tiles()[0]!.querySelector('.photos-sheet__cutout svg')).not.toBeNull();
    expect(tiles()[0]!.querySelector('.photos-sheet__cutout')).toHaveAttribute('aria-hidden', 'true');
  });

  it('a line says it of the photo picked', () => {
    open();
    expect(screen.getByText('Cut-out: yes')).toBeInTheDocument();
    fireEvent.click(tiles()[1]!);
    expect(screen.getByText('Cut-out: none')).toBeInTheDocument();
    expect(screen.queryByText('Cut-out: yes')).toBeNull();
  });
});

describe('"Use for me" only on a photo with a cut-out', () => {
  it('is offered on one that has it, and keeps it', () => {
    const onClose = open();
    fireEvent.click(tiles()[2]!);
    expect(use()).toBeEnabled();
    fireEvent.click(use()!);
    expect(chosen()).toBe(url('c'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('is not there on one without: a short reason stands in its place; the photo is still looked at', () => {
    const onAim = vi.fn();
    open(onAim);
    fireEvent.click(tiles()[1]!);
    expect(use()).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('No cut-out: view only');
    expect(onAim).toHaveBeenLastCalledWith(expect.objectContaining({ url: url('b') }));
    expect(chosen()).toBeUndefined();
    fireEvent.click(tiles()[2]!);
    expect(screen.queryByText('No cut-out: view only')).toBeNull();
  });

  it('the default may always be taken back, though it has no cut-out', () => {
    photosOf.data = { photos: [photo('a', { primary: true }), photo('c', { maskUrl: url('f') })], refreshFailed: false };
    setPhotoChoice('user-a', HEAD, url('c'));
    open();
    fireEvent.click(tiles()[0]!);
    expect(use()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Back to default' }));
    expect(chosen()).toBeUndefined();
  });
});

describe('a photo without a cut-out that was chosen before', () => {
  it('stays chosen, and marked so: opened, the switch on and off, opened again; and can be left', () => {
    setPhotoChoice('user-a', HEAD, url('b'));
    open();
    expect(labels()[1]).toBe('Photo 2 of 4, in use');
    expect(tiles()[1]).toHaveAttribute('aria-pressed', 'true');
    expect(use()).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('In use');
    allUp();
    fireEvent.click(filter());
    expect(chosen()).toBe(url('b'));
    fireEvent.click(filter());
    expect(labels()[1]).toBe('Photo 2 of 4, in use');
    cleanup();
    open();
    expect(chosen()).toBe(url('b'));
    expect(labels()[1]).toBe('Photo 2 of 4, in use');
    fireEvent.click(tiles()[2]!);
    fireEvent.click(use()!);
    expect(chosen()).toBe(url('c'));
  });
});

describe('the switch: only photos with a cut-out', () => {
  it('is off at first; on, only those are listed and stepped through; off, all again', () => {
    open();
    allUp();
    expect(filter()).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(filter());
    expect(filter()).toHaveAttribute('aria-checked', 'true');
    expect(labels()).toEqual(['Photo 1 of 2, the default, in use, with a cut-out', 'Photo 2 of 2, with a cut-out']);
    expect(screen.getByText('2 of 4')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next photo' }));
    expect(tiles()[1]).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Next photo' })).toBeDisabled();
    fireEvent.click(filter());
    expect(labels()).toHaveLength(4);
    expect(screen.getByText('4 photos')).toBeInTheDocument();
  });

  it('turned on while a photo without a cut-out is looked at: moves to the first that has one; the choice is not touched', () => {
    setPhotoChoice('user-a', HEAD, url('b'));
    const onAim = vi.fn();
    open(onAim);
    fireEvent.click(tiles()[3]!);
    allUp();
    fireEvent.click(filter());
    expect(onAim).toHaveBeenLastCalledWith(expect.objectContaining({ url: url('a') }));
    expect(tiles()[0]).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Cut-out: yes')).toBeInTheDocument();
    expect(chosen()).toBe(url('b'));
    // off again: it stays where it is
    fireEvent.click(filter());
    expect(tiles()[0]).toHaveAttribute('aria-pressed', 'true');
  });

  it('turned on while a photo with a cut-out is looked at: stays on it', () => {
    const onAim = vi.fn();
    open(onAim);
    fireEvent.click(tiles()[2]!);
    allUp();
    onAim.mockClear();
    fireEvent.click(filter());
    expect(onAim).not.toHaveBeenCalled();
    expect(tiles()[1]).toHaveAttribute('aria-pressed', 'true');
  });

  it('opened with the switch on and a photo without a cut-out in use: that photo is shown, and said to be in use', () => {
    setPhotoChoice('user-a', HEAD, url('b'));
    localStorage.setItem(USABLE_ONLY_KEY, '1');
    const onAim = vi.fn();
    open(onAim);
    expect(onAim).not.toHaveBeenCalledWith(expect.anything());
    expect(screen.getByRole('status')).toHaveTextContent('In use, no cut-out');
    expect(labels()).toEqual(['Photo 1 of 2, the default, with a cut-out', 'Photo 2 of 2, with a cut-out']);
  });

  it('turned off, it moves nothing: the photo in use, without a cut-out, is still the one shown', () => {
    setPhotoChoice('user-a', HEAD, url('b'));
    localStorage.setItem(USABLE_ONLY_KEY, '1');
    const onAim = vi.fn();
    open(onAim);
    allUp();
    fireEvent.click(filter());
    expect(onAim).not.toHaveBeenCalledWith(expect.anything());
    expect(tiles()[1]).toHaveAttribute('aria-pressed', 'true');
  });

  it('a default without a cut-out is still the default: none of the shorter list is called so', () => {
    // the default comes second: the first of the list is not it either
    photosOf.data = { photos: [photo('c', { maskUrl: url('f') }), photo('a', { primary: true }), photo('b')], refreshFailed: false };
    setPhotoChoice('user-a', HEAD, url('b'));
    localStorage.setItem(USABLE_ONLY_KEY, '1');
    open();
    expect(labels()).toEqual(['Photo 1 of 1, with a cut-out']);
    fireEvent.click(tiles()[0]!);
    expect(use()).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Back to default' })).toBeNull();
  });

  it('the photo looked at loses its cut-out while the sheet is open: it stays the one shown', () => {
    localStorage.setItem(USABLE_ONLY_KEY, '1');
    const { rerender } = render(<PhotosSheet figure={figure} open onClose={vi.fn()} />);
    fireEvent.click(tiles()[1]!);
    photosOf.data = { photos: MIXED.map((p) => (p.url === url('c') ? photo('c') : p)), refreshFailed: false };
    rerender(<PhotosSheet figure={{ ...figure }} open onClose={vi.fn()} />);
    expect(labels()).toHaveLength(1);
    expect(tiles()[0]).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('status')).toHaveTextContent('No cut-out: view only');
  });

  it('is remembered on this device', () => {
    open();
    allUp();
    fireEvent.click(filter());
    cleanup();
    open();
    expect(labels()).toHaveLength(2);
    allUp();
    fireEvent.click(filter());
    cleanup();
    open();
    expect(labels()).toHaveLength(4);
  });

  it('a device that keeps nothing: it still works while the sheet is open', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    open();
    expect(labels()).toHaveLength(4);
    allUp();
    fireEvent.click(filter());
    expect(labels()).toHaveLength(2);
  });

  it('on, with no cut-out at all: says so and offers every photo; the picture behind stays', () => {
    photosOf.data = { photos: [photo('a', { primary: true }), photo('b')], refreshFailed: false };
    localStorage.setItem(USABLE_ONLY_KEY, '1');
    const onAim = vi.fn();
    open(onAim);
    expect(tiles()).toEqual([]);
    expect(screen.getByText('No photo of this figure has a cut-out.')).toBeInTheDocument();
    expect(onAim).not.toHaveBeenCalledWith(expect.anything());
    fireEvent.click(screen.getByRole('button', { name: 'Show every photo' }));
    expect(labels()).toHaveLength(2);
    expect(localStorage.getItem(USABLE_ONLY_KEY)).toBeNull();
  });

  it('the keyboard is never dropped: turned on with none to show it goes to "Show every photo", from there to the photo looked at', () => {
    photosOf.data = { photos: [photo('a', { primary: true }), photo('b')], refreshFailed: false };
    setPhotoChoice('user-a', HEAD, url('b'));
    open();
    allUp();
    filter().focus();
    fireEvent.click(filter());
    const every = screen.getByRole('button', { name: 'Show every photo' });
    expect(every).toHaveFocus();
    fireEvent.click(every);
    expect(tiles()[1]).toHaveFocus();
    cleanup();
    // opened with the switch on from before: its photos back, the sheet settles at the strip
    localStorage.setItem(USABLE_ONLY_KEY, '1');
    open();
    screen.getByRole('button', { name: 'Show every photo' }).focus();
    fireEvent.click(screen.getByRole('button', { name: 'Show every photo' }));
    expect(tiles()[1]).toHaveFocus();
    cleanup();
    // a switch that stays keeps it
    photosOf.data = { photos: MIXED, refreshFailed: false };
    open();
    allUp();
    filter().focus();
    fireEvent.click(filter());
    expect(filter()).toHaveFocus();
  });

  it('every text that may stand beside Previous and Next makes the room for all of them, unseen, unread and out of the keyboard\'s way', () => {
    open();
    const rooms = [...document.querySelectorAll<HTMLElement>('.photos-sheet__slot > .photos-sheet__width')];
    expect(rooms.map((r) => r.dataset.words!.replace(/\n/g, ' '))).toEqual(['Use for me', 'Back to default', 'No cut-out: view only', 'In use, no cut-out']);
    for (const r of rooms) {
      expect(r).toHaveAttribute('aria-hidden', 'true');
      expect(r.tagName).toBe('SPAN');
      expect(r.textContent).toBe('');
    }
  });

  it('at the strip it is put away: the strip is the photos', () => {
    open();
    expect(screen.queryByRole('switch')).toBeNull();
    allUp();
    expect(filter()).toBeInTheDocument();
  });
});
