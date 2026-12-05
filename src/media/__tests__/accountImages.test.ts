import { describe, expect, it } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { fakeCaches } from '../../test/fakeCaches';
import { ACCOUNT_IMAGE_CACHES, ACCOUNT_LOCAL_KEYS, applyAccountCachePolicy, forgetAccountImages } from '../accountImages';
import { BROWSED_MEDIA_CACHE } from '../keptImages';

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
  const filled = async () => {
    const storage = fakeCaches();
    await (await storage.open(ACCOUNT_IMAGE_CACHES[0]!)).put('https://x.test/a', new Response('a'));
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
    expect(storage.stores.has(ACCOUNT_IMAGE_CACHES[0]!)).toBe(kept);
  });
});

describe('forgetAccountImages', () => {
  it('deletes exactly the account image caches, never the precache or another cache', async () => {
    const storage = fakeCaches();
    for (const name of [...ACCOUNT_IMAGE_CACHES, 'workbox-precache-v2-x', 'other']) await (await storage.open(name)).put(`https://x.test/${name}`, new Response('b'));
    await forgetAccountImages({ caches: storage });
    expect([...storage.stores.keys()].sort()).toEqual(['other', 'workbox-precache-v2-x']);
  });

  it('removes the recent searches from localStorage and nothing else there', async () => {
    localStorage.setItem('fc-recent-searches', '["a"]');
    localStorage.setItem('fc-theme', 'light');
    localStorage.setItem('fc-case-prefs', '{}');
    await forgetAccountImages({ localStorage });
    expect(localStorage.getItem('fc-recent-searches')).toBeNull();
    expect([localStorage.getItem('fc-theme'), localStorage.getItem('fc-case-prefs')]).toEqual(['light', '{}']);
    expect(ACCOUNT_LOCAL_KEYS).toEqual(['fc-recent-searches']);
  });

  it('removes only the browsed cache’s expiry rows', async () => {
    const factory = new IDBFactory();
    await makeExpiryDb(factory, [
      { url: 'https://images.test/d/a', cacheName: BROWSED_MEDIA_CACHE },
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
