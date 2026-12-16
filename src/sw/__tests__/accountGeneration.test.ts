// ACCT-SWITCH A6/A7 (worker): an image answered after the device's account changed is never stored in the browsed cache
// or its expiry book. The real workbox CacheFirst, CacheableResponsePlugin and ExpirationPlugin, as src/sw.ts wires them,
// over an in-memory CacheStorage and fake-indexeddb.
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CacheFirst } from 'workbox-strategies';
import { CacheableResponsePlugin } from 'workbox-cacheable-response';
import { ExpirationPlugin } from 'workbox-expiration';
import { fakeCaches, type FakeCaches } from '../../test/fakeCaches';
import { BROWSED_MEDIA_CACHE } from '../../media/keptImages';
import { ACCOUNT_GENERATION_CACHE, accountGenerationPlugin, moveAccountGeneration, readAccountGeneration } from '../accountGeneration';

const IMAGE = `https://images.figurecollecting.com/d/${'51'.repeat(32)}`;
const EXPIRY_DB = 'workbox-expiration';

async function expiryUrls(): Promise<string[]> {
  if (!(await indexedDB.databases()).some((d) => d.name === EXPIRY_DB)) return [];
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(EXPIRY_DB);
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

let storage: FakeCaches;
let answer: (r: Response) => void;
let asked: Promise<void>;

function browsedStrategy(): CacheFirst {
  return new CacheFirst({
    cacheName: BROWSED_MEDIA_CACHE,
    matchOptions: { ignoreVary: true },
    plugins: [
      new CacheableResponsePlugin({ statuses: [200] }),
      new ExpirationPlugin({ maxEntries: 200, purgeOnQuotaError: true }),
      accountGenerationPlugin(storage, indexedDB),
    ],
  });
}

/** Ask for the image; the network answers when the test says. Resolves once the worker has done with it (stored or not). */
function ask(strategy: CacheFirst): { done: Promise<unknown> } {
  const [, done] = strategy.handleAll({ request: new Request(IMAGE), event: new FetchEvent('fetch') as never });
  return { done };
}

/** jsdom has no worker events; workbox only asks whether an event is one. */
class ExtendableEvent extends Event {
  waitUntil(): void {}
}
class FetchEvent extends ExtendableEvent {}

const stored = async (): Promise<string[]> => [...(storage.stores.get(BROWSED_MEDIA_CACHE)?.keys() ?? [])];

beforeEach(async () => {
  storage = fakeCaches();
  vi.stubGlobal('caches', storage);
  vi.stubGlobal('FetchEvent', FetchEvent);
  vi.stubGlobal('ExtendableEvent', ExtendableEvent);
  let entered: () => void = () => undefined;
  asked = new Promise<void>((r) => (entered = r));
  vi.stubGlobal(
    'fetch',
    vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
          entered();
        }),
    ),
  );
  // a fresh IndexedDB per test: workbox-expiration keeps its connection open
  vi.stubGlobal('indexedDB', new IDBFactory());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const image = () => new Response('a-bytes', { status: 200, headers: { 'content-type': 'image/png' } });

describe('ACCT-SWITCH: the worker stores no image answered after the account changed', () => {
  it('stores the image, and books it for expiry, when the account did not change (the control)', async () => {
    const { done } = ask(browsedStrategy());
    await asked;
    answer(image());
    await done;
    expect(await stored()).toEqual([IMAGE]);
    expect(await expiryUrls()).toEqual([IMAGE]);
  });

  it("A6/A7: A's image asked before the switch and answered after it lands in neither the browsed cache nor the expiry book", async () => {
    // every write to the browsed cache, so a refusal is told from a write undone after it
    const puts: string[] = [];
    const open = storage.open.bind(storage);
    storage.open = async (name: string) => {
      const cache = await open(name);
      if (name !== BROWSED_MEDIA_CACHE) return cache;
      const put = cache.put.bind(cache);
      return Object.assign(Object.create(cache) as Cache, {
        put: (req: RequestInfo | URL, res: Response) => {
          puts.push(String(req instanceof Request ? req.url : req));
          return put(req, res);
        },
      });
    };
    const { done } = ask(browsedStrategy());
    await asked;
    // the page's clear (sign-out of A, sign-in of B) moves the generation while the answer is on the wire
    await moveAccountGeneration(storage);
    answer(image());
    await done;
    expect(await stored()).toEqual([]);
    expect(await expiryUrls()).toEqual([]);
    // refused before it is written: never written, then undone
    expect(puts).toEqual([]);
  });

  it('a request started after a switch is stored: the browsed cache keeps working after the first switch (and the next)', async () => {
    await moveAccountGeneration(storage);
    const strategy = browsedStrategy();
    const first = ask(strategy);
    await asked;
    answer(image());
    await first.done;
    expect(await stored()).toEqual([IMAGE]);
    await (await storage.open(BROWSED_MEDIA_CACHE)).delete(IMAGE);
    await moveAccountGeneration(storage);
    asked = new Promise<void>((r) => {
      vi.mocked(fetch).mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            answer = resolve;
            r();
          }),
      );
    });
    const second = ask(strategy);
    await asked;
    answer(image());
    await second.done;
    expect(await stored()).toEqual([IMAGE]);
  });

  it('A7: a switch landing between the check and the put is undone: the entry and its expiry row go', async () => {
    const strategy = browsedStrategy();
    const open = storage.open.bind(storage);
    // the clear moves the generation as the worker writes the entry, after its cacheWillUpdate check
    storage.open = async (name: string) => {
      const cache = await open(name);
      if (name !== BROWSED_MEDIA_CACHE) return cache;
      const put = cache.put.bind(cache);
      cache.put = async (r, res) => {
        await moveAccountGeneration(storage);
        return put(r, res);
      };
      return cache;
    };
    const { done } = ask(strategy);
    await asked;
    answer(image());
    await done;
    expect(await stored()).toEqual([]);
    expect(await expiryUrls()).toEqual([]);
  });

  it('stores nothing when the generation cannot be read (fails closed)', async () => {
    const strategy = browsedStrategy();
    const { done } = ask(strategy);
    await asked;
    const open = storage.open.bind(storage);
    storage.open = async (name: string) => {
      if (name === ACCOUNT_GENERATION_CACHE) throw new DOMException('quota', 'QuotaExceededError');
      return open(name);
    };
    answer(image());
    await done;
    expect(await stored()).toEqual([]);
  });

  it('stores nothing when the generation cannot be read from the start either (unread is never equal to unread)', async () => {
    const open = storage.open.bind(storage);
    storage.open = async (name: string) => {
      if (name === ACCOUNT_GENERATION_CACHE) throw new DOMException('quota', 'QuotaExceededError');
      return open(name);
    };
    const { done } = ask(browsedStrategy());
    await asked;
    answer(image());
    await done;
    expect(await stored()).toEqual([]);
    expect(await expiryUrls()).toEqual([]);
  });
});

describe('the account generation', () => {
  it('reads the same until it is moved, then differs each move', async () => {
    const first = await readAccountGeneration(storage);
    expect(await readAccountGeneration(storage)).toBe(first);
    await moveAccountGeneration(storage);
    const second = await readAccountGeneration(storage);
    expect(second).not.toBe(first);
    await moveAccountGeneration(storage);
    expect(await readAccountGeneration(storage)).not.toBe(second);
  });

  it('reads null where the cache cannot be opened', async () => {
    storage.open = () => Promise.reject(new Error('no caches'));
    expect(await readAccountGeneration(storage)).toBeNull();
  });
});
