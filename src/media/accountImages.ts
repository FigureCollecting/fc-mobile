// SHOWC-U6a: the image caches are the device's, but what is in them is one account's: its kept lists
// (thumbhash and colour in each), the kept and browsed bytes, the addresses withheld from it, and the
// worker's expiry book of the browsed addresses (workbox-expiration, in IndexedDB). So are the recent
// searches in localStorage. AuthSession forgets them all on a sign-out and before another account signs
// in (src/auth/session.ts), and so do every other account's error-report drafts (LGMOB-2, src/report/drafts.ts; the
// signed-out ones stay for whoever signs in next). Nothing else is touched: the shell's precache, the device's look (theme,
// case look: not private; but the case look's dismissed misfits, ids of the account's figures, go: ACCT-SWITCH), and every per-account row of the local store (the outbox, facets, tokens,
// device keys) are keyed or kept elsewhere.
import { BROWSED_MEDIA_CACHE, holdKeptImages, IMAGE_LISTS_CACHE, IMAGE_SYNC_CACHE, OWNED_MEDIA_CACHE, SIZED_MEDIA_CACHE, WITHHELD_CACHE } from './keptImages';
import { RECENT_SEARCHES_KEY } from '../local/recentSearches';
import { ACCOUNT_WRITES_KEY, moveAccountEpoch } from '../local/accountWrites';
import { forgetAccountRecents } from '../storage/accountRecents';
import type { LocalDb } from '../storage/localDb';
import { forgetReports } from '../report/drafts';
import { moveAccountGeneration } from '../sw/accountGeneration';
import { forgetDismissedMisfits } from '../components/display/casePrefs';

/** Every cache that holds an account's images or their records (IMG-FRESH-PERSIST: its last sync's too); never the workbox precache. */
export const ACCOUNT_IMAGE_CACHES: readonly string[] = [OWNED_MEDIA_CACHE, IMAGE_LISTS_CACHE, BROWSED_MEDIA_CACHE, SIZED_MEDIA_CACHE, WITHHELD_CACHE, IMAGE_SYNC_CACHE];
/** workbox-expiration 7 (CacheTimestampsModel): one row per address the worker's caches of shown pictures stored, with the cache's name. */
const EXPIRY_DB = 'workbox-expiration';
const EXPIRY_STORE = 'cache-entries';

/** Every localStorage item that holds one account's data. */
export const ACCOUNT_LOCAL_KEYS: readonly string[] = [RECENT_SEARCHES_KEY, ACCOUNT_WRITES_KEY];

export interface ImageDevice {
  caches?: CacheStorage | undefined;
  indexedDB?: IDBFactory | undefined;
  localStorage?: Storage | undefined;
  /** SC-MOBILE-PREFS F3: the local store, where an account's recent searches are synced (pref/recents). */
  localDb?: (() => Promise<LocalDb>) | undefined;
}

/**
 * THE account cache policy: every account change on the device (a sign-out, a sign-in, a start finding images an
 * earlier build kept) comes here, `prev` the account the image caches were filled for (null: nobody's, cleared with
 * nobody signed in since; undefined: never recorded, an earlier build's) and `next` the account the device now belongs
 * to (null: signed out). Today it keeps the caches for the same owner again (the same account, or nobody: a signed-out
 * phone keeps its pictures over its starts) and forgets them (and the recent searches) on every other change: A's kept
 * photos also show A's collection, and a sign-in also forgets what a tab of the last account wrote after its sign-out.
 * A later offline strategy that shares unrestricted images between accounts replaces this function only.
 * Rejects if the forgetting fails: the caller keeps `prev` recorded, so the next change tries again.
 */
export async function applyAccountCachePolicy(prev: string | null | undefined, next: string | null, device: ImageDevice): Promise<void> {
  if (prev === next && (next !== null || !writtenByAnAccount(device))) return;
  // F3 (D1): the last account's synced searches leave with it. A failure there never stops the rest of the clear; it is
  // reported after it, so `prev` stays recorded and the next change erases again.
  let erase: unknown;
  if (typeof prev === 'string' && device.localDb !== undefined) {
    const localDb = device.localDb;
    erase = await localDb()
      .then((db) => forgetAccountRecents(db, prev))
      .then(
        () => undefined,
        (err: unknown) => err ?? new Error('recents erase failed'),
      );
  }
  // LGMOB-2: every other account's error-report drafts leave too (signed-out ones stay); the same rule on failure
  if (device.localDb !== undefined) {
    const localDb = device.localDb;
    const failed = await localDb()
      .then((db) => forgetReports(db, next))
      .then(
        () => undefined,
        (err: unknown) => err ?? new Error('report drafts erase failed'),
      );
    erase ??= failed;
  }
  await forgetAccountImages(device);
  holdKeptImages(false);
  if (erase !== undefined) throw erase;
}

