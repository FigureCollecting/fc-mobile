import { describe, expect, it, vi } from 'vitest';
import { markAccountWrites } from '../../local/accountWrites';
import { IDBFactory } from 'fake-indexeddb';
import { fakeCaches } from '../../test/fakeCaches';
import { ACCOUNT_IMAGE_CACHES, ACCOUNT_LOCAL_KEYS, applyAccountCachePolicy, dropImageBytes, forgetAccountImages } from '../accountImages';
import { BROWSED_MEDIA_CACHE, IMAGE_LISTS_CACHE, IMAGE_SYNC_CACHE, OWNED_MEDIA_CACHE, SIZED_MEDIA_CACHE } from '../keptImages';
import { ACCOUNT_GENERATION_CACHE } from '../../sw/accountGeneration';
import { CASE_PREFS_KEY, readCasePrefs } from '../../components/display/casePrefs';

// IMG-FRESH-PERSIST F1: the record of the last completed sync is the account's, and goes with its image caches.
describe('the record of the last completed sync', () => {
  it('is one of the account image caches, so a sign-out and an account switch delete it', async () => {
    expect(ACCOUNT_IMAGE_CACHES).toContain(IMAGE_SYNC_CACHE);
    const storage = fakeCaches();
    await (await storage.open(IMAGE_SYNC_CACHE)).put('http://localhost:3000/__fc/image-sync', new Response('{}'));
    await applyAccountCachePolicy('a', 'b', { caches: storage });
    expect(await storage.has(IMAGE_SYNC_CACHE)).toBe(false);
    await (await storage.open(IMAGE_SYNC_CACHE)).put('http://localhost:3000/__fc/image-sync', new Response('{}'));
    await applyAccountCachePolicy('a', null, { caches: storage });
    expect(await storage.has(IMAGE_SYNC_CACHE)).toBe(false);
  });
});

// ACCT-SWITCH A9: the ids of the last account's figures the do-not-fit chip was dismissed for are that account's
describe('the case look on a shared device', () => {
  const look = { pattern: 'ikea-detolf', ceilingMm: 2400, tabOrder: ['refine', 'info', 'view'], clearanceMm: 10, showEstimated: true, wall: 'seafoam' };
  it('an account change keeps the device’s look and forgets the dismissed misfits (figure ids of the last account)', async () => {
    const local = window.localStorage;
    local.setItem(CASE_PREFS_KEY, JSON.stringify({ ...look, misfitsDismissed: ['head-of-a-1', 'head-of-a-2'] }));
    await applyAccountCachePolicy('a', 'b', { localStorage: local });
    const kept = JSON.parse(local.getItem(CASE_PREFS_KEY)!) as Record<string, unknown>;
    expect({ ...kept, misfitsDismissed: kept.misfitsDismissed ?? [] }).toEqual({ ...look, misfitsDismissed: [] });
    expect(readCasePrefs().misfitsDismissed).toEqual([]);
    local.removeItem(CASE_PREFS_KEY);
  });

  it('a sign-out forgets them too; the same account again keeps them; unreadable or absent prefs are left as they are', async () => {
    const local = window.localStorage;
    local.setItem(CASE_PREFS_KEY, JSON.stringify({ ...look, misfitsDismissed: ['head-of-a-1'] }));
    await applyAccountCachePolicy('a', 'a', { localStorage: local });
    expect(readCasePrefs().misfitsDismissed).toEqual(['head-of-a-1']);
    await applyAccountCachePolicy('a', null, { localStorage: local });
    expect(readCasePrefs().misfitsDismissed).toEqual([]);
    local.setItem(CASE_PREFS_KEY, 'not json');
    await applyAccountCachePolicy('a', 'b', { localStorage: local });
    expect(local.getItem(CASE_PREFS_KEY)).toBe('not json');
    local.removeItem(CASE_PREFS_KEY);
    await applyAccountCachePolicy('a', 'b', { localStorage: local });
    expect(local.getItem(CASE_PREFS_KEY)).toBeNull();
  });
});

