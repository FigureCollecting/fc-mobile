// ADDR-1: the owned figures' images, kept for the offline case view. Online and signed in, the hook
// brings the caches to the owned figures (src/media/keptImages.ts) and answers each figure's
// primary; offline it answers from what was kept, asking nothing.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/preact';
import { QueryClient } from '@tanstack/react-query';
import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { GetProductImagesResponseSchema } from '@figurecollecting/fc-api-contract';
import { SyncEngine } from '../../sync/engine';
import { FILL_AFTER_ORDER_MS, REACH_SETTLE_MS, REFILL_AFTER_MS, imagesComplete, setFetchOrder, useCollectionImages } from '../useCollectionImages';
import { headsWithoutPhoto } from '../withoutPhoto';
import { useOnlineStatus } from '../useOnlineStatus';
import { localRig, queryWrapper } from '../../local/__tests__/localHarness';
import { seedFigures } from '../../local/__tests__/seedFigures';
import { localSession } from '../../local/session';
import { headOf } from '../../sync/__tests__/engineSupport';
import { fakeCaches, type FakeCaches } from '../../test/fakeCaches';
import { ABSENT_RECHECK_MS, IMAGE_LISTS_CACHE, OWNED_MEDIA_CACHE, onImageKept, recallImages, rememberImages, syncKeptImages } from '../../media/keptImages';
import { installFakeLocks } from '../../test/fakeLocks';

const D = 'https://images.figurecollecting.com/d';
const url = (c: string) => `${D}/${c.repeat(64)}`;
let storage: FakeCaches;

/** A figure's list and its primary's bytes, as the last sync left them. */
async function keep(head: string, c: string, bytes = true): Promise<void> {
  await rememberImages(head, [{ url: url(c), width: 1, height: 1, role: 'gallery', primary: true }], storage);
  if (bytes) await (await storage.open(OWNED_MEDIA_CACHE)).put(url(c), new Response('bytes'));
}
const settle = () => new Promise((res) => setTimeout(res, 50));
/**
 * Long enough for a new order's wait (FILL_AFTER_ORDER_MS) or a pass's effect to start any fill, and for that fill to ask what
 * it asks, however loaded the host: each wait is set after the timers it must follow, so it fires after them.
 */
const quiet = async () => {
  await new Promise((res) => setTimeout(res, FILL_AFTER_ORDER_MS + 100));
  await settle();
  await settle();
};

beforeEach(() => {
  storage = fakeCaches();
  vi.stubGlobal('caches', storage);
  vi.stubGlobal('fetch', storage.fetch);
});
afterEach(() => {
  vi.unstubAllGlobals();
  localSession.value = undefined;
  setFetchOrder([]);
});

