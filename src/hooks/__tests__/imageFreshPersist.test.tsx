// IMG-FRESH-PERSIST: a start of the app inside FRESH_FOR_MS of the last image sync that completed asks the coordinator nothing,
// its case view drawn from what the device kept; its age is measured from that sync, never from the start; and a sync that
// changed nothing shown drops no answer and tells no other document. Each "start" is a new QueryClient over the same caches.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/preact';
import { QueryClient } from '@tanstack/react-query';
import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { GetProductImagesResponseSchema } from '@figurecollecting/fc-api-contract';
import { imagesComplete, setFetchOrder, useCollectionImages } from '../useCollectionImages';
import { OWNED_SYNC_CHANNEL } from '../imageAnswers';
import { useOnlineStatus } from '../useOnlineStatus';
import { localRig, queryWrapper, type LocalRig } from '../../local/__tests__/localHarness';
import { seedFigures } from '../../local/__tests__/seedFigures';
import { localSession } from '../../local/session';
import { headOf } from '../../sync/__tests__/engineSupport';
import { fakeCaches, type FakeCaches } from '../../test/fakeCaches';
import { IMAGE_LISTS_CACHE, IMAGE_SYNC_CACHE, keptImages, withheldAddresses, type CachedImage } from '../../media/keptImages';
import { __resetPhotoChoices, setPhotoChoice } from '../../media/photoChoice';

const D = 'https://images.figurecollecting.com/d';
const url = (c: string) => `${D}/${c.repeat(64)}`;
const MIN = 60_000;
let storage: FakeCaches;
const settle = () => new Promise((res) => setTimeout(res, 50));
const quiet = async () => {
  await new Promise((res) => setTimeout(res, 400));
  await settle();
};
const appClient = () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 30 * MIN, networkMode: 'always', refetchOnWindowFocus: false } } });

/** Two figures, each a primary with a mask; `masked: false` withholds the first one's mask. */
const lists = (masked = true) =>
  create(GetProductImagesResponseSchema, {
    products: [
      {
        headId: headOf(0),
        images: [{ derivativeId: 'a'.repeat(64), primary: true, url: url('a'), width: 600, height: 800, ...(masked ? { mask: { maskId: 'b'.repeat(64), contentType: 'image/png', url: url('b') } } : {}) }],
      },
      { headId: headOf(1), images: [{ derivativeId: 'c'.repeat(64), primary: true, url: url('c'), width: 600, height: 800 }] },
    ],
  });

const recordKey = () => new URL('/__fc/image-sync', self.location.href).href;
async function readRecord(): Promise<Record<string, unknown> | undefined> {
  const res = await (await storage.open(IMAGE_SYNC_CACHE)).match(recordKey());
  return res === undefined ? undefined : (JSON.parse(await res.text()) as Record<string, unknown>);
}
/** The record rewritten as another build, account or clock would have left it. */
async function rewrite(patch: Record<string, unknown>): Promise<void> {
  const was = await readRecord();
  await (await storage.open(IMAGE_SYNC_CACHE)).put(recordKey(), new Response(JSON.stringify({ ...was, ...patch })));
}
const agedBy = (ms: number) => rewrite({ completedAt: Date.now() - ms });

/** A case view (a document of the app), with every answer it was given. */
function caseView(client = appClient()) {
  const answers: ReadonlyMap<string, CachedImage>[] = [];
  const view = renderHook(
    () => {
      const answer = useCollectionImages();
      if (answers.at(-1) !== answer) answers.push(answer);
      return answer;
    },
    { wrapper: queryWrapper(client) },
  );
  return { answers, client, ...view };
}

async function twoFigures(): Promise<LocalRig> {
  const r = await localRig();
  r.clients.getProductImages.mockResolvedValue(lists());
  await seedFigures(r, [{ title: 'One' }, { title: 'Two' }]);
  return r;
}

