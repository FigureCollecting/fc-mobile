// GALLERY-1 (Ross 10-18): the figure card's Photos tab: every photo of the figure, the one in use marked, a tap to pick one
// and "Use for me" to keep the pick for this user; Info and the case follow (photoChoice.ts, useCollectionImages).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { signal } from '@preact/signals';
import type { Figure } from '@figurecollecting/fc-shared';
import type { CachedImage } from '../../../media/keptImages';
import { __resetPhotoChoices, readPhotoChoices, setPhotoChoice } from '../../../media/photoChoice';
import { localSession } from '../../../local/session';
import { FIXTURE_SUB, setFixtureMode } from '../../../dev-fixtures/fixtures';
import { pictureSizes } from '../../../config/serverFeatures';
import { networkHint, reachHints, watchReachability } from '../../../net/reachHints';
import type { Reachability } from '../../../sync/engine';
import { AUTO_RETRIES, CHECK_FIRST_MS, CHECK_MAX_MS, CHECK_TIMEOUT_MS, CHECK_TRIES } from '../../../hooks/useRetryOnReturn';

const photosOf = vi.hoisted(() => ({ data: undefined as unknown, isLoading: false }));
vi.mock('../../../hooks/useProductPhotos', () => ({ useProductPhotos: () => ({ data: photosOf.data, isLoading: photosOf.isLoading }) }));

import { PhotosSheet } from '../PhotosSheet';

const D = 'https://images.figurecollecting.com/d';
const url = (c: string) => `${D}/${c.repeat(64)}`;
const HEAD = '00000000-0000-4000-8000-000000000001';
const photo = (c: string, over: Partial<CachedImage> = {}): CachedImage => ({ url: url(c), width: 600, height: 800, role: 'gallery', primary: false, ...over });
const PHOTOS = [photo('a', { primary: true, maskUrl: url('f') }), photo('b'), photo('c', { maskUrl: url('e') })];

const figure = (copies = 1): Figure =>
  ({ _id: HEAD, name: 'Kurumi', manufacturer: 'M', scale: '1/7', userId: 'u', createdAt: '', updatedAt: '', local: { headId: HEAD, kind: 'owned', copies: Array.from({ length: copies }, (_, i) => ({ occ_id: `o${i}` })) } }) as unknown as Figure;

beforeEach(() => {
  localStorage.clear();
  __resetPhotoChoices();
  // signed in: a pick goes to the account, its write held pending here (src/local/__tests__/accountPicks.test.ts runs it)
  localSession.value = { sub: () => 'user-a', status: signal('signed-in'), current: () => true, engine: { write: () => new Promise(() => undefined) } } as unknown as NonNullable<
    typeof localSession.value
  >;
  photosOf.data = { photos: PHOTOS, refreshFailed: false };
  photosOf.isLoading = false;
});
afterEach(() => {
  cleanup();
  // a spy on the image getters is undone even when its test fails
  vi.restoreAllMocks();
  localSession.value = undefined;
  setFixtureMode(false);
  window.history.pushState({}, '', '/');
});

const open = (over: { copies?: number; onClose?: () => void } = {}) => render(<PhotosSheet figure={figure(over.copies)} open onClose={over.onClose ?? vi.fn()} />);
const tiles = () => screen.getAllByRole('button', { name: /^Photo \d/ });
const useForMe = () => screen.getByRole('button', { name: 'Use for me' });