describe('useCollectionImages', () => {
  it('online: caches the figures\' images, a wished one\'s asked for too, and answers each primary; one with no image answers none', async () => {
    const r = await localRig();
    r.clients.getProductImages.mockResolvedValue(
      create(GetProductImagesResponseSchema, {
        products: [{ headId: headOf(0), images: [{ derivativeId: 'a'.repeat(64), primary: true, url: url('a'), width: 600, height: 800 }] }],
      }),
    );
    await seedFigures(r, [{ title: 'Owned' }, { title: 'Wished', status: 'wished' }]);
    const { result } = renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
    await waitFor(() => expect(result.current.get(headOf(0))?.url).toBe(url('a')));
    expect(r.clients.getProductImages).toHaveBeenCalledWith({ headIds: [headOf(0), headOf(1)], pageSize: 200 }, { signal: expect.any(AbortSignal), timeoutMs: 20_000 });
    expect(result.current.has(headOf(1))).toBe(false);
    expect([...(storage.stores.get(OWNED_MEDIA_CACHE)?.keys() ?? [])]).toEqual([url('a')]);
  });

  it('SHOWC-U6a F1: marks the device as written by its account right before each write of the sync lands, and not before', async () => {
    const r = await localRig();
    r.clients.getProductImages.mockResolvedValue(
      create(GetProductImagesResponseSchema, {
        products: [{ headId: headOf(0), images: [{ derivativeId: 'a'.repeat(64), primary: true, url: url('a'), width: 600, height: 800 }] }],
      }),
    );
    await seedFigures(r, [{ title: 'Owned' }]);
    const markAtWrite: (string | null)[] = [];
    let markBeforeWrites: string | null | undefined;
    const open = storage.open.bind(storage);
    storage.open = async (name: string) => {
      const cache = await open(name);
      for (const write of ['put', 'add'] as const) {
        const real = cache[write].bind(cache) as (...a: unknown[]) => Promise<void>;
        (cache as unknown as Record<string, unknown>)[write] = (...a: unknown[]) => {
          markAtWrite.push(localStorage.getItem('fc-account-writes'));
          return real(...a);
        };
      }
      if (markAtWrite.length === 0) markBeforeWrites ??= localStorage.getItem('fc-account-writes');
      return cache;
    };
    const { result } = renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
    await waitFor(() => expect(result.current.get(headOf(0))?.url).toBe(url('a')));
    expect(markBeforeWrites).toBeNull();
    expect(markAtWrite.length).toBeGreaterThan(0);
    expect(new Set(markAtWrite)).toEqual(new Set(['user-a']));
  });

  it('SHOWC-U6a F1: a page whose account another page changed keeps nothing: its sync writes no picture and sets no mark', async () => {
    const r = await localRig();
    r.clients.getProductImages.mockResolvedValue(
      create(GetProductImagesResponseSchema, {
        products: [{ headId: headOf(0), images: [{ derivativeId: 'a'.repeat(64), primary: true, url: url('a'), width: 600, height: 800 }] }],
      }),
    );
    await seedFigures(r, [{ title: 'Owned' }]);
    // another page's clear moves the epoch on (src/media/accountImages.ts forgetAccountImages)
    localStorage.setItem('fc-account-epoch', '7');
    const { result } = renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
    await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalled());
    await quiet();
    expect(result.current.size).toBe(0);
    expect(storage.stores.get(OWNED_MEDIA_CACHE)?.size ?? 0).toBe(0);
    expect(storage.stores.get(IMAGE_LISTS_CACHE)?.size ?? 0).toBe(0);
    expect(localStorage.getItem('fc-account-writes')).toBeNull();
  });

  // FB-QUICK (Ross, 10-16): his Ordered and Wished stood as plates; every copy in the collection is kept.
  const listWithMask = (i: number, image: string, mask: string) => ({
    headId: headOf(i),
    images: [{ derivativeId: image.repeat(64), role: 'gallery', url: url(image), width: 550, height: 800, mask: { maskId: mask.repeat(64), contentType: 'image/png', url: url(mask) } }],
  });

  it('online: an ordered and a wished figure get their kept image and mask, as an owned one does', async () => {
    const r = await localRig();
    r.clients.getProductImages.mockResolvedValue(
      create(GetProductImagesResponseSchema, { products: [listWithMask(0, 'a', 'b'), listWithMask(1, 'c', 'd'), listWithMask(2, 'e', 'f')] }),
    );
    await seedFigures(r, [{ title: 'Owned' }, { title: 'Ordered', status: 'ordered' }, { title: 'Wished', status: 'wished' }]);
    const { result } = renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
    await waitFor(() => expect(result.current.get(headOf(1))).toMatchObject({ url: url('c'), maskUrl: url('d') }), { timeout: 3000 });
    await waitFor(() => expect(result.current.get(headOf(2))).toMatchObject({ url: url('e'), maskUrl: url('f') }), { timeout: 3000 });
    expect(result.current.get(headOf(0))).toMatchObject({ url: url('a'), maskUrl: url('b') });
    expect([...(storage.stores.get(OWNED_MEDIA_CACHE)?.keys() ?? [])].sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'f'].map(url));
  });

  // FETCH-FIRST (10-31: on a slow link, the case arranged by series, its first figure in view stood as its plate for a minute)
  it('fetches first the images of the figures the case view told it shows, in its order, then the others; a new order is no new sync (FETCH-FIRST)', async () => {
    const r = await localRig();
    r.clients.getProductImages.mockResolvedValue(
      create(GetProductImagesResponseSchema, { products: [listWithMask(0, 'a', 'b'), listWithMask(1, 'c', 'd'), listWithMask(2, 'e', 'f')] }),
    );
    await seedFigures(r, [{ title: 'One' }, { title: 'Two' }, { title: 'Three' }]);
    setFetchOrder([headOf(2), headOf(0)]);
    const { result, rerender } = renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
    await waitFor(() => expect(result.current.size).toBe(3), { timeout: 3000 });
    expect(storage.added.map((q) => q.url)).toEqual(['e', 'f', 'a', 'b', 'c', 'd'].map(url));
    // the view moved: the next sync's fetches follow it, but the order alone starts none
    setFetchOrder([headOf(1)]);
    rerender();
    await settle();
    expect(r.clients.getProductImages).toHaveBeenCalledTimes(1);
  });

  // LOAD2 (Ross 11-04: about a minute from the cards to the first photo)
  it('asks the coordinator for the lists of the figures the case view shows first, in its order, a small batch first (LOAD2)', async () => {
    const r = await localRig();
    r.clients.getProductImages.mockResolvedValue(create(GetProductImagesResponseSchema, {}));
    await seedFigures(r, Array.from({ length: 30 }, (_, i) => ({ title: `F${i}` })));
    setFetchOrder([headOf(29), headOf(3)]);
    renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
    await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(2));
    const firstCall = r.clients.getProductImages.mock.calls[0]![0] as { headIds: string[] };
    expect(firstCall.headIds).toHaveLength(25);
    expect(firstCall.headIds.slice(0, 3)).toEqual([headOf(29), headOf(3), headOf(0)]);
  });

  it('asks for the owned figures first, then the ordered, then the wished, each figure once; never one no longer owned', async () => {
    const r = await localRig();
    r.clients.getProductImages.mockResolvedValue(create(GetProductImagesResponseSchema, {}));
    await seedFigures(r, [
      { title: 'Wished', status: 'wished' },
      { title: 'Ordered', status: 'ordered' },
      { title: 'Owned' },
      { title: 'Sold', status: 'former', disposal: { reason: 'sold' } },
      { title: 'Owned too' },
    ]);
    // the first owned figure is wished as well: it is asked for once, with the owned ones
    await r.engine.write((store) => store.createCopy(headOf(2), 'wished'));
    renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
    await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalled());
    expect(r.clients.getProductImages).toHaveBeenLastCalledWith(
      { headIds: [headOf(2), headOf(4), headOf(1), headOf(0)], pageSize: 200 },
      { signal: expect.any(AbortSignal), timeoutMs: 20_000 },
    );
  });

  it('offline: answers from the kept lists and asks the coordinator nothing', async () => {
    renderHook(() => useOnlineStatus());
    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    try {
      const r = await localRig();
      await seedFigures(r, [{ title: 'Owned' }]);
      await keep(headOf(0), 'b');
      const { result } = renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
      await waitFor(() => expect(result.current.get(headOf(0))?.url).toBe(url('b')));
      expect(r.clients.getProductImages).not.toHaveBeenCalled();
    } finally {
      act(() => {
        window.dispatchEvent(new Event('online'));
      });
    }
  });

  it('online, but the coordinator answers UNAVAILABLE: still shows what the last sync kept', async () => {
    const r = await localRig();
    await seedFigures(r, [{ title: 'Owned' }]);
    await keep(headOf(0), 'b');
    r.clients.getProductImages.mockRejectedValue(new ConnectError('display restrictions are unavailable', Code.Unavailable));
    const { result } = renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
    await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalled());
    await waitFor(() => expect(result.current.get(headOf(0))?.url).toBe(url('b')));
  });

  // STALE-CONTENT (Ross 10-18, a cold launch that began "offline": "I had to change the pan mode before it redrew"): an image
  // sync that failed stood as the answer, fresh for ten minutes, so when the connection came back (or after a later outage)
  // nothing synced again and the case kept the plates.
  it('an image sync that failed (the lists could not be had) is not an answer: once the server is reached again, after an outage, it syncs again and the images arrive', async () => {
    const r = await localRig();
    await seedFigures(r, [{ title: 'Owned' }]);
    // the launch: a new engine on the same store, its first probe failing
    const launch = new SyncEngine({ store: async () => r.store, sync: r.server.sync, catalog: r.server.catalog, clock: r.clock, timers: r.timers, timeoutSignal: r.timeouts.signal, random: () => 0.5, coldRetry: true });
    localSession.value = { ...r.session, engine: launch };
    r.server.fault('status', { kind: 'throw', error: new ConnectError('radio warming', Code.Unavailable) });
    const lists = create(GetProductImagesResponseSchema, {
      products: [{ headId: headOf(0), images: [{ derivativeId: 'a'.repeat(64), primary: true, url: url('a'), width: 600, height: 800 }] }],
    });
    // the first lists call fails (a radio blip), the next ones answer
    r.clients.getProductImages.mockRejectedValueOnce(new ConnectError('blip', Code.Unavailable)).mockResolvedValue(lists);
    // the app's own cache settings (src/app.tsx): an answer is kept 30 minutes, and what a query answered is fresh for ten
    const { result } = renderHook(() => useCollectionImages(), { wrapper: queryWrapper(new QueryClient({ defaultOptions: { queries: { gcTime: 30 * 60_000, staleTime: 60_000, refetchOnWindowFocus: false, networkMode: 'always' } } })) });
    await launch.trigger('start');
    await act(async () => {
      r.timers.fireAll();
      await settle();
    });
    await waitFor(() => expect(launch.state.value.reachability).toBe('reachable'));
    // reached; the first sync's lists call fails: plates
    await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(1));
    await settle();
    expect(result.current.size).toBe(0);
    // an outage and the way back
    r.server.fault('status', { kind: 'throw', error: new ConnectError('down', Code.Unavailable) });
    await launch.trigger('manual');
    expect(launch.state.value.reachability).toBe('unreachable');
    await launch.trigger('manual');
    expect(launch.state.value.reachability).toBe('reachable');
    await waitFor(() => expect(result.current.get(headOf(0))?.url).toBe(url('a')), { timeout: 3000 });
    expect(r.clients.getProductImages).toHaveBeenCalledTimes(2);
  });

  it('asks nothing before the server has answered the first probe: an image sync before it would run with the connection still warming', async () => {
    const r = await localRig();
    await seedFigures(r, [{ title: 'Owned' }]);
    const launch = new SyncEngine({ store: async () => r.store, sync: r.server.sync, catalog: r.server.catalog, clock: r.clock, timers: r.timers, timeoutSignal: r.timeouts.signal, random: () => 0.5, coldRetry: true });
    localSession.value = { ...r.session, engine: launch };
    expect(launch.state.value.reachability).toBe('unknown');
    r.clients.getProductImages.mockResolvedValue(create(GetProductImagesResponseSchema, {}));
    renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
    await settle();
    expect(r.clients.getProductImages).not.toHaveBeenCalled();
    await launch.trigger('start');
    await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(1));
  });

  it('online, but the server out of reach (the sync engine\'s probe failed): asks nothing and shows what was kept with its bytes', async () => {
    const r = await localRig();
    await seedFigures(r, [{ title: 'Owned' }, { title: 'Owned, bytes never kept' }]);
    r.server.fault('status', { kind: 'throw', error: new ConnectError('down', Code.Unavailable) });
    await r.engine.trigger('manual');
    expect(r.engine.state.value.reachability).toBe('unreachable');
    await keep(headOf(0), 'b');
    await keep(headOf(1), 'c', false);
    const { result } = renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
    await waitFor(() => expect(result.current.get(headOf(0))?.url).toBe(url('b')));
    expect(result.current.has(headOf(1))).toBe(false);
    expect(r.clients.getProductImages).not.toHaveBeenCalled();
  });

  it('answers no image for a figure whose bytes are not on the device, so the case draws its plate', async () => {
    storage = fakeCaches(async () => new Response('nope', { status: 404 }));
    vi.stubGlobal('caches', storage);
    vi.stubGlobal('fetch', storage.fetch);
    const r = await localRig();
    r.clients.getProductImages.mockResolvedValue(
      create(GetProductImagesResponseSchema, {
        products: [{ headId: headOf(0), images: [{ derivativeId: 'a'.repeat(64), primary: true, url: url('a'), width: 600, height: 800 }] }],
      }),
    );
    await seedFigures(r, [{ title: 'Owned' }, { title: 'Owned too' }]);
    await keep(headOf(1), 'c', false);
    const { result } = renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
    await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalled());
    await settle();
    expect([...(storage.stores.get(OWNED_MEDIA_CACHE)?.keys() ?? [])]).toEqual([]);
    expect(result.current.size).toBe(0);
  });

  it('cancels its sync when the case view goes away: the call in flight is aborted, nothing more is asked', async () => {
    const r = await localRig();
    let seen: AbortSignal | undefined;
    r.clients.getProductImages.mockImplementation((_req: unknown, opts?: { signal?: AbortSignal }) => {
      seen = opts?.signal;
      return new Promise(() => {});
    });
    await seedFigures(r, [{ title: 'Owned' }]);
    const { unmount } = renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
    await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(1));
    expect(seen?.aborted).toBe(false);
    unmount();
    await waitFor(() => expect(seen?.aborted).toBe(true));
    expect(r.clients.getProductImages).toHaveBeenCalledTimes(1);
  });

  it('cancels its sync when the case view goes away: an image fetch in flight is aborted too, so the sync lets go of the lock', async () => {
    const uninstall = installFakeLocks();
    try {
      // An image link that never answers: only an abort of the request's own signal ends the fetch.
      storage = fakeCaches((req) => new Promise<Response>((_res, rej) => req.signal.addEventListener('abort', () => rej(req.signal.reason))));
      vi.stubGlobal('caches', storage);
      vi.stubGlobal('fetch', storage.fetch);
      const r = await localRig();
      r.clients.getProductImages.mockResolvedValue(
        create(GetProductImagesResponseSchema, { products: [{ headId: headOf(0), images: [{ derivativeId: 'a'.repeat(64), role: 'gallery', primary: true, url: url('a'), width: 1, height: 1 }] }] }),
      );
      await seedFigures(r, [{ title: 'Owned' }]);
      const { unmount } = renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
      await waitFor(() => expect(storage.added).toHaveLength(1));
      const fetching = storage.added[0]!.signal;
      expect(fetching.aborted).toBe(false);
      unmount();
      await waitFor(() => expect(fetching.aborted).toBe(true));
      // The lock is free: the next sync (another document's) runs at once.
      const next = await syncKeptImages([headOf(0)], async () => new Map(), { storage, lockWaitMs: 100 }).then(() => 'synced', (e: unknown) => (e as { name?: string }).name);
      expect(next).toBe('synced');
    } finally {
      uninstall();
    }
  });

  // IMG-SHOW-1: the coordinator's lists as they are (no row marked primary, the mask on the first), and a link
  // whose answer to `held` waits until released: the sync is still fetching while the figures it kept are shown.
  const realShaped = () =>
    create(GetProductImagesResponseSchema, {
      products: [
        { headId: headOf(0), images: [{ derivativeId: 'a'.repeat(64), role: 'gallery', url: url('a'), width: 550, height: 800 }] },
        {
          headId: headOf(1),
          images: [{ derivativeId: 'b'.repeat(64), role: 'gallery', url: url('b'), width: 550, height: 800, mask: { maskId: 'c'.repeat(64), contentType: 'image/png', url: url('c') } }],
        },
      ],
    });
  const holding = (held: string) => {
    let release!: () => void;
    const released = new Promise<void>((res) => (release = res));
    return {
      release,
      caches: fakeCaches(async (req) => {
        if (req.url === held) await released;
        return new Response('img');
      }),
    };
  };
  /** As the app's: an answer outlives its case view (gcTime), so one opened again finds it. */
  const appClient = () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 30 * 60_000, networkMode: 'always' } } });

  it('while its sync is still fetching, answers what the device kept at once and each image as the sync keeps it (IMG-SHOW-1)', async () => {
    const link = holding(url('c'));
    storage = link.caches;
    vi.stubGlobal('caches', storage);
    vi.stubGlobal('fetch', storage.fetch);
    const r = await localRig();
    r.clients.getProductImages.mockResolvedValue(realShaped());
    await seedFigures(r, [{ title: 'Kept by the last sync' }, { title: 'Fetched by this one' }]);
    await keep(headOf(0), 'a');
    const { result, unmount } = renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
    await waitFor(() => expect(result.current.get(headOf(0))?.url).toBe(url('a')));
    await waitFor(() => expect(result.current.get(headOf(1))).toMatchObject({ url: url('b'), maskUrl: url('c') }), { timeout: 3000 });
    // the mask is still on its way: the sync has not ended
    expect(storage.stores.get(OWNED_MEDIA_CACHE)?.has(url('c'))).toBe(false);
    unmount();
    link.release();
  });

  it('a case view gone part way leaves what its sync kept: opened again it shows that at once, and its sync fetches only what is missing (IMG-SHOW-1)', async () => {
    // b's link never answers: only the case view going away (the request's abort) ends it
    storage = fakeCaches((req) =>
      req.url === url('b') ? new Promise<Response>((_res, rej) => req.signal.addEventListener('abort', () => rej(req.signal.reason))) : Promise.resolve(new Response('img')),
    );
    vi.stubGlobal('caches', storage);
    vi.stubGlobal('fetch', storage.fetch);
    const r = await localRig();
    r.clients.getProductImages.mockResolvedValue(realShaped());
    await seedFigures(r, [{ title: 'Fetched first' }, { title: 'On a stalled link' }]);
    const client = appClient();
    const first = renderHook(() => useCollectionImages(), { wrapper: queryWrapper(client) });
    await waitFor(() => expect(first.result.current.get(headOf(0))?.url).toBe(url('a')), { timeout: 3000 });
    await waitFor(() => expect(storage.added.some((q) => q.url === url('b'))).toBe(true));
    const fetching = storage.added.find((q) => q.url === url('b'))!.signal;
    first.unmount();
    await waitFor(() => expect(fetching.aborted).toBe(true));
    const asked = r.clients.getProductImages.mock.calls.length;

    const second = renderHook(() => useCollectionImages(), { wrapper: queryWrapper(client) });
    expect(second.result.current.get(headOf(0))?.url).toBe(url('a'));
    await waitFor(() => expect(r.clients.getProductImages.mock.calls.length).toBeGreaterThan(asked));
    await waitFor(() => expect(storage.added.filter((q) => q.url === url('b'))).toHaveLength(2));
    expect(storage.added.filter((q) => q.url === url('a'))).toHaveLength(1);
    second.unmount();
  });

  it('a figure added (a new set of owned figures) keeps the pictures the case view shows while their sync runs (IMG-SHOW-1)', async () => {
    const link = holding(url('b'));
    storage = link.caches;
    vi.stubGlobal('caches', storage);
    vi.stubGlobal('fetch', storage.fetch);
    const r = await localRig();
    const all = [
      { headId: headOf(0), images: [{ derivativeId: 'a'.repeat(64), role: 'gallery', url: url('a'), width: 550, height: 800 }] },
      { headId: headOf(1), images: [{ derivativeId: 'b'.repeat(64), role: 'gallery', url: url('b'), width: 550, height: 800 }] },
    ];
    r.clients.getProductImages.mockImplementation(async (req: { headIds: string[] }) =>
      create(GetProductImagesResponseSchema, { products: all.filter((p) => req.headIds.includes(p.headId)) }),
    );
    await seedFigures(r, [{ title: 'Shown' }]);
    const { result, unmount } = renderHook(() => useCollectionImages(), { wrapper: queryWrapper(appClient()) });
    await waitFor(() => expect(result.current.get(headOf(0))?.url).toBe(url('a')), { timeout: 3000 });

    // the owned figures change: the case view's answer is asked again, under a new key
    await r.engine.write((store) => store.createCopy(headOf(1), 'owned'));
    await waitFor(() => expect(storage.added.some((q) => q.url === url('b'))).toBe(true));
    // the added figure's image is still on its way, and the figure shown keeps its picture
    await waitFor(() => expect(result.current.get(headOf(0))?.url).toBe(url('a')));
    expect(result.current.has(headOf(1))).toBe(false);
    unmount();
    link.release();
  });

  it('a sync that left an image unfetched answers what it kept, and the case view opened again syncs again (IMG-SHOW-1)', async () => {
    storage = fakeCaches(async (req) => (req.url === url('b') ? new Response('', { status: 503 }) : new Response('img')));
    vi.stubGlobal('caches', storage);
    vi.stubGlobal('fetch', storage.fetch);
    const r = await localRig();
    r.clients.getProductImages.mockResolvedValue(realShaped());
    await seedFigures(r, [{ title: 'Fetched' }, { title: 'Refused' }]);
    const client = appClient();
    const first = renderHook(() => useCollectionImages(), { wrapper: queryWrapper(client) });
    await waitFor(() => expect(storage.added.map((q) => q.url).sort()).toEqual([url('a'), url('b'), url('c')]));
    await waitFor(() => expect(client.getQueryCache().findAll({ queryKey: ['local', 'kept-images'], fetchStatus: 'idle', predicate: (q) => q.state.data !== undefined })).toHaveLength(1));
    // the hook renders the cache's answer a tick after the cache holds it
    await waitFor(() => expect(first.result.current.get(headOf(0))?.url).toBe(url('a')));
    expect(first.result.current.has(headOf(1))).toBe(false);
    first.unmount();
    expect(r.clients.getProductImages).toHaveBeenCalledTimes(1);

    const second = renderHook(() => useCollectionImages(), { wrapper: queryWrapper(client) });
    expect(second.result.current.get(headOf(0))?.url).toBe(url('a'));
    await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(2));
    second.unmount();
  });

  // LAYOUT-STABLE-1: the case lays the wall out once everything has arrived; it must be told when that is.
  it('imagesComplete: not while the first answer is on its way, nor while the sync is still fetching, and yes for the answer of the sync that ends', async () => {
    const link = holding(url('c'));
    storage = link.caches;
    vi.stubGlobal('caches', storage);
    vi.stubGlobal('fetch', storage.fetch);
    const r = await localRig();
    r.clients.getProductImages.mockResolvedValue(realShaped());
    await seedFigures(r, [{ title: 'Kept by the last sync' }, { title: 'Fetched by this one' }]);
    await keep(headOf(0), 'a');
    const { result, unmount } = renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
    // signed in, nothing answered yet: the pictures are not all in
    expect(imagesComplete(result.current)).toBe(false);
    await waitFor(() => expect(result.current.get(headOf(1))).toMatchObject({ url: url('b'), maskUrl: url('c') }), { timeout: 3000 });
    // an answer shown while the sync is still fetching (its mask is on its way) is partial
    expect(imagesComplete(result.current)).toBe(false);
    link.release();
    await waitFor(() => expect(imagesComplete(result.current)).toBe(true), { timeout: 3000 });
    expect(result.current.get(headOf(1))?.maskUrl).toBe(url('c'));
    unmount();
  });

  it('imagesComplete: never for the answer of a sync that left an image unfetched (the case then lays out after a quiet spell instead)', async () => {
    storage = fakeCaches(async (req) => (req.url === url('b') ? new Response('', { status: 503 }) : new Response('img')));
    vi.stubGlobal('caches', storage);
    vi.stubGlobal('fetch', storage.fetch);
    const r = await localRig();
    r.clients.getProductImages.mockResolvedValue(realShaped());
    await seedFigures(r, [{ title: 'Fetched' }, { title: 'Refused' }]);
    const client = appClient();
    const first = renderHook(() => useCollectionImages(), { wrapper: queryWrapper(client) });
    await waitFor(() => expect(first.result.current.get(headOf(0))?.url).toBe(url('a')), { timeout: 3000 });
    await waitFor(() => expect(client.getQueryCache().findAll({ queryKey: ['local', 'kept-images'], fetchStatus: 'idle', predicate: (q) => q.state.data !== undefined })).toHaveLength(1));
    expect(imagesComplete(first.result.current)).toBe(false);
    first.unmount();
  });

  // PHOTOS1 (11-05: most misses were display copies the server had not made yet, 404): the layout waited QUIET_MS on them
  it('imagesComplete: yes for a sync whose only misses are display copies not made yet (404): nothing the link could bring is missing (PHOTOS1)', async () => {
    storage = fakeCaches(async (req) => (req.url === url('b') ? new Response('not found', { status: 404 }) : new Response('img')));
    vi.stubGlobal('caches', storage);
    vi.stubGlobal('fetch', storage.fetch);
    const r = await localRig();
    r.clients.getProductImages.mockResolvedValue(realShaped());
    await seedFigures(r, [{ title: 'Fetched' }, { title: 'Not made yet' }]);
    const client = appClient();
    const { result } = renderHook(() => useCollectionImages(), { wrapper: queryWrapper(client) });
    await waitFor(() => expect(client.getQueryCache().findAll({ queryKey: ['local', 'kept-images'], fetchStatus: 'idle', predicate: (q) => q.state.data !== undefined })).toHaveLength(1));
    await waitFor(() => expect(result.current.get(headOf(0))?.url).toBe(url('a')));
    expect(imagesComplete(result.current)).toBe(true);
    expect(result.current.has(headOf(1))).toBe(false);
  });

  it('a display copy not made yet (404) is asked for again by the first pass ABSENT_RECHECK_MS after, not by a pass or a walk before (PHOTOS1)', async () => {
    let made = false;
    storage = fakeCaches(async (req) => (req.url === url('b') && !made ? new Response('not found', { status: 404 }) : new Response('img')));
    vi.stubGlobal('caches', storage);
    vi.stubGlobal('fetch', storage.fetch);
    const r = await localRig();
    r.clients.getProductImages.mockResolvedValue(realShaped());
    await seedFigures(r, [{ title: 'Fetched' }, { title: 'Made later' }]);
    const client = appClient();
    const { result } = renderHook(() => useCollectionImages(), { wrapper: queryWrapper(client) });
    await waitFor(() => expect(client.getQueryCache().findAll({ queryKey: ['local', 'kept-images'], fetchStatus: 'idle', predicate: (q) => q.state.data !== undefined })).toHaveLength(1));
    const asked = () => storage.added.filter((q) => q.url === url('b')).length;
    expect(asked()).toBe(1);
    made = true;
    await nextPass(r);
    setFetchOrder([headOf(1)]);
    await quiet();
    expect(asked()).toBe(1);
    const now = Date.now();
    const later = vi.spyOn(Date, 'now').mockReturnValue(now + ABSENT_RECHECK_MS);
    try {
      await nextPass(r);
      await waitFor(() => expect(result.current.get(headOf(1))?.url).toBe(url('b')), { timeout: 3000 });
      expect(asked()).toBe(2);
      expect(r.clients.getProductImages).toHaveBeenCalledTimes(1);
    } finally {
      later.mockRestore();
    }
  });

  it('imagesComplete: yes while signed out, where nothing will ever stream in', async () => {
    const { result } = renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
    await new Promise((res) => setTimeout(res, 20));
    expect(imagesComplete(result.current)).toBe(true);
  });

  // NEWHOLD-IMG-1 (Ross 10-31): one list call answered 503 with the server still in reach; the figures held since the last
  // sync that read the lists stood as plates until the Collection page was opened again.
  const oneImage = (i: number, c: string) =>
    create(GetProductImagesResponseSchema, { products: [{ headId: headOf(i), images: [{ derivativeId: c.repeat(64), role: 'gallery', url: url(c), width: 600, height: 800 }] }] });
  /** The engine's next completed pass, a minute on (its idle poll). */
  const nextPass = async (r: Awaited<ReturnType<typeof localRig>>) => {
    r.clock.advance(60_000);
    await r.engine.trigger('poll');
  };

  it('a sync that could not read the lists is not asked again at once, but is after the engine\'s next completed pass, and its images arrive (NEWHOLD-IMG-1)', async () => {
    const r = await localRig();
    await seedFigures(r, [{ title: 'Owned' }]);
    r.clients.getProductImages.mockRejectedValueOnce(new ConnectError('display restrictions are unavailable', Code.Unavailable)).mockResolvedValue(oneImage(0, 'a'));
    const { result } = renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
    await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(1));
    await settle();
    await settle();
    expect(r.clients.getProductImages).toHaveBeenCalledTimes(1);
    expect(result.current.size).toBe(0);
    expect(imagesComplete(result.current)).toBe(false);
    await nextPass(r);
    await waitFor(() => expect(result.current.get(headOf(0))?.url).toBe(url('a')), { timeout: 3000 });
    expect(r.clients.getProductImages).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(imagesComplete(result.current)).toBe(true));
    // synced: a later pass asks nothing more
    await nextPass(r);
    await settle();
    expect(r.clients.getProductImages).toHaveBeenCalledTimes(2);
  });

  // PHOTOS1 (Ross 11-04): the figures past the first cabinets stood as name cards for as long as the page stayed open
  it('a sync that read the lists and left an image unfetched has it fetched at the engine\'s next pass, from the kept list: no list is read again (PHOTOS1)', async () => {
    let refusing = true;
    storage = fakeCaches(async () => (refusing ? new Response('', { status: 503 }) : new Response('img')));
    vi.stubGlobal('caches', storage);
    vi.stubGlobal('fetch', storage.fetch);
    const r = await localRig();
    await seedFigures(r, [{ title: 'Refused, then served' }]);
    r.clients.getProductImages.mockResolvedValue(oneImage(0, 'a'));
    const client = appClient();
    const { result } = renderHook(() => useCollectionImages(), { wrapper: queryWrapper(client) });
    await waitFor(() => expect(storage.added.map((q) => q.url)).toEqual([url('a')]));
    await waitFor(() => expect(client.getQueryCache().findAll({ queryKey: ['local', 'kept-images'], fetchStatus: 'idle', predicate: (q) => q.state.data !== undefined })).toHaveLength(1));
    await waitFor(() => expect(imagesComplete(result.current)).toBe(false));
    refusing = false;
    await nextPass(r);
    await waitFor(() => expect(result.current.get(headOf(0))?.url).toBe(url('a')), { timeout: 3000 });
    expect(storage.added.map((q) => q.url)).toEqual([url('a'), url('a')]);
    expect(r.clients.getProductImages).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(imagesComplete(result.current)).toBe(true));
    // nothing is left: a later pass fetches nothing
    await nextPass(r);
    await quiet();
    expect(storage.added).toHaveLength(2);
  });

  it('a sync that left images unfetched: the view moved to them fetches them at once, in its order, with no pass and no list read (PHOTOS1)', async () => {
    let refusing = true;
    storage = fakeCaches(async () => (refusing ? new Response('', { status: 503 }) : new Response('img')));
    vi.stubGlobal('caches', storage);
    vi.stubGlobal('fetch', storage.fetch);
    const r = await localRig();
    r.clients.getProductImages.mockResolvedValue(
      create(GetProductImagesResponseSchema, { products: [listWithMask(0, 'a', 'b'), listWithMask(1, 'c', 'd'), listWithMask(2, 'e', 'f')] }),
    );
    await seedFigures(r, [{ title: 'One' }, { title: 'Two' }, { title: 'Three' }]);
    const client = appClient();
    const { result } = renderHook(() => useCollectionImages(), { wrapper: queryWrapper(client) });
    await waitFor(() => expect(storage.added).toHaveLength(6));
    await waitFor(() => expect(client.getQueryCache().findAll({ queryKey: ['local', 'kept-images'], fetchStatus: 'idle', predicate: (q) => q.state.data !== undefined })).toHaveLength(1));
    refusing = false;
    // Free camera walked far along: the case now draws the third figure, then the first
    setFetchOrder([headOf(2), headOf(0), headOf(1)]);
    await waitFor(() => expect(result.current.size).toBe(3), { timeout: 3000 });
    expect(storage.added.slice(6).map((q) => q.url)).toEqual(['e', 'f', 'a', 'b', 'c', 'd'].map(url));
    expect(r.clients.getProductImages).toHaveBeenCalledTimes(1);
  });

  /** A sync that read the lists of `n` figures (image c0, c1, ...) and left every image unfetched: the link refused them (503). */
  const leftAll = async (n: number, link: (req: Request) => Promise<Response>) => {
    storage = fakeCaches(link);
    vi.stubGlobal('caches', storage);
    vi.stubGlobal('fetch', storage.fetch);
    const r = await localRig();
    r.clients.getProductImages.mockResolvedValue(
      create(GetProductImagesResponseSchema, {
        products: Array.from({ length: n }, (_, i) => ({ headId: headOf(i), images: [{ derivativeId: String(i).repeat(64), role: 'gallery', url: url(String(i)), width: 600, height: 800 }] })),
      }),
    );
    await seedFigures(r, Array.from({ length: n }, (_, i) => ({ title: `F${i}` })));
    const client = appClient();
    const view = renderHook(() => useCollectionImages(), { wrapper: queryWrapper(client) });
    await waitFor(() => expect(storage.added).toHaveLength(n), { timeout: 5000 });
    await waitFor(() => expect(client.getQueryCache().findAll({ queryKey: ['local', 'kept-images'], fetchStatus: 'idle', predicate: (q) => q.state.data !== undefined })).toHaveLength(1), { timeout: 5000 });
    // ...and rendered: the cache holds the answer a render before the hook returns it (till then it returns its empty
    // LOADING map), so a test that keeps view.result.current as "the answer" would keep LOADING
    await waitFor(() => expect(view.result.current).toBe(client.getQueryCache().findAll({ queryKey: ['local', 'kept-images'] })[0]?.state.data), { timeout: 5000 });
    return { r, client, view };
  };

  it('SHOWC-U6a F1: a fill marks the device as written by its account again before it keeps a picture (another tab\'s sign-out took the mark)', async () => {
    let serve = new Set<string>();
    const { view } = await leftAll(1, async (req) => (serve.has(req.url) ? new Response('img') : new Response('', { status: 503 })));
    localStorage.removeItem('fc-account-writes');
    serve = new Set([url('0')]);
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + REFILL_AFTER_MS);
    try {
      setFetchOrder([headOf(0)]);
      await waitFor(() => expect(view.result.current.get(headOf(0))?.url).toBe(url('0')), { timeout: 3000 });
    } finally {
      later.mockRestore();
    }
    expect(localStorage.getItem('fc-account-writes')).toBe('user-a');
  });

  it('a fill the link still refuses part of leaves the answer partial, and that image to a fill REFILL_AFTER_MS on, not one at every order (PHOTOS1)', async () => {
    let serve = new Set<string>();
    const { view } = await leftAll(2, async (req) => (serve.has(req.url) ? new Response('img') : new Response('', { status: 503 })));
    serve = new Set([url('0')]);
    setFetchOrder([headOf(0), headOf(1)]);
    await waitFor(() => expect(view.result.current.get(headOf(0))?.url).toBe(url('0')), { timeout: 3000 });
    expect(imagesComplete(view.result.current)).toBe(false);
    const asked = storage.added.length;
    expect(asked).toBe(4);
    // the view moves again at once: the refused image is not asked for again yet
    setFetchOrder([headOf(1), headOf(0)]);
    await quiet();
    expect(storage.added).toHaveLength(asked);
    serve = new Set([url('0'), url('1')]);
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + REFILL_AFTER_MS);
    try {
      setFetchOrder([headOf(1)]);
      await waitFor(() => expect(view.result.current.get(headOf(1))?.url).toBe(url('1')), { timeout: 3000 });
    } finally {
      later.mockRestore();
    }
    expect(REFILL_AFTER_MS).toBe(30_000);
  });

  // PHOTOS1 fix round (B1): an origin refusing every image was asked again by a fill every 30 s for as long as the page stayed open
  it('a fill that fetched nothing, the link refusing all, starts no other fill till the soonest refused address may be asked: 30 s, then 60 s (PHOTOS1)', async () => {
    const uninstall = installFakeLocks();
    try {
      const { view } = await leftAll(2, async () => new Response('', { status: 503 }));
      const locks = (navigator as unknown as { locks: { asked: string[] } }).locks;
      const fills = locks.asked.length;
      setFetchOrder([headOf(0), headOf(1)]);
      await waitFor(() => expect(storage.added).toHaveLength(4));
      await quiet();
      const t = Date.now();
      // the view moves again at once: no fill starts
      setFetchOrder([headOf(1), headOf(0)]);
      await quiet();
      expect(locks.asked.length).toBe(fills + 1);
      const at = (ms: number) => vi.spyOn(Date, 'now').mockReturnValue(t + ms);
      try {
        at(REFILL_AFTER_MS);
        setFetchOrder([headOf(0), headOf(1)]);
        await waitFor(() => expect(storage.added).toHaveLength(6));
        // refused twice now: held 60 s more, so a pass or a move 30 s on starts no fill
        at(2 * REFILL_AFTER_MS);
        setFetchOrder([headOf(1), headOf(0)]);
        await quiet();
        expect(locks.asked.length).toBe(fills + 2);
        at(3 * REFILL_AFTER_MS);
        setFetchOrder([headOf(0), headOf(1)]);
        await waitFor(() => expect(storage.added).toHaveLength(8));
      } finally {
        vi.restoreAllMocks();
      }
      expect(view.result.current.size).toBe(0);
    } finally {
      uninstall();
    }
  });

  it('a fill the device refused to keep an image for want of space starts no other fill, however long the view moves; the next sync asks again (PHOTOS1)', async () => {
    const uninstall = installFakeLocks();
    try {
      let serve = false;
      const { r } = await leftAll(10, async () => (serve ? new Response('img') : new Response('', { status: 503 })));
      serve = true;
      const open = storage.open.bind(storage);
      storage.open = (async (name: string) => {
        const cache = await open(name);
        if (name !== OWNED_MEDIA_CACHE) return cache;
        cache.put = async () => {
          throw new DOMException('the device is full', 'QuotaExceededError');
        };
        return cache;
      }) as typeof storage.open;
      const locks = (navigator as unknown as { locks: { asked: string[] } }).locks;
      const fills = locks.asked.length;
      const t = Date.now();
      setFetchOrder([headOf(0), headOf(1)]);
      await waitFor(() => expect(storage.added.length).toBeGreaterThan(10));
      await quiet();
      // the fetches in flight when the first write was refused end; no other starts
      const asked = storage.added.length;
      expect(asked).toBeLessThan(20);
      vi.spyOn(Date, 'now').mockReturnValue(t + 20 * REFILL_AFTER_MS);
      try {
        setFetchOrder([headOf(1), headOf(0)]);
        await quiet();
        await nextPass(r);
        await quiet();
        expect(locks.asked.length).toBe(fills + 1);
        expect(storage.added).toHaveLength(asked);
      } finally {
        vi.restoreAllMocks();
      }
      await r.engine.write((store) => store.createCopy(headOf(15), 'owned'));
      await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(2));
    } finally {
      uninstall();
    }
  });

  it('a fill that finds nothing left to fetch (another document fetched it) leaves the answer as it is and asks nothing again (PHOTOS1)', async () => {
    const uninstall = installFakeLocks();
    try {
      const { view } = await leftAll(1, async () => new Response('', { status: 503 }));
      const before = view.result.current;
      // another document of the app kept the bytes meanwhile
      await (await storage.open(OWNED_MEDIA_CACHE)).put(url('0'), new Response('bytes'));
      const locks = (navigator as unknown as { locks: { asked: string[] } }).locks;
      const asked = locks.asked.length;
      setFetchOrder([headOf(0)]);
      await waitFor(() => expect(locks.asked.length).toBe(asked + 1));
      await quiet();
      expect(view.result.current).toBe(before);
      setFetchOrder([headOf(0), headOf(0)]);
      await quiet();
      expect(locks.asked.length).toBe(asked + 1);
      expect(storage.added).toHaveLength(1);
    } finally {
      uninstall();
    }
  });

  it('another document\'s sync holding the lock: the fill fetches nothing, and a later order fills (PHOTOS1)', async () => {
    const uninstall = installFakeLocks();
    try {
      let serve = false;
      const { view } = await leftAll(1, async () => (serve ? new Response('img') : new Response('', { status: 503 })));
      // another document's sync of the same figure, reading its lists (the link still refusing its image)
      let answer!: () => void;
      const list = await recallImages(headOf(0), storage);
      const other = syncKeptImages([headOf(0)], async () => {
        await new Promise<void>((res) => (answer = res));
        return new Map([[headOf(0), list!.map((i) => ({ ...i, derivativeId: i.url.slice(-64), $typeName: 'fc.api.v1.ProductImage' }) as never)]]);
      }, { storage, lockWaitMs: 60_000 });
      await settle();
      setFetchOrder([headOf(0)]);
      await quiet();
      expect(storage.added).toHaveLength(1);
      answer();
      await other;
      expect(storage.added).toHaveLength(2);
      serve = true;
      setFetchOrder([headOf(0), headOf(0)]);
      await waitFor(() => expect(view.result.current.get(headOf(0))?.url).toBe(url('0')), { timeout: 3000 });
    } finally {
      uninstall();
    }
  });

  it('a new sync (the kept figures changed) stops a fill under way first, its fetch aborted, so the sync never waits on its lock (PHOTOS1)', async () => {
    const uninstall = installFakeLocks();
    try {
      let hang = false;
      const { r } = await leftAll(1, (req) =>
        hang ? new Promise<Response>((_res, rej) => req.signal.addEventListener('abort', () => rej(req.signal.reason))) : Promise.resolve(new Response('', { status: 503 })),
      );
      hang = true;
      setFetchOrder([headOf(0)]);
      await waitFor(() => expect(storage.added).toHaveLength(2));
      const filling = storage.added[1]!.signal;
      expect(filling.aborted).toBe(false);
      await r.engine.write((store) => store.createCopy(headOf(5), 'owned'));
      await waitFor(() => expect(filling.aborted).toBe(true));
      await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(2));
    } finally {
      uninstall();
    }
  });

  // PHOTOS1 fix round 3 (X2: a figure added every 5 s in an outage, each a new sync asking every refused address, sent 16,674
  // requests in 5 min for 300 figures, twice develop's 7,866)
  it('a figure added while the link refuses all: its sync asks nothing a fill holds, and a fill asks once the wait is over (PHOTOS1)', async () => {
    const uninstall = installFakeLocks();
    try {
      const { r, client } = await leftAll(2, async () => new Response('', { status: 503 }));
      setFetchOrder([headOf(0), headOf(1)]);
      await waitFor(() => expect(storage.added).toHaveLength(4));
      await quiet();
      const t = Date.now();
      await r.engine.write((store) => store.createCopy(headOf(5), 'owned'));
      await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(client.getQueryCache().findAll({ queryKey: ['local', 'kept-images'], fetchStatus: 'fetching' })).toHaveLength(0));
      await quiet();
      expect(storage.added).toHaveLength(4);
      vi.spyOn(Date, 'now').mockReturnValue(t + REFILL_AFTER_MS);
      try {
        setFetchOrder([headOf(1), headOf(0)]);
        await waitFor(() => expect(storage.added).toHaveLength(6));
      } finally {
        vi.restoreAllMocks();
      }
    } finally {
      uninstall();
    }
  });

  it('the server reached again, or the case view opened again, asks every refused address at once, held or not (PHOTOS1)', async () => {
    const uninstall = installFakeLocks();
    try {
      const { r, client, view } = await leftAll(2, async () => new Response('', { status: 503 }));
      setFetchOrder([headOf(0), headOf(1)]);
      await waitFor(() => expect(storage.added).toHaveLength(4));
      await quiet();
      r.server.fault('status', { kind: 'throw', error: new ConnectError('down', Code.Unavailable) });
      await act(() => r.engine.trigger('manual'));
      expect(r.engine.state.value.reachability).toBe('unreachable');
      await act(() => r.engine.trigger('manual'));
      expect(r.engine.state.value.reachability).toBe('reachable');
      await waitFor(() => expect(storage.added).toHaveLength(6), { timeout: 3000 });
      await waitFor(() => expect(client.getQueryCache().findAll({ queryKey: ['local', 'kept-images'], fetchStatus: 'fetching' })).toHaveLength(0));
      view.unmount();
      const again = renderHook(() => useCollectionImages(), { wrapper: queryWrapper(client) });
      await waitFor(() => expect(storage.added).toHaveLength(8), { timeout: 3000 });
      again.unmount();
    } finally {
      uninstall();
    }
  });

  it('the case view going away stops its fill, the fetch in flight aborted (PHOTOS1)', async () => {
    let hang = false;
    const { view } = await leftAll(1, (req) =>
      hang ? new Promise<Response>((_res, rej) => req.signal.addEventListener('abort', () => rej(req.signal.reason))) : Promise.resolve(new Response('', { status: 503 })),
    );
    hang = true;
    setFetchOrder([headOf(0)]);
    await waitFor(() => expect(storage.added).toHaveLength(2));
    const filling = storage.added[1]!.signal;
    view.unmount();
    await waitFor(() => expect(filling.aborted).toBe(true));
  });

  it('a pass the engine completes while a sync is under way neither stops it nor starts another (NEWHOLD-IMG-1)', async () => {
    const r = await localRig();
    await seedFigures(r, [{ title: 'Owned' }]);
    let answer!: () => void;
    let seen: AbortSignal | undefined;
    r.clients.getProductImages.mockImplementation((_req: unknown, opts?: { signal?: AbortSignal }) => {
      seen = opts?.signal;
      return new Promise((res) => (answer = () => res(oneImage(0, 'a'))));
    });
    const { result } = renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
    await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(1));
    await nextPass(r);
    await settle();
    expect(seen?.aborted).toBe(false);
    expect(r.clients.getProductImages).toHaveBeenCalledTimes(1);
    answer();
    await waitFor(() => expect(result.current.get(headOf(0))?.url).toBe(url('a')), { timeout: 3000 });
    expect(r.clients.getProductImages).toHaveBeenCalledTimes(1);
  });

  it('a pass the engine completes while the device is signed out asks nothing (NEWHOLD-IMG-1)', async () => {
    const r = await localRig({ status: 'signed-out' });
    await seedFigures(r, [{ title: 'Owned' }]);
    const { result } = renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
    await nextPass(r);
    await settle();
    expect(r.clients.getProductImages).not.toHaveBeenCalled();
    expect(result.current.size).toBe(0);
  });

  it('answers nothing while signed out', async () => {
    const { result } = renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
    await new Promise((res) => setTimeout(res, 20));
    expect(result.current.size).toBe(0);
  });

  // LISTLESS-RECHECK (PICS 11-22: the same figures stood as plates on two devices for a long time, the case view left open): a
  // figure whose list came back empty (the spine had no display copy of it yet) was never asked about again until a new sync.
  describe('a figure the sync found no image for (LISTLESS-RECHECK)', { timeout: 30_000 }, () => {
    const MIN = 60_000;
    const listed = (i: number, c: string) => ({ headId: headOf(i), images: [{ derivativeId: c.repeat(64), role: 'gallery', primary: true, url: url(c), width: 550, height: 800 }] });
    type Rig = Awaited<ReturnType<typeof localRig>>;
    /**
     * Figure 0 listed from the first; figures 1.. listed once `derived` names them. Each call answers only the heads it asks
     * about; `hold` makes a call wait until released, `failing` makes it fail.
     */
    const spine = (r: Rig) => {
      const s = { derived: new Set<number>(), failing: false, hold: undefined as Promise<void> | undefined };
      r.clients.getProductImages.mockImplementation(async (req: { headIds: string[] }, opts?: { signal?: AbortSignal }) => {
        // a held call ends when released, or fails when its signal aborts, as a Connect call does
        if (s.hold !== undefined) await Promise.race([s.hold, new Promise((_res, rej) => opts?.signal?.addEventListener('abort', () => rej(opts.signal!.reason)))]);
        if (s.failing) throw new ConnectError('blip', Code.Unavailable);
        const products = [listed(0, 'a'), ...[...s.derived].map((i) => listed(i, String.fromCharCode(97 + i)))];
        return create(GetProductImagesResponseSchema, { products: products.filter((p) => req.headIds.includes(p.headId)) });
      });
      return s;
    };
    const idle = (client: QueryClient) =>
      waitFor(() => expect(client.getQueryCache().findAll({ queryKey: ['local', 'kept-images'], fetchStatus: 'idle', predicate: (q) => q.state.data !== undefined })).toHaveLength(1));
    /** The case view open on `n` figures, its sync done (only figure 0 listed), and the clock held there. */
    const open = async (n = 2) => {
      const r = await localRig();
      const s = spine(r);
      await seedFigures(r, Array.from({ length: n }, (_, i) => ({ title: `F${i}` })));
      const client = appClient();
      const view = renderHook(() => useCollectionImages(), { wrapper: queryWrapper(client) });
      await waitFor(() => expect(view.result.current.get(headOf(0))?.url).toBe(url('a')), { timeout: 3000 });
      await idle(client);
      await settle();
      const t0 = Date.now();
      const clock = vi.spyOn(Date, 'now').mockReturnValue(t0);
      restoreClock = () => clock.mockRestore();
      /** The engine's pass `min` minutes after the sync. */
      const passAt = async (min: number, trigger: 'poll' | 'visible' = 'poll') => {
        clock.mockReturnValue(t0 + min * MIN);
        r.clock.advance(MIN);
        await r.engine.trigger(trigger);
        await quiet();
      };
      const calls = () => r.clients.getProductImages.mock.calls.length;
      const asked = (n: number) => (r.clients.getProductImages.mock.calls[n - 1]![0] as { headIds: string[] }).headIds;
      return { r, s, client, view, passAt, calls, asked, clock };
    };
    let restoreClock = () => {};
    afterEach(() => {
      restoreClock();
      restoreClock = () => {};
      delete (document as unknown as { visibilityState?: unknown }).visibilityState;
    });

    it('SHOWC-U6a F1: marks the device as written by its account again before it keeps a list (another tab\'s sign-out took the mark)', async () => {
      const { s, view, passAt } = await open();
      localStorage.removeItem('fc-account-writes');
      s.derived.add(1);
      await passAt(11);
      await waitFor(() => expect(view.result.current.get(headOf(1))?.url).toBe(url('b')), { timeout: 3000 });
      expect(localStorage.getItem('fc-account-writes')).toBe('user-a');
    });

    it('PHOTO-USABLE: is told as without a photo until the server lists it one, though that is not shown here; the others stay told', async () => {
      const { r, passAt, calls } = await open(3);
      expect([...headsWithoutPhoto()].sort()).toEqual([headOf(1), headOf(2)].sort());
      const elsewhere = { headId: headOf(1), images: [{ derivativeId: 'b'.repeat(64), role: 'gallery', primary: true, url: 'https://elsewhere.example/x.jpg', width: 550, height: 800 }] };
      r.clients.getProductImages.mockImplementation(async (req: { headIds: string[] }) => create(GetProductImagesResponseSchema, { products: [elsewhere].filter((p) => req.headIds.includes(p.headId)) }));
      await passAt(11);
      await waitFor(() => expect(calls()).toBe(2), { timeout: 3000 });
      await waitFor(() => expect([...headsWithoutPhoto()]).toEqual([headOf(2)]), { timeout: 3000 });
      // another session: nothing told for it
      localSession.value = undefined;
      expect(headsWithoutPhoto().size).toBe(0);
    });

    it('is asked about again, alone, by the first pass ten minutes after the sync, and its photo shown; not before, and not again once listed', async () => {
      const { s, view, passAt, calls, asked } = await open();
      expect(calls()).toBe(1);
      s.derived.add(1);
      for (const min of [1, 5, 9]) {
        await passAt(min);
        expect(calls()).toBe(1);
      }
      expect(view.result.current.has(headOf(1))).toBe(false);
      await passAt(11);
      await waitFor(() => expect(view.result.current.get(headOf(1))?.url).toBe(url('b')), { timeout: 3000 });
      expect(calls()).toBe(2);
      expect(asked(2)).toEqual([headOf(1)]);
      expect(view.result.current.get(headOf(0))?.url).toBe(url('a'));
      expect(imagesComplete(view.result.current)).toBe(true);
      // listed: nothing is asked about it again
      for (const min of [30, 60, 120]) await passAt(min);
      expect(calls()).toBe(2);
    });

    it('one still without an image is asked about again after a wait that doubles, at most an hour: 10, 30, 70, 130, 190 min', async () => {
      const { passAt, calls, asked } = await open();
      const seen: [number, number][] = [];
      for (const min of [10, 29, 30, 69, 70, 129, 130, 189, 190]) {
        await passAt(min);
        seen.push([min, calls()]);
      }
      expect(seen).toEqual([
        [10, 2],
        [29, 2],
        [30, 3],
        [69, 3],
        [70, 4],
        [129, 4],
        [130, 5],
        [189, 5],
        [190, 6],
      ]);
      expect(asked(6)).toEqual([headOf(1)]);
    });

    it('asks only about those still without an image: one listed since leaves them, one call for the rest', async () => {
      const { s, view, passAt, calls, asked } = await open(3);
      s.derived.add(1);
      await passAt(10);
      await waitFor(() => expect(view.result.current.get(headOf(1))?.url).toBe(url('b')), { timeout: 3000 });
      expect(asked(2)).toEqual([headOf(1), headOf(2)]);
      s.derived.add(2);
      await passAt(29);
      expect(calls()).toBe(2);
      await passAt(30);
      await waitFor(() => expect(view.result.current.get(headOf(2))?.url).toBe(url('c')), { timeout: 3000 });
      expect(asked(3)).toEqual([headOf(2)]);
      expect(view.result.current.get(headOf(1))?.url).toBe(url('b'));
      await passAt(200);
      expect(calls()).toBe(3);
    });

    it('a hidden page asks nothing; the pass on its return asks, the wait being over', async () => {
      const { s, view, passAt, calls, asked } = await open();
      s.derived.add(1);
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      await passAt(11);
      await passAt(40);
      expect(calls()).toBe(1);
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      await passAt(41, 'visible');
      await waitFor(() => expect(view.result.current.get(headOf(1))?.url).toBe(url('b')), { timeout: 3000 });
      expect(calls()).toBe(2);
      expect(asked(2)).toEqual([headOf(1)]);
    });

    it('asks nothing more while its call is under way; the photo shown once it answers', async () => {
      const { s, view, passAt, calls } = await open();
      s.derived.add(1);
      let release!: () => void;
      s.hold = new Promise<void>((res) => (release = res));
      await passAt(11);
      await waitFor(() => expect(calls()).toBe(2));
      await passAt(12);
      await passAt(25);
      setFetchOrder([headOf(1)]);
      await quiet();
      expect(calls()).toBe(2);
      s.hold = undefined;
      release();
      await waitFor(() => expect(view.result.current.get(headOf(1))?.url).toBe(url('b')), { timeout: 3000 });
      expect(calls()).toBe(2);
    });

    it('the case view going away while its call is under way aborts the call and asks nothing more', async () => {
      const { r, s, view, passAt, calls } = await open();
      s.derived.add(1);
      s.hold = new Promise<void>(() => {});
      await passAt(11);
      await waitFor(() => expect(calls()).toBe(2));
      const call = r.clients.getProductImages.mock.calls[1]![1] as { signal: AbortSignal };
      expect(call.signal.aborted).toBe(false);
      view.unmount();
      expect(call.signal.aborted).toBe(true);
      s.hold = undefined;
      await passAt(40);
      expect(calls()).toBe(2);
    });

    it('a call that fails leaves the case as it was and is asked again a wait later, not at the next pass', async () => {
      const { s, view, passAt, calls, asked } = await open();
      s.derived.add(1);
      s.failing = true;
      await passAt(11);
      expect(calls()).toBe(2);
      expect(view.result.current.get(headOf(0))?.url).toBe(url('a'));
      expect(view.result.current.has(headOf(1))).toBe(false);
      expect(imagesComplete(view.result.current)).toBe(true);
      s.failing = false;
      await passAt(12);
      await passAt(20);
      expect(calls()).toBe(2);
      await passAt(21);
      await waitFor(() => expect(view.result.current.get(headOf(1))?.url).toBe(url('b')), { timeout: 3000 });
      expect(calls()).toBe(3);
      expect(asked(3)).toEqual([headOf(1)]);
    });

    it('another document\'s sync holding the lock: it asks nothing, and the next pass after asks', async () => {
      const uninstall = installFakeLocks();
      try {
        const { s, view, passAt, calls } = await open();
        s.derived.add(1);
        let answer!: () => void;
        // another document's sync of the same figures, reading its lists
        const list = await recallImages(headOf(0), storage);
        const other = syncKeptImages([headOf(0), headOf(1)], async () => {
          await new Promise<void>((res) => (answer = res));
          return new Map([[headOf(0), list!.map((i) => ({ ...i, derivativeId: i.url.slice(-64), $typeName: 'fc.api.v1.ProductImage' }) as never)]]);
        }, { storage, lockWaitMs: 60 * MIN });
        await settle();
        await passAt(11);
        expect(calls()).toBe(1);
        answer();
        await other;
        await passAt(12);
        await waitFor(() => expect(view.result.current.get(headOf(1))?.url).toBe(url('b')), { timeout: 3000 });
        expect(calls()).toBe(2);
      } finally {
        uninstall();
      }
    });

    it('a fill in between (another figure\'s image the link refused at the sync) keeps it owed: still asked about at ten minutes', async () => {
      let refusing = true;
      storage = fakeCaches(async (req) => (refusing && req.url === url('a') ? new Response('', { status: 503 }) : new Response('img')));
      vi.stubGlobal('caches', storage);
      vi.stubGlobal('fetch', storage.fetch);
      const r = await localRig();
      const s = spine(r);
      await seedFigures(r, [{ title: 'F0' }, { title: 'F1' }]);
      const client = appClient();
      const view = renderHook(() => useCollectionImages(), { wrapper: queryWrapper(client) });
      await waitFor(() => expect(storage.added.filter((q) => q.url === url('a'))).toHaveLength(1));
      await idle(client);
      await settle();
      const t0 = Date.now();
      const clock = vi.spyOn(Date, 'now').mockReturnValue(t0);
      restoreClock = () => clock.mockRestore();
      refusing = false;
      clock.mockReturnValue(t0 + MIN);
      r.clock.advance(MIN);
      await r.engine.trigger('poll');
      await waitFor(() => expect(view.result.current.get(headOf(0))?.url).toBe(url('a')), { timeout: 3000 });
      expect(r.clients.getProductImages).toHaveBeenCalledTimes(1);
      s.derived.add(1);
      clock.mockReturnValue(t0 + 11 * MIN);
      r.clock.advance(MIN);
      await r.engine.trigger('poll');
      await waitFor(() => expect(view.result.current.get(headOf(1))?.url).toBe(url('b')), { timeout: 3000 });
      expect(r.clients.getProductImages).toHaveBeenCalledTimes(2);
      expect((r.clients.getProductImages.mock.calls[1]![0] as { headIds: string[] }).headIds).toEqual([headOf(1)]);
    });

    it('a figure listed but whose image is refused: the photo comes with a later fill, its list not asked again', async () => {
      let refusing = true;
      storage = fakeCaches(async (req) => (refusing && req.url === url('b') ? new Response('', { status: 503 }) : new Response('img')));
      vi.stubGlobal('caches', storage);
      vi.stubGlobal('fetch', storage.fetch);
      const { s, view, passAt, calls } = await open();
      s.derived.add(1);
      await passAt(11);
      await waitFor(() => expect(storage.added.filter((q) => q.url === url('b'))).toHaveLength(1));
      await waitFor(() => expect(imagesComplete(view.result.current)).toBe(false));
      expect(view.result.current.has(headOf(1))).toBe(false);
      refusing = false;
      await passAt(13);
      await waitFor(() => expect(view.result.current.get(headOf(1))?.url).toBe(url('b')), { timeout: 3000 });
      expect(calls()).toBe(2);
    });

    /** Another document's sync, past its read of the lists, telling this one (its tellKeptSync); resolves once this case view answered again from kept. */
    const toldBySync = async (_view: { result: { current: ReadonlyMap<string, unknown> } }, client: QueryClient, end: 'synced' | 'stopped' = 'synced') => {
      // answered again (IMG-FRESH-PERSIST F12: the same pictures keep the same answer, so count the answers given)
      const answered = () => client.getQueryCache().findAll({ queryKey: ['local', 'kept-images'] }).reduce((n, q) => n + q.state.dataUpdateCount, 0);
      const before = answered();
      const other = new BroadcastChannel('fc-owned-images');
      other.postMessage(end);
      other.close();
      await waitFor(() => expect(answered()).toBeGreaterThan(before), { timeout: 3000 });
      await idle(client);
      await settle();
    };

    it('CHAL1-P2: answered again from another document\'s sync, the case view still owes the recheck: asked at ten minutes', async () => {
      const { s, view, client, passAt, calls, asked } = await open();
      s.derived.add(1);
      await toldBySync(view, client);
      expect(calls()).toBe(1);
      await passAt(9);
      expect(calls()).toBe(1);
      await passAt(11);
      await waitFor(() => expect(view.result.current.get(headOf(1))?.url).toBe(url('b')), { timeout: 3000 });
      expect(calls()).toBe(2);
      expect(asked(2)).toEqual([headOf(1)]);
    });

    it('answered again from another document\'s sync that stopped part way, the case view still owes the recheck', async () => {
      const { s, view, client, passAt, calls, asked } = await open();
      s.derived.add(1);
      await toldBySync(view, client, 'stopped');
      await passAt(11);
      await waitFor(() => expect(view.result.current.get(headOf(1))?.url).toBe(url('b')), { timeout: 3000 });
      expect(calls()).toBe(2);
      expect(asked(2)).toEqual([headOf(1)]);
    });

    it('answered again from another document\'s sync, the wait so far carries over: not asked before it ends', async () => {
      const { view, client, passAt, calls } = await open();
      await passAt(10);
      expect(calls()).toBe(2);
      // the next is due at +30 (the wait doubled to 20 min)
      await toldBySync(view, client);
      await passAt(29);
      expect(calls()).toBe(2);
      await passAt(30);
      expect(calls()).toBe(3);
    });

    it('CHAL2-P7: the wait itself carries over another document\'s sync, not only when it ends: 10, 30, then 70 (not 50)', async () => {
      const { view, client, passAt, calls } = await open();
      await passAt(10);
      expect(calls()).toBe(2);
      // due +30 with a wait of 20; another document's sync re-answers this case view
      await toldBySync(view, client);
      await passAt(30);
      expect(calls()).toBe(3);
      for (const min of [50, 69]) {
        await passAt(min);
        expect(calls()).toBe(3);
      }
      await passAt(70);
      expect(calls()).toBe(4);
    });

    it('CHAL2-P5: a figure another document delists joins the owed set with the wait carried: both asked when it ends, not before', async () => {
      const { view, client, passAt, calls, asked } = await open();
      await passAt(10);
      expect(calls()).toBe(2);
      // due +30 (wait 20); another document's sync then finds figure 0's list empty
      await rememberImages(headOf(0), [], storage);
      await toldBySync(view, client);
      expect(view.result.current.has(headOf(0))).toBe(false);
      await passAt(29);
      expect(calls()).toBe(2);
      await passAt(30);
      await waitFor(() => expect(view.result.current.get(headOf(0))?.url).toBe(url('a')), { timeout: 3000 });
      expect(calls()).toBe(3);
      expect([...asked(3)].sort()).toEqual([headOf(0), headOf(1)].sort());
    });

    it('a sync of its own starts the wait again from ten minutes (only another document\'s carries it over)', async () => {
      const { client, passAt, calls, asked } = await open();
      await passAt(10);
      expect(calls()).toBe(2);
      // the next was due at +30 (the wait doubled to 20 min); a sync of this case view at +15 asks every list again
      await passAt(15);
      // (IMG-FRESH-PERSIST F12: the same pictures keep the same answer, so wait on the sync's call, not a new answer)
      await act(() => {
        void client.invalidateQueries({ queryKey: ['local', 'kept-images'] });
      });
      await waitFor(() => expect(calls()).toBe(3), { timeout: 3000 });
      await idle(client);
      await settle();
      expect(calls()).toBe(3);
      expect(asked(3)).toEqual([headOf(0), headOf(1)]);
      await passAt(24);
      expect(calls()).toBe(3);
      await passAt(26);
      expect(calls()).toBe(4);
      expect(asked(4)).toEqual([headOf(1)]);
    });

    it('a figure another document\'s sync left with no list (its list come back empty) is owed a recheck here too', async () => {
      const { view, client, passAt, calls, asked } = await open(1);
      // the sync here listed every figure: nothing owed
      await passAt(11);
      expect(calls()).toBe(1);
      await rememberImages(headOf(0), [], storage);
      await toldBySync(view, client);
      expect(view.result.current.has(headOf(0))).toBe(false);
      await passAt(20);
      expect(calls()).toBe(1);
      await passAt(22);
      await waitFor(() => expect(view.result.current.get(headOf(0))?.url).toBe(url('a')), { timeout: 3000 });
      expect(calls()).toBe(2);
      expect(asked(2)).toEqual([headOf(0)]);
    });

    /** The case view open on two figures, figure 0's image answered `status` at the sync (404: its display copy not made yet); the clock held there. */
    const openAbsent = async (status = 404) => {
      const state = { absent: true };
      storage = fakeCaches(async (req) => (state.absent && req.url === url('a') ? new Response('', { status }) : new Response('img')));
      vi.stubGlobal('caches', storage);
      vi.stubGlobal('fetch', storage.fetch);
      const r = await localRig();
      const s = spine(r);
      await seedFigures(r, [{ title: 'F0' }, { title: 'F1' }]);
      const client = appClient();
      const view = renderHook(() => useCollectionImages(), { wrapper: queryWrapper(client) });
      await waitFor(() => expect(storage.added.filter((q) => q.url === url('a'))).toHaveLength(1));
      await idle(client);
      await settle();
      const t0 = Date.now();
      const clock = vi.spyOn(Date, 'now').mockReturnValue(t0);
      restoreClock = () => clock.mockRestore();
      const passAt = async (min: number) => {
        clock.mockReturnValue(t0 + min * MIN);
        r.clock.advance(MIN);
        await r.engine.trigger('poll');
        await quiet();
      };
      return { state, s, view, passAt };
    };

    it('CHAL1-P3: the 404 recheck falling due with the listless one is still made by that same pass', async () => {
      const { state, s, view, passAt } = await openAbsent();
      state.absent = false;
      s.derived.add(1);
      await passAt(11);
      await waitFor(() => expect(view.result.current.get(headOf(0))?.url).toBe(url('a')), { timeout: 3000 });
      await waitFor(() => expect(view.result.current.get(headOf(1))?.url).toBe(url('b')), { timeout: 3000 });
      expect(storage.added.filter((q) => q.url === url('a'))).toHaveLength(2);
    });

    it('the 404 recheck due with a listless recheck that lists nothing is still made by that same pass', async () => {
      const { state, view, passAt } = await openAbsent();
      state.absent = false;
      await passAt(11);
      await waitFor(() => expect(view.result.current.get(headOf(0))?.url).toBe(url('a')), { timeout: 3000 });
      expect(view.result.current.has(headOf(1))).toBe(false);
    });

    it('a recheck the case view going away aborts fills nothing after it, the 404 due or not', async () => {
      const { state, s, view, passAt } = await openAbsent();
      state.absent = false;
      s.derived.add(1);
      s.hold = new Promise<void>(() => {});
      await passAt(11);
      expect(storage.added.filter((q) => q.url === url('a'))).toHaveLength(1);
      view.unmount();
      await settle();
      await quiet();
      expect(storage.added.filter((q) => q.url === url('a'))).toHaveLength(1);
    });

    it('CHAL1-P7: a recheck that lists something keeps the 404 owed: asked again once due, after the recheck', async () => {
      const { state, s, view, passAt } = await openAbsent();
      s.derived.add(1);
      // the listless recheck lands figure 1 while figure 0's copy is still not made
      await passAt(11);
      await waitFor(() => expect(view.result.current.get(headOf(1))?.url).toBe(url('b')), { timeout: 3000 });
      await settle();
      expect(view.result.current.has(headOf(0))).toBe(false);
      state.absent = false;
      await passAt(22);
      await waitFor(() => expect(view.result.current.get(headOf(0))?.url).toBe(url('a')), { timeout: 3000 });
    });

    it('CHAL1-P5: a sync that left an image unfetched stays incomplete through a recheck that lists another figure', async () => {
      // the refused image keeps failing; only the recheck lands something
      const { s, view, passAt } = await openAbsent(503);
      expect(imagesComplete(view.result.current)).toBe(false);
      s.derived.add(1);
      await passAt(11);
      await waitFor(() => expect(view.result.current.get(headOf(1))?.url).toBe(url('b')), { timeout: 3000 });
      expect(view.result.current.has(headOf(0))).toBe(false);
      expect(imagesComplete(view.result.current)).toBe(false);
    });

    it('CHAL1-P8: once listed, a figure leaves the owed set: later passes draw no new answer', async () => {
      const { s, view, passAt, calls } = await open();
      s.derived.add(1);
      await passAt(11);
      await waitFor(() => expect(view.result.current.get(headOf(1))?.url).toBe(url('b')), { timeout: 3000 });
      await settle();
      const landed = view.result.current;
      for (const min of [31, 71, 131]) await passAt(min);
      expect(calls()).toBe(2);
      expect(view.result.current).toBe(landed);
    });

    // DESK1 (#150) with LISTLESS-RECHECK: a figure the recheck lists whose cut-out mask is not made yet (404). Its list is not
    // asked again (the recheck owes only figures with no list), its mask is fetched again once, by the fill, after
    // ABSENT_RECHECK_MS, and the case view's mask watch hears it stored once; the wait of a figure still without a list runs on.
    it('a figure the recheck lists with its mask not made yet: the mask comes with one later fill, no list asked again, the other wait unchanged', async () => {
      const mask = { absent: true };
      storage = fakeCaches(async (req) => (mask.absent && req.url === url('e') ? new Response('', { status: 404 }) : new Response('img')));
      vi.stubGlobal('caches', storage);
      vi.stubGlobal('fetch', storage.fetch);
      const heard: string[] = [];
      const unhear = onImageKept((address) => heard.push(address));
      try {
        const { r, s, view, passAt, calls, asked } = await open(3);
        const masked = { headId: headOf(1), images: [{ derivativeId: 'b'.repeat(64), role: 'gallery', primary: true, url: url('b'), width: 550, height: 800, mask: { maskId: 'e'.repeat(64), contentType: 'image/png', url: url('e') } }] };
        r.clients.getProductImages.mockImplementation(async (req: { headIds: string[] }) => {
          if (s.failing) throw new ConnectError('blip', Code.Unavailable);
          const products = [listed(0, 'a'), ...(s.derived.has(1) ? [masked] : [])];
          return create(GetProductImagesResponseSchema, { products: products.filter((p) => req.headIds.includes(p.headId)) });
        });
        const fetched = (c: string) => storage.added.filter((q) => q.url === url(c)).length;
        s.derived.add(1);
        await passAt(10);
        await waitFor(() => expect(view.result.current.get(headOf(1))).toMatchObject({ url: url('b'), maskUrl: url('e') }), { timeout: 3000 });
        await settle();
        expect(asked(2)).toEqual([headOf(1), headOf(2)]);
        expect(fetched('e')).toBe(1);
        expect(heard).toContain(url('b'));
        expect(heard).not.toContain(url('e'));
        // the mask not due again yet (ABSENT_RECHECK_MS after the recheck), nor figure 2's list (+30)
        mask.absent = false;
        for (const min of [11, 15, 19]) await passAt(min);
        expect(fetched('e')).toBe(1);
        expect(calls()).toBe(2);
        await passAt(10 + ABSENT_RECHECK_MS / MIN + 1);
        await waitFor(() => expect(fetched('e')).toBe(2), { timeout: 3000 });
        await settle();
        expect(calls()).toBe(2);
        expect(heard.filter((a) => a === url('e'))).toHaveLength(1);
        // figure 2's wait as it was: due +30, then +70; figure 1 never asked again, its mask never fetched again
        await passAt(29);
        expect(calls()).toBe(2);
        await passAt(30);
        expect(calls()).toBe(3);
        expect(asked(3)).toEqual([headOf(2)]);
        await passAt(69);
        expect(calls()).toBe(3);
        await passAt(70);
        expect(calls()).toBe(4);
        expect(asked(4)).toEqual([headOf(2)]);
        expect(fetched('e')).toBe(2);
        expect(heard.filter((a) => a === url('e'))).toHaveLength(1);
      } finally {
        unhear();
      }
    });

    it('the mask fill and the listless recheck due at the same pass: each asked once, the mask fetched once', async () => {
      const mask = { absent: true };
      storage = fakeCaches(async (req) => (mask.absent && req.url === url('e') ? new Response('', { status: 404 }) : new Response('img')));
      vi.stubGlobal('caches', storage);
      vi.stubGlobal('fetch', storage.fetch);
      const { r, s, view, passAt, calls, asked } = await open(3);
      const masked = { headId: headOf(1), images: [{ derivativeId: 'b'.repeat(64), role: 'gallery', primary: true, url: url('b'), width: 550, height: 800, mask: { maskId: 'e'.repeat(64), contentType: 'image/png', url: url('e') } }] };
      r.clients.getProductImages.mockImplementation(async (req: { headIds: string[] }) => {
        const products = [listed(0, 'a'), ...(s.derived.has(1) ? [masked] : []), ...(s.derived.has(2) ? [listed(2, 'c')] : [])];
        return create(GetProductImagesResponseSchema, { products: products.filter((p) => req.headIds.includes(p.headId)) });
      });
      const fetched = (c: string) => storage.added.filter((q) => q.url === url(c)).length;
      s.derived.add(1);
      await passAt(10);
      await waitFor(() => expect(view.result.current.get(headOf(1))?.maskUrl).toBe(url('e')), { timeout: 3000 });
      await settle();
      expect(fetched('e')).toBe(1);
      // the mask's 404 is due again at +20, figure 2's list at +30: one pass past both
      mask.absent = false;
      s.derived.add(2);
      await passAt(31);
      await waitFor(() => expect(view.result.current.get(headOf(2))?.url).toBe(url('c')), { timeout: 3000 });
      await waitFor(() => expect(fetched('e')).toBe(2), { timeout: 3000 });
      await settle();
      await quiet();
      expect(calls()).toBe(3);
      expect(asked(3)).toEqual([headOf(2)]);
      expect(fetched('e')).toBe(2);
      for (const min of [32, 60, 120]) await passAt(min);
      expect(calls()).toBe(3);
      expect(fetched('e')).toBe(2);
    });
  });

  // SC-IMGKEY (Ross 11-13, "everything seems to be reloading just about every time"): the server reached or lost was a new
  // answer, under a new key with nothing in it, so the case stood as plates at each launch and each flap of the link until its
  // sync showed what the device had kept all along; and each flap stopped the sync under way and asked the lists again.
  describe('the server reached and lost (SC-IMGKEY)', () => {
    /** Two figures, each with its list and its primary's bytes kept. */
    const twoKept = async () => {
      const r = await localRig();
      await seedFigures(r, [{ title: 'One' }, { title: 'Two' }]);
      await keep(headOf(0), 'a');
      await keep(headOf(1), 'b');
      return r;
    };
    const lose = async (r: Awaited<ReturnType<typeof localRig>>) => {
      r.server.fault('status', { kind: 'throw', error: new ConnectError('down', Code.Unavailable) });
      await act(() => r.engine.trigger('manual'));
      expect(r.engine.state.value.reachability).toBe('unreachable');
    };
    /** Reached again: a completed pass, a second on. */
    const reach = async (r: Awaited<ReturnType<typeof localRig>>) => {
      r.clock.advance(1000);
      await act(() => r.engine.trigger('manual'));
      expect(r.engine.state.value.reachability).toBe('reachable');
    };
    /** A list call on a link that never answers, until the sync lets go of it. */
    const stalled = (_req: unknown, opts?: { signal?: AbortSignal }) =>
      new Promise((_res, rej) => opts?.signal?.addEventListener('abort', () => rej(opts.signal!.reason)));
    /** The case view, with every answer it was given. */
    const caseView = (client = appClient()) => {
      const sizes: number[] = [];
      const view = renderHook(
        () => {
          const answer = useCollectionImages();
          sizes.push(answer.size);
          return answer;
        },
        { wrapper: queryWrapper(client) },
      );
      return { sizes, client, ...view };
    };

    it('reached, lost and reached again, the case keeps every kept picture: it never answers fewer than the device kept', async () => {
      const r = await twoKept();
      r.clients.getProductImages.mockImplementation(stalled);
      await lose(r);
      const { sizes, result, unmount } = caseView();
      await waitFor(() => expect(result.current.size).toBe(2));
      const from = sizes.length;
      await reach(r);
      await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(1));
      await lose(r);
      await reach(r);
      await quiet();
      expect(sizes.length).toBeGreaterThan(from);
      expect(Math.min(...sizes.slice(from))).toBe(2);
      unmount();
    });

    it('a sync that could not read the lists, the link flapping twice inside REACH_SETTLE_MS: one more sync, not one a flap; the one owed rides the first pass after', async () => {
      const r = await twoKept();
      r.clients.getProductImages.mockRejectedValue(new ConnectError('display restrictions are unavailable', Code.Unavailable));
      await r.engine.trigger('manual');
      const { sizes, result, unmount } = caseView();
      await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(1));
      await quiet();
      expect(result.current.size).toBe(2);
      const from = sizes.length;
      const t = Date.now();
      await lose(r);
      await reach(r);
      // the first recovery syncs at once (STALE-CONTENT)
      await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(2));
      await quiet();
      await lose(r);
      await reach(r);
      await quiet();
      expect(r.clients.getProductImages).toHaveBeenCalledTimes(2);
      expect(Math.min(...sizes.slice(from))).toBe(2);
      vi.spyOn(Date, 'now').mockReturnValue(t + REACH_SETTLE_MS + 1000);
      try {
        await nextPass(r);
        await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(3));
      } finally {
        vi.restoreAllMocks();
      }
      unmount();
    });

    it('a sync that left images unfetched, the link flapping twice inside REACH_SETTLE_MS: the second recovery is owed, and the first pass after the wait syncs it, lists and all', async () => {
      const uninstall = installFakeLocks();
      try {
        const { r, client, view } = await leftAll(2, async () => new Response('', { status: 503 }));
        const idle = () => waitFor(() => expect(client.getQueryCache().findAll({ queryKey: ['local', 'kept-images'], fetchStatus: 'fetching' })).toHaveLength(0));
        await quiet();
        const t = Date.now();
        await lose(r);
        await reach(r);
        await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(2));
        await idle();
        await lose(r);
        await reach(r);
        await quiet();
        expect(r.clients.getProductImages).toHaveBeenCalledTimes(2);
        vi.spyOn(Date, 'now').mockReturnValue(t + REACH_SETTLE_MS + 1000);
        try {
          await nextPass(r);
          await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(3));
          await idle();
        } finally {
          vi.restoreAllMocks();
        }
        view.unmount();
      } finally {
        uninstall();
      }
    });

    it('a sync under way on a slow link runs on through an outage and back: the flaps ask the lists nothing more', async () => {
      const r = await twoKept();
      r.clients.getProductImages.mockImplementation(stalled);
      await r.engine.trigger('manual');
      const { sizes, unmount } = caseView();
      await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(1));
      await quiet();
      const from = sizes.length;
      const inFlight = r.clients.getProductImages.mock.calls[0]![1] as { signal: AbortSignal };
      for (let flap = 0; flap < 2; flap++) {
        await lose(r);
        await reach(r);
      }
      await quiet();
      expect(r.clients.getProductImages).toHaveBeenCalledTimes(1);
      expect(inFlight.signal.aborted).toBe(false);
      expect(Math.min(...sizes.slice(from))).toBe(2);
      unmount();
    });

    it('a sync that completed is not asked again for a flap of the link: its answer stands, every picture with it', async () => {
      const r = await twoKept();
      r.clients.getProductImages.mockResolvedValue(
        create(GetProductImagesResponseSchema, {
          products: [0, 1].map((i) => ({ headId: headOf(i), images: [{ derivativeId: 'ab'[i]!.repeat(64), role: 'gallery', url: url('ab'[i]!), width: 1, height: 1 }] })),
        }),
      );
      await r.engine.trigger('manual');
      const { sizes, result, unmount } = caseView();
      await waitFor(() => expect(imagesComplete(result.current)).toBe(true));
      expect(result.current.size).toBe(2);
      const from = sizes.length;
      await lose(r);
      await reach(r);
      await quiet();
      expect(r.clients.getProductImages).toHaveBeenCalledTimes(1);
      expect(Math.min(...sizes.slice(from))).toBe(2);
      unmount();
    });

    /** Both figures' lists, each image's bytes on the device. */
    const bothLists = () =>
      create(GetProductImagesResponseSchema, {
        products: [0, 1].map((i) => ({ headId: headOf(i), images: [{ derivativeId: 'ab'[i]!.repeat(64), role: 'gallery', url: url('ab'[i]!), width: 1, height: 1 }] })),
      });
    /** How long a synced answer stands (Ross 10-18, STALE-CONTENT: ten minutes; the hook's FRESH_FOR_MS). */
    const TEN_MINUTES = 10 * 60_000;
    const unavailable = () => new ConnectError('display restrictions are unavailable', Code.Unavailable);
    /** When the open case view's answer was given (an earlier key, the kept figures not yet read, may stand in the cache too). */
    const answeredAt = (client: QueryClient) => {
      const open = client.getQueryCache().findAll({ queryKey: ['local', 'kept-images'], type: 'active' });
      expect(open).toHaveLength(1);
      return open[0]!.state.dataUpdatedAt;
    };
    /** A case view whose first sync could not read the lists, then a recovery's sync, then a flap inside the wait: one owed. */
    const owing = async (client = appClient()) => {
      const r = await twoKept();
      r.clients.getProductImages.mockRejectedValue(unavailable());
      await r.engine.trigger('manual');
      const view = caseView(client);
      await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(1));
      await quiet();
      return { r, ...view };
    };
    const flap = async (r: Awaited<ReturnType<typeof localRig>>) => {
      await lose(r);
      await reach(r);
    };

    it('the clock stepped back as the link comes up: an answer given out of reach is synced on reach all the same', async () => {
      const r = await twoKept();
      r.clients.getProductImages.mockResolvedValue(bothLists());
      await lose(r);
      const { result, unmount } = caseView();
      await waitFor(() => expect(result.current.size).toBe(2));
      await quiet();
      expect(r.clients.getProductImages).not.toHaveBeenCalled();
      const real = Date.now();
      vi.spyOn(Date, 'now').mockReturnValue(real - 5_000);
      try {
        await reach(r);
        await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(1));
      } finally {
        vi.restoreAllMocks();
      }
      unmount();
    });

    it('a complete answer dated ahead of the clock (the clock stepped back) is synced again on reach: its age cannot be told', async () => {
      const r = await twoKept();
      r.clients.getProductImages.mockResolvedValue(bothLists());
      await r.engine.trigger('manual');
      const { result, client, unmount } = caseView();
      await waitFor(() => expect(imagesComplete(result.current)).toBe(true));
      await lose(r);
      vi.spyOn(Date, 'now').mockReturnValue(answeredAt(client) - 5_000);
      try {
        await reach(r);
        await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(2));
      } finally {
        vi.restoreAllMocks();
      }
      unmount();
    });

    it('a complete answer is synced again on reach once TEN_MINUTES old (a device asleep out of reach), not a millisecond before', async () => {
      const r = await twoKept();
      r.clients.getProductImages.mockResolvedValue(bothLists());
      await r.engine.trigger('manual');
      const { result, client, unmount } = caseView();
      await waitFor(() => expect(imagesComplete(result.current)).toBe(true));
      const at = answeredAt(client);
      const now = vi.spyOn(Date, 'now').mockReturnValue(at + TEN_MINUTES - 1);
      try {
        await flap(r);
        await quiet();
        expect(r.clients.getProductImages).toHaveBeenCalledTimes(1);
        now.mockReturnValue(at + TEN_MINUTES);
        await flap(r);
        await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(2));
      } finally {
        vi.restoreAllMocks();
      }
      unmount();
    });

    it('the wait after a recovery\'s sync ends at REACH_SETTLE_MS; a clock stepped back behind that sync ends it at once, never stretches it', async () => {
      const { r, unmount } = await owing();
      const t = Date.now();
      const now = vi.spyOn(Date, 'now').mockReturnValue(t);
      try {
        await flap(r);
        await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(2));
        await quiet();
        // inside the wait: owed
        now.mockReturnValue(t + 1);
        await flap(r);
        await quiet();
        expect(r.clients.getProductImages).toHaveBeenCalledTimes(2);
        // the wait just over: the recovery syncs, and a new wait starts
        now.mockReturnValue(t + REACH_SETTLE_MS);
        await flap(r);
        await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(3));
        await quiet();
        // the clock steps back behind that sync: the next recovery syncs at once
        now.mockReturnValue(t);
        await flap(r);
        await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(4));
      } finally {
        vi.restoreAllMocks();
      }
      unmount();
    });

    it('a sync owed while every engine pass fails after its probe (the server reached, its pulls refused) runs when the wait is over: no pass needed', async () => {
      const { r, unmount } = await owing();
      vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      try {
        await flap(r);
        await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(2));
        await quiet();
        r.server.fault('delta', ...Array.from({ length: 50 }, () => ({ kind: 'throw' as const, error: new ConnectError('boom', Code.Internal) })));
        const passed = r.engine.state.value.lastSyncedAt;
        await flap(r);
        expect(r.engine.state.value.lastError).not.toBeNull();
        expect(r.engine.state.value.lastSyncedAt).toBe(passed);
        await quiet();
        expect(r.clients.getProductImages).toHaveBeenCalledTimes(2);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(REACH_SETTLE_MS);
        });
        await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(3));
        expect(r.engine.state.value.lastSyncedAt).toBe(passed);
      } finally {
        vi.useRealTimers();
      }
      unmount();
    });

    it('a sync owed while every engine pass fails after its probe: the first pass begun once the wait is over, failing too, pays it', async () => {
      const { r, unmount } = await owing();
      const t = Date.now();
      const now = vi.spyOn(Date, 'now').mockReturnValue(t);
      try {
        await flap(r);
        await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(2));
        await quiet();
        r.server.fault('delta', ...Array.from({ length: 50 }, () => ({ kind: 'throw' as const, error: new ConnectError('boom', Code.Internal) })));
        const passed = r.engine.state.value.lastSyncedAt;
        now.mockReturnValue(t + 1);
        await flap(r);
        await quiet();
        expect(r.clients.getProductImages).toHaveBeenCalledTimes(2);
        // a pass begun a millisecond before the wait is over pays nothing; the first begun as it ends does
        now.mockReturnValue(t + REACH_SETTLE_MS - 1);
        r.clock.advance(60_000);
        await act(() => r.engine.trigger('retry'));
        await quiet();
        expect(r.clients.getProductImages).toHaveBeenCalledTimes(2);
        now.mockReturnValue(t + REACH_SETTLE_MS);
        r.clock.advance(60_000);
        await act(() => r.engine.trigger('retry'));
        expect(r.engine.state.value.reachability).toBe('reachable');
        expect(r.engine.state.value.lastSyncedAt).toBe(passed);
        await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(3));
      } finally {
        vi.restoreAllMocks();
      }
      unmount();
    });

    /** Tell the hook one engine field, in a render of its own (the engine tells reach at its probe, a pass's end later). */
    const tell = async (r: Awaited<ReturnType<typeof localRig>>, patch: Record<string, unknown>) => {
      await act(() => {
        (r.engine as unknown as { set: (p: Record<string, unknown>) => void }).set(patch);
      });
      await settle();
    };

    it('a sync owed, paid by a render once the wait is over before its timer fires: the timer pays nothing more', async () => {
      const { r, unmount } = await owing();
      vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      try {
        await flap(r);
        await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(2));
        await quiet();
        await flap(r);
        await quiet();
        expect(r.clients.getProductImages).toHaveBeenCalledTimes(2);
        // the clock past the wait, no timer fired: a render (the engine telling an error) pays the owed sync
        vi.setSystemTime(Date.now() + REACH_SETTLE_MS + 1000);
        await tell(r, { lastError: 'x' });
        await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(3));
        await quiet();
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3 * REACH_SETTLE_MS);
        });
        await quiet();
        expect(r.clients.getProductImages).toHaveBeenCalledTimes(3);
      } finally {
        vi.useRealTimers();
      }
      unmount();
    });

    it('the case view gone while a sync is owed: the wait running out asks nothing', async () => {
      const { r, unmount } = await owing();
      vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      try {
        await flap(r);
        await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(2));
        await quiet();
        await flap(r);
        await quiet();
        unmount();
        await act(async () => {
          await vi.advanceTimersByTimeAsync(REACH_SETTLE_MS);
        });
        await quiet();
        expect(r.clients.getProductImages).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('a sync owed is paid by the next sync in reach (the kept figures changed): no full sync is owed when the answer ages', async () => {
      const { r, result, unmount } = await owing();
      const t = Date.now();
      await flap(r);
      await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(2));
      await quiet();
      await flap(r);
      await quiet();
      expect(r.clients.getProductImages).toHaveBeenCalledTimes(2);
      r.clients.getProductImages.mockResolvedValue(bothLists());
      await act(async () => {
        await r.engine.write((store) => store.createCopy(headOf(2), 'owned'));
      });
      await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(3));
      await waitFor(() => expect(imagesComplete(result.current)).toBe(true));
      vi.spyOn(Date, 'now').mockReturnValue(t + TEN_MINUTES + 60_000);
      try {
        await act(async () => {
          await nextPass(r);
        });
        await quiet();
        // no full sync: the one call more asks only about the figure added with no image (LISTLESS-RECHECK)
        expect(r.clients.getProductImages).toHaveBeenCalledTimes(4);
        expect(r.clients.getProductImages).toHaveBeenLastCalledWith({ headIds: [headOf(2)], pageSize: 200 }, expect.anything());
      } finally {
        vi.restoreAllMocks();
      }
      unmount();
    });

    it('the browser offline then online (a radio hand-over, the server reached throughout): the case keeps every kept picture', async () => {
      const r = await twoKept();
      r.clients.getProductImages.mockResolvedValue(bothLists());
      await r.engine.trigger('manual');
      const { sizes, result, unmount } = caseView();
      await waitFor(() => expect(imagesComplete(result.current)).toBe(true));
      const from = sizes.length;
      try {
        act(() => {
          window.dispatchEvent(new Event('offline'));
        });
        await settle();
      } finally {
        act(() => {
          window.dispatchEvent(new Event('online'));
        });
      }
      await quiet();
      expect(sizes.length).toBeGreaterThan(from);
      expect(Math.min(...sizes.slice(from))).toBe(2);
      unmount();
    });

    it('a sync owed and run at a pass is paid: a later pass over its answer, images left, fills them and reads no list', async () => {
      const uninstall = installFakeLocks();
      try {
        const { r, client, view } = await leftAll(2, async () => new Response('', { status: 503 }));
        const idle = () => waitFor(() => expect(client.getQueryCache().findAll({ queryKey: ['local', 'kept-images'], fetchStatus: 'fetching' })).toHaveLength(0));
        await quiet();
        const t = Date.now();
        await flap(r);
        await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(2));
        await idle();
        await flap(r);
        await quiet();
        expect(r.clients.getProductImages).toHaveBeenCalledTimes(2);
        const now = vi.spyOn(Date, 'now').mockReturnValue(t + REACH_SETTLE_MS + 1000);
        try {
          await nextPass(r);
          await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(3));
          await idle();
          await quiet();
          const filled = storage.added.length;
          now.mockReturnValue(t + REACH_SETTLE_MS + 2 * 60_000);
          await nextPass(r);
          await waitFor(() => expect(storage.added.length).toBeGreaterThan(filled));
          await idle();
          await quiet();
          expect(r.clients.getProductImages).toHaveBeenCalledTimes(3);
        } finally {
          vi.restoreAllMocks();
        }
        view.unmount();
      } finally {
        uninstall();
      }
    });

    it('a sync owed that the wait could not pay (a fill completed the answer) is owed no more: ten minutes on, a render reads no list', async () => {
      const uninstall = installFakeLocks();
      try {
        let serve = false;
        const { r, client, view } = await leftAll(2, async () => (serve ? new Response('img') : new Response('', { status: 503 })));
        const idle = () => waitFor(() => expect(client.getQueryCache().findAll({ queryKey: ['local', 'kept-images'], fetchStatus: 'fetching' })).toHaveLength(0));
        expect(r.clients.getProductImages).toHaveBeenCalledTimes(1);
        await idle();
        await quiet();
        vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        try {
          await flap(r);
          await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(2));
          await idle();
          serve = true;
          await flap(r);
          await waitFor(() => expect(imagesComplete(view.result.current)).toBe(true));
          expect(r.clients.getProductImages).toHaveBeenCalledTimes(2);
          await act(async () => {
            await vi.advanceTimersByTimeAsync(REACH_SETTLE_MS);
          });
          await quiet();
          expect(r.clients.getProductImages).toHaveBeenCalledTimes(2);
          // ten minutes on, no reach: a render (the engine telling anything) syncs nothing
          vi.setSystemTime(Date.now() + 11 * 60_000);
          await tell(r, { lastError: 'x' });
          await quiet();
          expect(r.clients.getProductImages).toHaveBeenCalledTimes(2);
        } finally {
          vi.useRealTimers();
        }
        view.unmount();
      } finally {
        uninstall();
      }
    });

    it('a run out of reach still reading the device\'s caches when the server is reached is stopped, and the server asked', async () => {
      const r = await twoKept();
      r.clients.getProductImages.mockResolvedValue(bothLists());
      await lose(r);
      const { result, client, unmount } = caseView();
      await waitFor(() => expect(result.current.size).toBe(2));
      await quiet();
      // the device's caches answer slowly from here on, until released
      const open = storage.open.bind(storage);
      let release!: () => void;
      const gate = new Promise<void>((res) => (release = res));
      storage.open = async (name: string) => {
        await gate;
        return open(name);
      };
      // another document's sync drops this one's answers: the case view asks again, out of reach, and waits on the caches
      await act(() => {
        void client.invalidateQueries({ queryKey: ['local', 'kept-images'] });
      });
      await settle();
      const fetching = () => client.getQueryCache().findAll({ queryKey: ['local', 'kept-images'], fetchStatus: 'fetching' }).length;
      expect(fetching()).toBe(1);
      // the engine's pass waits on the caches too (released on a timer): the reach is told while that run still waits
      const whenReached: number[] = [];
      const stop = r.engine.state.subscribe((s) => {
        if (s.reachability === 'reachable') whenReached.push(fetching());
      });
      setTimeout(release, 400);
      try {
        await reach(r);
      } finally {
        stop();
      }
      expect(whenReached[0]).toBe(1);
      await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(1));
      unmount();
    });

    it('signed out (nothing to answer): the server reached again asks nothing, not even the device\'s caches', async () => {
      const r = await twoKept();
      r.status.value = 'signed-out';
      const { result, client, unmount } = caseView();
      await flap(r);
      await quiet();
      expect(r.clients.getProductImages).not.toHaveBeenCalled();
      expect(client.getQueryCache().findAll({ queryKey: ['local', 'kept-images'] }).map((q) => q.state.dataUpdatedAt)).toEqual([0]);
      expect(result.current.size).toBe(0);
      unmount();
    });

    it('a sync owed, the server lost again before the wait is over: the wait running out runs nothing; the next reach syncs', async () => {
      const { r, client, unmount } = await owing();
      vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      try {
        await flap(r);
        await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(2));
        await quiet();
        await flap(r);
        await quiet();
        await lose(r);
        await quiet();
        const answered = answeredAt(client);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(REACH_SETTLE_MS);
        });
        await quiet();
        expect(answeredAt(client)).toBe(answered);
        expect(r.clients.getProductImages).toHaveBeenCalledTimes(2);
        await reach(r);
        await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(3));
      } finally {
        vi.useRealTimers();
      }
      unmount();
    });

    it('a sync owed whose answer a fill completed in the wait is owed no more: the wait running out reads no list', async () => {
      const uninstall = installFakeLocks();
      try {
        let serve = false;
        const { r, client, view } = await leftAll(2, async () => (serve ? new Response('img') : new Response('', { status: 503 })));
        const idle = () => waitFor(() => expect(client.getQueryCache().findAll({ queryKey: ['local', 'kept-images'], fetchStatus: 'fetching' })).toHaveLength(0));
        await quiet();
        vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        try {
          await flap(r);
          await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(2));
          await idle();
          // the link serves again: the flap's pass fills what was left, inside the wait
          serve = true;
          await flap(r);
          await waitFor(() => expect(imagesComplete(view.result.current)).toBe(true));
          expect(view.result.current.size).toBe(2);
          expect(r.clients.getProductImages).toHaveBeenCalledTimes(2);
          await act(async () => {
            await vi.advanceTimersByTimeAsync(REACH_SETTLE_MS);
          });
          await quiet();
          expect(r.clients.getProductImages).toHaveBeenCalledTimes(2);
        } finally {
          vi.useRealTimers();
        }
        view.unmount();
      } finally {
        uninstall();
      }
    });
  });
});