/** The first document: a sync that completes, its record written; then the document closed. */
async function firstSync(): Promise<void> {
  const first = caseView();
  await waitFor(() => expect(first.result.current.get(headOf(0))).toMatchObject({ url: url('a'), maskUrl: url('b') }), { timeout: 3000 });
  await waitFor(async () => expect(await readRecord()).toBeDefined());
  first.unmount();
}

const lose = async (r: LocalRig) => {
  r.server.fault('status', { kind: 'throw', error: new ConnectError('down', Code.Unavailable) });
  await act(() => r.engine.trigger('manual'));
  expect(r.engine.state.value.reachability).toBe('unreachable');
};
const reach = async (r: LocalRig) => {
  r.clock.advance(1000);
  await act(() => r.engine.trigger('manual'));
  expect(r.engine.state.value.reachability).toBe('reachable');
};

beforeEach(() => {
  storage = fakeCaches();
  vi.stubGlobal('caches', storage);
  vi.stubGlobal('fetch', storage.fetch);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localSession.value = undefined;
  setFetchOrder([]);
  __resetPhotoChoices();
  localStorage.clear();
});

describe('a start inside FRESH_FOR_MS of the last completed sync (IMG-FRESH-PERSIST)', () => {
  it('1: asks the coordinator nothing; the case view is drawn from the kept bytes, complete', async () => {
    const r = await twoFigures();
    await firstSync();
    expect(r.clients.getProductImages).toHaveBeenCalledTimes(1);
    const next = caseView();
    await waitFor(() => expect(next.result.current.size).toBe(2));
    await quiet();
    expect(r.clients.getProductImages).toHaveBeenCalledTimes(1);
    expect(next.result.current.get(headOf(0))).toMatchObject({ url: url('a'), maskUrl: url('b') });
    expect(imagesComplete(next.result.current)).toBe(true);
  });

  it('1: the server reached only after the start (the radio warming): still nothing asked', async () => {
    const r = await twoFigures();
    await firstSync();
    await lose(r);
    const next = caseView();
    await waitFor(() => expect(next.result.current.size).toBe(2));
    await reach(r);
    await quiet();
    expect(r.clients.getProductImages).toHaveBeenCalledTimes(1);
  });

  it('2: the age is the sync\'s, never the start\'s: opened at +6 min nothing is asked, and once it is 10 min old the server reached syncs', async () => {
    const r = await twoFigures();
    await firstSync();
    await agedBy(6 * MIN);
    const next = caseView();
    await waitFor(() => expect(next.result.current.size).toBe(2));
    await quiet();
    expect(r.clients.getProductImages).toHaveBeenCalledTimes(1);
    // five minutes on: eleven since the sync, five since this start
    const t = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => t + 5 * MIN);
    await lose(r);
    await reach(r);
    await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(2));
  });

  it('2: the server reached while the first answer (given out of reach) is still being read: one sync once it is given', async () => {
    const r = await twoFigures();
    await firstSync();
    await agedBy(12 * MIN);
    await lose(r);
    // the first answer's read of the record is held until the server has been reached
    let release!: () => void;
    const held = new Promise<void>((res) => (release = res));
    const open = storage.open.bind(storage);
    let holdOnce = true;
    storage.open = async (name: string) => {
      if (name === IMAGE_SYNC_CACHE && holdOnce) {
        holdOnce = false;
        await held;
      }
      return open(name);
    };
    const next = caseView();
    await settle();
    await reach(r);
    release();
    await waitFor(() => expect(next.result.current.size).toBe(2));
    await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(2));
    await quiet();
    expect(r.clients.getProductImages).toHaveBeenCalledTimes(2);
  });

  it('2: opened 12 min after the sync: one sync', async () => {
    const r = await twoFigures();
    await firstSync();
    await agedBy(12 * MIN);
    caseView();
    await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(2));
    await quiet();
    expect(r.clients.getProductImages).toHaveBeenCalledTimes(2);
  });

  it('3: a record dated ahead of the clock (the clock stepped back) is due', async () => {
    const r = await twoFigures();
    await firstSync();
    await rewrite({ completedAt: Date.now() + 5 * MIN });
    caseView();
    await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(2));
  });

  it.each([
    ['another account\'s record', { sub: 'user-b' }],
    ['a record over more lists than the device holds', { lists: 3 }],
    ['a record of another scheme', { scheme: 2 }],
  ])('4: %s is ignored, and the sync runs', async (_label, patch) => {
    const r = await twoFigures();
    await firstSync();
    await rewrite(patch);
    caseView();
    await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(2));
  });

  it('4: a record left over lists another build cleared (the count no longer matches) is due', async () => {
    const r = await twoFigures();
    await firstSync();
    await storage.delete(IMAGE_LISTS_CACHE);
    caseView();
    await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(2));
  });

  it('5: a sync that left an image unfetched writes no record: the next start syncs', async () => {
    const r = await twoFigures();
    storage = fakeCaches(async (req) => (req.url === url('c') ? Promise.reject(new TypeError('network')) : new Response('img')));
    vi.stubGlobal('caches', storage);
    vi.stubGlobal('fetch', storage.fetch);
    const first = caseView();
    await waitFor(() => expect(first.result.current.get(headOf(0))?.url).toBe(url('a')), { timeout: 3000 });
    await quiet();
    expect(await readRecord()).toBeUndefined();
    first.unmount();
    caseView();
    await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(2));
  });

  it('5: a sync whose lists call fails writes no record', async () => {
    const r = await twoFigures();
    r.clients.getProductImages.mockRejectedValueOnce(new ConnectError('down', Code.Unavailable));
    const first = caseView();
    await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(1));
    await quiet();
    expect(await readRecord()).toBeUndefined();
    first.unmount();
  });

  it('8: a figure kept since the record, or a photo picked since, is due at once', async () => {
    const r = await twoFigures();
    await firstSync();
    await seedFigures(r, [{ title: 'One' }, { title: 'Two' }, { title: 'Three' }]);
    const v = caseView();
    await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(2));
    await waitFor(async () => expect(await readRecord()).toBeDefined());
    v.unmount();
    setPhotoChoice('user-a', headOf(1), url('c'));
    caseView();
    await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(3));
  });

  it('10: offline at the start, drawn from the kept bytes; once the server is reached, a fresh record asks nothing', async () => {
    const r = await twoFigures();
    await firstSync();
    renderHook(() => useOnlineStatus());
    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    const next = caseView();
    await waitFor(() => expect(next.result.current.size).toBe(2));
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    await reach(r);
    await quiet();
    expect(r.clients.getProductImages).toHaveBeenCalledTimes(1);
  });

  it('10: offline at the start over a record older than the window: drawn from the kept bytes, and one sync once reached', async () => {
    const r = await twoFigures();
    await firstSync();
    await agedBy(3 * 60 * MIN);
    await lose(r);
    const next = caseView();
    await waitFor(() => expect(next.result.current.size).toBe(2));
    expect(r.clients.getProductImages).toHaveBeenCalledTimes(1);
    await reach(r);
    await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalledTimes(2));
    await quiet();
    expect(r.clients.getProductImages).toHaveBeenCalledTimes(2);
  });
});

