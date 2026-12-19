// SHOWC-U6a: the image caches are one per device, not one per account. A second account signing in on
// the device, after a sign-out or over an expired session, must find nothing of the first account's
// images: no kept list, no kept or browsed bytes, no withheld record, no address in the worker's
// expiry book. The same account signing in again keeps them, and nothing per account or per device
// outside the image caches (the outbox, the shell's precache) is touched.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { fakeCaches, type FakeCaches } from '../../test/fakeCaches';
import {
  BROWSED_MEDIA_CACHE,
  IMAGE_LISTS_CACHE,
  OWNED_MEDIA_CACHE,
  WITHHELD_CACHE,
  holdKeptImages,
  keptImage,
  recallImages,
  rememberImages,
  withheldAddresses,
  withheldKey,
} from '../../media/keptImages';
import type { LocalDb } from '../../storage/localDb';
import { ACCOUNT_IMAGE_CACHES } from '../../media/accountImages';
import { ACCOUNT_GENERATION_CACHE, readAccountGeneration } from '../../sw/accountGeneration';
import { RECENT_SEARCHES_KEY } from '../../local/recentSearches';
import { ACCOUNT_WRITES_KEY } from '../../local/accountWrites';
import { localSession, type LocalSession } from '../../local/session';
import { localRig, queryWrapper } from '../../local/__tests__/localHarness';
import { useSearch } from '../../hooks/useSearch';
import { act, renderHook } from '@testing-library/preact';
import type { AuthSession } from '../session';
import { AuthStore } from '../store';
import { SUB_A, SUB_B } from './fakes';
import { World, compareInit, compareUrl } from './world';

const TEN_MIN = 600_000;

/** The sign-in server's cancel address, whose next is its end-session. */
const leavesForSignOut = (href: string): boolean => {
  const url = new URL(href);
  return url.pathname === '/flows/-/cancel/' && (url.searchParams.get('next') ?? '').startsWith('/application/o/fc-coordinator/end-session/?');
};
/** The tab as the page publishes it to its writers (src/local/publish.ts): its account and whether it may still write. */
const publishAs = (s: AuthSession) => {
  localSession.value = { sub: () => s.sub(), current: () => s.current() } as unknown as LocalSession;
};
const HEAD = 'head-a';
const A_IMAGE = 'https://images.figurecollecting.com/d/aaaa1111';
const A_MASK = 'https://images.figurecollecting.com/d/aaaa2222';
const A_BROWSED = 'https://images.figurecollecting.com/d/aaaa3333';
const A_WITHHELD = 'https://images.figurecollecting.com/d/aaaa4444';
const PRECACHE = 'workbox-precache-v2-https://app.test/';
const EXPIRY_DB = 'workbox-expiration';
const IMAGE_CACHES = [OWNED_MEDIA_CACHE, IMAGE_LISTS_CACHE, BROWSED_MEDIA_CACHE, WITHHELD_CACHE];

/** What account A's use leaves on the device: a kept list (thumbhash and colour in it), kept and browsed bytes, a withheld record. */
async function seedAccountImages(storage: CacheStorage): Promise<void> {
  await rememberImages(HEAD, [{ url: A_IMAGE, width: 600, height: 800, role: 'derivative', primary: true, maskUrl: A_MASK, dominantColor: '#aabbcc', thumbhash: 'AAAA' }], storage);
  const owned = await storage.open(OWNED_MEDIA_CACHE);
  await owned.put(A_IMAGE, new Response('a-image-bytes'));
  await owned.put(A_MASK, new Response('a-mask-bytes'));
  await (await storage.open(BROWSED_MEDIA_CACHE)).put(A_BROWSED, new Response('a-browsed-bytes'));
  await (await storage.open(WITHHELD_CACHE)).put(withheldKey(A_WITHHELD), new Response(''));
  await (await storage.open(PRECACHE)).put('https://app.test/index.html', new Response('<!doctype html>'));
}

