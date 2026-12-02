// SHOWC-U6a: the image caches are one per device, not one per account. A second account signing in on
// the device, after a sign-out or over an expired session, must find nothing of the first account's
// images: no kept list, no kept or browsed bytes, no withheld record, no address in the worker's
// expiry book. The same account signing in again keeps them, and nothing per account or per device
// outside the image caches (the outbox, the shell's precache) is touched.
import { describe, expect, it } from 'vitest';
import { fakeCaches, type FakeCaches } from '../../test/fakeCaches';
import {
  BROWSED_MEDIA_CACHE,
  IMAGE_LISTS_CACHE,
  OWNED_MEDIA_CACHE,
  WITHHELD_CACHE,
  keptImage,
  recallImages,
  rememberImages,
  withheldAddresses,
  withheldKey,
} from '../../media/keptImages';
import type { LocalDb } from '../../storage/localDb';
import { SUB_A, SUB_B } from './fakes';
import { World, compareInit, compareUrl } from './world';

const TEN_MIN = 600_000;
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
const storedItems = (local: Storage): Record<string, string> =>
  Object.fromEntries(Array.from({ length: local.length }, (_, i) => local.key(i)!).map((k) => [k, local.getItem(k)!]));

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
    expect(world.navigations.at(-1)).toContain('/end-session/');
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
    expect(world.navigations.at(-1)).toContain('/end-session/');
    expect(leftovers(storage)[OWNED_MEDIA_CACHE]).toHaveLength(2);

    storage.delete = deleteCache;
    await world.signIn(world.tab({ caches: storage }), SUB_B);
    expect(leftovers(storage)).toEqual(NOTHING);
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
