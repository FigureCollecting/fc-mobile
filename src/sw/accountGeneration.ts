// ACCT-SWITCH: the account generation the worker can read. The page's account clear (src/media/accountImages.ts) moves it
// before it deletes anything; the worker notes it as it starts on a request and stores the answer only if it has not
// moved since (an image of A asked before A's sign-out and answered after B's sign-in would otherwise land on B's device).
// localStorage is not visible to a worker, so it lives in a one-entry cache that no clear deletes.
import type { WorkboxPlugin } from 'workbox-core/types.js';

export const ACCOUNT_GENERATION_CACHE = 'fc-account-generation-v1';
const GENERATION_KEY = '/__fc/account-generation';

/** The device's generation: '' before the first move; null where it cannot be read (a caller then stores nothing). */
export async function readAccountGeneration(storage: CacheStorage): Promise<string | null> {
  try {
    const entry = await (await storage.open(ACCOUNT_GENERATION_CACHE)).match(GENERATION_KEY);
    return entry === undefined ? '' : await entry.text();
  } catch {
    return null;
  }
}

/** Move the generation on to a value it never had. */
export async function moveAccountGeneration(storage: CacheStorage): Promise<void> {
  const next = `${Date.now()}-${crypto.randomUUID()}`;
  await (await storage.open(ACCOUNT_GENERATION_CACHE)).put(GENERATION_KEY, new Response(next));
}

/** workbox-expiration 7 (CacheTimestampsModel): its book of stored addresses, one row per `${cacheName}|${url}`. */
const EXPIRY_DB = 'workbox-expiration';
const EXPIRY_STORE = 'cache-entries';

/** Remove one address's expiry row, if the book exists; never creates it. */
async function forgetExpiryRow(factory: IDBFactory, cache: string, url: string): Promise<void> {
  const db = await new Promise<IDBDatabase | undefined>((resolve, reject) => {
    const req = factory.open(EXPIRY_DB);
    req.onupgradeneeded = () => req.transaction!.abort();
    req.onsuccess = () => resolve(req.result);
    req.onerror = (event) => {
      event.preventDefault();
      resolve(undefined);
    };
    req.onblocked = () => reject(new Error('expiry book blocked'));
  });
  if (db === undefined) return;
  try {
    if (!db.objectStoreNames.contains(EXPIRY_STORE)) return;
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(EXPIRY_STORE, 'readwrite');
      const id = new URL(url, self.location.href);
      id.hash = '';
      tx.objectStore(EXPIRY_STORE).delete(`${cache}|${id.href}`);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

/**
 * The browsed cache's last plugin (after ExpirationPlugin): notes the generation as the request starts, refuses the
 * answer if it has moved by the time the answer would be stored, and undoes a store (the entry and its expiry row) if it
 * moved between that check and the write. A generation it cannot read counts as moved: nothing is stored. `askedUnder` gives
 * the generation read when the event's request came, where the request did other work, or waited, before its strategy began.
 */
export function accountGenerationPlugin(storage: CacheStorage, indexedDB?: IDBFactory, askedUnder?: (event: ExtendableEvent) => Promise<string | null> | undefined): WorkboxPlugin {
  const moved = async (state: { generation?: string | null } | undefined): Promise<boolean> => {
    const now = await readAccountGeneration(storage);
    return now === null || state?.generation === undefined || state.generation === null || now !== state.generation;
  };
  return {
    handlerWillStart: async ({ event, state }) => {
      if (state !== undefined) state.generation = await (askedUnder?.(event) ?? readAccountGeneration(storage));
    },
    cacheWillUpdate: async ({ response, state }) => ((await moved(state)) ? null : response),
    cacheDidUpdate: async ({ cacheName, request, state }) => {
      if (!(await moved(state))) return;
      await (await storage.open(cacheName)).delete(request, { ignoreVary: true });
      if (indexedDB !== undefined) await forgetExpiryRow(indexedDB, cacheName, request.url);
    },
  };
}