/** The worker's expiry book for the browsed cache, as workbox-expiration 7 makes it (CacheTimestampsModel). */
async function seedExpiryBook(factory: IDBFactory, urls: readonly string[]): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = factory.open(EXPIRY_DB, 1);
    req.onupgradeneeded = () => {
      const store = req.result.createObjectStore('cache-entries', { keyPath: 'id' });
      store.createIndex('cacheName', 'cacheName', { unique: false });
      store.createIndex('timestamp', 'timestamp', { unique: false });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('cache-entries', 'readwrite');
    for (const url of urls) tx.objectStore('cache-entries').put({ id: `${BROWSED_MEDIA_CACHE}|${url}`, url, timestamp: 1, cacheName: BROWSED_MEDIA_CACHE });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

async function expiryBook(factory: IDBFactory): Promise<string[] | undefined> {
  if (!(await factory.databases()).some((d) => d.name === EXPIRY_DB)) return undefined;
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = factory.open(EXPIRY_DB);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    if (!db.objectStoreNames.contains('cache-entries')) return [];
    return await new Promise<string[]>((resolve, reject) => {
      const req = db.transaction('cache-entries').objectStore('cache-entries').getAll();
      req.onsuccess = () => resolve((req.result as { url: string }[]).map((e) => e.url));
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

/** Every image record and byte left in the image caches, by cache. */
function leftovers(storage: FakeCaches): Record<string, string[]> {
  return Object.fromEntries(IMAGE_CACHES.map((name) => [name, [...(storage.stores.get(name)?.keys() ?? [])]]));
}
const NOTHING = Object.fromEntries(IMAGE_CACHES.map((name) => [name, []]));

async function seedOutbox(db: LocalDb, sub: string): Promise<number> {
  return db.add('outbox', {
    sub,
    facet_key: 'holding/head-a/status',
    op: 'upsert',
    payload: '{"status":"owned"}',
    edit_version: 'v1',
    base_version: null,
    basis: '',
    state: 'PENDING',
    attempts: 0,
    created_at: 1,
  });
}

async function nothingOfA(world: World, storage: FakeCaches): Promise<void> {
  expect(leftovers(storage)).toEqual(NOTHING);
  expect(await recallImages(HEAD, storage)).toBeUndefined();
  expect(await keptImage(HEAD, storage)).toBeUndefined();
  expect(await withheldAddresses(storage)).toEqual(new Set());
  expect(await expiryBook(world.factory)).toEqual([]);
}

/** A device's localStorage, in memory. */
function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (k) => items.get(k) ?? null,
    key: (i) => [...items.keys()][i] ?? null,
    removeItem: (k) => void items.delete(k),
    setItem: (k, v) => void items.set(k, String(v)),
  };
}

/** A's recent searches, and the device's look (theme, case look), which are not private and stay. */
function seedDeviceStorage(local: Storage): void {
  local.setItem('fc-recent-searches', JSON.stringify(['a private search', 'rem 1/7']));
  local.setItem('fc-theme', 'light');
  local.setItem('fc-case-prefs', '{"look":"klingsbo"}');
}
const DEVICE_LOOK = { 'fc-theme': 'light', 'fc-case-prefs': '{"look":"klingsbo"}' };
/** What localStorage holds but the device's epoch (src/local/accountWrites.ts), which every clear moves on. */
const storedItems = (local: Storage): Record<string, string> =>
  Object.fromEntries(
    Array.from({ length: local.length }, (_, i) => local.key(i)!)
      .filter((k) => k !== 'fc-account-epoch')
      .map((k) => [k, local.getItem(k)!]),
  );

describe('SHOWC-U6a: recent searches on a shared device', () => {
  it('a sign-out, then B, leaves none of A’s recent searches and keeps the device’s look', async () => {
    const world = await World.create();
    const local = memoryStorage();
    const tab = world.tab({ caches: fakeCaches(), localStorage: local });
    await world.signIn(tab, SUB_A);
    seedDeviceStorage(local);
    await tab.signOut();
    expect(storedItems(local)).toEqual(DEVICE_LOOK);
    local.setItem('fc-recent-searches', '["written after the clear"]');
    await world.signIn(world.tab({ localStorage: local }), SUB_B);
    expect(storedItems(local)).toEqual(DEVICE_LOOK);
  });

  it('a switch over an expired session clears A’s recent searches before B is signed in; the same account keeps them', async () => {
    const world = await World.create();
    const local = memoryStorage();
    const tab = world.tab({ localStorage: local });
    await world.signIn(tab, SUB_A);
    seedDeviceStorage(local);
    world.idp.revokeAll(SUB_A);
    world.t += TEN_MIN;
    await expect(tab.fetch(compareUrl, compareInit())).rejects.toMatchObject({ reason: 'reauth' });
    await world.signIn(tab, SUB_A);
    expect(local.getItem('fc-recent-searches')).toBe(JSON.stringify(['a private search', 'rem 1/7']));

    world.idp.revokeAll(SUB_A);
    world.t += TEN_MIN;
    await expect(tab.fetch(compareUrl, compareInit())).rejects.toMatchObject({ reason: 'reauth' });
    await world.signIn(tab, SUB_B);
    expect(tab.sub()).toBe(SUB_B);
    expect(storedItems(local)).toEqual(DEVICE_LOOK);
  });
});

describe('SHOWC-U6a: account images on a shared device', () => {
  it('a sign-out leaves nothing of the account’s images, and the next account finds none', async () => {
    const world = await World.create();
    const storage = fakeCaches();
    const tab = world.tab({ caches: storage });
    await world.signIn(tab, SUB_A);
    await seedAccountImages(storage);
    await seedExpiryBook(world.factory, [A_BROWSED]);
    expect((await keptImage(HEAD, storage))?.url).toBe(A_IMAGE);

    await tab.signOut();
    // The page leaves for the sign-in server's sign-out: nothing this document held in memory outlives it.
    expect(leavesForSignOut(world.navigations.at(-1)!)).toBe(true);
    await nothingOfA(world, storage);
    expect(storage.stores.get(PRECACHE)?.size).toBe(1);

    const next = world.tab({ caches: storage });
    await world.signIn(next, SUB_B);
    expect(next.sub()).toBe(SUB_B);
    await nothingOfA(world, storage);
  });

  it('an account switch over an expired session clears before the new account is signed in', async () => {
    const world = await World.create();
    const storage = fakeCaches();
    const tab = world.tab({ caches: storage });
    await world.signIn(tab, SUB_A);
    await seedAccountImages(storage);
    await seedExpiryBook(world.factory, [A_BROWSED]);
    world.idp.revokeAll(SUB_A);
    world.t += TEN_MIN;
    await expect(tab.fetch(compareUrl, compareInit())).rejects.toMatchObject({ reason: 'reauth' });
    expect(tab.status.value).toBe('reauth-required');
    // Expiry alone is still A's session on A's device: A's offline images stay.
    expect(leftovers(storage)[OWNED_MEDIA_CACHE]).toHaveLength(2);

    const seenAtDelete: { sub: string | undefined; current: unknown }[] = [];
    const deleteCache = storage.delete.bind(storage);
    storage.delete = async (name: string) => {
      const db = await world.inspect();
      seenAtDelete.push({ sub: tab.sub(), current: await db.get('auth', 'current') });
      db.close();
      return deleteCache(name);
    };
    await world.signIn(tab, SUB_B);
    expect(tab.sub()).toBe(SUB_B);
    expect(tab.status.value).toBe('signed-in');
    await nothingOfA(world, storage);
    // Every delete ran while A was still the device's account: B made no call before the caches were empty.
    expect(seenAtDelete.length).toBeGreaterThan(0);
    for (const seen of seenAtDelete) expect(seen).toEqual({ sub: SUB_A, current: { sub: SUB_A } });
  });

  it('the same account signing in again keeps its images, and no sign-in or sign-out touches the outbox', async () => {
    const world = await World.create();
    const storage = fakeCaches();
    const tab = world.tab({ caches: storage });
    await world.signIn(tab, SUB_A);
    await seedAccountImages(storage);
    const db = await world.inspect();
    const outboxA = await seedOutbox(db, SUB_A);
    world.idp.revokeAll(SUB_A);
    world.t += TEN_MIN;
    await expect(tab.fetch(compareUrl, compareInit())).rejects.toMatchObject({ reason: 'reauth' });
    const before = leftovers(storage);

    await world.signIn(tab, SUB_A);
    expect(tab.status.value).toBe('signed-in');
    expect(leftovers(storage)).toEqual(before);
    expect((await keptImage(HEAD, storage))?.url).toBe(A_IMAGE);

    await tab.signOut();
    await world.signIn(world.tab({ caches: storage }), SUB_B);
    expect(await db.get('outbox', outboxA)).toMatchObject({ sub: SUB_A, state: 'PENDING' });
  });

  it('a device whose images predate this build is cleared at start, before the page is signed in', async () => {
    const world = await World.create();
    const storage = fakeCaches();
    const old = world.tab();
    await world.signIn(old, SUB_B);
    // An earlier build kept images with no record of whose they are (another account may have signed out unwiped).
    await seedAccountImages(storage);
    await seedExpiryBook(world.factory, [A_BROWSED]);
    const db = await world.inspect();
    await db.delete('auth', 'images');

    const tab = world.tab({ caches: storage });
    expect(await tab.start()).toBe('signed-in');
    await nothingOfA(world, storage);
    // Recorded now: a reload of the same account keeps what it fills from here on.
    await seedAccountImages(storage);
    expect(await world.tab({ caches: storage }).start()).toBe('signed-in');
    expect(leftovers(storage)[OWNED_MEDIA_CACHE]).toHaveLength(2);
  });

  it('a sign-in whose clear fails is refused, and the next sign-in clears', async () => {
    const world = await World.create();
    const storage = fakeCaches();
    const tab = world.tab({ caches: storage });
    await world.signIn(tab, SUB_A);
    await seedAccountImages(storage);
    world.idp.revokeAll(SUB_A);
    world.t += TEN_MIN;
    await expect(tab.fetch(compareUrl, compareInit())).rejects.toMatchObject({ reason: 'reauth' });

    const deleteCache = storage.delete.bind(storage);
    storage.delete = () => Promise.reject(new DOMException('quota', 'UnknownError'));
    await expect(world.signIn(tab, SUB_B)).rejects.toMatchObject({ code: 'storage' });
    expect(tab.sub()).not.toBe(SUB_B);
    expect(await (await world.inspect()).get('auth', 'current')).toEqual({ sub: SUB_A });

    storage.delete = deleteCache;
    await world.signIn(tab, SUB_B);
    expect(tab.sub()).toBe(SUB_B);
    expect(leftovers(storage)).toEqual(NOTHING);
  });

  it('a sign-out whose clear fails still signs out, and the next account’s sign-in clears', async () => {
    const world = await World.create();
    const storage = fakeCaches();
    const tab = world.tab({ caches: storage });
    await world.signIn(tab, SUB_A);
    await seedAccountImages(storage);
    const deleteCache = storage.delete.bind(storage);
    storage.delete = () => Promise.reject(new DOMException('quota', 'UnknownError'));
    await tab.signOut();
    expect(tab.status.value).toBe('signed-out');
    expect(leavesForSignOut(world.navigations.at(-1)!)).toBe(true);
    expect(leftovers(storage)[OWNED_MEDIA_CACHE]).toHaveLength(2);

    storage.delete = deleteCache;
    await world.signIn(world.tab({ caches: storage }), SUB_B);
    expect(leftovers(storage)).toEqual(NOTHING);
  });

  it('ACCT-SWITCH: the clear moves the worker’s account generation before it deletes any image cache; one it cannot move still clears', async () => {
    const world = await World.create();
    const storage = fakeCaches();
    const tab = world.tab({ caches: storage });
    await world.signIn(tab, SUB_A);
    await seedAccountImages(storage);
    const order: string[] = [];
    const before = await readAccountGeneration(storage);
    const open = storage.open.bind(storage);
    const deleteCache = storage.delete.bind(storage);
    storage.open = async (name: string) => {
      const cache = await open(name);
      if (name === ACCOUNT_GENERATION_CACHE) {
        const put = cache.put.bind(cache);
        cache.put = async (r, res) => {
          order.push('generation');
          return put(r, res);
        };
      }
      return cache;
    };
    storage.delete = async (name: string) => {
      order.push(`delete ${name}`);
      return deleteCache(name);
    };
    await tab.signOut();
    expect(order[0]).toBe('generation');
    expect(order.filter((o) => o.startsWith('delete'))).toHaveLength(ACCOUNT_IMAGE_CACHES.length);
    expect(await readAccountGeneration(storage)).not.toBe(before);

    storage.open = async (name: string) => (name === ACCOUNT_GENERATION_CACHE ? Promise.reject(new DOMException('quota', 'QuotaExceededError')) : open(name));
    const b = world.tab({ caches: storage });
    await world.signIn(b, SUB_B);
    await seedAccountImages(storage);
    await b.signOut();
    expect(leftovers(storage)).toEqual(NOTHING);
  });

  describe('a start whose clear fails, or that finds nobody signed in', () => {
    afterEach(() => {
      vi.unstubAllGlobals();
      holdKeptImages(false);
    });

    /** Account A signed in under an earlier build on a device account B used: B's pictures and searches stand, with no owner recorded. */
    async function aAfterB(): Promise<{ world: World; storage: FakeCaches; local: Storage }> {
      const world = await World.create();
      const storage = fakeCaches();
      const local = memoryStorage();
      await world.signIn(world.tab(), SUB_A);
      await (await world.inspect()).delete('auth', 'images');
      await seedAccountImages(storage);
      await seedExpiryBook(world.factory, [A_BROWSED]);
      seedDeviceStorage(local);
      // The screens read the page's own CacheStorage.
      vi.stubGlobal('caches', storage);
      return { world, storage, local };
    }

    it('starts the account signed in, with no screen answered by what the last account left, and the next start clears', async () => {
      const { world, storage, local } = await aAfterB();
      const deleteCache = storage.delete.bind(storage);
      storage.delete = () => Promise.reject(new DOMException('quota', 'UnknownError'));
      const tab = world.tab({ caches: storage, localStorage: local });
      expect(await tab.boot()).toBe('signed-in');
      expect(tab.sub()).toBe(SUB_A);
      // The pictures could not be deleted, so nothing reads them: the plate, as for a figure with no kept picture.
      expect(leftovers(storage)[OWNED_MEDIA_CACHE]).toHaveLength(2);
      expect(await keptImage(HEAD)).toBeUndefined();
      expect(await recallImages(HEAD)).toBeUndefined();
      expect(storedItems(local)).toEqual(DEVICE_LOOK);

      storage.delete = deleteCache;
      expect(await world.tab({ caches: storage, localStorage: local }).boot()).toBe('signed-in');
      await nothingOfA(world, storage);
      // Cleared: what the account keeps from here on is read again, and kept at the next start.
      await seedAccountImages(storage);
      expect((await keptImage(HEAD))?.url).toBe(A_IMAGE);
      expect(await world.tab({ caches: storage, localStorage: local }).boot()).toBe('signed-in');
      expect((await keptImage(HEAD))?.url).toBe(A_IMAGE);
    });

    it('a sign-in refused for its clear changes nothing of that, and one that clears ends it in the same page', async () => {
      const { world, storage } = await aAfterB();
      const deleteCache = storage.delete.bind(storage);
      storage.delete = () => Promise.reject(new DOMException('quota', 'UnknownError'));
      const tab = world.tab({ caches: storage });
      await tab.boot();
      await expect(world.signIn(tab, SUB_B)).rejects.toMatchObject({ code: 'storage' });
      expect(await keptImage(HEAD)).toBeUndefined();
      storage.delete = deleteCache;
      await world.signIn(tab, SUB_A);
      await nothingOfA(world, storage);
      await seedAccountImages(storage);
      expect((await keptImage(HEAD))?.url).toBe(A_IMAGE);
      // A's own pictures, its clear for B refused: still A's, and still read.
      storage.delete = () => Promise.reject(new DOMException('quota', 'UnknownError'));
      await expect(world.signIn(tab, SUB_B)).rejects.toMatchObject({ code: 'storage' });
      expect((await keptImage(HEAD))?.url).toBe(A_IMAGE);
    });

    it('keeps reading kept pictures when only the worker’s expiry book cannot be cleared', async () => {
      const { world, storage } = await aAfterB();
      const db = await world.inspect();
      const open = vi.spyOn(world.factory, 'open').mockImplementation((name, version) => {
        if (name === EXPIRY_DB) throw new DOMException('damaged', 'UnknownError');
        return IDBFactory.prototype.open.call(world.factory, name, version);
      });
      try {
        expect(await world.tab({ caches: storage }).boot()).toBe('signed-in');
      } finally {
        open.mockRestore();
      }
      expect(leftovers(storage)).toEqual(NOTHING);
      expect(await db.get('auth', 'images')).toBeUndefined();
      await seedAccountImages(storage);
      expect((await keptImage(HEAD))?.url).toBe(A_IMAGE);
    });

    it('a browser that refuses CacheStorage altogether still starts the account', async () => {
      const { world, storage } = await aAfterB();
      const refused = () => Promise.reject(new DOMException('The operation is insecure.', 'SecurityError'));
      storage.delete = refused;
      storage.has = refused;
      expect(await world.tab({ caches: storage }).boot()).toBe('signed-in');
      expect(await keptImage(HEAD)).toBeUndefined();
    });

    it('keeps the account in when the cleared caches’ owner cannot be recorded', async () => {
      const { world, storage } = await aAfterB();
      const record = vi.spyOn(AuthStore.prototype, 'setImagesOwner').mockRejectedValue(new DOMException('full', 'QuotaExceededError'));
      try {
        expect(await world.tab({ caches: storage }).boot()).toBe('signed-in');
      } finally {
        record.mockRestore();
      }
      await nothingOfA(world, storage);
    });

    it('a device already signed out when this build arrives is cleared at its first start', async () => {
      const world = await World.create();
      const storage = fakeCaches();
      const local = memoryStorage();
      await seedAccountImages(storage);
      await seedExpiryBook(world.factory, [A_BROWSED]);
      seedDeviceStorage(local);
      expect(await world.tab({ caches: storage, localStorage: local }).boot()).toBe('signed-out');
      expect(storedItems(local)).toEqual(DEVICE_LOOK);
      await nothingOfA(world, storage);
    });

    /** Tab 1 still shows A while tab 2 signs A out: tab 1 then writes as A (what `write` does). */
    async function lateWritesOfA(write: (storage: FakeCaches, local: Storage) => Promise<void>) {
      const world = await World.create();
      const storage = fakeCaches();
      const local = memoryStorage();
      await world.signIn(world.tab({ caches: storage, localStorage: local }), SUB_A);
      const tab2 = world.tab({ caches: storage, localStorage: local });
      expect(await tab2.boot()).toBe('signed-in');
      await tab2.signOut();
      await write(storage, local);
      return { world, storage, local };
    }
    /** The mark every writer of a page showing A sets first (useSearch, useCollectionImages: src/local/accountWrites.ts). */
    const markedByA = (local: Storage) => local.setItem(ACCOUNT_WRITES_KEY, SUB_A);
    const searchOfA = (local: Storage, q: string) => {
      markedByA(local);
      local.setItem(RECENT_SEARCHES_KEY, JSON.stringify([q]));
    };

    it('F1: a picture and a search a still-open tab of A keeps after the sign-out go at the next signed-out start', async () => {
      const { world, storage, local } = await lateWritesOfA(async (storage, local) => {
        await seedAccountImages(storage);
        searchOfA(local, 'A typed after tab 2 signed out');
      });
      expect(await world.tab({ caches: storage, localStorage: local }).boot()).toBe('signed-out');
      expect(leftovers(storage)).toEqual(NOTHING);
      expect(storedItems(local)).toEqual({});
      expect(await (await world.inspect()).get('auth', 'images')).toEqual({ sub: null });
    });

    it('F1: a sign-in and a sign-out tell the other pages, after the epoch moved on; a sign-in refused for its clear tells none', async () => {
      const world = await World.create();
      const storage = fakeCaches();
      const local = memoryStorage();
      const announce = vi.fn();
      const stale = world.tab({ caches: storage, localStorage: local });
      const tab = world.tab({ caches: storage, localStorage: local, announce });
      await world.signIn(tab, SUB_A);
      expect(announce).toHaveBeenCalledTimes(1);
      expect(await stale.start()).toBe('signed-in');
      expect(stale.current()).toBe(true);
      const told: boolean[] = [];
      announce.mockImplementation(() => told.push(stale.current()));
      await tab.signOut();
      expect(told).toEqual([false]);
      storage.delete = () => Promise.reject(new DOMException('quota', 'UnknownError'));
      const refused = world.tab({ caches: storage, localStorage: local, announce });
      await expect(world.signIn(refused, SUB_B)).rejects.toMatchObject({ code: 'storage' });
      expect(told).toHaveLength(1);
      // the page whose clear failed still writes for its account
      expect(refused.current()).toBe(true);
    });

    it('X3: a stale tab of A refuses its kept writes, also once a token request turned its session signed out', async () => {
      const world = await World.create();
      const storage = fakeCaches();
      const stale = world.tab({ caches: storage, localStorage });
      const tab = world.tab({ caches: storage, localStorage });
      await world.signIn(tab, SUB_A);
      expect(await stale.start()).toBe('signed-in');
      publishAs(stale);
      try {
        await tab.signOut();
        const write = () => rememberImages(HEAD, [{ url: A_IMAGE, width: 1, height: 1, role: 'gallery', primary: true }], storage);
        await expect(write()).rejects.toMatchObject({ name: 'StaleAccountWriteError' });
        // requireSub finds no current account: the stale tab's sub turns undefined, its status signed-out
        await expect(stale.accessToken()).rejects.toMatchObject({ name: 'AuthRequiredError' });
        expect(stale.sub()).toBeUndefined();
        await expect(write()).rejects.toMatchObject({ name: 'StaleAccountWriteError' });
        for (let i = 0; i < 3; i++) expect(await world.tab({ caches: storage, localStorage }).start()).toBe('signed-out');
        expect(leftovers(storage)).toEqual(NOTHING);
      } finally {
        localSession.value = undefined;
        localStorage.clear();
      }
    });

    it('a page that was signed out when it noted the epoch still writes its own after another page moved it on', async () => {
      const world = await World.create();
      const storage = fakeCaches();
      const page = world.tab({ caches: storage, localStorage });
      expect(await page.start()).toBe('signed-out');
      // the screens' session over a local store (useSearch reads it), with this tab's account and current() as publish.ts gives them
      const { session } = await localRig({ status: 'signed-out' });
      localSession.value = { ...session, sub: () => page.sub(), current: () => page.current() };
      try {
        // another page's signed-out start clears what a page of A marked: the epoch moves on, and nothing is announced
        localStorage.setItem(ACCOUNT_WRITES_KEY, SUB_A);
        expect(await world.tab({ caches: storage, localStorage }).start()).toBe('signed-out');
        const { result } = renderHook(() => useSearch(), { wrapper: queryWrapper() });
        act(() => result.current.saveRecentSearch('typed signed out'));
        expect(localStorage.getItem(RECENT_SEARCHES_KEY)).toBe('["typed signed out"]');
        await rememberImages(HEAD, [{ url: A_IMAGE, width: 1, height: 1, role: 'gallery', primary: true }], storage);
        expect(localStorage.getItem(ACCOUNT_WRITES_KEY)).toBeNull();
      } finally {
        localSession.value = undefined;
        localStorage.clear();
      }
    });

    it('F1: the mark of an account’s own writes never clears that account’s caches at its own starts', async () => {
      const world = await World.create();
      const storage = fakeCaches();
      const local = memoryStorage();
      await world.signIn(world.tab({ caches: storage, localStorage: local }), SUB_A);
      await seedAccountImages(storage);
      searchOfA(local, 'mine');
      for (let i = 0; i < 2; i++) expect(await world.tab({ caches: storage, localStorage: local }).boot()).toBe('signed-in');
      expect(leftovers(storage)[OWNED_MEDIA_CACHE]).toHaveLength(2);
      expect(local.getItem(RECENT_SEARCHES_KEY)).toBe('["mine"]');
    });

    it('F1: a search alone, saved by the still-open tab of A, goes at the next signed-out start', async () => {
      const { world, storage, local } = await lateWritesOfA(async (_storage, local) => searchOfA(local, 'A typed after tab 2 signed out'));
      expect(await world.tab({ caches: storage, localStorage: local }).boot()).toBe('signed-out');
      expect(local.getItem(RECENT_SEARCHES_KEY)).toBeNull();
    });

    it('F1: a picture alone, kept by a sync of the still-open tab of A, goes at the next signed-out start', async () => {
      const { world, storage, local } = await lateWritesOfA(async (storage, local) => {
        markedByA(local);
        await rememberImages(HEAD, [{ url: A_IMAGE, width: 600, height: 800, role: 'derivative', primary: true }], storage);
      });
      expect(await world.tab({ caches: storage, localStorage: local }).boot()).toBe('signed-out');
      expect(leftovers(storage)).toEqual(NOTHING);
      expect(local.getItem(ACCOUNT_WRITES_KEY)).toBeNull();
    });

    it('a signed-out phone, once cleared, keeps what it holds over every later start, until an account signs in', async () => {
      const world = await World.create();
      const storage = fakeCaches();
      const local = memoryStorage();
      await seedAccountImages(storage);
      expect(await world.tab({ caches: storage, localStorage: local }).boot()).toBe('signed-out');
      expect(leftovers(storage)).toEqual(NOTHING);
      // Signed out, the worker keeps what an <img> showed (public addresses), and the Search box keeps what was typed.
      await (await storage.open(BROWSED_MEDIA_CACHE)).put(A_BROWSED, new Response('browsed'));
      local.setItem('fc-recent-searches', '["typed signed out"]');
      // The worker opens the kept caches to look an address up (src/sw.ts): opened, they stay empty.
      await storage.open(OWNED_MEDIA_CACHE);
      await storage.open(WITHHELD_CACHE);
      const deletes: string[] = [];
      const deleteCache = storage.delete.bind(storage);
      storage.delete = (name: string) => {
        deletes.push(name);
        return deleteCache(name);
      };
      for (let i = 0; i < 3; i++) expect(await world.tab({ caches: storage, localStorage: local }).boot()).toBe('signed-out');
      expect(deletes).toEqual([]);
      expect(leftovers(storage)[BROWSED_MEDIA_CACHE]).toEqual([A_BROWSED]);
      expect(local.getItem('fc-recent-searches')).toBe('["typed signed out"]');
      // An account signing in clears (what a tab of the last account wrote after its sign-out goes too), then keeps.
      await world.signIn(world.tab({ caches: storage, localStorage: local }), SUB_A);
      expect(leftovers(storage)).toEqual(NOTHING);
      expect(local.getItem('fc-recent-searches')).toBeNull();
      const cleared = deletes.length;
      expect(await world.tab({ caches: storage, localStorage: local }).boot()).toBe('signed-in');
      expect(deletes).toHaveLength(cleared);
    });

    it('a sign-out records the phone as nobody’s once its clear succeeds, so the signed-out starts after it clear nothing', async () => {
      const world = await World.create();
      const storage = fakeCaches();
      const tab = world.tab({ caches: storage });
      await world.signIn(tab, SUB_A);
      await seedAccountImages(storage);
      await tab.signOut();
      expect(await (await world.inspect()).get('auth', 'images')).toEqual({ sub: null });
      expect(leftovers(storage)).toEqual(NOTHING);
      await (await storage.open(BROWSED_MEDIA_CACHE)).put(A_BROWSED, new Response('browsed'));
      expect(await world.tab({ caches: storage }).boot()).toBe('signed-out');
      expect(await world.tab({ caches: storage }).boot()).toBe('signed-out');
      expect(leftovers(storage)[BROWSED_MEDIA_CACHE]).toEqual([A_BROWSED]);
    });

    it('a sign-out killed in its clear is finished by the next start, which a failing clear leaves signed out', async () => {
      const world = await World.create();
      const storage = fakeCaches();
      const tab = world.tab({ caches: storage });
      await world.signIn(tab, SUB_A);
      await seedAccountImages(storage);
      const deleteCache = storage.delete.bind(storage);
      storage.delete = () => Promise.reject(new DOMException('quota', 'UnknownError'));
      await tab.signOut();
      expect(await world.tab({ caches: storage }).boot()).toBe('signed-out');
      expect(leftovers(storage)[OWNED_MEDIA_CACHE]).toHaveLength(2);
      storage.delete = deleteCache;
      expect(await world.tab({ caches: storage }).boot()).toBe('signed-out');
      expect(leftovers(storage)).toEqual(NOTHING);
    });
  });

  it('never makes the worker’s expiry book where it did not exist', async () => {
    const world = await World.create();
    const storage = fakeCaches();
    const tab = world.tab({ caches: storage });
    await world.signIn(tab, SUB_A);
    await seedAccountImages(storage);
    await tab.signOut();
    expect(leftovers(storage)).toEqual(NOTHING);
    expect(await expiryBook(world.factory)).toBeUndefined();
  });
});