const settle = <T>(req: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

async function makeExpiryDb(factory: IDBFactory, rows: { url: string; cacheName: string }[] | undefined): Promise<void> {
  const req = factory.open('workbox-expiration', 1);
  req.onupgradeneeded = () => {
    if (rows === undefined) return;
    const store = req.result.createObjectStore('cache-entries', { keyPath: 'id' });
    store.createIndex('cacheName', 'cacheName', { unique: false });
  };
  const db = await settle(req);
  if (rows !== undefined) {
    const tx = db.transaction('cache-entries', 'readwrite');
    for (const r of rows) tx.objectStore('cache-entries').put({ id: `${r.cacheName}|${r.url}`, timestamp: 1, ...r });
    await new Promise((resolve) => (tx.oncomplete = resolve));
  }
  db.close();
}

describe('applyAccountCachePolicy', () => {
  // The browsed cache: the one a signed-out page fills too (the worker keeps what an <img> showed).
  const filled = async () => {
    const storage = fakeCaches();
    await (await storage.open(BROWSED_MEDIA_CACHE)).put('https://x.test/a', new Response('a'));
    return storage;
  };
  it.each([
    ['the same account again', 'a', 'a', true],
    ['another account', 'a', 'b', false],
    ['an account where none was recorded', undefined, 'a', false],
    ['a sign-out', 'a', null, false],
    ['a signed-out start with none recorded', undefined, null, false],
    ['a signed-out start on a phone recorded as nobody’s', null, null, true],
    ['an account signing in on a phone recorded as nobody’s', null, 'a', false],
  ] as const)('%s: kept %s', async (_name, prev, next, kept) => {
    const storage = await filled();
    await applyAccountCachePolicy(prev, next, { caches: storage });
    expect(storage.stores.has(BROWSED_MEDIA_CACHE)).toBe(kept);
  });

  describe('a signed-out start on a phone recorded as nobody’s (F1: a tab of the last account may have written since)', () => {
    it('forgets everything, the mark too, when a page showing an account marked the device', async () => {
      const storage = await filled();
      await (await storage.open(OWNED_MEDIA_CACHE)).put('https://x.test/kept', new Response('k'));
      localStorage.setItem('fc-recent-searches', '["a"]');
      markAccountWrites('a');
      await applyAccountCachePolicy(null, null, { caches: storage, localStorage });
      expect([localStorage.getItem('fc-recent-searches'), localStorage.getItem('fc-account-writes')]).toEqual([null, null]);
      // only the device's account generation, moved on (ACCT-SWITCH)
      expect([...storage.stores.keys()]).toEqual([ACCOUNT_GENERATION_CACHE]);
      // Forgotten with it: the next signed-out start keeps what a signed-out page then leaves.
      const again = await filled();
      await applyAccountCachePolicy(null, null, { caches: again, localStorage });
      expect(again.stores.get(BROWSED_MEDIA_CACHE)?.size).toBe(1);
    });

    it('keeps what a signed-out page left, with no mark: browsed pictures, kept caches, searches', async () => {
      const storage = await filled();
      await (await storage.open(IMAGE_LISTS_CACHE)).put('https://x.test/list', new Response('l'));
      localStorage.setItem('fc-recent-searches', '["a"]');
      markAccountWrites(undefined);
      await applyAccountCachePolicy(null, null, { caches: storage, localStorage });
      await applyAccountCachePolicy(null, null, {});
      expect([...storage.stores.keys()].sort()).toEqual([BROWSED_MEDIA_CACHE, IMAGE_LISTS_CACHE]);
      expect(localStorage.getItem('fc-recent-searches')).toBe('["a"]');
    });

    it('a mark that cannot be written leaves nothing thrown', () => {
      const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('full', 'QuotaExceededError');
      });
      try {
        expect(() => markAccountWrites('a')).not.toThrow();
      } finally {
        set.mockRestore();
      }
    });
  });
});