describe('IMG-S1-D: tiles by size, while the server has sizes', () => {
  const img = (i: number) => tiles()[i]!.querySelector('img');
  const src = (i: number) => img(i)?.getAttribute('src');
  const state = (i: number) => tiles()[i]!.getAttribute('data-state');
  beforeEach(() => {
    // jsdom's <img> loads nothing: each tile is loading until the test says
    vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(false);
    pictureSizes.value = true;
  });
  afterEach(() => {
    pictureSizes.value = false;
  });

  it('asks for the 512 copy of each photo, and for the whole of one whose size is not known', () => {
    photosOf.data = { photos: [photo('a', { primary: true }), photo('b', { width: 0, height: 0 }), photo('c', { width: 90, height: 120 })], refreshFailed: false };
    open();
    expect([src(0), src(1), src(2)]).toEqual([`${url('a')}/512`, url('b'), `${url('c')}/128`]);
  });

  it('a pick is the photo itself, never a size: what the host is told, and what Use for me keeps', () => {
    const onAim = vi.fn();
    render(<PhotosSheet figure={figure()} open onClose={vi.fn()} onAim={onAim} />);
    fireEvent.click(tiles()[1]!);
    // the photo with its own size, for the host to choose a file by
    expect(onAim).toHaveBeenLastCalledWith(expect.objectContaining({ url: url('b'), width: 600, height: 800 }));
    fireEvent.click(useForMe());
    expect(readPhotoChoices('user-a').get(HEAD)).toBe(url('b'));
  });

  it('a copy that does not come falls back to the photo, once; the photo failing too, the tile says so', () => {
    open();
    fireEvent.error(img(1)!);
    expect([src(1), state(1)]).toEqual([url('b'), 'loading']);
    expect(src(0)).toBe(`${url('a')}/512`);
    fireEvent.error(img(1)!);
    expect(state(1)).toBe('failed');
    expect(img(1)).toBeNull();
  });

  it('the photo standing in for its copy is drawn as any photo is', () => {
    open();
    fireEvent.error(img(1)!);
    fireEvent.load(img(1)!);
    expect([src(1), state(1)]).toEqual([url('b'), 'loaded']);
  });

  it('a failed tile tried again by a tap starts with the copy again', () => {
    open();
    fireEvent.error(img(1)!);
    fireEvent.error(img(1)!);
    fireEvent.click(tiles()[1]!);
    expect([src(1), state(1)]).toEqual([`${url('b')}/512`, 'loading']);
  });

  it('the server\'s answer changing while the sheet is open changes no tile; the next opening follows it', () => {
    const { unmount } = open();
    act(() => {
      pictureSizes.value = false;
    });
    expect(src(0)).toBe(`${url('a')}/512`);
    unmount();
    open();
    expect(src(0)).toBe(url('a'));
  });
});

