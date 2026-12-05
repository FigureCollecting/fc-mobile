// SHOWC-U6a F1: a tab still showing account A while another tab signs A out (the challenger's H0 H1 R1 O1 O2 C1). The
// other tab's sign-out and a later signed-out start are the policy calls AuthSession makes (prev = the recorded owner):
// the sign-out ('user-a' -> null), a start (null -> null). The stale tab is the page localRig publishes, its session
// noting the device's epoch when it was made, as AuthSession does at its start (src/local/accountWrites.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/preact';
import { create } from '@bufbuild/protobuf';
import { GetProductImagesResponseSchema, type ProductImage } from '@figurecollecting/fc-api-contract';
import { setFetchOrder, useCollectionImages } from '../useCollectionImages';
import { useOnlineStatus } from '../useOnlineStatus';
import { localRig, queryWrapper } from '../../local/__tests__/localHarness';
import { seedFigures } from '../../local/__tests__/seedFigures';
import { localSession } from '../../local/session';
import { headOf } from '../../sync/__tests__/engineSupport';
import { fakeCaches, type FakeCaches } from '../../test/fakeCaches';
import { BROWSED_MEDIA_CACHE, IMAGE_LISTS_CACHE, OWNED_MEDIA_CACHE, WITHHELD_CACHE, keepListless, rememberImages, type CachedImage } from '../../media/keptImages';
import { applyAccountCachePolicy } from '../../media/accountImages';
import { markAccountWrites } from '../../local/accountWrites';
import { AuthRequiredError } from '../../auth/errors';

const D = 'https://images.figurecollecting.com/d';
const url = (c: string) => `${D}/${c.repeat(64)}`;
const CACHES = [OWNED_MEDIA_CACHE, IMAGE_LISTS_CACHE, BROWSED_MEDIA_CACHE, WITHHELD_CACHE];
let storage: FakeCaches;
const left = () => Object.fromEntries(CACHES.map((n) => [n, storage.stores.get(n)?.size ?? 0]));
const total = () => CACHES.reduce((n, c) => n + (storage.stores.get(c)?.size ?? 0), 0);
const device = () => ({ caches: storage as CacheStorage, localStorage });
const otherTabSignsOut = () => applyAccountCachePolicy('user-a', null, device());
const signedOutStart = () => applyAccountCachePolicy(null, null, device());
const settle = () => new Promise((res) => setTimeout(res, 200));
const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};
const answerA = () =>
  create(GetProductImagesResponseSchema, {
    products: [{ headId: headOf(0), images: [{ derivativeId: 'a'.repeat(64), primary: true, url: url('a'), width: 600, height: 800 }] }],
  });