describe('forgetAccountImages', () => {
  it('deletes exactly the account image caches, never the precache or another cache', async () => {
    const storage = fakeCaches();
    for (const name of [...ACCOUNT_IMAGE_CACHES, 'workbox-precache-v2-x', 'other']) await (await storage.open(name)).put(`https://x.test/${name}`, new Response('b'));
    await forgetAccountImages({ caches: storage });
    expect([...storage.stores.keys()].sort()).toEqual([ACCOUNT_GENERATION_CACHE, 'other', 'workbox-precache-v2-x']);
  });

  it('removes the recent searches from localStorage and nothing else there', async () => {
    localStorage.setItem('fc-recent-searches', '["a"]');
    localStorage.setItem('fc-theme', 'light');
    localStorage.setItem('fc-case-prefs', '{}');
    await forgetAccountImages({ localStorage });
    expect(localStorage.getItem('fc-recent-searches')).toBeNull();
    expect([localStorage.getItem('fc-theme'), localStorage.getItem('fc-case-prefs')]).toEqual(['light', '{}']);
    expect(ACCOUNT_LOCAL_KEYS).toEqual(['fc-recent-searches', 'fc-account-writes']);
  });

  it('to make room on a full disk, drops every cache of image bytes, copies too, and keeps the lists and records', async () => {
    const storage = fakeCaches();
    for (const name of ACCOUNT_IMAGE_CACHES) await (await storage.open(name)).put(`https://x.test/${name}`, new Response('b'));
    await dropImageBytes(storage);
    expect([...storage.stores.keys()]).toEqual(ACCOUNT_IMAGE_CACHES.filter((name) => ![OWNED_MEDIA_CACHE, BROWSED_MEDIA_CACHE, SIZED_MEDIA_CACHE].includes(name)));
    expect(ACCOUNT_IMAGE_CACHES).toContain(SIZED_MEDIA_CACHE);
  });

  it('removes only the expiry rows of the worker’s two caches of shown pictures', async () => {
    const factory = new IDBFactory();
    await makeExpiryDb(factory, [
      { url: 'https://images.test/d/a', cacheName: BROWSED_MEDIA_CACHE },
      { url: 'https://images.test/d/a/512', cacheName: SIZED_MEDIA_CACHE },
      { url: 'https://x.test/keep', cacheName: 'other' },
    ]);
    await forgetAccountImages({ indexedDB: factory });
    const db = await settle(factory.open('workbox-expiration'));
    const left = await settle(db.transaction('cache-entries').objectStore('cache-entries').getAll());
    db.close();
    expect(left.map((r: { url: string }) => r.url)).toEqual(['https://x.test/keep']);
  });

  it('leaves an expiry book with no rows store alone, and does nothing with no CacheStorage or IndexedDB', async () => {
    const factory = new IDBFactory();
    await makeExpiryDb(factory, undefined);
    await expect(forgetAccountImages({ indexedDB: factory })).resolves.toBeUndefined();
    await expect(forgetAccountImages({})).resolves.toBeUndefined();
    expect((await factory.databases()).map((d) => d.name)).toEqual(['workbox-expiration']);
  });

  it('rejects when the expiry book cannot be opened or a cache cannot be deleted', async () => {
    const req: { onerror?: (event: Event) => void; error: DOMException } = { error: new DOMException('denied', 'UnknownError') };
    const refusing = {
      open: () => {
        queueMicrotask(() => req.onerror?.(new Event('error')));
        return req;
      },
    } as unknown as IDBFactory;
    await expect(forgetAccountImages({ indexedDB: refusing })).rejects.toMatchObject({ name: 'UnknownError' });
    const storage = fakeCaches();
    storage.delete = () => Promise.reject(new DOMException('quota', 'UnknownError'));
    await expect(forgetAccountImages({ caches: storage })).rejects.toMatchObject({ name: 'UnknownError' });
  });
});