/**
 * F1: whether a page signed in wrote on a phone recorded as nobody's (src/local/accountWrites.ts): a write that landed
 * there for an account despite the epoch (a page that noted none). What a signed-out page leaves (browsed pictures,
 * searches typed signed out) carries no mark, and a signed-out phone keeps it.
 */
const writtenByAnAccount = (device: ImageDevice): boolean => device.localStorage?.getItem(ACCOUNT_WRITES_KEY) != null;

/**
 * For a start that goes on with its account though the clear failed: kept lists still on the device may be another
 * account's, so this page reads none of them until a clear succeeds. Every read of a kept image begins at its list.
 */
export async function holdLeftImages(storage: CacheStorage | undefined): Promise<void> {
  if (storage !== undefined && (await storage.has(IMAGE_LISTS_CACHE).catch(() => true))) holdKeptImages(true);
}

/**
 * Delete the account's localStorage items, image caches and the browsed cache's expiry rows; rejects if any of it fails.
 * The epoch moves on first, so a page that noted the old one writes nothing more for its account from here
 * (src/local/accountWrites.ts); the mark goes last, so a clear that fails half way leaves it for the next start.
 */
export async function forgetAccountImages(device: ImageDevice): Promise<void> {
  // localStorage full: the clear goes on
  moveAccountEpoch(device.localStorage, 'clear');
  for (const key of ACCOUNT_LOCAL_KEYS) if (key !== ACCOUNT_WRITES_KEY) device.localStorage?.removeItem(key);
  // ACCT-SWITCH: the case look stays, the last account's dismissed misfits (its figure ids) go
  forgetDismissedMisfits(device.localStorage);
  const storage = device.caches;
  // ACCT-SWITCH: the worker stores no image it was asked for before this point (src/sw/accountGeneration.ts). One that
  // cannot be moved (quota) never stops the clear.
  if (storage !== undefined) await moveAccountGeneration(storage).catch(() => undefined);
  if (storage !== undefined) await Promise.all(ACCOUNT_IMAGE_CACHES.map((name) => storage.delete(name)));
  if (device.indexedDB !== undefined) await forgetExpiryRows(device.indexedDB);
  device.localStorage?.removeItem(ACCOUNT_WRITES_KEY);
}

/** Delete the images' bytes alone, to make room on a full disk: the account's lists and records stay, and it fetches them again. */
export async function dropImageBytes(storage: CacheStorage | undefined): Promise<void> {
  if (storage !== undefined) await Promise.all([OWNED_MEDIA_CACHE, BROWSED_MEDIA_CACHE, SIZED_MEDIA_CACHE].map((name) => storage.delete(name)));
}

/** The expiry book is opened as it is, never made: an open that would create it is aborted, which leaves no database. */
async function forgetExpiryRows(factory: IDBFactory): Promise<void> {
  const db = await new Promise<IDBDatabase | undefined>((resolve, reject) => {
    const req = factory.open(EXPIRY_DB);
    let absent = false;
    req.onupgradeneeded = () => {
      absent = true;
      req.transaction!.abort();
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = (event) => {
      if (!absent) return reject(req.error);
      event.preventDefault();
      resolve(undefined);
    };
  });
  if (db === undefined) return;
  try {
    if (!db.objectStoreNames.contains(EXPIRY_STORE)) return;
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(EXPIRY_STORE, 'readwrite');
      const store = tx.objectStore(EXPIRY_STORE);
      for (const cache of [BROWSED_MEDIA_CACHE, SIZED_MEDIA_CACHE]) {
        const keys = store.index('cacheName').getAllKeys(IDBKeyRange.only(cache));
        keys.onsuccess = () => {
          for (const key of keys.result) store.delete(key);
        };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