describe('a sync that changed nothing shown (F12)', () => {
  /** A figure page's image answer, which a drop removes: no view shows it. */
  const figurePage = (client: QueryClient) => client.setQueryData(['local', 'image', headOf(0)], { url: url('a'), width: 1, height: 1, role: 'gallery', primary: true });

  it('6: writes no list, drops no case view answer, tells the others it was quiet, and its case view keeps the answer it had', async () => {
    const r = await twoFigures();
    const told: unknown[] = [];
    const listener = new BroadcastChannel(OWNED_SYNC_CHANNEL);
    listener.onmessage = (e: MessageEvent) => told.push(e.data);
    try {
      const v = caseView();
      await waitFor(() => expect(v.result.current.get(headOf(0))).toMatchObject({ maskUrl: url('b') }), { timeout: 3000 });
      await waitFor(async () => expect(await readRecord()).toBeDefined());
      await settle();
      told.length = 0;
      figurePage(v.client);
      const before = v.result.current;
      const firstRecord = await readRecord();
      const puts: string[] = [];
      const open = storage.open.bind(storage);
      storage.open = async (name: string) => {
        const cache = await open(name);
        if (name !== IMAGE_LISTS_CACHE) return cache;
        return Object.assign(Object.create(cache) as Cache, {
          put: async (req: RequestInfo | URL, res: Response) => {
            puts.push(String(req instanceof Request ? req.url : req));
            return cache.put(req, res);
          },
        });
      };
      // past the window: the case view asks again (a refetch, as the server reached again does)
      await agedBy(11 * MIN);
      await act(() => v.client.refetchQueries({ queryKey: ['local', 'kept-images'] }));
      await quiet();
      expect(r.clients.getProductImages).toHaveBeenCalledTimes(2);
      expect(puts).toEqual([]);
      expect(told).toEqual(['quiet']);
      // a figure page's answer may be the coordinator's: asked again as after any sync (here: no view shows it, so dropped)
      expect(v.client.getQueryData(['local', 'image', headOf(0)])).toBeUndefined();
      expect(v.result.current).toBe(before);
      expect(v.answers.slice(v.answers.indexOf(before))).toEqual([before]);
      expect(imagesComplete(v.result.current)).toBe(true);
      // the record is written again: the sync completed
      expect((await readRecord())!.completedAt as number).toBeGreaterThanOrEqual(firstRecord!.completedAt as number);
    } finally {
      listener.close();
    }
  });

  it('7: a sync that withholds an address records it, drops and tells as before; a start inside the window after it never draws it', async () => {
    const r = await twoFigures();
    const told: unknown[] = [];
    const listener = new BroadcastChannel(OWNED_SYNC_CHANNEL);
    listener.onmessage = (e: MessageEvent) => told.push(e.data);
    try {
      const v = caseView();
      await waitFor(() => expect(v.result.current.get(headOf(0))).toMatchObject({ maskUrl: url('b') }), { timeout: 3000 });
      await waitFor(async () => expect(await readRecord()).toBeDefined());
      await settle();
      told.length = 0;
      figurePage(v.client);
      r.clients.getProductImages.mockResolvedValue(lists(false));
      await agedBy(11 * MIN);
      await act(() => v.client.refetchQueries({ queryKey: ['local', 'kept-images'] }));
      await waitFor(() => expect(v.result.current.get(headOf(0))?.maskUrl).toBeUndefined());
      await waitFor(() => expect(told).toEqual(['synced']));
      expect(v.client.getQueryData(['local', 'image', headOf(0)])).toBeUndefined();
      expect(await withheldAddresses(storage)).toEqual(new Set([url('b')]));
      await waitFor(async () => expect(await readRecord()).toBeDefined());
      v.unmount();
      // a start inside the window: no sync, and the withheld mask is neither answered nor drawn
      const next = caseView();
      await waitFor(() => expect(next.result.current.size).toBe(2));
      await quiet();
      expect(r.clients.getProductImages).toHaveBeenCalledTimes(2);
      expect(next.result.current.get(headOf(0))?.maskUrl).toBeUndefined();
      expect((await keptImages([headOf(0)], storage)).get(headOf(0))?.maskUrl).toBeUndefined();
    } finally {
      listener.close();
    }
  });

  it('9: a record written by document A lets a document B started after it skip its sync; A\'s quiet sync leaves B\'s answer standing', async () => {
    const r = await twoFigures();
    const a = caseView();
    await waitFor(() => expect(a.result.current.get(headOf(0))).toMatchObject({ maskUrl: url('b') }), { timeout: 3000 });
    await waitFor(async () => expect(await readRecord()).toBeDefined());
    const b = caseView();
    await waitFor(() => expect(b.result.current.size).toBe(2));
    await quiet();
    expect(r.clients.getProductImages).toHaveBeenCalledTimes(1);
    figurePage(b.client);
    const shown = b.result.current;
    await agedBy(11 * MIN);
    await act(() => a.client.refetchQueries({ queryKey: ['local', 'kept-images'] }));
    await quiet();
    expect(r.clients.getProductImages).toHaveBeenCalledTimes(2);
    expect(b.result.current).toBe(shown);
    // B's figure page, which may name what the coordinator now withholds, is asked again (dropped: no view shows it)
    expect(b.client.getQueryData(['local', 'image', headOf(0)])).toBeUndefined();
    expect(b.client.getQueryCache().findAll({ queryKey: ['local', 'kept-images'] }).every((q) => !q.state.isInvalidated)).toBe(true);
  });
});