/** What a signed-out holder leaves and keeps over a signed-out start: a picture an <img> showed, a search. */
async function signedOutHolderUses(): Promise<void> {
  await (await storage.open(BROWSED_MEDIA_CACHE)).put(url('c'), new Response('public bytes'));
  localStorage.setItem('fc-recent-searches', JSON.stringify(['typed signed out']));
  await signedOutStart();
  expect(left()[BROWSED_MEDIA_CACHE]).toBe(1);
}
const holderKept = () => {
  expect(left()[BROWSED_MEDIA_CACHE]).toBe(1);
  expect(localStorage.getItem('fc-recent-searches')).toBe('["typed signed out"]');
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

describe('a tab still showing A after another tab signed A out', () => {
  it('H0: its sync started after the sign-out keeps nothing, and the next signed-out start finds nothing', async () => {
    const r = await localRig();
    r.clients.getProductImages.mockResolvedValue(answerA());
    await seedFigures(r, [{ title: 'Owned' }]);
    await otherTabSignsOut();
    const { result } = renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
    await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalled());
    await settle();
    expect(result.current.size).toBe(0);
    expect(total()).toBe(0);
    await signedOutStart();
    expect(total()).toBe(0);
  });

  it('H1: its sync under way at the sign-out keeps nothing once the lists arrive', async () => {
    const r = await localRig();
    const lists = deferred<ReturnType<typeof answerA>>();
    r.clients.getProductImages.mockReturnValue(lists.promise);
    await seedFigures(r, [{ title: 'Owned' }]);
    const { result } = renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
    await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalled());
    await otherTabSignsOut();
    lists.resolve(answerA());
    await settle();
    expect(result.current.has(headOf(0))).toBe(false);
    expect(total()).toBe(0);
    for (let i = 0; i < 3; i++) await signedOutStart();
    expect(total()).toBe(0);
  });

  it('R1: its listless recheck under way at the sign-out keeps nothing once the lists arrive', async () => {
    await localRig();
    const lists = deferred<Map<string, ProductImage[]>>();
    const run = keepListless(['h0'], () => lists.promise, { storage });
    await new Promise((res) => setTimeout(res, 20));
    await otherTabSignsOut();
    lists.resolve(new Map([['h0', [{ derivativeId: 'b'.repeat(64), primary: true, url: url('b'), width: 1, height: 1 } as unknown as ProductImage]]]));
    await expect(run).rejects.toMatchObject({ name: 'StaleAccountWriteError' });
    expect(total()).toBe(0);
    for (let i = 0; i < 3; i++) await signedOutStart();
    expect(total()).toBe(0);
  });

  it('X1: its sync under way at the sign-out, its session signed out meanwhile (a token request), keeps nothing', async () => {
    const r = await localRig();
    const lists = deferred<ReturnType<typeof answerA>>();
    r.clients.getProductImages.mockReturnValue(lists.promise);
    await seedFigures(r, [{ title: 'Owned' }]);
    renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
    await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalled());
    await otherTabSignsOut();
    // AuthSession.requireSub finds no current account: its sub turns undefined, its status signed-out
    r.status.value = 'signed-out';
    lists.resolve(answerA());
    await settle();
    expect(total()).toBe(0);
    for (let i = 0; i < 3; i++) await signedOutStart();
    expect(total()).toBe(0);
  });

  it('R1s: its listless recheck under way, its session signed out meanwhile, keeps nothing', async () => {
    const r = await localRig();
    const lists = deferred<Map<string, ProductImage[]>>();
    const run = keepListless(['h0'], () => lists.promise, { storage });
    await new Promise((res) => setTimeout(res, 20));
    await otherTabSignsOut();
    r.status.value = 'signed-out';
    lists.resolve(new Map([['h0', [{ derivativeId: 'b'.repeat(64), primary: true, url: url('b'), width: 1, height: 1 } as unknown as ProductImage]]]));
    await expect(run).rejects.toMatchObject({ name: 'StaleAccountWriteError' });
    for (let i = 0; i < 3; i++) await signedOutStart();
    expect(total()).toBe(0);
  });

  it('O1: offline, it writes nothing and marks nothing: the signed-out holder keeps its browsed picture and search', async () => {
    await otherTabSignsOut();
    await signedOutHolderUses();
    renderHook(() => useOnlineStatus());
    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    try {
      const r = await localRig();
      await seedFigures(r, [{ title: 'Owned' }]);
      renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
      await settle();
    } finally {
      act(() => {
        window.dispatchEvent(new Event('online'));
      });
    }
    expect(localStorage.getItem('fc-account-writes')).toBeNull();
    await signedOutStart();
    holderKept();
  });

  it('O2: online, its sync refused a token writes nothing and marks nothing: the signed-out holder keeps them', async () => {
    await otherTabSignsOut();
    await signedOutHolderUses();
    const r = await localRig();
    r.clients.getProductImages.mockRejectedValue(new AuthRequiredError('signed_out'));
    await seedFigures(r, [{ title: 'Owned' }]);
    renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
    await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalled());
    await settle();
    expect(localStorage.getItem('fc-account-writes')).toBeNull();
    await signedOutStart();
    holderKept();
  });
});

describe('a signed-out start on a phone a page of A wrote on', () => {
  it('C1: a clear that fails half way keeps the mark, so the next start clears what is left', async () => {
    await otherTabSignsOut();
    markAccountWrites('user-a');
    const list: CachedImage[] = [{ url: url('a'), width: 1, height: 1, role: 'gallery', primary: true }];
    await rememberImages(headOf(0), list, storage);
    await (await storage.open(OWNED_MEDIA_CACHE)).put(url('a'), new Response('a-bytes'));
    const del = storage.delete.bind(storage);
    let refuse = true;
    storage.delete = async (name: string) => {
      if (refuse && name === OWNED_MEDIA_CACHE) {
        refuse = false;
        throw new DOMException('refused', 'UnknownError');
      }
      return del(name);
    };
    await expect(signedOutStart()).rejects.toMatchObject({ name: 'UnknownError' });
    expect(localStorage.getItem('fc-account-writes')).toBe('user-a');
    await signedOutStart();
    expect(total()).toBe(0);
    expect(localStorage.getItem('fc-account-writes')).toBeNull();
  });
});