describe('PhotosSheet', () => {
  it('draws nothing while closed', () => {
    render(<PhotosSheet figure={figure()} open={false} onClose={vi.fn()} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('lists every photo of the figure, the default marked, and the one in use marked', () => {
    open();
    expect(screen.getByRole('dialog', { name: 'Photos' })).toBeInTheDocument();
    expect(tiles().map((t) => t.getAttribute('aria-label'))).toEqual(['Photo 1 of 3, the default, in use', 'Photo 2 of 3', 'Photo 3 of 3']);
    expect(screen.getByText('3 photos')).toBeInTheDocument();
    // whole photos, two at a time (photosSheetPlaces.test.tsx)
    const srcs = () => tiles().map((t) => t.querySelector('img')?.getAttribute('src'));
    expect(srcs()).toEqual([url('a'), url('b'), undefined]);
    fireEvent.load(tiles()[0]!.querySelector('img')!);
    expect(srcs()).toEqual([url('a'), url('b'), url('c')]);
  });

  it('marks the chosen photo as the one in use, not the default', () => {
    setPhotoChoice('user-a', HEAD, url('c'));
    open();
    expect(tiles().map((t) => t.getAttribute('aria-label'))).toEqual(['Photo 1 of 3, the default', 'Photo 2 of 3', 'Photo 3 of 3, in use']);
  });

  it('a choice the list no longer names is no choice: the default stays in use', () => {
    setPhotoChoice('user-a', HEAD, url('d'));
    open();
    expect(tiles()[0]!.getAttribute('aria-label')).toBe('Photo 1 of 3, the default, in use');
  });

  it('a tap picks a photo (it is pressed), and "Use for me" keeps it for this user and closes the sheet', () => {
    const onClose = vi.fn();
    open({ onClose });
    expect(useForMe()).toBeDisabled();
    fireEvent.click(tiles()[1]!);
    expect(tiles()[1]).toHaveAttribute('aria-pressed', 'true');
    expect(tiles()[0]).toHaveAttribute('aria-pressed', 'false');
    expect(useForMe()).toBeEnabled();
    fireEvent.click(useForMe());
    expect(readPhotoChoices('user-a').get(HEAD)).toBe(url('b'));
    expect(onClose).toHaveBeenCalled();
  });

  it('picking the default again and "Use for me" forgets the choice: back to the default photo', () => {
    setPhotoChoice('user-a', HEAD, url('b'));
    open();
    fireEvent.click(tiles()[0]!);
    fireEvent.click(useForMe());
    expect(readPhotoChoices('user-a').has(HEAD)).toBe(false);
  });

  it('"Use for me" is off for the photo already in use', () => {
    setPhotoChoice('user-a', HEAD, url('b'));
    open();
    expect(tiles()[1]).toHaveAttribute('aria-pressed', 'true');
    expect(useForMe()).toBeDisabled();
  });

  it('says what a photo without a cut-out will look like, and nothing for one that has it', () => {
    open();
    fireEvent.click(tiles()[1]!);
    expect(screen.getByText('No cut-out yet: the case shows this photo as it is.')).toBeInTheDocument();
    fireEvent.click(tiles()[2]!);
    expect(screen.queryByText(/No cut-out yet/)).toBeNull();
  });

  it('says the pick applies to every copy when the figure has several, and says nothing of copies for one', () => {
    open({ copies: 3 });
    expect(screen.getByText('For all 3 copies')).toBeInTheDocument();
    cleanup();
    open({ copies: 1 });
    expect(screen.queryByText(/For all/)).toBeNull();
  });

  it('shows what it is waiting for, and an empty state for a figure with no photo', () => {
    photosOf.data = undefined;
    photosOf.isLoading = true;
    open();
    expect(screen.getByText('Loading photos')).toBeInTheDocument();
    cleanup();
    photosOf.isLoading = false;
    photosOf.data = { photos: [], refreshFailed: false };
    open();
    expect(screen.getByText('No photos of this figure yet.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Use for me' })).toBeNull();
  });

  // PHOTOS-FIND-1: the kept list after a failed ask is said to be that, never shown as if it were the whole answer
  it('says, in one line, that it shows the photos kept on this phone when the coordinator could not be asked', () => {
    photosOf.data = { photos: PHOTOS.slice(0, 1), refreshFailed: true };
    open();
    expect(screen.getByText("Showing photos saved on this phone; couldn't refresh.")).toBeInTheDocument();
    expect(tiles()).toHaveLength(1);
    cleanup();
    photosOf.data = { photos: PHOTOS, refreshFailed: false };
    open();
    expect(screen.queryByText(/couldn't refresh/)).toBeNull();
  });

  it('with nothing kept and the ask failed, it says that, not that the figure has no photos', () => {
    photosOf.data = { photos: [], refreshFailed: true };
    open();
    expect(screen.getByText("No photos saved on this phone; couldn't refresh.")).toBeInTheDocument();
    expect(screen.queryByText('No photos of this figure yet.')).toBeNull();
  });

  it('a photo that fails to load stands as a plate, still pickable', () => {
    open();
    const img = tiles()[1]!.querySelector('img')!;
    fireEvent.error(img);
    expect(tiles()[1]!.querySelector('img')).toBeNull();
    expect(tiles()[1]!.querySelector('.photos-sheet__plate')).not.toBeNull();
    fireEvent.click(tiles()[1]!);
    expect(tiles()[1]).toHaveAttribute('aria-pressed', 'true');
  });

  describe('DESK1: what a tile shows while its photo loads, and when it cannot load', () => {
    const COLOURED = [photo('a', { primary: true, dominantColor: '#8a9bb0' }), photo('b', { dominantColor: '#223344' }), photo('c')];
    const stateOf = (tile: HTMLElement) => tile.getAttribute('data-state');

    it('a tile still loading shows its photo\'s colour', () => {
      photosOf.data = { photos: COLOURED, refreshFailed: false };
      open();
      expect(tiles().map(stateOf)).toEqual(['loading', 'loading', 'loading']);
      expect(tiles()[0]!.style.backgroundColor).toBe('rgb(138, 155, 176)');
      expect(tiles()[1]!.style.backgroundColor).toBe('rgb(34, 51, 68)');
      // no colour sent for it: the tile's own surface, never a made-up colour
      expect(tiles()[2]!.style.backgroundColor).toBe('');
      // busy, not renamed: its name stays the photo's
      expect(tiles()[1]).toHaveAttribute('aria-busy', 'true');
      expect(tiles()[1]!.getAttribute('aria-label')).toBe('Photo 2 of 3');
    });

    it('once its photo has loaded the tile is the photo: no colour behind it, and it no longer says loading', () => {
      photosOf.data = { photos: COLOURED, refreshFailed: false };
      open();
      fireEvent.load(tiles()[1]!.querySelector('img')!);
      expect(tiles().map(stateOf)).toEqual(['loading', 'loaded', 'loading']);
      expect(tiles()[1]!.style.backgroundColor).toBe('');
      expect(tiles()[1]).not.toHaveAttribute('aria-busy');
      expect(tiles()[1]!.querySelector('img')?.getAttribute('src')).toBe(url('b'));
    });

    it('a photo the browser already has when the sheet opens (no load event to come) is drawn loaded at once', () => {
      photosOf.data = { photos: COLOURED, refreshFailed: false };
      vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockImplementation(function (this: HTMLImageElement) {
        return this.src === url('a');
      });
      vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(600);
      open();
      expect(tiles().map(stateOf)).toEqual(['loaded', 'loading', 'loading']);
    });

    it('a failed tile says so and looks different from a loading one', () => {
      photosOf.data = { photos: COLOURED, refreshFailed: false };
      open();
      fireEvent.error(tiles()[1]!.querySelector('img')!);
      const [loading, failed] = [tiles()[0]!, tiles()[1]!];
      expect(stateOf(failed)).toBe('failed');
      expect(stateOf(loading)).toBe('loading');
      // it says so: in words on the tile, and in its name
      expect(failed.querySelector('.photos-sheet__failed')?.textContent).toBe("Couldn't load");
      expect(failed.getAttribute('aria-label')).toBe("Photo 2 of 3, couldn't load");
      expect(loading.textContent).not.toContain("Couldn't load");
      // and looks different: no photo colour (that is the loading look), its own mark instead
      expect(failed.style.backgroundColor).toBe('');
      expect(failed).not.toHaveAttribute('aria-busy');
      expect(failed.querySelector('.photos-sheet__failed svg')).not.toBeNull();
      expect(loading.querySelector('.photos-sheet__failed')).toBeNull();
      expect(loading.querySelector('img')).not.toBeNull();
      // a photo that loaded and one that failed are told apart too
      fireEvent.load(tiles()[2]!.querySelector('img')!);
      expect(tiles().map(stateOf)).toEqual(['loading', 'failed', 'loaded']);
    });

    it('a failed tile that is tapped is tried again: loading, then loaded on its load event, and it no longer says it couldn\'t load', () => {
      photosOf.data = { photos: COLOURED, refreshFailed: false };
      open();
      fireEvent.error(tiles()[1]!.querySelector('img')!);
      fireEvent.error(tiles()[2]!.querySelector('img')!);
      expect(tiles().map(stateOf)).toEqual(['loading', 'failed', 'failed']);
      fireEvent.click(tiles()[1]!);
      // a fresh <img> for the same address, waiting in the photo's colour again
      expect(stateOf(tiles()[1]!)).toBe('loading');
      expect(tiles()[1]!.querySelector('img')?.getAttribute('src')).toBe(url('b'));
      expect(tiles()[1]!.style.backgroundColor).toBe('rgb(34, 51, 68)');
      expect(tiles()[1]).toHaveAttribute('aria-pressed', 'true');
      fireEvent.load(tiles()[1]!.querySelector('img')!);
      expect(stateOf(tiles()[1]!)).toBe('loaded');
      expect(tiles()[1]!.getAttribute('aria-label')).toBe('Photo 2 of 3');
      // the others are untouched by the retry: the one still failed says so, alone
      expect(tiles().map(stateOf)).toEqual(['loading', 'loaded', 'failed']);
      expect(screen.getAllByText("Couldn't load")).toHaveLength(1);
      expect(tiles()[2]!.getAttribute('aria-label')).toBe("Photo 3 of 3, couldn't load");
    });

    it('a failed tile tried again that fails again says so again; a tap on a tile that has not failed changes nothing about it', () => {
      photosOf.data = { photos: COLOURED, refreshFailed: false };
      open();
      fireEvent.error(tiles()[1]!.querySelector('img')!);
      fireEvent.click(tiles()[1]!);
      fireEvent.error(tiles()[1]!.querySelector('img')!);
      expect(stateOf(tiles()[1]!)).toBe('failed');
      expect(tiles()[1]!.getAttribute('aria-label')).toBe("Photo 2 of 3, couldn't load");
      fireEvent.load(tiles()[2]!.querySelector('img')!);
      const img = tiles()[2]!.querySelector('img');
      fireEvent.click(tiles()[2]!);
      expect(stateOf(tiles()[2]!)).toBe('loaded');
      expect(tiles()[2]!.querySelector('img')).toBe(img);
      // and a failed tile stays failed when its neighbour is tapped: only picking it tries it again
      fireEvent.click(tiles()[0]!);
      expect(stateOf(tiles()[1]!)).toBe('failed');
    });

    // OFFLINE-O8 (the 12-07 recording): tiles that failed offline never came back by themselves; the sheet had to be reopened
    // Fix round 1 (B3): a retry is spent only on a CONFIRMED return: a check of our image host (a HEAD for a failed photo)
    // that gets an answer. The online event, a hint or the engine reaching the server only start that check; a failed
    // check is repeated 1 s, 2 s, 4 s... later. At most AUTO_RETRIES automatic retries per tile per offline episode.
    describe('OFFLINE-O8: back on the network', () => {
      let hostUp = true;
      const asked: Array<[string, RequestInit | undefined]> = [];
      beforeEach(() => {
        hostUp = true;
        asked.length = 0;
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
        vi.stubGlobal(
          'fetch',
          vi.fn(async (input: string, init?: RequestInit) => {
            asked.push([input, init]);
            if (!hostUp) throw new TypeError('Failed to fetch');
            return new Response(null, { status: 200 });
          }),
        );
        Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
      });
      afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
        Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
      });
      const flush = () =>
        act(async () => {
          for (let i = 0; i < 6; i++) await Promise.resolve();
        });
      const later = async (ms: number) => {
        await act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
        await flush();
      };
      const online = async () => {
        act(() => void window.dispatchEvent(new Event('online')));
        await flush();
      };
      const fail = (i: number) => fireEvent.error(tiles()[i]!.querySelector('img')!);
      /** The first photo and the third stand: the second has a place each time it is tried again (whole photos load two at a time). */
      const othersStand = () => [0, 2].forEach((i) => fireEvent.load(tiles()[i]!.querySelector('img')!));

      it('a confirmed return tries every failed tile once, the sheet still open; a loaded one is left alone', async () => {
        photosOf.data = { photos: COLOURED, refreshFailed: false };
        open();
        fail(0);
        fail(1);
        fireEvent.load(tiles()[2]!.querySelector('img')!);
        const drawn = tiles()[2]!.querySelector('img');
        expect(tiles().map(stateOf)).toEqual(['failed', 'failed', 'loaded']);
        await online();
        expect(asked).toEqual([[url('a'), { method: 'HEAD', mode: 'no-cors', cache: 'no-store', credentials: 'omit', signal: expect.any(AbortSignal) }]]);
        expect(tiles().map(stateOf)).toEqual(['loading', 'loading', 'loaded']);
        expect(tiles()[2]!.querySelector('img')).toBe(drawn);
        fireEvent.load(tiles()[0]!.querySelector('img')!);
        fireEvent.load(tiles()[1]!.querySelector('img')!);
        expect(tiles().map(stateOf)).toEqual(['loaded', 'loaded', 'loaded']);
        expect(screen.queryByText("Couldn't load")).toBeNull();
      });

      it('the online event alone spends no retry: while the host does not answer (radio warming) the tiles stay failed; the check 1 s later retries them', async () => {
        photosOf.data = { photos: COLOURED, refreshFailed: false };
        open();
        fail(0);
        fail(1);
        hostUp = false;
        await online();
        expect(tiles().map(stateOf)).toEqual(['failed', 'failed', 'loading']);
        expect(asked).toHaveLength(1);
        hostUp = true;
        await later(999);
        expect(asked).toHaveLength(1);
        await later(1);
        expect(asked).toHaveLength(2);
        expect(tiles().map(stateOf)).toEqual(['loading', 'loading', 'loading']);
      });

      // the challenger's probe P2 (CHAL.md B3), with its middle step as fix round 1 defines it: the online event's check
      // fails, so no retry is spent on it; the engine reaching the server 2 s later still reaches the tiles
      it('online fires while the radio still warms, the engine reaches the server 2 s later: the tiles are tried then', async () => {
        const engineState = signal<{ reachability: Reachability }>({ reachability: 'unreachable' });
        const unwatch = watchReachability(engineState);
        open();
        for (const t of tiles()) fireEvent.error(t.querySelector('img')!);
        expect(tiles().map(stateOf)).toEqual(['failed', 'failed', 'failed']);
        hostUp = false;
        await online();
        expect(tiles().map(stateOf)).toEqual(['failed', 'failed', 'failed']);
        await later(1_000); // the re-check at 1 s fails too
        hostUp = true;
        await later(1_000);
        act(() => void (engineState.value = { reachability: 'reachable' }));
        await flush();
        expect(tiles().map(stateOf)).toEqual(['loading', 'loading', 'loading']);
        unwatch();
      });

      it('a tile whose retry failed is tried again on the next confirmed return, even 2 s later (no time window swallows it)', async () => {
        photosOf.data = { photos: COLOURED, refreshFailed: false };
        open();
        othersStand();
        fail(1);
        await online();
        expect(stateOf(tiles()[1]!)).toBe('loading');
        fail(1);
        await later(2_000);
        networkHint();
        await flush();
        expect(stateOf(tiles()[1]!)).toBe('loading');
      });

      it(`at most ${AUTO_RETRIES} automatic retries per tile per offline episode, then a tap only; a new offline episode allows them again`, async () => {
        expect(AUTO_RETRIES).toBe(2);
        photosOf.data = { photos: COLOURED, refreshFailed: false };
        open();
        othersStand();
        fail(1);
        for (let i = 0; i < AUTO_RETRIES; i++) {
          await later(1_000);
          await online();
          expect(stateOf(tiles()[1]!), `automatic retry ${i + 1}`).toBe('loading');
          fail(1);
        }
        const checks = asked.length;
        await later(1_000);
        await online();
        expect(stateOf(tiles()[1]!)).toBe('failed');
        expect(asked, 'no check either: no tile may retry').toHaveLength(checks);
        fireEvent.click(tiles()[1]!);
        expect(stateOf(tiles()[1]!)).toBe('loading');
        fail(1);
        act(() => void window.dispatchEvent(new Event('offline')));
        await later(1_000);
        await online();
        expect(stateOf(tiles()[1]!)).toBe('loading');
      });

      it('a tile that loads ends its episode: it may be retried twice again after a later failure', async () => {
        photosOf.data = { photos: COLOURED, refreshFailed: false };
        open();
        othersStand();
        fail(1);
        await online();
        fail(1);
        await later(1_000);
        await online();
        fireEvent.load(tiles()[1]!.querySelector('img')!);
        expect(stateOf(tiles()[1]!)).toBe('loaded');
        fireEvent.click(tiles()[1]!);
        fail(1);
        expect(stateOf(tiles()[1]!)).toBe('failed');
        await later(1_000);
        await online();
        // tried again (it was drawn once, so the tile reads loaded while its picture comes again)
        expect(stateOf(tiles()[1]!)).not.toBe('failed');
      });

      it('A4: while the browser says offline nothing is asked and nothing changes', async () => {
        photosOf.data = { photos: COLOURED, refreshFailed: false };
        open();
        fail(0);
        Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
        networkHint();
        await later(60_000);
        expect(asked).toEqual([]);
        expect(stateOf(tiles()[0]!)).toBe('failed');
      });

      it('signals while a check is out, or within 1 s of the last, make no second check at once; the re-checks stop after the last try', async () => {
        photosOf.data = { photos: COLOURED, refreshFailed: false };
        open();
        fail(0);
        hostUp = false;
        act(() => {
          for (let i = 0; i < 20; i++) networkHint();
        });
        await flush();
        expect(asked).toHaveLength(1);
        for (let i = 0; i < 20; i++) networkHint();
        await flush();
        expect(asked).toHaveLength(1);
        await later(1_000);
        expect(asked).toHaveLength(2);
        // the second burst counted as a new signal: CHECK_TRIES checks from it (1 s, 2 s, 4 s, 8 s, 16 s apart), none after
        await later(CHECK_MAX_MS * CHECK_TRIES);
        expect(asked).toHaveLength(1 + CHECK_TRIES);
        expect(stateOf(tiles()[0]!)).toBe('failed');
      });

      // found in the e2e: the photo list is asked again when reachability flips, so at the online event it is briefly empty
      it('a signal that comes while the list is being asked again is checked once the failed tiles are listed again', async () => {
        photosOf.data = { photos: COLOURED, refreshFailed: false };
        const view = open();
        fail(0);
        fail(1);
        photosOf.data = undefined;
        view.rerender(<PhotosSheet figure={figure()} open onClose={vi.fn()} />);
        await online();
        expect(asked).toEqual([]);
        photosOf.data = { photos: COLOURED, refreshFailed: false };
        view.rerender(<PhotosSheet figure={figure()} open onClose={vi.fn()} />);
        await flush();
        expect(asked).toHaveLength(1);
        expect(tiles().map(stateOf)).toEqual(['loading', 'loading', 'loading']);
      });

      it('a signal that found nothing to check is forgotten after CHECK_MAX_MS, and on going offline', async () => {
        photosOf.data = { photos: COLOURED, refreshFailed: false };
        const view = open();
        fail(0);
        photosOf.data = undefined;
        view.rerender(<PhotosSheet figure={figure()} open onClose={vi.fn()} />);
        await online();
        await later(CHECK_MAX_MS);
        photosOf.data = { photos: COLOURED, refreshFailed: false };
        view.rerender(<PhotosSheet figure={figure()} open onClose={vi.fn()} />);
        await flush();
        expect(asked).toEqual([]);
        photosOf.data = undefined;
        view.rerender(<PhotosSheet figure={figure()} open onClose={vi.fn()} />);
        await online();
        act(() => void window.dispatchEvent(new Event('offline')));
        photosOf.data = { photos: COLOURED, refreshFailed: false };
        view.rerender(<PhotosSheet figure={figure()} open onClose={vi.fn()} />);
        await flush();
        expect(asked).toEqual([]);
        expect(stateOf(tiles()[0]!)).toBe('failed');
      });

      // fix round 2 (R1): a check that hangs (a stalled connection) is given up after CHECK_TIMEOUT_MS as "no answer", so
      // the next check can start; until then it is the only one out
      it(`a check that hangs is the only one out until it is given up after ${CHECK_TIMEOUT_MS} ms; the next one answers and the tiles load`, async () => {
        expect(CHECK_TIMEOUT_MS).toBe(5_000);
        photosOf.data = { photos: COLOURED, refreshFailed: false };
        const signals: AbortSignal[] = [];
        const host = vi.fn((_: string, init?: RequestInit) => {
          signals.push(init!.signal!);
          if (signals.length > 1) return Promise.resolve(new Response(null));
          return new Promise<Response>((_, reject) => init!.signal!.addEventListener('abort', () => reject(new DOMException('timed out', 'AbortError'))));
        });
        vi.stubGlobal('fetch', host);
        open();
        fail(0);
        fail(1);
        await online();
        expect(host).toHaveBeenCalledTimes(1);
        for (let s = 0; s < 4; s++) {
          await later(1_000);
          networkHint();
          await online();
        }
        expect(host).toHaveBeenCalledTimes(1);
        expect(tiles().map(stateOf)).toEqual(['failed', 'failed', 'loading']);
        await later(CHECK_TIMEOUT_MS - 4_000);
        expect(signals[0]!.aborted).toBe(true);
        await later(CHECK_FIRST_MS);
        expect(host).toHaveBeenCalledTimes(2);
        expect(tiles().map(stateOf)).toEqual(['loading', 'loading', 'loading']);
      });

      it('a check that answers in time leaves no timer behind', async () => {
        photosOf.data = { photos: COLOURED, refreshFailed: false };
        open();
        fail(0);
        await online();
        expect(asked).toHaveLength(1);
        expect(asked[0]![1]!.signal!.aborted).toBe(false);
        await later(CHECK_TIMEOUT_MS);
        expect(asked[0]![1]!.signal!.aborted).toBe(false);
      });

      it('nothing failed, nothing asked', async () => {
        photosOf.data = { photos: COLOURED, refreshFailed: false };
        open();
        await online();
        expect(asked).toEqual([]);
      });

      // S5: Chromium fires load for a photo it holds in a cache, offline too: a load is no proof of the network, so a
      // photo drawn is no hint (src/net/reachHints.ts watchImageHost reads the bytes that came over the network instead)
      it('a photo drawn by its load event is no hint by itself; a failed one neither', () => {
        const heard = vi.fn();
        const stop = reachHints.listen(heard);
        photosOf.data = { photos: COLOURED, refreshFailed: false };
        open();
        fail(0);
        fireEvent.load(tiles()[1]!.querySelector('img')!);
        expect(heard).not.toHaveBeenCalled();
        stop();
      });

      it('once the sheet is closed it listens for no return and checks no more', async () => {
        photosOf.data = { photos: COLOURED, refreshFailed: false };
        const view = open();
        fail(1);
        hostUp = false;
        await online();
        expect(asked).toHaveLength(1);
        const removed = vi.spyOn(window, 'removeEventListener');
        view.unmount();
        expect(removed.mock.calls.map((c) => c[0])).toEqual(expect.arrayContaining(['online', 'offline']));
        await later(60_000);
        await online();
        expect(asked).toHaveLength(1);
      });

      it('a check that fails after the sheet closed schedules no other', async () => {
        photosOf.data = { photos: COLOURED, refreshFailed: false };
        let refuse: (e: Error) => void = () => undefined;
        const host = vi.fn(() => new Promise<Response>((_, reject) => (refuse = reject)));
        vi.stubGlobal('fetch', host);
        const view = open();
        fail(1);
        await online();
        expect(host).toHaveBeenCalledTimes(1);
        view.unmount();
        refuse(new TypeError('Failed to fetch'));
        await later(60_000);
        expect(host).toHaveBeenCalledTimes(1);
      });
    });

    it('a picture the browser holds complete but undecoded (naturalWidth 0) is not drawn loaded', () => {
      photosOf.data = { photos: COLOURED, refreshFailed: false };
      vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(true);
      vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(0);
      open();
      expect(tiles().map(stateOf)).toEqual(['loading', 'loading', 'loading']);
    });

    it('stepping onto a failed tile (Next or Previous photo) picks it and tries it again, as a tap does', () => {
      photosOf.data = { photos: COLOURED, refreshFailed: false };
      const onAim = vi.fn();
      render(<PhotosSheet figure={figure()} open onClose={vi.fn()} onAim={onAim} />);
      fireEvent.error(tiles()[1]!.querySelector('img')!);
      fireEvent.error(tiles()[2]!.querySelector('img')!);
      fireEvent.click(screen.getByRole('button', { name: 'Next photo' }));
      expect(tiles().map(stateOf)).toEqual(['loading', 'loading', 'failed']);
      expect(tiles()[1]).toHaveAttribute('aria-pressed', 'true');
      expect(onAim).toHaveBeenLastCalledWith(expect.objectContaining({ url: url('b') }));
      fireEvent.error(tiles()[1]!.querySelector('img')!);
      fireEvent.click(screen.getByRole('button', { name: 'Next photo' }));
      fireEvent.click(screen.getByRole('button', { name: 'Previous photo' }));
      expect(tiles().map(stateOf)).toEqual(['loading', 'loading', 'loading']);
      expect(onAim).toHaveBeenLastCalledWith(expect.objectContaining({ url: url('b') }));
    });

    it('a colour that is not "#rrggbb" is never put in the tile\'s style', () => {
      photosOf.data = { photos: [photo('a', { primary: true, dominantColor: 'red; background-image: url(https://elsewhere.example/x)' })], refreshFailed: false };
      open();
      expect(tiles()[0]!.getAttribute('style') ?? '').toBe('');
    });

    it('a colour the browser would take but that is not lower-case "#rrggbb" (a name, upper case, short form) is not shown either', () => {
      photosOf.data = { photos: [photo('a', { primary: true, dominantColor: 'red' }), photo('b', { dominantColor: '#ABCDEF' }), photo('c', { dominantColor: '#abc' })], refreshFailed: false };
      open();
      expect(tiles().map((t) => t.getAttribute('style') ?? '')).toEqual(['', '', '']);
      expect(tiles().map(stateOf)).toEqual(['loading', 'loading', 'loading']);
    });

    it('the tile rules give each state a look of its own: the failed plate is dashed, the loading tile pulses unless motion is reduced', () => {
      open();
      const css = Array.from(document.querySelectorAll('style'), (s) => s.textContent).join('\n');
      expect(css).toMatch(/\.photos-sheet__failed\s*\{[^}]*border:[^;}]*dashed/);
      expect(css).toMatch(/\.photos-sheet__tile\[aria-pressed='true'\] \.photos-sheet__failed\s*\{[^}]*border:[^;}]*solid var\(--brand-400\)/);
      expect(css).toMatch(/\.photos-sheet__tile\[data-state='loading'\]::after\s*\{[^}]*animation:/);
      expect(css).toMatch(/prefers-reduced-motion: reduce[^}]*\{\s*\.photos-sheet__tile\[data-state='loading'\]::after\s*\{[^}]*animation: none/);
    });
  });

  it('closes by its Close button, the backdrop and Esc, picking nothing', () => {
    const onClose = vi.fn();
    open({ onClose });
    fireEvent.click(screen.getByRole('button', { name: 'Close photos' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    // re-pinned for PHOTOS-PEEK-USE: it opens at the strip, where the backdrop closes nothing; raised, it does.
    // re-pinned for PHOTOS-ZOOM U2: at the strip there is no backdrop at all (the picture behind is the host's)
    expect(document.querySelector('.photos-sheet__backdrop')).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Show all photos' }));
    fireEvent.click(document.querySelector('.photos-sheet__backdrop')!);
    expect(onClose).toHaveBeenCalledTimes(2);
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onClose.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(readPhotoChoices('user-a').size).toBe(0);
  });

  it('opens again on what is in use, the pick of the last time forgotten', () => {
    const { rerender } = open();
    fireEvent.click(tiles()[2]!);
    rerender(<PhotosSheet figure={figure()} open={false} onClose={vi.fn()} />);
    rerender(<PhotosSheet figure={figure()} open onClose={vi.fn()} />);
    expect(tiles().every((t) => t.getAttribute('aria-pressed') === (t === tiles()[0] ? 'true' : 'false'))).toBe(true);
  });

  it('a figure with no local item (the fixtures) has no photos to list, and no way to choose', () => {
    photosOf.data = undefined;
    const bare = { _id: 'x', name: 'Rem', manufacturer: '', scale: '', userId: 'u', createdAt: '', updatedAt: '' } as Figure;
    render(<PhotosSheet figure={bare} open onClose={vi.fn()} />);
    expect(screen.getByText('No photos of this figure yet.')).toBeInTheDocument();
  });
});

describe('PhotosSheet on the dev fixtures (?fxphotos=1)', () => {
  it('keeps a pick for the fixtures\' user, with no session', () => {
    setFixtureMode(true);
    window.history.pushState({}, '', '/?fxphotos=1');
    localSession.value = undefined;
    render(<PhotosSheet figure={figure(2)} open onClose={vi.fn()} />);
    fireEvent.click(tiles()[1]!);
    fireEvent.click(useForMe());
    expect(readPhotoChoices(FIXTURE_SUB).get(HEAD)).toBe(url('b'));
  });

  it('has no one to keep a pick for without a session off the fixtures: "Use for me" stays off', () => {
    localSession.value = undefined;
    render(<PhotosSheet figure={figure()} open onClose={vi.fn()} />);
    fireEvent.click(tiles()[1]!);
    expect(useForMe()).toBeDisabled();
  });

  it('D3: a session settled signed-out that still knows its sub shows no pick and keeps none', () => {
    setPhotoChoice('user-a', HEAD, url('c'));
    localSession.value = { sub: () => 'user-a', status: signal('signed-out'), current: () => true } as unknown as NonNullable<typeof localSession.value>;
    render(<PhotosSheet figure={figure()} open onClose={vi.fn()} />);
    expect(tiles()[0]!.getAttribute('aria-label')).toBe('Photo 1 of 3, the default, in use');
    fireEvent.click(tiles()[1]!);
    expect(useForMe()).toBeDisabled();
  });
});