// A sync stopped part way, a record over fewer lists, the staleTime half of the age rule, and what a start from the record
// still owes (its recheck, its fill), at their own times.
describe('what a start from the record still owes, and what writes no record', () => {
  const calls = (r: LocalRig) => r.clients.getProductImages.mock.calls.length;

  it('5: a first sync whose case view goes away during the byte fetches (every list written early) writes no record', async () => {
    const r = await twoFigures();
    let releaseBytes!: () => void;
    const gate = new Promise<void>((res) => (releaseBytes = res));
    storage = fakeCaches(async () => {
      await gate;
      return new Response('img');
    });
    vi.stubGlobal('caches', storage);
    vi.stubGlobal('fetch', storage.fetch);
    const v = caseView();
    await waitFor(() => expect(calls(r)).toBe(1));
    await waitFor(() => expect(storage.stores.get(IMAGE_LISTS_CACHE)?.size ?? 0).toBe(2));
    await settle();
    v.unmount();
    releaseBytes();
    await quiet();
    expect(await readRecord()).toBeUndefined();
  });

  it('6: a quiet sync whose lists come slowly never draws the case again: one answer object throughout, never partial', async () => {
    const r = await twoFigures();
    const v = caseView();
    await waitFor(() => expect(v.result.current.get(headOf(0))).toMatchObject({ maskUrl: url('b') }), { timeout: 3000 });
    await waitFor(async () => expect(await readRecord()).toBeDefined());
    await quiet();
    const before = v.result.current;
    // the lists take long enough for the sync to draw what it kept (KEPT_SHOWN_EVERY_MS) before they come
    r.clients.getProductImages.mockImplementation(async () => {
      await new Promise((res) => setTimeout(res, 300));
      return lists();
    });
    await agedBy(11 * MIN);
    await act(() => v.client.refetchQueries({ queryKey: ['local', 'kept-images'] }));
    await quiet();
    expect(calls(r)).toBe(2);
    expect(v.answers.slice(v.answers.indexOf(before))).toEqual([before]);
    expect(imagesComplete(v.result.current)).toBe(true);
  });

  it('10: an answer given out of reach, then the same answer from the sync the reach brought, is no longer due: the next reach asks nothing', async () => {
    const r = await twoFigures();
    await firstSync();
    await agedBy(11 * MIN);
    await lose(r);
    const v = caseView();
    await waitFor(() => expect(v.result.current.size).toBe(2));
    const offline = v.result.current;
    await reach(r);
    await waitFor(() => expect(calls(r)).toBe(2));
    await quiet();
    // the same pictures: the answer object is kept, and stands as synced now
    expect(v.result.current).toBe(offline);
    const reads: string[] = [];
    const open = storage.open.bind(storage);
    storage.open = async (name: string) => {
      reads.push(name);
      return open(name);
    };
    await lose(r);
    await reach(r);
    await quiet();
    expect(calls(r)).toBe(2);
    // not due: no run at all (a run would read the record, then the kept lists)
    expect(reads.filter((n) => n === IMAGE_SYNC_CACHE)).toEqual([]);
  });

  it('4: a record over FEWER lists than the device now holds is due', async () => {
    const r = await twoFigures();
    await firstSync();
    await rewrite({ lists: 1 });
    caseView();
    await waitFor(() => expect(calls(r)).toBe(2));
  });

  it('2 (F4, staleTime): an answer given from a 9-min-old record is stale once the record is 10 min old: a remount then syncs', async () => {
    const r = await twoFigures();
    await firstSync();
    await agedBy(9 * MIN);
    const client = appClient();
    const v = caseView(client);
    await waitFor(() => expect(v.result.current.size).toBe(2));
    await quiet();
    expect(calls(r)).toBe(1);
    v.unmount();
    const t = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => t + 2 * MIN);
    const again = caseView(client);
    await waitFor(() => expect(again.result.current.size).toBe(2));
    await quiet();
    expect(calls(r)).toBe(2);
  });

  it('1: a start inside the window over a figure with no list still owes its listless recheck, of that figure alone', async () => {
    const r = await localRig();
    r.clients.getProductImages.mockResolvedValue(
      create(GetProductImagesResponseSchema, { products: [{ headId: headOf(0), images: [{ derivativeId: 'a'.repeat(64), primary: true, url: url('a'), width: 600, height: 800 }] }] }),
    );
    await seedFigures(r, [{ title: 'One' }, { title: 'Two' }]);
    const f = caseView();
    await waitFor(() => expect(f.result.current.get(headOf(0))?.url).toBe(url('a')), { timeout: 3000 });
    await waitFor(async () => expect(await readRecord()).toBeDefined());
    f.unmount();
    const v = caseView();
    await waitFor(() => expect(v.result.current.size).toBe(1));
    await quiet();
    expect(calls(r)).toBe(1);
    const t = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => t + 11 * MIN);
    r.clock.advance(11 * MIN);
    await act(() => r.engine.trigger('manual'));
    await quiet();
    const asked = r.clients.getProductImages.mock.calls.slice(1).map((c) => (c[0] as { headIds: string[] }).headIds);
    expect(asked).toContainEqual([headOf(1)]);
  });

  it('1: a start inside the window over an image not made yet (404) owes its fill at the recorded sync + ABSENT_RECHECK_MS', async () => {
    const r = await twoFigures();
    let made = false;
    const network = async (req: Request) => (req.url === url('c') && !made ? new Response('nope', { status: 404 }) : new Response('img'));
    storage = fakeCaches(network);
    vi.stubGlobal('caches', storage);
    vi.stubGlobal('fetch', storage.fetch);
    const first = caseView();
    await waitFor(() => expect(first.result.current.get(headOf(0))?.url).toBe(url('a')), { timeout: 3000 });
    await waitFor(async () => expect(await readRecord()).toBeDefined());
    first.unmount();
    await agedBy(5 * MIN);
    // a new document: a new CacheStorage object over the same caches, so no in-memory 404 wait carries over
    const old = storage;
    storage = fakeCaches(network);
    for (const [name, store] of old.stores) {
      const c = await storage.open(name);
      for (const [key, res] of store) await c.put(key, res.clone());
    }
    vi.stubGlobal('caches', storage);
    vi.stubGlobal('fetch', storage.fetch);
    const next = caseView();
    await waitFor(() => expect(next.result.current.size).toBe(1));
    await quiet();
    expect(calls(r)).toBe(1);
    made = true;
    const before = storage.added.filter((q) => q.url === url('c')).length;
    const t = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => t + 5 * MIN + 5000);
    r.clock.advance(5 * MIN + 5000);
    await act(() => r.engine.trigger('manual'));
    await quiet();
    await waitFor(() => expect(storage.added.filter((q) => q.url === url('c')).length).toBeGreaterThan(before), { timeout: 2000 });
  });
});
