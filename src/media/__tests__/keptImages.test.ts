// ADDR-1: the image, mask and grounding of OWNED figures, kept for the offline case view: one list
// record per figure (the fresh GetProductImages list replaces it, so an image or mask a restriction
// now withholds is dropped), the primary image and its mask in a bounded cache the service worker
// reads first, both evicted with the collection.
import { create, type MessageInitShape } from '@bufbuild/protobuf';
import { ProductImageSchema, type ProductImage } from '@figurecollecting/fc-api-contract';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeCaches } from '../../test/fakeCaches';
import { fakeLocks, installFakeLocks } from '../../test/fakeLocks';
import {
  BROWSED_MEDIA_CACHE,
  SIZED_MEDIA_CACHE,
  IMAGE_LISTS_CACHE,
  IMAGE_SYNC_CACHE,
  OWNED_SYNC_LOCK,
  lastSync,
  syncMark,
  MAX_IMAGE_PAGES,
  MAX_KEPT_FIGURES,
  MAX_WITHHELD,
  OWNED_MEDIA_CACHE,
  KEPT_SYNC_STEP_MS,
  KEPT_SYNC_WAIT_MS,
  ABSENT_RECHECK_MS,
  REFUSED_WAIT_MS,
  REFUSED_WAIT_MAX_MS,
  KEPT_FETCHES,
  LIST_CALLS_IN_FLIGHT,
  WITHHELD_CACHE,
  fetchImageLists,
  fillKeptImages,
  imageKept,
  onImageKept,
  keepChosenPhotos,
  keepListless,
  keptImage,
  keptImages,
  primaryImage,
  recallImages,
  shownImage,
  rememberImages,
  syncKeptImages,
  toCachedImages,
  unlisted,
  withheldAddresses,
  withheldAmong,
  withheldKey,
  type CachedImage,
} from '../keptImages';
import { localSession, type LocalSession } from '../../local/session';
// sets the check every write into a kept cache asks, as it does in the app (src/local/accountWrites.ts)
import '../../local/accountWrites';

/** SHOWC-U6a F1: this page's session signed in as an account another page has since signed out or replaced. */
const staleSession = () => {
  localSession.value = { sub: () => 'user-a', current: () => false } as unknown as LocalSession;
};
const D = 'https://images.figurecollecting.com/d';
const hex = (c: string) => c.repeat(64);
const url = (c: string) => `${D}/${hex(c)}`;
const img = (c: string, over: MessageInitShape<typeof ProductImageSchema> = {}): ProductImage =>
  create(ProductImageSchema, { derivativeId: hex(c), role: 'gallery', primary: false, url: url(c), width: 600, height: 800, ...over });
/** The device's caches, and the network a sync fetches the images from (each request recorded in `added`). */
function device(fetcher?: (request: Request) => Promise<Response>): ReturnType<typeof fakeCaches> {
  const storage = fakeCaches(fetcher);
  vi.stubGlobal('fetch', storage.fetch);
  return storage;
}
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('toCachedImages', () => {
  it('keeps the address, size, role and primary of every image on the public address, with its mask and grounding', () => {
    const list = toCachedImages([
      img('a', { primary: true, mask: { maskId: hex('f'), contentType: 'image/png', url: url('f') }, bottomMarginFrac: 0.08, contactBand: { centerXFrac: 0.5, widthFrac: 0.3 } }),
      img('b', { role: 'other' }),
    ]);
    expect(list).toEqual([
      { url: url('a'), width: 600, height: 800, role: 'gallery', primary: true, maskUrl: url('f'), bottomMarginFrac: 0.08, contactBand: { centerXFrac: 0.5, widthFrac: 0.3 } },
      { url: url('b'), width: 600, height: 800, role: 'other', primary: false },
    ]);
  });

  it('DESK1: the colour is kept, and the thumbhash (as base64), for the placeholder while the image loads', () => {
    const thumbhash = new Uint8Array([0x1b, 0x08, 0x0e, 0x0d, 0x80, 0x76, 0x88, 0x77, 0x7f, 0x88, 0x87, 0x78, 0x80, 0x87, 0x97, 0x08, 0x76, 0x79, 0x60, 0x07, 0x08]);
    const [kept] = toCachedImages([img('a', { dominantColor: '#8a9bb0', thumbhash })]);
    expect(kept).toEqual({ url: url('a'), width: 600, height: 800, role: 'gallery', primary: false, dominantColor: '#8a9bb0', thumbhash: 'GwgODYB2iHd/iId4gIeXCHZ5YAcI' });
    expect(Uint8Array.from(atob(kept!.thumbhash!), (c) => c.charCodeAt(0))).toEqual(thumbhash);
  });

  it('DESK1: an unknown colour or thumbhash (empty) is left out, as is a colour that is not "#rrggbb" and a thumbhash too long to be one', () => {
    const plain = { url: url('a'), width: 600, height: 800, role: 'gallery', primary: false };
    expect(toCachedImages([img('a', { dominantColor: '', thumbhash: new Uint8Array() })])).toEqual([plain]);
    expect(toCachedImages([img('a', { dominantColor: 'red' })])).toEqual([plain]);
    expect(toCachedImages([img('a', { dominantColor: '#8a9bb0; background-image: url(https://elsewhere.example/x)' })])).toEqual([plain]);
    expect(toCachedImages([img('a', { dominantColor: '#8A9BB0' })])).toEqual([{ ...plain, dominantColor: '#8a9bb0' }]);
    expect(toCachedImages([img('a', { thumbhash: new Uint8Array(65) })])).toEqual([plain]);
    expect(toCachedImages([img('a', { thumbhash: new Uint8Array(64).fill(255) })])[0]!.thumbhash).toHaveLength(88);
  });

  it('DESK1: an image that carries no colour or thumbhash field at all (a list shaped before they were kept) is kept without them', () => {
    const { dominantColor: _c, thumbhash: _t, ...bare } = img('a');
    expect(toCachedImages([bare as ProductImage])).toEqual([{ url: url('a'), width: 600, height: 800, role: 'gallery', primary: false }]);
  });

  it('keeps a measured 0 as a measurement', () => {
    expect(toCachedImages([img('a', { bottomMarginFrac: 0 })])[0]).toMatchObject({ bottomMarginFrac: 0 });
  });

  it('drops an image, or a mask, that is not on the public address', () => {
    const list = toCachedImages([
      img('a', { url: 'https://images.store.example/a.jpg' }),
      img('b', { url: '' }),
      img('c', { mask: { maskId: hex('f'), contentType: '', url: 'https://elsewhere.example/m.png' } }),
    ]);
    expect(list).toEqual([{ url: url('c'), width: 600, height: 800, role: 'gallery', primary: false }]);
  });
});

describe('primaryImage', () => {
  it('is the image marked primary, else the first, else none', () => {
    const a = { url: url('a'), width: 1, height: 1, role: 'gallery', primary: false } satisfies CachedImage;
    const b = { ...a, url: url('b'), primary: true };
    expect(primaryImage([a, b])).toBe(b);
    expect(primaryImage([a])).toBe(a);
    expect(primaryImage([])).toBeUndefined();
  });
});

// GALLERY-1 (Ross 10-18): the photo a user chose to display for a figure. One address a figure; the rest of this module
// keeps and answers "the image to show", so the choice changes nothing but which image that is.
describe('shownImage', () => {
  const a = { url: url('a'), width: 1, height: 1, role: 'gallery', primary: false } satisfies CachedImage;
  const b = { ...a, url: url('b'), primary: true };
  const c = { ...a, url: url('c') };

  it('is the chosen image when the list has it, the primary otherwise: a choice the list no longer names is no choice', () => {
    expect(shownImage([a, b, c], url('c'))).toBe(c);
    expect(shownImage([a, b, c], url('d'))).toBe(b);
    expect(shownImage([a, b, c], undefined)).toBe(b);
    expect(shownImage([a], url('z'))).toBe(a);
    expect(shownImage([], url('a'))).toBeUndefined();
  });
});

describe('a chosen photo', () => {
  const lists = (m: Record<string, ProductImage[]>) => vi.fn(async (heads: readonly string[]) => new Map(heads.filter((h) => h in m).map((h) => [h, m[h]!])));
  const owned = async (storage: ReturnType<typeof fakeCaches>) => [...(storage.stores.get(OWNED_MEDIA_CACHE)?.keys() ?? [])].sort();
  const mask = (c: string) => ({ maskId: hex(c), contentType: 'image/png', url: url(c) });
  const choose = (head: string, c: string) => new Map([[head, url(c)]]);

  it('is kept with its mask beside the primary and its mask, and the third image is not', async () => {
    const storage = device();
    const fetchLists = lists({ h1: [img('a', { primary: true, mask: mask('e') }), img('b', { mask: mask('f') }), img('c')] });
    await syncKeptImages(['h1'], fetchLists, { storage, choices: choose('h1', 'b') });
    // the primary stays so the figure keeps its photo until the chosen one is here, and the chosen one comes with its mask
    expect(await owned(storage)).toEqual([url('a'), url('b'), url('e'), url('f')].sort());
  });

  it('is what keptImages answers once its bytes are here; the primary till then', async () => {
    const storage = device();
    const fetchLists = lists({ h1: [img('a', { primary: true, mask: mask('e') }), img('b', { mask: mask('f') })] });
    await syncKeptImages(['h1'], fetchLists, { storage });
    expect((await keptImages(['h1'], storage, choose('h1', 'b'))).get('h1')?.url).toBe(url('a'));
    await syncKeptImages(['h1'], fetchLists, { storage, choices: choose('h1', 'b') });
    expect(await keptImages(['h1'], storage, choose('h1', 'b'))).toEqual(new Map([['h1', expect.objectContaining({ url: url('b'), maskUrl: url('f') })]]));
    // forgotten, the default photo again
    expect((await keptImages(['h1'], storage)).get('h1')?.url).toBe(url('a'));
    expect((await keptImage('h1', storage, choose('h1', 'b')))?.url).toBe(url('b'));
  });

  it('is told to onKept as the photo the figure shows: the primary until the chosen bytes land, then the chosen one', async () => {
    let release!: () => void;
    const released = new Promise<void>((res) => (release = res));
    const storage = device(async (r) => {
      if (r.url === url('b')) await released;
      return new Response('img');
    });
    const fetchLists = lists({ h1: [img('a', { primary: true }), img('b')] });
    await syncKeptImages(['h1'], fetchLists, { storage });
    const told: string[] = [];
    const onKept = (kept: ReadonlyMap<string, CachedImage>) => told.push([...kept].map(([h, i]) => `${h} ${i.url.slice(-1)}`).join(','));
    await (await storage.open(OWNED_MEDIA_CACHE)).delete(url('b'));
    const sync = syncKeptImages(['h1'], fetchLists, { storage, concurrency: 1, onKept, choices: choose('h1', 'b') });
    await vi.waitFor(() => expect(told).toEqual(['h1 a']));
    release();
    await sync;
    expect(told.at(-1)).toBe('h1 b');
  });

  it('is ignored when the fresh list no longer names it (taken down, or never there): the figure shows its primary', async () => {
    const storage = device();
    const fetchLists = lists({ h1: [img('a', { primary: true })] });
    await syncKeptImages(['h1'], fetchLists, { storage, choices: choose('h1', 'z') });
    expect(await owned(storage)).toEqual([url('a')]);
    expect((await keptImages(['h1'], storage, choose('h1', 'z'))).get('h1')?.url).toBe(url('a'));
  });

  it('a withheld chosen photo is never answered: the figure shows its primary', async () => {
    const storage = device();
    await syncKeptImages(['h1'], lists({ h1: [img('a', { primary: true }), img('b')] }), { storage, choices: choose('h1', 'b') });
    expect((await keptImages(['h1'], storage, choose('h1', 'b'))).get('h1')?.url).toBe(url('b'));
    // a later fresh list withholds the chosen photo
    await syncKeptImages(['h1'], lists({ h1: [img('a', { primary: true })] }), { storage, choices: choose('h1', 'b') });
    expect((await keptImages(['h1'], storage, choose('h1', 'b'))).get('h1')?.url).toBe(url('a'));
  });

  it('is a choice for another figure, or none: nothing about the others changes', async () => {
    const storage = device();
    const fetchLists = lists({ h1: [img('a', { primary: true }), img('b')], h2: [img('c', { primary: true }), img('d')] });
    await syncKeptImages(['h1', 'h2'], fetchLists, { storage, choices: choose('h1', 'b') });
    expect(await owned(storage)).toEqual([url('a'), url('b'), url('c')].sort());
  });
});

describe('keepChosenPhotos (PICK-CASE-1)', () => {
  const lists = (m: Record<string, ProductImage[]>) => vi.fn(async (heads: readonly string[]) => new Map(heads.filter((h) => h in m).map((h) => [h, m[h]!])));
  const owned = (storage: ReturnType<typeof fakeCaches>) => [...(storage.stores.get(OWNED_MEDIA_CACHE)?.keys() ?? [])].sort();
  const mask = (c: string) => ({ maskId: hex(c), contentType: 'image/png', url: url(c) });
  const choose = (head: string, c: string) => new Map([[head, url(c)]]);
  /** A device whose last sync kept h1's list (a: the primary with mask e; b: plain; c: with mask f) and the primary's bytes. */
  const synced = async (fetcher?: (request: Request) => Promise<Response>) => {
    const storage = device(fetcher);
    await syncKeptImages(['h1'], lists({ h1: [img('a', { primary: true, mask: mask('e') }), img('b'), img('c', { mask: mask('f') })] }), { storage });
    storage.added.length = 0;
    return storage;
  };

  it('SHOWC-U6a F1: a page whose account another page changed keeps no list', async () => {
    const storage = device();
    staleSession();
    try {
      await expect(rememberImages('h1', [{ url: url('a'), width: 1, height: 1, role: 'gallery', primary: true }], storage)).rejects.toMatchObject({
        name: 'StaleAccountWriteError',
      });
    } finally {
      localSession.value = undefined;
    }
    expect(await recallImages('h1', storage)).toBeUndefined();
  });

  it('SHOWC-U6a F1: a page whose account another page changed keeps no chosen photo', async () => {
    const storage = await synced();
    staleSession();
    try {
      expect(await keepChosenPhotos(['h1'], choose('h1', 'b'), { storage })).toBe(0);
    } finally {
      localSession.value = undefined;
    }
    expect(owned(storage)).not.toContain(url('b'));
  });

  it('fetches a chosen photo with no cut-out from the kept list, as the sync fetches, without reading any list: keptImages then answers it', async () => {
    const storage = await synced();
    expect(await keepChosenPhotos(['h1'], choose('h1', 'b'), { storage })).toBe(1);
    expect(storage.added.map((r) => [r.url, r.mode, r.credentials, r.cache])).toEqual([[url('b'), 'cors', 'omit', 'no-store']]);
    expect(await keptImages(['h1'], storage, choose('h1', 'b'))).toEqual(new Map([['h1', expect.objectContaining({ url: url('b') })]]));
    expect((await keptImages(['h1'], storage, choose('h1', 'b'))).get('h1')?.maskUrl).toBeUndefined();
  });

  it('fetches a chosen photo\'s mask with it, and the next sync keeps both without fetching them again', async () => {
    const storage = await synced();
    expect(await keepChosenPhotos(['h1'], choose('h1', 'c'), { storage })).toBe(2);
    expect((await keptImages(['h1'], storage, choose('h1', 'c'))).get('h1')).toMatchObject({ url: url('c'), maskUrl: url('f') });
    storage.added.length = 0;
    const fetchLists = lists({ h1: [img('a', { primary: true, mask: mask('e') }), img('b'), img('c', { mask: mask('f') })] });
    expect(await syncKeptImages(['h1'], fetchLists, { storage, choices: choose('h1', 'c') })).toMatchObject({ added: 0, failed: 0 });
    expect(owned(storage)).toEqual([url('a'), url('c'), url('e'), url('f')].sort());
  });

  it('fetches nothing already on the device, nothing for no choice, and nothing for a figure not asked about', async () => {
    const storage = await synced();
    expect(await keepChosenPhotos(['h1'], choose('h1', 'a'), { storage })).toBe(0);
    expect(await keepChosenPhotos(['h1'], new Map(), { storage })).toBe(0);
    expect(await keepChosenPhotos(['h2'], choose('h1', 'b'), { storage })).toBe(0);
    expect(storage.added).toEqual([]);
  });

  it('leaves to the sync a figure with no kept list and a choice its kept list does not name', async () => {
    const storage = await synced();
    expect(await keepChosenPhotos(['h2'], choose('h2', 'b'), { storage })).toBe(0);
    expect(await keepChosenPhotos(['h1'], choose('h1', 'z'), { storage })).toBe(0);
    expect(storage.added).toEqual([]);
  });

  it('never fetches a withheld photo or its mask, and fetches a photo whose mask is withheld without it', async () => {
    const storage = await synced();
    const tomb = await storage.open(WITHHELD_CACHE);
    await tomb.put(withheldKey(url('c')), new Response(null));
    expect(await keepChosenPhotos(['h1'], choose('h1', 'c'), { storage })).toBe(0);
    await tomb.delete(withheldKey(url('c')));
    await tomb.put(withheldKey(url('f')), new Response(null));
    expect(await keepChosenPhotos(['h1'], choose('h1', 'c'), { storage })).toBe(1);
    expect(storage.added.map((r) => r.url)).toEqual([url('c')]);
  });

  it('counts a fetch that fails as not kept and goes on to the next, never throwing: the sync fetches it later', async () => {
    const storage = await synced(async (r) => (r.url === url('c') ? new Response('gone', { status: 404 }) : new Response('img')));
    const choices = new Map([['h1', url('c')]]);
    expect(await keepChosenPhotos(['h1'], choices, { storage })).toBe(1);
    expect(owned(storage)).toContain(url('f'));
    expect(owned(storage)).not.toContain(url('c'));
  });

  it('starts no fetch once its signal aborts, keeping what it fetched', async () => {
    const stop = new AbortController();
    // the case view goes away while the mask comes (this network answers it all the same); the photo is not asked
    const storage = await synced(async (r) => {
      if (r.url === url('f')) stop.abort();
      return new Response('img');
    });
    expect(await keepChosenPhotos(['h1'], choose('h1', 'c'), { storage, signal: stop.signal })).toBe(1);
    expect(storage.added.map((r) => r.url)).toEqual([url('f')]);
    expect(owned(storage)).not.toContain(url('c'));
  });

  it('PICK-SLOW: keeps a chosen photo the Photos sheet loaded from its bytes on the device, fetching only its mask', async () => {
    const storage = await synced();
    // the sheet's <img crossorigin> of photo c, kept by the worker in the browsed cache
    await (await storage.open(BROWSED_MEDIA_CACHE)).put(url('c'), new Response('c-bytes', { status: 200 }));
    expect(await keepChosenPhotos(['h1'], choose('h1', 'c'), { storage })).toBe(2);
    expect(storage.added.map((r) => r.url)).toEqual([url('f')]);
    expect(await (await (await storage.open(OWNED_MEDIA_CACHE)).match(url('c')))?.text()).toBe('c-bytes');
    expect((await keptImages(['h1'], storage, choose('h1', 'c'))).get('h1')).toMatchObject({ url: url('c'), maskUrl: url('f') });
  });

  it('PICK-SLOW: keeps a pick\'s mask before its photo, so the figure is never answered as the pick while its mask is still to come', async () => {
    const answered: (string | undefined)[] = [];
    let storage: ReturnType<typeof fakeCaches> | undefined;
    storage = await synced(async (r) => {
      // what the case would be answered while the mask is on its way
      if (r.url === url('f') && storage !== undefined) answered.push((await keptImages(['h1'], storage, choose('h1', 'c'))).get('h1')?.url);
      return new Response('img');
    });
    await (await storage.open(BROWSED_MEDIA_CACHE)).put(url('c'), new Response('c-bytes', { status: 200 }));
    expect(await keepChosenPhotos(['h1'], choose('h1', 'c'), { storage })).toBe(2);
    expect(answered).toEqual([url('a')]);
    expect((await keptImages(['h1'], storage, choose('h1', 'c'))).get('h1')).toMatchObject({ url: url('c'), maskUrl: url('f') });
  });

  it('PICK-SLOW: fetches a browsed copy that is no image (not ok) as before', async () => {
    const storage = await synced();
    await (await storage.open(BROWSED_MEDIA_CACHE)).put(url('b'), new Response('nope', { status: 500 }));
    expect(await keepChosenPhotos(['h1'], choose('h1', 'b'), { storage })).toBe(1);
    expect(storage.added.map((r) => r.url)).toEqual([url('b')]);
  });

  it('PICK-SLOW: keeps the newest choice first and tells each figure as soon as it is kept, before an older choice is fetched', async () => {
    const storage = device();
    const two = lists({ h1: [img('a', { primary: true }), img('b')], h2: [img('c', { primary: true }), img('d', { mask: mask('f') })] });
    await syncKeptImages(['h1', 'h2'], two, { storage });
    storage.added.length = 0;
    // h1's choice is the older one; h2 was chosen last (a Map keeps the order the choices were made in)
    const choices = new Map([
      ['h1', url('b')],
      ['h2', url('d')],
    ]);
    const told: [string, string[]][] = [];
    expect(await keepChosenPhotos(['h1', 'h2'], choices, { storage, onKept: (head) => void told.push([head, storage.added.map((r) => r.url)]) })).toBe(3);
    expect(storage.added.map((r) => r.url)).toEqual([url('f'), url('d'), url('b')]);
    expect(told).toEqual([
      ['h2', [url('f'), url('d')]],
      ['h1', [url('f'), url('d'), url('b')]],
    ]);
  });

  describe('PICK-SLOW: a pick\'s mask not kept leaves its photo unkept too, so no cut-out is answered without its mask', () => {
    /** Picks c (mask f) whose mask the link `fails`, the photo too from the sheet's bytes when `browsed`; what follows. */
    const pickWithFailingMask = async (fails: (request: Request) => Promise<Response>, { browsed = false, advance = 0 } = {}) => {
      const storage = await synced((r) => (r.url === url('f') ? fails(r) : Promise.resolve(new Response('img'))));
      if (browsed) await (await storage.open(BROWSED_MEDIA_CACHE)).put(url('c'), new Response('c-bytes', { status: 200 }));
      const told: string[] = [];
      const keeping = keepChosenPhotos(['h1'], choose('h1', 'c'), { storage, onKept: (head) => void told.push(head) });
      if (advance > 0) await vi.advanceTimersByTimeAsync(advance);
      const kept = await keeping;
      const answer = (await keptImages(['h1'], storage, choose('h1', 'c'))).get('h1');
      return { kept, told, answered: answer?.url, asked: storage.added.map((r) => r.url), owned: owned(storage) };
    };
    const untouched = { kept: 0, told: [], answered: url('a'), asked: [url('f')], owned: [url('a'), url('e')] };

    it('the mask answered 503', async () => {
      expect(await pickWithFailingMask(async () => new Response('down', { status: 503 }))).toEqual(untouched);
    });

    it('the mask lost at the wire (a network error)', async () => {
      expect(
        await pickWithFailingMask(async () => {
          throw new TypeError('Failed to fetch');
        }),
      ).toEqual(untouched);
    });

    it('the mask stalled: nothing came for 20 s, so its fetch gave up', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const stalls = (r: Request) => new Promise<Response>((_, fail) => r.signal.addEventListener('abort', () => fail(r.signal.reason)));
        expect(await pickWithFailingMask(stalls, { advance: KEPT_SYNC_STEP_MS })).toEqual(untouched);
      } finally {
        vi.useRealTimers();
      }
    });

    it('the mask answered 503 though the sheet loaded the photo', async () => {
      expect(await pickWithFailingMask(async () => new Response('down', { status: 503 }), { browsed: true })).toEqual(untouched);
    });
  });

  it('PICK-SLOW: tells nothing for a figure it kept nothing for', async () => {
    const storage = await synced();
    const onKept = vi.fn();
    expect(await keepChosenPhotos(['h1'], choose('h1', 'a'), { storage, onKept })).toBe(0);
    expect(onKept).not.toHaveBeenCalled();
  });

  it('does nothing where the browser has no Cache API, and reads the browser\'s caches when given none', async () => {
    expect(await keepChosenPhotos(['h1'], choose('h1', 'b'), { storage: undefined })).toBe(0);
    const storage = await synced();
    vi.stubGlobal('caches', storage);
    expect(await keepChosenPhotos(['h1'], choose('h1', 'b'))).toBe(1);
  });
});

describe('onImageKept (DESK1: what stores an image\'s bytes says so, so a mask that failed to load is read again at once)', () => {
  const lists = (m: Record<string, ProductImage[]>) => vi.fn(async (heads: readonly string[]) => new Map(heads.filter((h) => h in m).map((h) => [h, m[h]!])));
  const mask = (c: string) => ({ maskId: hex(c), contentType: 'image/png', url: url(c) });
  const H1 = { h1: [img('a', { primary: true, mask: mask('e') }), img('b')] };

  it('a sync tells each address once its bytes are stored, the mask too; one the link refused or answered 404 is not told', async () => {
    const storage = device(async (r) => (r.url === url('c') ? new Response('', { status: 503 }) : r.url === url('d') ? new Response('', { status: 404 }) : new Response('img')));
    const kept: string[] = [];
    const stored: boolean[] = [];
    const off = onImageKept((address) => {
      kept.push(address);
      stored.push(storage.stores.get(OWNED_MEDIA_CACHE)?.has(address) === true);
    });
    await syncKeptImages(['h1', 'h2', 'h3'], lists({ ...H1, h2: [img('c', { primary: true })], h3: [img('d', { primary: true })] }), { storage });
    expect(kept.sort()).toEqual([url('a'), url('e')]);
    expect(stored, 'told after the bytes are stored, never before').toEqual([true, true]);
    off();
  });

  it('a chosen photo kept from the copy the Photos sheet loaded is told too; a listener taken off hears nothing more', async () => {
    const storage = device();
    await syncKeptImages(['h1'], lists(H1), { storage });
    const kept: string[] = [];
    const off = onImageKept((address) => kept.push(address));
    await (await storage.open(BROWSED_MEDIA_CACHE)).put(new Request(url('b')), new Response('img'));
    storage.added.length = 0;
    expect(await keepChosenPhotos(['h1'], new Map([['h1', url('b')]]), { storage })).toBe(1);
    expect(storage.added, 'kept from the browsed copy: nothing downloaded').toEqual([]);
    expect(kept).toEqual([url('b')]);
    off();
    imageKept(url('b'));
    expect(kept).toEqual([url('b')]);
  });

  it('a listener that throws stops neither the others nor the sync: the image is still counted kept', async () => {
    const storage = device();
    const kept: string[] = [];
    const offBad = onImageKept(() => {
      throw new Error('a listener broke');
    });
    const off = onImageKept((address) => kept.push(address));
    expect(await syncKeptImages(['h1'], lists(H1), { storage })).toMatchObject({ added: 2, failed: 0 });
    expect(kept.sort()).toEqual([url('a'), url('e')]);
    offBad();
    off();
  });
});

// PHOTOS1 (Ross 11-04: a wall of name cards past the first cabinets, nothing asked for while he walked to them): what a sync
// left unfetched is fetched again from the lists the device kept, while the case view stays open, without reading any list.
describe('fillKeptImages (PHOTOS1)', () => {
  const lists = (m: Record<string, ProductImage[]>) => vi.fn(async (heads: readonly string[]) => new Map(heads.filter((h) => h in m).map((h) => [h, m[h]!])));
  const owned = (storage: ReturnType<typeof fakeCaches>) => [...(storage.stores.get(OWNED_MEDIA_CACHE)?.keys() ?? [])].sort();
  const mask = (c: string) => ({ maskId: hex(c), contentType: 'image/png', url: url(c) });
  const KEPT = { h1: [img('a', { primary: true, mask: mask('d') })], h2: [img('b', { primary: true })], h3: [img('c', { primary: true }), img('e')] };
  /** A device whose last sync kept h1..h3's lists and only a and its mask d: b and c were refused (503). The link then answers all. */
  const leftUnfetched = async () => {
    let refusing = true;
    const storage = device(async (r) => (refusing && (r.url === url('b') || r.url === url('c')) ? new Response('', { status: 503 }) : new Response('img')));
    expect(await syncKeptImages(['h1', 'h2', 'h3'], lists(KEPT), { storage })).toMatchObject({ added: 2, failed: 2 });
    refusing = false;
    storage.added.length = 0;
    return storage;
  };
  let uninstall: () => void = () => {};
  afterEach(() => uninstall());

  it('SHOWC-U6a F1: a page whose account another page changed fills nothing', async () => {
    const storage = await leftUnfetched();
    const before = storage.stores.get(OWNED_MEDIA_CACHE)?.size ?? 0;
    staleSession();
    try {
      expect(await fillKeptImages(['h1', 'h2', 'h3'], { storage })).toMatchObject({ added: 0 });
    } finally {
      localSession.value = undefined;
    }
    expect(storage.stores.get(OWNED_MEDIA_CACHE)?.size ?? 0).toBe(before);
  });

  it('fetches what the last sync left unfetched from the lists the device kept, asking the coordinator nothing: keptImages then answers it', async () => {
    const storage = await leftUnfetched();
    expect(await fillKeptImages(['h1', 'h2', 'h3'], { storage })).toEqual({ added: 2, absent: 0, failed: 0 });
    expect(storage.added.map((r) => [r.url, r.mode, r.credentials, r.cache]).sort()).toEqual([
      [url('b'), 'cors', 'omit', 'no-store'],
      [url('c'), 'cors', 'omit', 'no-store'],
    ]);
    expect(owned(storage)).toEqual([url('a'), url('b'), url('c'), url('d')].sort());
    expect([...(await keptImages(['h1', 'h2', 'h3'], storage)).keys()]).toEqual(['h1', 'h2', 'h3']);
    // nothing is left: a second fill asks nothing
    expect(await fillKeptImages(['h1', 'h2', 'h3'], { storage })).toEqual({ added: 0, absent: 0, failed: 0 });
    expect(storage.added).toHaveLength(2);
  });

  it('fetches first those of the heads `first` names, in its order, asked as each fetch starts; then the rest in the order kept', async () => {
    const storage = await leftUnfetched();
    await fillKeptImages(['h1', 'h2', 'h3'], { storage, concurrency: 1, first: () => ['h3', 'h1'] });
    expect(storage.added.map((r) => r.url)).toEqual([url('c'), url('b')]);
  });

  it('tells onKept what the device keeps as each image lands, the figures kept before with it', async () => {
    const storage = await leftUnfetched();
    const told: string[][] = [];
    await fillKeptImages(['h1', 'h2', 'h3'], { storage, concurrency: 1, onKept: (k) => told.push([...k.keys()].sort()) });
    expect(told).toEqual([
      ['h1', 'h2'],
      ['h1', 'h2', 'h3'],
    ]);
  });

  it('never fetches a withheld address, nor a figure with no kept list or one not asked about', async () => {
    const storage = await leftUnfetched();
    await (await storage.open(WITHHELD_CACHE)).put(withheldKey(url('c')), new Response(null));
    expect(await fillKeptImages(['h1', 'h3', 'h9'], { storage })).toEqual({ added: 0, absent: 0, failed: 0 });
    expect(storage.added).toEqual([]);
  });

  it('fetches a figure\'s image without its withheld mask, and tells it without that mask; with no kept list it asks nothing', async () => {
    let refusing = true;
    const storage = device(async () => (refusing ? new Response('', { status: 503 }) : new Response('img')));
    await syncKeptImages(['h1'], lists({ h1: KEPT.h1 }), { storage });
    refusing = false;
    storage.added.length = 0;
    await (await storage.open(WITHHELD_CACHE)).put(withheldKey(url('d')), new Response(null));
    const told: (CachedImage | undefined)[] = [];
    expect(await fillKeptImages(['h1'], { storage, onKept: (k) => told.push(k.get('h1')) })).toEqual({ added: 1, absent: 0, failed: 0 });
    expect(storage.added.map((r) => r.url)).toEqual([url('a')]);
    expect(told.at(-1)).toMatchObject({ url: url('a') });
    expect(told.at(-1)?.maskUrl).toBeUndefined();
    expect(await fillKeptImages(['h1'], { storage: device() })).toEqual({ added: 0, absent: 0, failed: 0 });
  });

  it('runs only while no sync holds the lock: another document syncing, it fetches nothing and answers undefined', async () => {
    uninstall = installFakeLocks();
    const storage = await leftUnfetched();
    let answer!: () => void;
    const other = syncKeptImages(['h1', 'h2', 'h3'], async () => {
      await new Promise<void>((res) => (answer = res));
      return new Map(Object.entries(KEPT));
    }, { storage });
    await new Promise((res) => setTimeout(res, 10));
    expect(await fillKeptImages(['h1', 'h2', 'h3'], { storage })).toBeUndefined();
    expect(storage.added).toEqual([]);
    answer();
    await other;
    expect(await fillKeptImages(['h1', 'h2', 'h3'], { storage })).toEqual({ added: 0, absent: 0, failed: 0 });
  });

  it('starts no fetch once its signal aborts', async () => {
    const storage = await leftUnfetched();
    const stop = new AbortController();
    stop.abort();
    expect(await fillKeptImages(['h1', 'h2', 'h3'], { storage, signal: stop.signal })).toEqual({ added: 0, absent: 0, failed: 0 });
    expect(storage.added).toEqual([]);
  });

  it('does nothing where the browser has no Cache API, and reads the browser\'s caches when given none', async () => {
    expect(await fillKeptImages(['h1'], { storage: undefined })).toEqual({ added: 0, absent: 0, failed: 0 });
    const storage = await leftUnfetched();
    vi.stubGlobal('caches', storage);
    expect(await fillKeptImages(['h2'])).toEqual({ added: 1, absent: 0, failed: 0 });
  });
});

// LISTLESS-RECHECK (PICS 11-22): a kept figure whose list came back empty is asked about again, alone, while the case view stays open.
describe('keepListless (LISTLESS-RECHECK)', () => {
  const lists = (m: Record<string, ProductImage[]>) => vi.fn(async (heads: readonly string[]) => new Map(heads.filter((h) => h in m).map((h) => [h, m[h]!])));
  const owned = (storage: ReturnType<typeof fakeCaches>) => [...(storage.stores.get(OWNED_MEDIA_CACHE)?.keys() ?? [])].sort();
  const mask = (c: string) => ({ maskId: hex(c), contentType: 'image/png', url: url(c) });
  /** A device whose last sync kept h1's list and image; h2 and h3 had none. */
  const synced = async () => {
    const storage = device();
    await syncKeptImages(['h1', 'h2', 'h3'], lists({ h1: [img('a', { primary: true })] }), { storage });
    storage.added.length = 0;
    return storage;
  };
  let uninstall: () => void = () => {};
  afterEach(() => uninstall());

  it('reads the lists of the heads still without a kept list, keeps those that now name an image and fetches it with its mask', async () => {
    const storage = await synced();
    const read = lists({ h2: [img('b', { primary: true, mask: mask('d') })], h3: [] });
    const done = await keepListless(['h1', 'h2', 'h3'], read, { storage });
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(['h2', 'h3']);
    expect(done).toEqual({ listed: new Set(['h1', 'h2']), filled: { added: 2, absent: 0, failed: 0 } });
    expect(owned(storage)).toEqual([url('a'), url('b'), url('d')].sort());
    expect(await keptImage('h2', storage)).toMatchObject({ url: url('b'), maskUrl: url('d') });
    expect(await recallImages('h3', storage)).toBeUndefined();
  });

  it('asks nothing when every head has a kept list, and fetches what those lists still miss', async () => {
    const storage = await synced();
    await rememberImages('h2', [{ url: url('b'), width: 1, height: 1, role: 'gallery', primary: true }], storage);
    const read = lists({});
    expect(await keepListless(['h2'], read, { storage })).toEqual({ listed: new Set(['h2']), filled: { added: 1, absent: 0, failed: 0 } });
    expect(read).not.toHaveBeenCalled();
  });

  it('keeps nothing for a list with no image the client may keep, and fetches nothing', async () => {
    const storage = await synced();
    const off = create(ProductImageSchema, { derivativeId: hex('b'), role: 'gallery', primary: true, url: 'https://elsewhere.example/b', width: 1, height: 1 });
    expect(await keepListless(['h2'], lists({ h2: [off] }), { storage })).toEqual({ listed: new Set(), filled: { added: 0, absent: 0, failed: 0 } });
    expect(storage.added).toEqual([]);
    expect(await recallImages('h2', storage)).toBeUndefined();
  });

  it('forgets a withheld address a fresh list carries again before it fetches it', async () => {
    const storage = await synced();
    await (await storage.open(WITHHELD_CACHE)).put(withheldKey(url('b')), new Response(null));
    await keepListless(['h2'], lists({ h2: [img('b', { primary: true })] }), { storage });
    expect(await withheldAddresses(storage)).toEqual(new Set());
    expect(owned(storage)).toContain(url('b'));
  });

  it('a read that fails throws, keeping and fetching nothing', async () => {
    const storage = await synced();
    const read = vi.fn(async () => {
      throw new Error('UNAVAILABLE');
    });
    await expect(keepListless(['h2'], read, { storage })).rejects.toThrow('UNAVAILABLE');
    expect(await recallImages('h2', storage)).toBeUndefined();
    expect(storage.added).toEqual([]);
  });

  it('its signal aborted while the lists are read: keeps and fetches nothing', async () => {
    const storage = await synced();
    const stop = new AbortController();
    const read = vi.fn(async () => {
      stop.abort();
      return new Map([['h2', [img('b', { primary: true })]]]);
    });
    await expect(keepListless(['h2'], read, { storage, signal: stop.signal })).rejects.toThrow();
    expect(await recallImages('h2', storage)).toBeUndefined();
    expect(storage.added).toEqual([]);
  });

  it('runs only while no sync holds the lock: another document syncing, it asks nothing and answers undefined', async () => {
    uninstall = installFakeLocks();
    const storage = await synced();
    let answer!: () => void;
    const other = syncKeptImages(['h1'], async () => {
      await new Promise<void>((res) => (answer = res));
      return new Map([['h1', [img('a', { primary: true })]]]);
    }, { storage });
    await new Promise((res) => setTimeout(res, 10));
    const read = lists({ h2: [img('b', { primary: true })] });
    expect(await keepListless(['h2'], read, { storage })).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
    answer();
    await other;
    expect(await keepListless(['h2'], read, { storage })).toEqual({ listed: new Set(['h2']), filled: { added: 1, absent: 0, failed: 0 } });
  });

  it('does nothing where the browser has no Cache API, and reads the browser\'s caches when given none', async () => {
    const read = lists({ h2: [img('b', { primary: true })] });
    expect(await keepListless(['h2'], read, { storage: undefined })).toEqual({ listed: new Set(), filled: { added: 0, absent: 0, failed: 0 } });
    expect(read).not.toHaveBeenCalled();
    const storage = await synced();
    vi.stubGlobal('caches', storage);
    expect(await keepListless(['h2'], read)).toEqual({ listed: new Set(['h2']), filled: { added: 1, absent: 0, failed: 0 } });
  });

  it('unlisted: the heads the device keeps no list for after a sync, one with no image it may keep among them, in the order given', async () => {
    const storage = device();
    const off = create(ProductImageSchema, { derivativeId: hex('c'), role: 'gallery', primary: true, url: 'https://elsewhere.example/c', width: 1, height: 1 });
    await syncKeptImages(['h1', 'h2', 'h3'], lists({ h1: [img('a', { primary: true })], h3: [off] }), { storage });
    expect(await unlisted(['h3', 'h1', 'h2'], storage)).toEqual(['h3', 'h2']);
    expect(await unlisted(['h1'], storage)).toEqual([]);
    expect(await unlisted(['h1'], undefined)).toEqual([]);
    vi.stubGlobal('caches', storage);
    expect(await unlisted(['h2'])).toEqual(['h2']);
  });
});

// PHOTOS1 (11-05: 262 of 413 display-copy requests answered 404 at 115-475 ms each, the server's backlog of display copies still
// draining): a missing display copy is no failure of the link, is not asked again in a loop, and never holds the others up.
describe('a display copy not made yet (404) (PHOTOS1)', () => {
  const lists = (m: Record<string, ProductImage[]>) => vi.fn(async (heads: readonly string[]) => new Map(heads.filter((h) => h in m).map((h) => [h, m[h]!])));
  const KEPT = { h1: [img('a', { primary: true })], h2: [img('b', { primary: true })] };
  const notYet = (...cs: string[]) => async (r: Request) => (cs.some((c) => r.url === url(c)) ? new Response('not found', { status: 404 }) : new Response('img'));
  afterEach(() => vi.useRealTimers());

  it('is counted absent, not failed: the sync left nothing unfetched that the link could have brought', async () => {
    const storage = device(notYet('b'));
    expect(await syncKeptImages(['h1', 'h2'], lists(KEPT), { storage })).toMatchObject({ added: 1, failed: 0, absent: 1 });
  });

  it(`is not asked again by a sync or a fill for ABSENT_RECHECK_MS (10 min), and is after`, async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
    const storage = device(notYet('b'));
    await syncKeptImages(['h1', 'h2'], lists(KEPT), { storage });
    expect(storage.added.map((r) => r.url)).toEqual([url('a'), url('b')]);
    vi.setSystemTime(1_000_000 + ABSENT_RECHECK_MS - 1);
    expect(await syncKeptImages(['h1', 'h2'], lists(KEPT), { storage })).toMatchObject({ added: 0, failed: 0, absent: 1 });
    expect(await fillKeptImages(['h1', 'h2'], { storage })).toEqual({ added: 0, absent: 1, failed: 0 });
    expect(storage.added).toHaveLength(2);
    vi.setSystemTime(1_000_000 + ABSENT_RECHECK_MS);
    expect(await fillKeptImages(['h1', 'h2'], { storage })).toEqual({ added: 0, absent: 1, failed: 0 });
    expect(storage.added.map((r) => r.url)).toEqual([url('a'), url('b'), url('b')]);
    expect(ABSENT_RECHECK_MS).toBe(10 * 60_000);
  });

  it(`remembers at most ${4 * MAX_KEPT_FIGURES} addresses (4 a kept figure): one more is not remembered while all are recent, and is once theirs are due`, async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
    const n = 4 * MAX_KEPT_FIGURES + 1;
    const at = (i: number) => `${D}/f${i.toString(16).padStart(63, '0')}`;
    const heads = Array.from({ length: n }, (_, i) => `h${i}`);
    const all = new Map(heads.map((h, i) => [h, [img('a', { primary: true, url: at(i) })]]));
    const storage = device(async () => new Response('not found', { status: 404 }));
    await syncKeptImages(heads, async () => all, { storage, max: n, concurrency: 1 });
    expect(storage.added).toHaveLength(n);
    storage.added.length = 0;
    // the first asked is remembered, the last (past the cap) is not: nothing remembered is forgotten for it
    expect(await syncKeptImages(['h0', `h${n - 1}`], async () => all, { storage })).toMatchObject({ added: 0, failed: 0, absent: 2 });
    expect(storage.added.map((r) => r.url)).toEqual([at(n - 1)]);
    // 10 min on, the addresses remembered are due: the next 404 takes the place of one
    vi.setSystemTime(1_000_000 + ABSENT_RECHECK_MS);
    storage.added.length = 0;
    await syncKeptImages([`h${n - 1}`], async () => all, { storage });
    expect(await syncKeptImages([`h${n - 1}`], async () => all, { storage })).toMatchObject({ added: 0, failed: 0, absent: 1 });
    expect(storage.added.map((r) => r.url)).toEqual([at(n - 1)]);
  });

  it('is remembered per device: another device\'s caches ask for it', async () => {
    const one = device(notYet('b'));
    await syncKeptImages(['h1', 'h2'], lists(KEPT), { storage: one });
    const other = device(notYet('b'));
    await syncKeptImages(['h1', 'h2'], lists(KEPT), { storage: other });
    expect(other.added.map((r) => r.url)).toEqual([url('a'), url('b')]);
  });
});

// PHOTOS1 fix round (B1: an origin refusing an image was asked again by every fill, 600 requests each 30 s for 300 figures,
// a full device downloading each image only to drop it): a fill backs off per address, and a full device ends the fetching.
describe('an address the link refused: a fill asks it again only after a wait that doubles (PHOTOS1)', () => {
  const lists = (m: Record<string, ProductImage[]>) => vi.fn(async (heads: readonly string[]) => new Map(heads.filter((h) => h in m).map((h) => [h, m[h]!])));
  const KEPT = { h1: [img('a', { primary: true })], h2: [img('b', { primary: true })] };
  const T0 = 1_000_000;
  afterEach(() => vi.useRealTimers());

  it(`waits REFUSED_WAIT_MS (30 s) after a fill's refusal, then twice as long after each, at most ${10} min; answering when it may ask`, async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: T0 });
    const storage = device(async (r) => (r.url === url('b') ? new Response('', { status: 503 }) : new Response('img')));
    await syncKeptImages(['h1', 'h2'], lists(KEPT), { storage });
    const asked = () => storage.added.filter((r) => r.url === url('b')).length;
    expect(asked()).toBe(1);
    // the sync's refusal holds nothing back: the fill after it asks at once
    expect(await fillKeptImages(['h1', 'h2'], { storage })).toEqual({ added: 0, absent: 0, failed: 1, retryAt: T0 + REFUSED_WAIT_MS });
    expect(asked()).toBe(2);
    let at = T0;
    let times = 2;
    const waits = [30_000, 60_000, 120_000, 240_000, 480_000, 600_000, 600_000];
    for (const [i, wait] of waits.entries()) {
      const due = at + wait;
      vi.setSystemTime(due - 1);
      expect(await fillKeptImages(['h1', 'h2'], { storage })).toEqual({ added: 0, absent: 0, failed: 1, retryAt: due });
      expect(asked()).toBe(times);
      vi.setSystemTime(due);
      const next = waits[i + 1] ?? REFUSED_WAIT_MAX_MS;
      expect(await fillKeptImages(['h1', 'h2'], { storage })).toEqual({ added: 0, absent: 0, failed: 1, retryAt: due + next });
      times += 1;
      expect(asked()).toBe(times);
      at = due;
    }
    expect([REFUSED_WAIT_MS, REFUSED_WAIT_MAX_MS]).toEqual([30_000, 10 * 60_000]);
  });

  it('a sync asks a held address all the same; one served forgets its refusals, so its next wait starts at 30 s again', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: T0 });
    let refusing = true;
    const storage = device(async (r) => (refusing && r.url === url('b') ? new Response('', { status: 503 }) : new Response('img')));
    await syncKeptImages(['h1', 'h2'], lists(KEPT), { storage });
    await fillKeptImages(['h1', 'h2'], { storage });
    vi.setSystemTime(T0 + REFUSED_WAIT_MS);
    // refused twice by fills: held 60 s now
    expect(await fillKeptImages(['h1', 'h2'], { storage })).toMatchObject({ retryAt: T0 + 3 * REFUSED_WAIT_MS });
    refusing = false;
    expect(await syncKeptImages(['h1', 'h2'], lists(KEPT), { storage })).toMatchObject({ added: 1, failed: 0 });
    // its bytes gone again (another document's sync evicted them), and the link refusing again
    await (await storage.open(OWNED_MEDIA_CACHE)).delete(url('b'));
    refusing = true;
    const before = storage.added.length;
    expect(await fillKeptImages(['h1', 'h2'], { storage })).toEqual({ added: 0, absent: 0, failed: 1, retryAt: T0 + 2 * REFUSED_WAIT_MS });
    expect(storage.added.length).toBe(before + 1);
  });

  it('a sync that backs off (a figure added while the case view is open) asks no address a fill holds, and holds one it is refused (PHOTOS1)', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: T0 });
    const storage = device(async (r) => (r.url === url('a') ? new Response('img') : new Response('', { status: 503 })));
    await syncKeptImages(['h1', 'h2'], lists(KEPT), { storage });
    await fillKeptImages(['h1', 'h2'], { storage });
    expect(storage.added.map((r) => r.url)).toEqual([url('a'), url('b'), url('b')]);
    // h3 added: its sync does not ask b (held 30 s), asks c, and holds c as a fill would
    const three = { ...KEPT, h3: [img('c', { primary: true })] };
    expect(await syncKeptImages(['h1', 'h2', 'h3'], lists(three), { storage, backOff: true })).toMatchObject({ added: 0, failed: 2, retryAt: T0 + REFUSED_WAIT_MS });
    expect(storage.added.map((r) => r.url)).toEqual([url('a'), url('b'), url('b'), url('c')]);
    expect(await syncKeptImages(['h1', 'h2', 'h3'], lists(three), { storage, backOff: true })).toMatchObject({ added: 0, failed: 2, retryAt: T0 + REFUSED_WAIT_MS });
    expect(storage.added).toHaveLength(4);
    // a sync that does not back off asks both all the same
    const plain = await syncKeptImages(['h1', 'h2', 'h3'], lists(three), { storage });
    expect(plain).toMatchObject({ added: 0, failed: 2 });
    expect(plain).not.toHaveProperty('retryAt');
    expect(storage.added.map((r) => r.url).slice(4).sort()).toEqual([url('b'), url('c')]);
  });

  it('a fetch the fill itself stopped (its case view gone) is no refusal: the next fill asks it at once', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: T0 });
    let hang = false;
    const storage = device((r) =>
      hang && r.url === url('b')
        ? new Promise<Response>((_res, rej) => r.signal.addEventListener('abort', () => rej(r.signal.reason)))
        : Promise.resolve(r.url === url('b') ? new Response('', { status: 503 }) : new Response('img')),
    );
    await syncKeptImages(['h1', 'h2'], lists(KEPT), { storage });
    hang = true;
    const stop = new AbortController();
    const filling = fillKeptImages(['h1', 'h2'], { storage, signal: stop.signal });
    await vi.waitFor(() => expect(storage.added).toHaveLength(3));
    stop.abort();
    await filling;
    hang = false;
    const now = Date.now();
    expect(await fillKeptImages(['h1', 'h2'], { storage })).toEqual({ added: 0, absent: 0, failed: 1, retryAt: now + REFUSED_WAIT_MS });
    expect(storage.added).toHaveLength(4);
  });

  it('is remembered per device: another device\'s fill asks at once', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: T0 });
    const refuse = async (r: Request) => (r.url === url('b') ? new Response('', { status: 503 }) : new Response('img'));
    const one = device(refuse);
    await syncKeptImages(['h1', 'h2'], lists(KEPT), { storage: one });
    await fillKeptImages(['h1', 'h2'], { storage: one });
    const other = device(refuse);
    await syncKeptImages(['h1', 'h2'], lists(KEPT), { storage: other });
    other.added.length = 0;
    await fillKeptImages(['h1', 'h2'], { storage: other });
    expect(other.added.map((r) => r.url)).toEqual([url('b')]);
  });
});

// PHOTOS1 fix round 3 (X1: both memories held 2 x MAX_KEPT_FIGURES addresses, oldest forgotten first; a fill walks its
// addresses in the same order each time, so past that each one it remembered forgot the next it would check, and every fill
// asked every refused address again, every 30 s): they hold as many addresses as a fill may ask for, and a full memory forgets
// only an address whose wait is over, never one still held.
describe('the refusal and 404 memories past 3,000 addresses (PHOTOS1)', () => {
  const T0 = 1_000_000;
  const hx = (n: number, salt: string) => (salt + n.toString(16)).padStart(64, '0');
  const at = (n: number, salt: string) => `${D}/${hx(n, salt)}`;
  afterEach(() => vi.useRealTimers());
  /** `figures` kept figures, each a primary with its mask; the first `chosen` with a second photo (and its mask) chosen. */
  async function world(figures: number, chosen: number, answer: (r: Request) => Response) {
    const heads = Array.from({ length: figures }, (_, i) => `h${i}`);
    const all = new Map<string, ProductImage[]>();
    const choices = new Map<string, string>();
    for (const [i, h] of heads.entries()) {
      const rows = [img('a', { primary: true, derivativeId: hx(i, 'a'), url: at(i, 'a'), mask: { maskId: hx(i, 'f'), contentType: 'image/png', url: at(i, 'f') } })];
      if (i < chosen) {
        rows.push(img('b', { derivativeId: hx(i, 'b'), url: at(i, 'b'), mask: { maskId: hx(i, 'e'), contentType: 'image/png', url: at(i, 'e') } }));
        choices.set(h, at(i, 'b'));
      }
      all.set(h, rows);
    }
    const storage = device(async (r) => answer(r));
    await syncKeptImages(heads, async () => all, { storage, choices });
    return { heads, storage, choices };
  }

  it(`a fill backs off on every address of ${MAX_KEPT_FIGURES} figures with 100 chosen photos (3,200 addresses), the origin refusing all`, async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: T0 });
    const { heads, storage, choices } = await world(MAX_KEPT_FIGURES, 100, () => new Response('', { status: 503 }));
    expect(new Set(storage.added.map((r) => r.url)).size).toBe(3200);
    const asked: number[] = [];
    const waits: number[] = [];
    for (let n = 0; n < 7; n += 1) {
      const before = storage.added.length;
      const done = await fillKeptImages(heads, { storage, choices });
      asked.push(storage.added.length - before);
      waits.push((done!.retryAt! - Date.now()) / 1000);
      // the hook's gate: REFILL_AFTER_MS at the soonest, else the soonest address's wait
      vi.setSystemTime(Math.max(Date.now() + REFUSED_WAIT_MS, done!.retryAt!));
    }
    expect(waits).toEqual([30, 60, 120, 240, 480, 600, 600]);
    expect(asked).toEqual([3200, 3200, 3200, 3200, 3200, 3200, 3200]);
  }, 60_000);

  // A full memory: each address a fill is refused again takes its own place, so none it holds is forgotten (S1).
  it(`a fill backs off on every address of ${MAX_KEPT_FIGURES} figures each with a chosen photo (${4 * MAX_KEPT_FIGURES} addresses, a full memory), the origin refusing all`, async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: T0 });
    const { heads, storage, choices } = await world(MAX_KEPT_FIGURES, MAX_KEPT_FIGURES, () => new Response('', { status: 503 }));
    expect(new Set(storage.added.map((r) => r.url)).size).toBe(4 * MAX_KEPT_FIGURES);
    const asked: number[] = [];
    const waits: number[] = [];
    for (let n = 0; n < 6; n += 1) {
      const before = storage.added.length;
      const done = await fillKeptImages(heads, { storage, choices });
      asked.push(storage.added.length - before);
      waits.push((done!.retryAt! - Date.now()) / 1000);
      vi.setSystemTime(Math.max(Date.now() + REFUSED_WAIT_MS, done!.retryAt!));
    }
    expect(waits).toEqual([30, 60, 120, 240, 480, 600]);
    expect(asked).toEqual(Array(6).fill(4 * MAX_KEPT_FIGURES));
  }, 60_000);

  it(`a 404 of ${MAX_KEPT_FIGURES} figures with 100 chosen photos is not asked again for 10 min, one address refused all along`, async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: T0 });
    const refused = at(0, 'a');
    const { heads, storage, choices } = await world(MAX_KEPT_FIGURES, 100, (r) => (r.url === refused ? new Response('', { status: 503 }) : new Response('nf', { status: 404 })));
    const asked404: number[] = [];
    while (Date.now() < T0 + ABSENT_RECHECK_MS) {
      const before = storage.added.length;
      const done = await fillKeptImages(heads, { storage, choices });
      asked404.push(storage.added.slice(before).filter((r) => r.url !== refused).length);
      vi.setSystemTime(Math.max(Date.now() + REFUSED_WAIT_MS, done!.retryAt!));
    }
    expect(asked404).toEqual([0, 0, 0, 0, 0]);
  }, 60_000);

  it(`remembers ${4 * MAX_KEPT_FIGURES} refused addresses (4 a kept figure); one more, all still held, is not remembered and nothing held is forgotten`, async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: T0 });
    const n = 4 * MAX_KEPT_FIGURES + 1;
    const one = (i: number) => `${D}/f${i.toString(16).padStart(63, '0')}`;
    const heads = Array.from({ length: n }, (_, i) => `h${i}`);
    const all = new Map(heads.map((h, i) => [h, [img('a', { primary: true, url: one(i) })]]));
    const storage = device(async () => new Response('', { status: 503 }));
    await syncKeptImages(heads, async () => all, { storage, max: n, concurrency: 1 });
    await fillKeptImages(heads, { storage, concurrency: 1 });
    storage.added.length = 0;
    vi.setSystemTime(T0 + 1);
    // the first asked is held, the last (past the cap) is asked again
    expect(await fillKeptImages(heads, { storage, concurrency: 1 })).toMatchObject({ added: 0, failed: n, absent: 0 });
    expect(storage.added.map((r) => r.url)).toEqual([one(n - 1)]);
    // 30 s on, the addresses remembered are due: the next refusal takes the place of one
    vi.setSystemTime(T0 + REFUSED_WAIT_MS);
    storage.added.length = 0;
    await fillKeptImages([`h${n - 1}`], { storage });
    expect(await fillKeptImages([`h${n - 1}`], { storage })).toEqual({ added: 0, absent: 0, failed: 1, retryAt: T0 + 2 * REFUSED_WAIT_MS });
    expect(storage.added.map((r) => r.url)).toEqual([one(n - 1)]);
  }, 60_000);
});

describe('a device out of space (QuotaExceededError) (PHOTOS1)', () => {
  const lists = (m: Record<string, ProductImage[]>) => vi.fn(async (heads: readonly string[]) => new Map(heads.filter((h) => h in m).map((h) => [h, m[h]!])));
  const heads = ['h1', 'h2', 'h3', 'h4'];
  const KEPT = Object.fromEntries(heads.map((h, i) => [h, [img('abcd'[i]!, { primary: true })]]));
  /** A device whose owned cache takes `room` images, then refuses each write for want of space. */
  const full = (room: number, storage: ReturnType<typeof fakeCaches>) => {
    const open = storage.open.bind(storage);
    storage.open = (async (name: string) => {
      const cache = await open(name);
      if (name !== OWNED_MEDIA_CACHE) return cache;
      const put = cache.put.bind(cache);
      cache.put = async (...args: Parameters<Cache['put']>) => {
        if (room <= 0) throw new DOMException('the device is full', 'QuotaExceededError');
        room -= 1;
        return put(...args);
      };
      return cache;
    }) as typeof storage.open;
    return storage;
  };

  it('ends a fill at the first image it refuses to keep: no other fetch starts, and it answers full, with no time to ask again (a sync fetches on: below)', async () => {
    let refusing = true;
    const storage = device(async () => (refusing ? new Response('', { status: 503 }) : new Response('img')));
    await syncKeptImages(heads, lists(KEPT), { storage });
    refusing = false;
    full(1, storage);
    storage.added.length = 0;
    expect(await fillKeptImages(heads, { storage, concurrency: 1 })).toEqual({ added: 1, absent: 0, failed: 1, full: true });
    expect(storage.added).toHaveLength(2);
  });
});

describe('how many images a sync fetches at once (PHOTOS1)', () => {
  it(`is ${8} by default (KEPT_FETCHES): enough to fill a wall while each missing display copy takes its 404`, async () => {
    let inFlight = 0;
    let most = 0;
    const storage = device(async () => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise((res) => setTimeout(res, 5));
      inFlight -= 1;
      return new Response('img');
    });
    const heads = Array.from({ length: 20 }, (_, i) => `h${i}`);
    const m = new Map(heads.map((h, i) => [h, [img('a', { primary: true, url: `${D}/${i.toString(16).padStart(64, 'a')}` })]]));
    await syncKeptImages(heads, async () => m, { storage });
    expect(KEPT_FETCHES).toBe(8);
    expect(most).toBe(8);
  });
});

describe('rememberImages / recallImages', () => {
  it('keeps a figure\'s list and gives it back, and forgets it when the fresh list is empty', async () => {
    const storage = device();
    const list = toCachedImages([img('a', { primary: true })]);
    await rememberImages('h1', list, storage);
    expect(await recallImages('h1', storage)).toEqual(list);
    expect(await recallImages('h2', storage)).toBeUndefined();
    await rememberImages('h1', [], storage);
    expect(await recallImages('h1', storage)).toBeUndefined();
  });

  it('DESK1: the kept list gives the colour and thumbhash back (the Photos tab out of reach shows them)', async () => {
    const storage = device();
    await rememberImages('h1', toCachedImages([img('a', { primary: true, dominantColor: '#8a9bb0', thumbhash: new Uint8Array([1, 2, 3]) })]), storage);
    expect((await recallImages('h1', storage))![0]).toMatchObject({ dominantColor: '#8a9bb0', thumbhash: 'AQID' });
  });

  it('reads nothing from a record it cannot parse', async () => {
    const storage = device();
    await (await storage.open(IMAGE_LISTS_CACHE)).put(new Request('http://localhost:3000/__fc/image-list/h1'), new Response('{'));
    expect(await recallImages('h1', storage)).toBeUndefined();
  });

  it('answers undefined where the browser has no Cache API', async () => {
    expect(await recallImages('h1', undefined)).toBeUndefined();
    await expect(rememberImages('h1', [], undefined)).resolves.toBeUndefined();
  });
});

describe('syncKeptImages', () => {
  const lists = (m: Record<string, ProductImage[]>) => vi.fn(async (heads: readonly string[]) => new Map(heads.filter((h) => h in m).map((h) => [h, m[h]!])));
  const owned = async (storage: ReturnType<typeof fakeCaches>) => [...(storage.stores.get(OWNED_MEDIA_CACHE)?.keys() ?? [])].sort();

  it('caches the primary image and its mask of every owned figure, by a CORS request without credentials or the HTTP cache', async () => {
    const storage = device();
    const fetchLists = lists({
      h1: [img('a', { primary: true, mask: { maskId: hex('f'), contentType: 'image/png', url: url('f') } }), img('b')],
      h2: [img('c')],
    });
    const result = await syncKeptImages(['h1', 'h2', 'h3'], fetchLists, { storage });
    expect(fetchLists).toHaveBeenCalledWith(['h1', 'h2', 'h3'], expect.any(Function), undefined);
    expect(await owned(storage)).toEqual([url('a'), url('c'), url('f')].sort());
    expect(storage.added.every((r) => r.mode === 'cors' && r.credentials === 'omit')).toBe(true);
    // The origin answers immutable: a byte the HTTP cache kept would outlive its eviction from the owned cache.
    expect(storage.added.map((r) => r.cache)).toEqual(['no-store', 'no-store', 'no-store']);
    expect(await recallImages('h1', storage)).toHaveLength(2);
    expect(await recallImages('h3', storage)).toBeUndefined();
    expect(result).toEqual({ figures: 2, images: 3, added: 3, evicted: 0, failed: 0, absent: 0 });
  });

  it('evicts with the collection: a figure no longer owned loses its list and its images', async () => {
    const storage = device();
    await syncKeptImages(['h1', 'h2'], lists({ h1: [img('a', { primary: true })], h2: [img('c', { primary: true })] }), { storage });
    const result = await syncKeptImages(['h1'], lists({ h1: [img('a', { primary: true })] }), { storage });
    expect(await owned(storage)).toEqual([url('a')]);
    expect(await recallImages('h2', storage)).toBeUndefined();
    expect(result).toMatchObject({ added: 0, evicted: 1 });
  });

  it('replaces a figure\'s list with the fresh one: a withdrawn image or mask is dropped from the cache', async () => {
    const storage = device();
    await syncKeptImages(['h1'], lists({ h1: [img('a', { primary: true, mask: { maskId: hex('f'), contentType: '', url: url('f') } })] }), { storage });
    await syncKeptImages(['h1'], lists({ h1: [img('b', { primary: true })] }), { storage });
    expect(await owned(storage)).toEqual([url('b')]);
    expect((await recallImages('h1', storage))?.map((i) => i.url)).toEqual([url('b')]);
  });

  it('keeps at most `max` figures, the first in the order given', async () => {
    const storage = device();
    const fetchLists = lists({ h1: [img('a')], h2: [img('b')], h3: [img('c')] });
    await syncKeptImages(['h1', 'h1', 'h2', 'h3'], fetchLists, { storage, max: 2 });
    expect(fetchLists).toHaveBeenCalledWith(['h1', 'h2'], expect.any(Function), undefined);
    expect(await owned(storage)).toEqual([url('a'), url('b')]);
  });

  it('counts an image it could not fetch and carries on', async () => {
    const storage = device(async (r) => (r.url === url('a') ? new Response('', { status: 503 }) : new Response('img')));
    const result = await syncKeptImages(['h1', 'h2'], lists({ h1: [img('a')], h2: [img('b')] }), { storage, concurrency: 1 });
    expect(await owned(storage)).toEqual([url('b')]);
    expect(result).toMatchObject({ added: 1, failed: 1 });
  });

  it('keeps no image answered without a body (a 204): it counts as not fetched, and the figure is drawn as its plate', async () => {
    const storage = device(async (r) => (r.url === url('a') ? new Response(null, { status: 204 }) : new Response('img')));
    const result = await syncKeptImages(['h1', 'h2'], lists({ h1: [img('a', { primary: true })], h2: [img('b', { primary: true })] }), { storage });
    expect(result).toMatchObject({ added: 1, failed: 1 });
    expect(await owned(storage)).toEqual([url('b')]);
    expect(await keptImage('h1', storage)).toBeUndefined();
  });

  it('tells onKept what the device keeps once the kept lists are written and again as each image lands, while the rest still come (IMG-SHOW-1)', async () => {
    let release!: () => void;
    const released = new Promise<void>((res) => (release = res));
    const storage = device(async (r) => {
      if (r.url === url('f')) await released;
      return new Response('img');
    });
    await rememberImages('h1', [{ url: url('a'), width: 600, height: 800, role: 'gallery', primary: false }], storage);
    await (await storage.open(OWNED_MEDIA_CACHE)).put(url('a'), new Response('kept'));
    const told: string[][] = [];
    const onKept = (kept: ReadonlyMap<string, CachedImage>) => told.push([...kept].map(([head, i]) => `${head} ${i.url.slice(-1)}${i.maskUrl === undefined ? '' : `+${i.maskUrl.slice(-1)}`}`));
    const fetchLists = lists({ h1: [img('a')], h2: [img('b', { mask: { maskId: hex('f'), contentType: 'image/png', url: url('f') } })], h3: [img('c')] });
    const sync = syncKeptImages(['h1', 'h2', 'h3'], fetchLists, { storage, concurrency: 1, onKept });
    // the mask's link holds its answer: what was told so far stands while the sync waits on it
    await vi.waitFor(() => expect(told).toEqual([['h1 a'], ['h1 a', 'h2 b+f']]));
    release();
    await sync;
    expect(told).toEqual([['h1 a'], ['h1 a', 'h2 b+f'], ['h1 a', 'h2 b+f'], ['h1 a', 'h2 b+f', 'h3 c']]);
    expect(new Map(told.at(-1)!.map((t) => [t.split(' ')[0], t]))).toEqual(
      new Map([...(await keptImages(['h1', 'h2', 'h3'], storage))].map(([head, i]) => [head, `${head} ${i.url.slice(-1)}${i.maskUrl === undefined ? '' : `+${i.maskUrl.slice(-1)}`}`])),
    );
  });

  it('does nothing where the browser has no Cache API', async () => {
    const fetchLists = lists({});
    expect(await syncKeptImages(['h1'], fetchLists, { storage: undefined })).toEqual({ figures: 0, images: 0, added: 0, evicted: 0, failed: 0, absent: 0 });
    expect(fetchLists).not.toHaveBeenCalled();
  });
});

// FETCH-FIRST (10-31: on a slow link, the case arranged by series, its default, the first figure in view stood as its plate for
// about a minute: the sync fetched in head-id order, whatever the case showed)
describe('syncKeptImages: the figures the case view shows first (FETCH-FIRST)', () => {
  const lists = (m: Record<string, ProductImage[]>) => vi.fn(async (heads: readonly string[]) => new Map(heads.filter((h) => h in m).map((h) => [h, m[h]!])));
  const mask = (c: string) => ({ maskId: hex(c), contentType: 'image/png', url: url(c) });
  /** h1 to h4, each an image with its mask: a+e, b+f, c+8, d+9. */
  const four = () => lists({ h1: [img('a', { mask: mask('e') })], h2: [img('b', { mask: mask('f') })], h3: [img('c', { mask: mask('8') })], h4: [img('d', { mask: mask('9') })] });
  const KEPT = ['h1', 'h2', 'h3', 'h4'];
  /** The images the sync fetched, in the order it asked for them, by their last letter. */
  const asked = (storage: ReturnType<typeof fakeCaches>) => storage.added.map((r) => r.url.slice(-1)).join('');

  it('fetches the images of the heads `first` names in its order, each before its mask, then every other kept figure\'s in the order kept', async () => {
    const storage = device();
    const result = await syncKeptImages(KEPT, four(), { storage, concurrency: 1, first: () => ['h3', 'h9', 'h1', 'h3'] });
    expect(asked(storage)).toBe('c8aebfd9');
    expect(result).toEqual({ figures: 4, images: 8, added: 8, evicted: 0, failed: 0, absent: 0 });
  });

  it('fetches in the order kept without `first`, or with one that names no kept figure', async () => {
    for (const first of [undefined, () => [], () => ['h9']]) {
      const storage = device();
      await syncKeptImages(KEPT, four(), { storage, concurrency: 1, ...(first === undefined ? {} : { first }) });
      expect(asked(storage)).toBe('aebfc8d9');
    }
  });

  it('asks `first` as each fetch starts: the view moved part way, what it shows now comes next, and what it no longer names goes back to the order kept', async () => {
    let first: readonly string[] = ['h2', 'h3'];
    // the case view moves while the first image is on its way
    const storage = device(async (r) => {
      if (r.url === url('b')) first = ['h4'];
      return new Response('img');
    });
    const result = await syncKeptImages(KEPT, four(), { storage, concurrency: 1, first: () => first });
    expect(asked(storage)).toBe('bd9aefc8');
    expect(result).toMatchObject({ added: 8, failed: 0 });
  });

  it('fetches an image two figures share where the earlier of them in `first` comes', async () => {
    const storage = device();
    await syncKeptImages(['h1', 'h2', 'h3'], lists({ h1: [img('a')], h2: [img('b')], h3: [img('b')] }), { storage, concurrency: 1, first: () => ['h3'] });
    expect(asked(storage)).toBe('ba');
  });
});

describe('fetchImageLists', () => {
  it('asks in batches of 200 heads for pages of 200 rows, follows every page, and joins a figure\'s rows across pages', async () => {
    const heads = Array.from({ length: 201 }, (_, i) => `h${i}`);
    const getProductImages = vi.fn(async (req: { headIds: string[]; pageSize?: number; pageToken?: string }) => {
      if (req.headIds.length === 1) return { products: [{ headId: 'h200', images: [img('z')] }], nextPageToken: '' };
      if (!req.pageToken) return { products: [{ headId: 'h0', images: [img('a', { primary: true })] }], nextPageToken: 't2' };
      return { products: [{ headId: 'h0', images: [img('b')] }, { headId: 'h1', images: [img('c')] }], nextPageToken: '' };
    });
    const got = await fetchImageLists({ getProductImages } as never, heads);
    // LOAD2: the second batch is read beside the first, so its call comes before the first batch's second page
    expect(getProductImages.mock.calls.map(([r]) => [r.headIds.length, r.pageSize, r.pageToken ?? ''])).toEqual([[200, 200, ''], [1, 200, ''], [200, 200, 't2']]);
    expect([...got.keys()]).toEqual(['h0', 'h1', 'h200']);
    expect(got.get('h0')?.map((i) => i.derivativeId)).toEqual([hex('a'), hex('b')]);
  });

  it('fits 200 figures of 50 images each in the page budget, as the coordinator pages them (0 = 50 rows, at most 200)', async () => {
    const heads = Array.from({ length: 200 }, (_, i) => `h${i}`);
    const getProductImages = vi.fn(async (req: { headIds: string[]; pageSize?: number; pageToken?: string }) => {
      const rows = req.headIds.flatMap((h) => Array.from({ length: 50 }, (_, n) => ({ h, n })));
      const size = Math.min(req.pageSize || 50, 200);
      const start = Number(req.pageToken ?? '0');
      const products: { headId: string; images: ProductImage[] }[] = [];
      for (const r of rows.slice(start, start + size)) {
        const last = products[products.length - 1];
        const image = img(r.n.toString(16), { primary: r.n === 0 });
        if (last?.headId === r.h) last.images.push(image);
        else products.push({ headId: r.h, images: [image] });
      }
      return { products, nextPageToken: start + size < rows.length ? String(start + size) : '' };
    });
    const got = await fetchImageLists({ getProductImages } as never, heads);
    expect(getProductImages).toHaveBeenCalledTimes(MAX_IMAGE_PAGES);
    expect(got.size).toBe(200);
    expect(got.get('h199')).toHaveLength(50);
  });

  it('refuses to follow a spine that never ends, having read exactly MAX_IMAGE_PAGES pages', async () => {
    const getProductImages = vi.fn(async () => ({ products: [], nextPageToken: 'again' }));
    await expect(fetchImageLists({ getProductImages } as never, ['h1'])).rejects.toThrow(/pages/);
    expect(getProductImages).toHaveBeenCalledTimes(MAX_IMAGE_PAGES);
  });

  it('fails a sync whose lists run past the page budget before it touches any cache: nothing is evicted, what was kept stays', async () => {
    const storage = device();
    await syncKeptImages(['h1'], async () => new Map([['h1', [img('a', { primary: true })]]]), { storage });
    const calls = countCalls(storage);
    const getProductImages = vi.fn(async () => ({ products: [], nextPageToken: 'again' }));
    await expect(syncKeptImages(['h1'], (heads) => fetchImageLists({ getProductImages } as never, heads), { storage })).rejects.toThrow(/pages/);
    expect(calls).toEqual([]);
    expect([...(storage.stores.get(OWNED_MEDIA_CACHE)?.keys() ?? [])]).toEqual([url('a')]);
    expect((await keptImage('h1', storage))?.url).toBe(url('a'));
  });

  it('reads a spine that ends on the last page it may read', async () => {
    let read = 0;
    const getProductImages = vi.fn(async () => {
      read += 1;
      const last = read === MAX_IMAGE_PAGES;
      return { products: last ? [{ headId: 'h1', images: [img('a')] }] : [], nextPageToken: last ? '' : `p${read}` };
    });
    const got = await fetchImageLists({ getProductImages } as never, ['h1']);
    expect(getProductImages).toHaveBeenCalledTimes(MAX_IMAGE_PAGES);
    expect(got.get('h1')?.map((i) => i.derivativeId)).toEqual([hex('a')]);
  });
});

// LOAD2 (Ross 11-04: about a minute from the cards to the first photo): the image lists were read one call at a time, every
// list before any image was fetched (75 calls at about 0.9 s for his 1,200 figures).
describe('fetchImageLists: lists read side by side, and told a batch at a time (LOAD2)', () => {
  /** A coordinator that answers each call after `ms` (real time), one row per head, recording how many calls were in flight. */
  const slow = (ms = 5) => {
    let inFlight = 0;
    const most = { at: 0 };
    const getProductImages = vi.fn(async (req: { headIds: string[]; pageSize?: number; pageToken?: string }) => {
      inFlight += 1;
      most.at = Math.max(most.at, inFlight);
      await new Promise((res) => setTimeout(res, ms));
      inFlight -= 1;
      return { products: req.headIds.map((h) => ({ headId: h, images: [img('a', { primary: true })] })), nextPageToken: '' };
    });
    return { getProductImages, most };
  };
  const heads = (n: number) => Array.from({ length: n }, (_, i) => `h${i}`);

  it(`reads up to ${LIST_CALLS_IN_FLIGHT} batches at once, never more, and answers every head's list`, async () => {
    const coordinator = slow();
    const got = await fetchImageLists(coordinator as never, heads(801));
    expect(LIST_CALLS_IN_FLIGHT).toBe(3);
    expect(coordinator.most.at).toBe(3);
    expect(coordinator.getProductImages).toHaveBeenCalledTimes(5);
    expect(got.size).toBe(801);
  });

  it('told each batch as it is read, asks first for small batches (25, 50, 100, then 200 heads), so the first figures\' lists come within a call', async () => {
    const coordinator = slow();
    const told: string[][] = [];
    const got = await fetchImageLists(coordinator as never, heads(400), undefined, (batch) => told.push([...batch.keys()]));
    expect(coordinator.getProductImages.mock.calls.map(([r]) => r.headIds.length)).toEqual([25, 50, 100, 200, 25]);
    expect(coordinator.getProductImages.mock.calls[0]![0].headIds).toEqual(heads(25));
    expect(told.map((b) => b.length).sort((a, b) => a - b)).toEqual([25, 25, 50, 100, 200]);
    expect(told.find((b) => b.length === 25 && b[0] === 'h0')).toEqual(heads(25));
    expect(got.size).toBe(400);
  });

  it('given an order, forms each batch as it starts, from the heads the order names first then (a view that moved while the lists are read is followed)', async () => {
    const coordinator = slow();
    let order: readonly string[] = [];
    await fetchImageLists(coordinator as never, heads(400), undefined, () => {
      // the case view drew its first view: figures 300-309
      order = heads(400).slice(300, 310);
    }, () => order);
    const asked = coordinator.getProductImages.mock.calls.map(([r]) => r.headIds);
    // the first three batches went out at once, before any order was told; the next takes 300-309 first, and is small
    // again (a new view's lists come within a call or two), the ones after it larger
    expect(asked.slice(0, 3)).toEqual([heads(25), heads(75).slice(25), heads(175).slice(75)]);
    expect(asked[3]!.slice(0, 10)).toEqual(heads(400).slice(300, 310));
    expect(asked[3]!.slice(10, 12)).toEqual(['h175', 'h176']);
    expect(asked.map((a) => a.length)).toEqual([25, 50, 100, 25, 50, 100, 50]);
  });

  it('tells every head of a batch, one with no image as an empty list, so the sync knows its images are not still to come', async () => {
    const getProductImages = vi.fn(async (req: { headIds: string[] }) => ({ products: [{ headId: req.headIds[0]!, images: [img('a', { primary: true })] }], nextPageToken: '' }));
    const told: [string, number][][] = [];
    const got = await fetchImageLists({ getProductImages } as never, ['h1', 'h2'], undefined, (b) => told.push([...b].map(([h, i]) => [h, i.length])));
    expect(told).toEqual([[['h1', 1], ['h2', 0]]]);
    expect([...got.keys()]).toEqual(['h1']);
  });

  it('a call that fails starts no other batch and fails once the calls in flight end; no batch is told after it', async () => {
    let calls = 0;
    const told: number[] = [];
    let inFlight = 0;
    const getProductImages = vi.fn(async (req: { headIds: string[] }) => {
      calls += 1;
      inFlight += 1;
      const mine = calls;
      await new Promise((res) => setTimeout(res, mine === 1 ? 1 : 20));
      inFlight -= 1;
      if (mine === 1) throw new Error('unavailable');
      return { products: req.headIds.map((h) => ({ headId: h, images: [img('a', { primary: true })] })), nextPageToken: '' };
    });
    await expect(fetchImageLists({ getProductImages } as never, heads(1000), undefined, (b) => told.push(b.size))).rejects.toThrow('unavailable');
    expect(inFlight).toBe(0);
    expect(getProductImages).toHaveBeenCalledTimes(3);
    expect(told).toEqual([]);
  });
});

describe('syncKeptImages: the first figures\' images fetched while the other lists are read (LOAD2)', () => {
  const owned = (storage: ReturnType<typeof fakeCaches>) => [...(storage.stores.get(OWNED_MEDIA_CACHE)?.keys() ?? [])].sort();
  const KEPT: Record<string, ProductImage[]> = { h1: [img('a', { primary: true })], h2: [img('b', { primary: true })], h3: [img('c', { primary: true })] };
  /** Lists told in two batches, h1's first; the rest held until released. */
  const twoBatches = () => {
    let release!: () => void;
    const held = new Promise<void>((res) => (release = res));
    const fetchLists = vi.fn(async (heads: readonly string[], onBatch?: (batch: Map<string, ProductImage[]>) => void) => {
      const all = new Map(heads.filter((h) => h in KEPT).map((h) => [h, KEPT[h]!]));
      onBatch?.(new Map([[heads[0]!, all.get(heads[0]!)!]]));
      await held;
      onBatch?.(new Map([...all].slice(1)));
      return all;
    });
    return { fetchLists, release };
  };
  const settle = () => new Promise((res) => setTimeout(res, 20));

  it('asks for the lists of the heads `first` names first, in its order, then the rest as kept', async () => {
    const storage = device();
    const fetchLists = vi.fn(async (heads: readonly string[]) => new Map(heads.filter((h) => h in KEPT).map((h) => [h, KEPT[h]!])));
    await syncKeptImages(['h1', 'h2', 'h3'], fetchLists, { storage, first: () => ['h3', 'h9'] });
    expect(fetchLists.mock.calls[0]![0]).toEqual(['h3', 'h1', 'h2']);
  });

  it('a figure the device kept no list for: its list kept and its image fetched and told once its batch is read, before the other lists arrive', async () => {
    const storage = device();
    const { fetchLists, release } = twoBatches();
    const told: string[][] = [];
    const sync = syncKeptImages(['h1', 'h2', 'h3'], fetchLists, { storage, onKept: (k) => told.push([...k.keys()]) });
    await settle();
    expect(storage.added.map((r) => r.url)).toEqual([url('a')]);
    expect((await keptImage('h1', storage))?.url).toBe(url('a'));
    expect(told.at(-1)).toEqual(['h1']);
    release();
    expect(await sync).toEqual({ figures: 3, images: 3, added: 3, evicted: 0, failed: 0, absent: 0 });
    expect(owned(storage)).toEqual([url('a'), url('b'), url('c')]);
    expect(storage.added).toHaveLength(3);
  });

  it('fetches in `first` order across batches: a batch read early waits for a head `first` ranks before it whose list is still to come', async () => {
    const storage = device();
    let release!: () => void;
    const held = new Promise<void>((res) => (release = res));
    // h1's batch went out before the view told its order, and is read first; the view ranks h3 first
    const fetchLists = async (_heads: readonly string[], onBatch?: (batch: Map<string, ProductImage[]>) => void) => {
      onBatch?.(new Map([['h1', KEPT.h1!]]));
      await held;
      onBatch?.(new Map([['h2', KEPT.h2!], ['h3', KEPT.h3!]]));
      return new Map(Object.entries(KEPT));
    };
    const sync = syncKeptImages(['h1', 'h2', 'h3'], fetchLists, { storage, concurrency: 1, first: () => ['h3', 'h2', 'h1'] });
    await settle();
    expect(storage.added).toEqual([]);
    release();
    await sync;
    expect(storage.added.map((r) => r.url)).toEqual([url('c'), url('b'), url('a')]);
  });

  it('a view that has told no order yet holds the early fetches back (what it will show may be in a batch to come), and its order, once told, is followed', async () => {
    const storage = device();
    let release!: () => void;
    const held = new Promise<void>((res) => (release = res));
    let order: readonly string[] = [];
    const fetchLists = async (_heads: readonly string[], onBatch?: (batch: Map<string, ProductImage[]>) => void) => {
      onBatch?.(new Map([['h1', KEPT.h1!], ['h2', KEPT.h2!]]));
      await held;
      onBatch?.(new Map([['h3', KEPT.h3!]]));
      return new Map(Object.entries(KEPT));
    };
    const sync = syncKeptImages(['h1', 'h2', 'h3'], fetchLists, { storage, concurrency: 1, first: () => order });
    await settle();
    expect(storage.added).toEqual([]);
    // the case view draws h2, then the others
    order = ['h2', 'h3', 'h1'];
    await new Promise((res) => setTimeout(res, 300));
    expect(storage.added.map((r) => r.url)).toEqual([url('b')]);
    release();
    await sync;
    expect(storage.added.map((r) => r.url)).toEqual([url('b'), url('c'), url('a')]);
  });

  it('a head `first` ranks first that has no image does not hold the others back once its batch is read', async () => {
    const storage = device();
    let release!: () => void;
    const held = new Promise<void>((res) => (release = res));
    const fetchLists = async (_heads: readonly string[], onBatch?: (batch: Map<string, ProductImage[]>) => void) => {
      onBatch?.(new Map([['h0', []], ['h1', KEPT.h1!]]));
      await held;
      onBatch?.(new Map([['h2', KEPT.h2!], ['h3', KEPT.h3!]]));
      return new Map(Object.entries(KEPT));
    };
    const sync = syncKeptImages(['h0', 'h1', 'h2', 'h3'], fetchLists, { storage, concurrency: 1, first: () => ['h0', 'h1', 'h2', 'h3'] });
    await settle();
    expect(storage.added.map((r) => r.url)).toEqual([url('a')]);
    release();
    await sync;
  });

  it('tells, while the lists are read, only the figures still kept: one the device kept that left the collection is not named', async () => {
    const storage = device();
    await syncKeptImages(['h9'], async () => new Map([['h9', [img('d', { primary: true })]]]), { storage });
    const { fetchLists, release } = twoBatches();
    const told: string[][] = [];
    const sync = syncKeptImages(['h1', 'h2', 'h3'], fetchLists, { storage, onKept: (k) => told.push([...k.keys()]) });
    await settle();
    release();
    await sync;
    expect(told.length).toBeGreaterThan(0);
    expect(told.some((k) => k.includes('h9'))).toBe(false);
  });

  // PHOTOS1 fix round (S1: on a returning device, the installed app, the in-view photos still missing waited for every list)
  /** A device whose last sync kept h1..h3's lists and the bytes of a only: b and c went missing since. */
  const returning = async () => {
    const storage = device();
    await syncKeptImages(['h1', 'h2', 'h3'], async () => new Map(Object.entries(KEPT)), { storage });
    const media = await storage.open(OWNED_MEDIA_CACHE);
    await media.delete(url('b'));
    await media.delete(url('c'));
    storage.added.length = 0;
    return storage;
  };

  it('a figure the device kept a list for: the shown image its kept and its fresh list both name is fetched and told once its batch is read, before the other lists arrive', async () => {
    const storage = await returning();
    const { fetchLists, release } = twoBatches();
    const told: string[][] = [];
    const sync = syncKeptImages(['h1', 'h2', 'h3'], fetchLists, { storage, first: () => ['h2', 'h3', 'h1'], onKept: (k) => told.push([...k.keys()].sort()) });
    await settle();
    expect(storage.added.map((r) => r.url)).toEqual([url('b')]);
    expect((await keptImage('h2', storage))?.url).toBe(url('b'));
    expect(told.at(-1)).toEqual(['h1', 'h2']);
    release();
    expect(await sync).toEqual({ figures: 3, images: 3, added: 2, evicted: 0, failed: 0, absent: 0 });
    expect(storage.added.map((r) => r.url)).toEqual([url('b'), url('c')]);
  });

  it('...but not one a sync recorded withheld: that waits for every list, which forget it before it is fetched', async () => {
    const storage = await returning();
    await (await storage.open(WITHHELD_CACHE)).put(withheldKey(url('b')), new Response(null));
    const { fetchLists, release } = twoBatches();
    const sync = syncKeptImages(['h1', 'h2', 'h3'], fetchLists, { storage, first: () => ['h2', 'h3', 'h1'] });
    await settle();
    expect(storage.added).toEqual([]);
    release();
    await sync;
    expect(storage.added.map((r) => r.url)).toEqual([url('b'), url('c')]);
    expect(await withheldAmong([url('b')], storage)).toEqual(new Set());
  });

  it('a figure the device kept a list for whose shown image changed waits for every list (what it withholds is read from all of them), and what was kept stays shown meanwhile', async () => {
    const storage = device();
    await syncKeptImages(['h1'], async () => new Map([['h1', [img('d', { primary: true })]]]), { storage });
    storage.added.length = 0;
    const { fetchLists, release } = twoBatches();
    const told: (string | undefined)[] = [];
    const sync = syncKeptImages(['h1', 'h2', 'h3'], fetchLists, { storage, onKept: (k) => told.push(k.get('h1')?.url) });
    await settle();
    expect(storage.added).toEqual([]);
    expect((await keptImage('h1', storage))?.url).toBe(url('d'));
    release();
    await sync;
    expect(owned(storage)).toEqual([url('a'), url('b'), url('c')]);
    expect(told.every((u) => u === url('d') || u === url('a') || u === undefined)).toBe(true);
  });

  it('lists that fail after a batch was kept: the sync fails, not told as read; that new figure\'s list and bytes stay, nothing else is touched', async () => {
    const storage = device();
    const onListsRead = vi.fn();
    const fetchLists = async (heads: readonly string[], onBatch?: (batch: Map<string, ProductImage[]>) => void) => {
      onBatch?.(new Map([[heads[0]!, KEPT[heads[0]!]!]]));
      await settle();
      throw new Error('unavailable');
    };
    await expect(syncKeptImages(['h1', 'h2'], fetchLists, { storage, onListsRead })).rejects.toThrow('unavailable');
    expect(onListsRead).not.toHaveBeenCalled();
    expect(owned(storage)).toEqual([url('a')]);
    expect((await keptImage('h1', storage))?.url).toBe(url('a'));
    expect(await recallImages('h2', storage)).toBeUndefined();
  });

  it('a case view gone while the lists are read: no fetch starts after, and the sync fails', async () => {
    const abort = new AbortController();
    const storage = device();
    const fetchLists = async (heads: readonly string[], onBatch?: (batch: Map<string, ProductImage[]>) => void) => {
      abort.abort();
      onBatch?.(new Map([[heads[0]!, KEPT[heads[0]!]!]]));
      await settle();
      return new Map(heads.map((h) => [h, KEPT[h]!]));
    };
    await expect(syncKeptImages(['h1', 'h2'], fetchLists, { storage, signal: abort.signal })).rejects.toThrow();
    expect(storage.added).toEqual([]);
  });
});

describe('syncKeptImages and the worker\'s caches of shown pictures (src/sw.ts)', () => {
  const photoOf = (u: string) => u.replace(/\/\d+$/, '');
  const lists = (m: Record<string, ProductImage[]>) => async (heads: readonly string[]) => new Map(heads.filter((h) => h in m).map((h) => [h, m[h]!]));
  // What an <img crossorigin> leaves there: its request carried an Origin and the origin answers
  // Vary: Origin, so a bare url finds it only with { ignoreVary: true } (as in Chromium).
  const shown = async (storage: ReturnType<typeof fakeCaches>, u: string) =>
    // a photo's copy in the copies' cache, as the worker stores it
    (await storage.open(photoOf(u) === u ? BROWSED_MEDIA_CACHE : SIZED_MEDIA_CACHE)).put(new Request(u, { headers: { Origin: 'http://localhost:3000' } }), new Response('img', { headers: { Vary: 'Origin' } }));
  const browsed = (storage: ReturnType<typeof fakeCaches>) => [BROWSED_MEDIA_CACHE, SIZED_MEDIA_CACHE].flatMap((name) => [...(storage.stores.get(name)?.keys() ?? [])]).sort();
  const mask = (c: string) => ({ maskId: hex(c), contentType: 'image/png', url: url(c) });

  it('is the cache the worker keeps every other image in', () => {
    expect(BROWSED_MEDIA_CACHE).toBe('fc-derivatives-v2');
  });

  it('deletes there too an image or a mask a fresh list no longer carries, so a withheld one leaves the device', async () => {
    const storage = device();
    await syncKeptImages(['h1'], lists({ h1: [img('a', { primary: true, mask: mask('f') }), img('b')] }), { storage });
    await shown(storage, url('a'));
    await shown(storage, url('f'));
    await shown(storage, url('b'));
    await syncKeptImages(['h1'], lists({ h1: [img('c', { primary: true })] }), { storage });
    expect(browsed(storage)).toEqual([]);
    expect([...(storage.stores.get(OWNED_MEDIA_CACHE)?.keys() ?? [])]).toEqual([url('c')]);
  });

  // IMG-S1-D: a size is named by its photo, and goes with it
  const sizesOnPhone = (c: string) => [128, 256, 512, 1024, 2048].map((n) => `${url(c)}/${n}`);

  it('deletes with a withheld photo or mask every size of it, and leaves the sizes of what stays', async () => {
    const storage = device();
    await syncKeptImages(['h1'], lists({ h1: [img('a', { primary: true, mask: mask('f') }), img('b')] }), { storage });
    for (const u of [...sizesOnPhone('a'), ...sizesOnPhone('f'), ...sizesOnPhone('b'), ...sizesOnPhone('z')]) await shown(storage, u);
    await syncKeptImages(['h1'], lists({ h1: [img('b', { primary: true })] }), { storage });
    expect(browsed(storage)).toEqual([...sizesOnPhone('b'), ...sizesOnPhone('z')].sort());
    // refilled after the sync that withheld it (a download that ended late): gone at the next
    await shown(storage, `${url('a')}/512`);
    await syncKeptImages(['h1'], lists({ h1: [img('b', { primary: true })] }), { storage });
    expect(browsed(storage)).toEqual([...sizesOnPhone('b'), ...sizesOnPhone('z')].sort());
  });

  it('deletes there the sizes of a figure\'s photo when the figure left the collection', async () => {
    const storage = device();
    await syncKeptImages(['h1', 'h2'], lists({ h1: [img('a', { primary: true })], h2: [img('c', { primary: true })] }), { storage });
    for (const u of [...sizesOnPhone('a'), ...sizesOnPhone('c')]) await shown(storage, u);
    await syncKeptImages(['h1'], lists({ h1: [img('a', { primary: true })] }), { storage });
    expect(browsed(storage)).toEqual(sizesOnPhone('a').sort());
  });

  it('deletes there too the images of a figure that left the collection', async () => {
    const storage = device();
    await syncKeptImages(['h1', 'h2'], lists({ h1: [img('a', { primary: true })], h2: [img('c', { primary: true })] }), { storage });
    await shown(storage, url('c'));
    await syncKeptImages(['h1'], lists({ h1: [img('a', { primary: true })] }), { storage });
    expect(browsed(storage)).toEqual([]);
  });

  it('leaves there what a fresh list still carries, primary or not, and every image no kept list ever named', async () => {
    const storage = device();
    await syncKeptImages(['h1', 'h2'], lists({ h1: [img('a', { primary: true }), img('b'), img('c')], h2: [img('d', { primary: true }), img('e')] }), { storage });
    for (const c of ['b', 'c', 'e', 'z']) await shown(storage, url(c));
    await syncKeptImages(['h1', 'h2'], lists({ h1: [img('b', { primary: true })], h2: [img('d', { primary: true }), img('e')] }), { storage });
    expect(browsed(storage)).toEqual([url('b'), url('e'), url('z')].sort());
  });

  it('deletes there a withheld mask whose bytes were never kept', async () => {
    const storage = device(async (r) => (r.url === url('f') ? new Response('', { status: 404 }) : new Response('img')));
    await syncKeptImages(['h1'], lists({ h1: [img('a', { primary: true, mask: mask('f') })] }), { storage });
    expect([...(storage.stores.get(OWNED_MEDIA_CACHE)?.keys() ?? [])]).toEqual([url('a')]);
    await shown(storage, url('f'));
    await syncKeptImages(['h1'], lists({ h1: [img('a', { primary: true })] }), { storage });
    expect(browsed(storage)).toEqual([]);
  });

  it('deletes there an address only the owned cache still held (the residue of an interrupted sync)', async () => {
    const storage = device();
    await (await storage.open(OWNED_MEDIA_CACHE)).put(url('r'), new Response('img'));
    await shown(storage, url('r'));
    const result = await syncKeptImages(['h1'], lists({ h1: [img('a', { primary: true })] }), { storage });
    expect(browsed(storage)).toEqual([]);
    expect(result).toMatchObject({ evicted: 1, added: 1 });
  });
});

describe('keptImage', () => {
  it('answers a figure\'s primary only while its bytes are on the device', async () => {
    const storage = device();
    await rememberImages('h1', toCachedImages([img('b'), img('a', { primary: true })]), storage);
    expect(await keptImage('h1', storage)).toBeUndefined();
    // Stored as Cache.add stores it, with the origin's Vary: Origin.
    await (await storage.open(OWNED_MEDIA_CACHE)).put(new Request(url('a'), { headers: { Origin: 'http://localhost:3000' } }), new Response('img', { headers: { Vary: 'Origin' } }));
    expect((await keptImage('h1', storage))?.url).toBe(url('a'));
  });

  it('answers nothing without a kept list, or without the Cache API', async () => {
    const storage = device();
    expect(await keptImage('h1', storage)).toBeUndefined();
    expect(await keptImage('h1', undefined)).toBeUndefined();
  });

  it('read while a sync runs, after it recorded what it withholds and before it replaces the kept lists: never answers a recorded address', async () => {
    const base = device();
    await syncKeptImages(['h1'], async () => new Map([['h1', [img('a', { primary: true })]]]), { storage: base });
    expect((await keptImage('h1', base))?.url).toBe(url('a'));
    // The next sync (a display restriction now withholds a) is held at its first kept-list write.
    let release!: () => void;
    const held = new Promise<void>((res) => (release = res));
    let reached = false;
    const open = base.open.bind(base);
    const storage = Object.assign(Object.create(base) as CacheStorage, {
      open: async (name: string) => {
        const cache = await open(name);
        if (name !== IMAGE_LISTS_CACHE) return cache;
        return Object.assign(Object.create(cache) as Cache, {
          put: async (r: RequestInfo, res: Response) => {
            reached = true;
            await held;
            return cache.put(r, res);
          },
        });
      },
    });
    const sync = syncKeptImages(['h1'], async () => new Map([['h1', [img('c', { primary: true })]]]), { storage });
    while (!reached) await new Promise((res) => setTimeout(res, 5));
    expect([...(await withheldAmong([url('a')], base))]).toEqual([url('a')]);
    expect((await recallImages('h1', base))?.map((i) => i.url)).toEqual([url('a')]);
    expect(await keptImage('h1', base)).toBeUndefined();
    expect((await keptImages(['h1'], base)).size).toBe(0);
    release();
    await sync;
    expect((await keptImage('h1', base))?.url).toBe(url('c'));
  });

  it('answers a figure whose kept mask is recorded withheld without that mask, and every other figure as kept', async () => {
    const storage = device();
    const mask = (c: string) => ({ maskId: hex(c), contentType: 'image/png', url: url(c) });
    await syncKeptImages(['h1', 'h2', 'h3'], async () => new Map([
      ['h1', [img('a', { primary: true, mask: mask('f') })]],
      ['h2', [img('b', { primary: true, mask: mask('e') })]],
      ['h3', [img('d', { primary: true })]],
    ]), { storage });
    const tomb = await storage.open(WITHHELD_CACHE);
    await tomb.put(withheldKey(url('a')), new Response(null));
    await tomb.put(withheldKey(url('e')), new Response(null));
    const got = await keptImages(['h1', 'h2', 'h3'], storage);
    expect([...got.keys()]).toEqual(['h2', 'h3']);
    expect(got.get('h2')).toEqual({ url: url('b'), width: 600, height: 800, role: 'gallery', primary: true });
    expect(got.get('h3')?.url).toBe(url('d'));
    expect(await keptImage('h1', storage)).toBeUndefined();
    expect((await keptImage('h2', storage))?.maskUrl).toBeUndefined();
  });
});

/** Every Cache Storage call the code makes: an open, or a method on an opened cache. */
function countCalls(storage: ReturnType<typeof fakeCaches>): string[] {
  const calls: string[] = [];
  const open = storage.open.bind(storage);
  (storage as unknown as { open: (name: string) => Promise<Cache> }).open = async (name: string) => {
    calls.push(`open ${name}`);
    const cache = await open(name);
    return new Proxy(cache, {
      get: (target, prop) => {
        const value = (target as unknown as Record<string | symbol, unknown>)[prop];
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          calls.push(`${String(prop)} ${name}`);
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
  };
  return calls;
}

describe('a large collection with no image yet costs a few cache calls, not a few per figure', () => {
  const heads = Array.from({ length: 1200 }, (_, i) => `h${i}`);

  it('syncKeptImages: nothing per figure when every list is empty and nothing was kept', async () => {
    const storage = device();
    const calls = countCalls(storage);
    const result = await syncKeptImages(heads, async () => new Map(), { storage });
    expect(result).toEqual({ figures: 0, images: 0, added: 0, evicted: 0, failed: 0, absent: 0, quiet: true });
    expect(calls.length).toBeLessThanOrEqual(6);
  });

  it('keptImages: nothing per figure when no list was kept, and only the kept ones otherwise', async () => {
    const storage = device();
    await rememberImages('h7', toCachedImages([img('a', { primary: true })]), storage);
    await (await storage.open(OWNED_MEDIA_CACHE)).put(url('a'), new Response('img'));
    const calls = countCalls(storage);
    const got = await keptImages(heads, storage);
    expect([...got.keys()]).toEqual(['h7']);
    expect(got.get('h7')?.url).toBe(url('a'));
    expect(calls.length).toBeLessThanOrEqual(7);
    const empty = device();
    const emptyCalls = countCalls(empty);
    expect((await keptImages(heads, empty)).size).toBe(0);
    expect(emptyCalls).toEqual([`open ${IMAGE_LISTS_CACHE}`, `keys ${IMAGE_LISTS_CACHE}`]);
  });

  it('keptImages reads what syncs withheld in two cache calls, however many figures it answers', async () => {
    const storage = device();
    const many = heads.slice(0, 300);
    await syncKeptImages(many, async (hs) => new Map(hs.map((h, i) => [h, [img('a', { primary: true, url: `${D}/${i.toString(16).padStart(64, '0')}` })]])), { storage });
    const calls = countCalls(storage);
    expect((await keptImages(heads, storage)).size).toBe(300);
    expect(calls.filter((c) => c.endsWith(WITHHELD_CACHE))).toEqual([`open ${WITHHELD_CACHE}`, `keys ${WITHHELD_CACHE}`]);
  });
});

describe('cancelling a sync', () => {
  it('fetchImageLists hands the signal to each call and asks nothing more once it is aborted', async () => {
    const abort = new AbortController();
    const getProductImages = vi.fn(async (_req: { headIds: string[] }, _opts?: { signal?: AbortSignal }) => {
      abort.abort();
      return { products: [], nextPageToken: '' };
    });
    const heads = Array.from({ length: 401 }, (_, i) => `h${i}`);
    await expect(fetchImageLists({ getProductImages } as never, heads, abort.signal)).rejects.toThrow();
    expect(getProductImages).toHaveBeenCalledTimes(1);
    expect(getProductImages.mock.calls[0]![1]).toEqual({ signal: abort.signal, timeoutMs: 20_000 });
  });

  it('fetchImageLists gives every call a deadline of 20 s (KEPT_SYNC_STEP_MS), signal or not, so a stalled list read fails the sync', async () => {
    const getProductImages = vi.fn(async (_req: { headIds: string[]; pageToken?: string }, _opts?: { signal?: AbortSignal; timeoutMs?: number }) => ({
      products: [],
      nextPageToken: _req.pageToken === undefined ? 'p2' : '',
    }));
    await fetchImageLists({ getProductImages } as never, ['h1']);
    expect(getProductImages.mock.calls.map((c) => c[1])).toEqual([{ timeoutMs: 20_000 }, { timeoutMs: 20_000 }]);
    expect(KEPT_SYNC_STEP_MS).toBe(20_000);
  });

  it('syncKeptImages fetches no more bytes once its signal is aborted', async () => {
    const abort = new AbortController();
    const storage = device(async () => {
      abort.abort();
      return new Response('img');
    });
    const lists = async () => new Map([['h1', [img('a', { primary: true })]], ['h2', [img('b', { primary: true })]], ['h3', [img('c', { primary: true })]]]);
    const result = await syncKeptImages(['h1', 'h2', 'h3'], lists, { storage, concurrency: 1, signal: abort.signal });
    expect(storage.added).toHaveLength(1);
    expect(result).toMatchObject({ added: 1, failed: 0 });
  });

  it('syncKeptImages touches no cache once its signal is aborted', async () => {
    const storage = device();
    const calls = countCalls(storage);
    const abort = new AbortController();
    const fetchLists = async () => {
      abort.abort();
      return new Map([['h1', [img('a', { primary: true })]]]);
    };
    await expect(syncKeptImages(['h1'], fetchLists, { storage, signal: abort.signal })).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  it('syncKeptImages tells onListsRead once it has read the lists, its signal not aborted, before it touches any cache; never when the read fails or is aborted', async () => {
    const storage = device();
    const calls = countCalls(storage);
    const at: string[][] = [];
    const onListsRead = () => at.push([...calls]);
    const options = { storage, onListsRead };
    await syncKeptImages(['h1'], async () => new Map([['h1', [img('a', { primary: true })]]]), options);
    expect(at).toEqual([[]]);
    // The coordinator did not answer.
    await expect(
      syncKeptImages(['h1'], async () => {
        throw new Error('unavailable');
      }, options),
    ).rejects.toThrow('unavailable');
    // The case view went away while the lists were read, and they arrived anyway.
    const abort = new AbortController();
    const aborted = { storage, onListsRead, signal: abort.signal };
    const fetchLists = async () => {
      abort.abort();
      return new Map([['h1', [img('b', { primary: true })]]]);
    };
    await expect(syncKeptImages(['h1'], fetchLists, aborted)).rejects.toThrow();
    expect(at).toEqual([[]]);
  });

  it('syncKeptImages, aborted while it writes the kept lists, writes no more of them and fails, having recorded and deleted what it withholds, and fetches nothing', async () => {
    const storage = device();
    await syncKeptImages(['h0'], async () => new Map([['h0', [img('f', { primary: true })]]]), { storage });
    const abort = new AbortController();
    let puts = 0;
    const open = storage.open.bind(storage);
    (storage as unknown as { open: (name: string) => Promise<Cache> }).open = async (name: string) => {
      const cache = await open(name);
      if (name !== IMAGE_LISTS_CACHE) return cache;
      return Object.assign(Object.create(cache) as Cache, {
        put: async (req: RequestInfo | URL, res: Response) => {
          puts += 1;
          // The case view goes away while the first kept list is written.
          abort.abort();
          return cache.put(req, res);
        },
      });
    };
    const fetched = storage.added.length;
    // f is withheld from h0 now; five other figures each list one image.
    const heads = ['h1', 'h2', 'h3', 'h4', 'h5'];
    const fetchLists = async () => new Map([['h0', []], ...heads.map((h, i) => [h, [img('abcde'[i]!, { primary: true })]] as [string, ProductImage[]])]);
    await expect(syncKeptImages(['h0', ...heads], fetchLists, { storage, signal: abort.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(puts).toBe(1);
    expect([...(await withheldAmong([url('f')], storage))]).toEqual([url('f')]);
    expect([...(storage.stores.get(OWNED_MEDIA_CACHE)?.keys() ?? [])]).toEqual([]);
    expect(await recallImages('h0', storage)).toBeUndefined();
    expect(storage.added).toHaveLength(fetched);
  });

  it.each([['records c'], ['deletes c\'s shown copy']])(
    'syncKeptImages, aborted while it %s: still records c, deletes it and replaces the kept list that named it, so that figure keeps its image offline, then writes no other kept list and fetches nothing',
    async (when) => {
      const storage = device();
      // h1's image a stays; c, which is not its primary, is withheld at the next sync.
      await syncKeptImages(['h1'], async () => new Map([['h1', [img('a', { primary: true }), img('c')]]]), { storage });
      await (await storage.open(BROWSED_MEDIA_CACHE)).put(url('c'), new Response('img'));
      const abort = new AbortController();
      const puts: string[] = [];
      const open = storage.open.bind(storage);
      (storage as unknown as { open: (name: string) => Promise<Cache> }).open = async (name: string) => {
        const cache = await open(name);
        // The case view goes away while the sync records c, or while it deletes c's shown copy.
        if (name === (when === 'records c' ? WITHHELD_CACHE : BROWSED_MEDIA_CACHE)) {
          const write =
            <A extends unknown[]>(f: (...a: A) => Promise<unknown>) =>
            async (...a: A) => {
              abort.abort();
              return f(...a);
            };
          return Object.assign(Object.create(cache) as Cache, { put: write(cache.put.bind(cache)), delete: write(cache.delete.bind(cache)) });
        }
        if (name !== IMAGE_LISTS_CACHE) return cache;
        return Object.assign(Object.create(cache) as Cache, {
          put: async (req: RequestInfo | URL, res: Response) => {
            puts.push(new URL(req instanceof Request ? req.url : String(req)).pathname);
            return cache.put(req, res);
          },
        });
      };
      const fetched = storage.added.length;
      const fetchLists = async () => new Map([['h1', [img('a', { primary: true })]], ['h2', [img('b', { primary: true })]], ['h3', [img('d', { primary: true })]]]);
      await expect(syncKeptImages(['h1', 'h2', 'h3'], fetchLists, { storage, signal: abort.signal })).rejects.toMatchObject({ name: 'AbortError' });
      (storage as unknown as { open: unknown }).open = open;
      expect(puts).toEqual(['/__fc/image-list/h1']);
      expect((await recallImages('h1', storage))?.map((i) => i.url)).toEqual([url('a')]);
      expect((await keptImage('h1', storage))?.url).toBe(url('a'));
      expect(await recallImages('h2', storage)).toBeUndefined();
      expect([...(await withheldAmong([url('c')], storage))]).toEqual([url('c')]);
      expect([...(storage.stores.get(BROWSED_MEDIA_CACHE)?.keys() ?? [])]).toEqual([]);
      expect(storage.added).toHaveLength(fetched);
    },
  );
});

describe('the addresses a sync withheld (the tombstone the worker reads)', () => {
  const lists = (m: Record<string, ProductImage[]>) => async (heads: readonly string[]) => new Map(heads.filter((h) => h in m).map((h) => [h, m[h]!]));
  const mask = (c: string) => ({ maskId: hex(c), contentType: 'image/png', url: url(c) });
  const shown = async (storage: ReturnType<typeof fakeCaches>, u: string) =>
    (await storage.open(BROWSED_MEDIA_CACHE)).put(new Request(u, { headers: { Origin: 'http://localhost:3000' } }), new Response('img', { headers: { Vary: 'Origin' } }));
  const browsed = (storage: ReturnType<typeof fakeCaches>) => [...(storage.stores.get(BROWSED_MEDIA_CACHE)?.keys() ?? [])].sort();
  const withheld = async (storage: ReturnType<typeof fakeCaches>, cs: string[]) => [...(await withheldAmong(cs.map(url), storage))].sort();

  it('remembers each image and mask a fresh list withholds from a figure still owned, not those of a figure that left the collection', async () => {
    const storage = device();
    await syncKeptImages(['h1', 'h2'], lists({ h1: [img('a', { primary: true, mask: mask('f') }), img('b')], h2: [img('c', { primary: true })] }), { storage });
    expect(await withheld(storage, ['a', 'b', 'c', 'f'])).toEqual([]);
    await syncKeptImages(['h1'], lists({ h1: [img('d', { primary: true })] }), { storage });
    expect(await withheld(storage, ['a', 'b', 'c', 'd', 'f'])).toEqual([url('a'), url('b'), url('f')].sort());
  });

  it('withheldAddresses: every address remembered, in one read of the records; none where the browser has no caches', async () => {
    const storage = device();
    await syncKeptImages(['h1', 'h2'], lists({ h1: [img('a', { primary: true, mask: mask('f') }), img('b')], h2: [img('c', { primary: true })] }), { storage });
    expect([...(await withheldAddresses(storage))]).toEqual([]);
    await syncKeptImages(['h1'], lists({ h1: [img('d', { primary: true })] }), { storage });
    expect([...(await withheldAddresses(storage))].sort()).toEqual([url('a'), url('b'), url('f')].sort());
    expect(typeof caches).toBe('undefined');
    expect(await withheldAddresses()).toEqual(new Set());
  });

  it('remembers every kept address of a figure still owned whose fresh list is empty, or that the coordinator left out', async () => {
    const storage = device();
    await syncKeptImages(['h1', 'h2'], lists({ h1: [img('a', { primary: true })], h2: [img('c', { primary: true })] }), { storage });
    await syncKeptImages(['h1', 'h2'], lists({ h1: [] }), { storage });
    expect(await withheld(storage, ['a', 'c'])).toEqual([url('a'), url('c')].sort());
  });

  it('never remembers an address no kept list named (the residue of an interrupted sync), nor one another fresh list still carries', async () => {
    const storage = device();
    await (await storage.open(OWNED_MEDIA_CACHE)).put(url('r'), new Response('img'));
    await syncKeptImages(['h1', 'h2'], lists({ h1: [img('a', { primary: true })], h2: [img('b', { primary: true })] }), { storage });
    await syncKeptImages(['h1', 'h2'], lists({ h1: [img('c', { primary: true })], h2: [img('b', { primary: true }), img('a')] }), { storage });
    expect(await withheld(storage, ['a', 'b', 'c', 'r'])).toEqual([]);
  });

  it('reads a kept list it cannot parse as naming nothing: nothing withheld, and the fresh list replaces it', async () => {
    const storage = device();
    await (await storage.open(IMAGE_LISTS_CACHE)).put(new Request('http://localhost:3000/__fc/image-list/h1'), new Response('{'));
    await syncKeptImages(['h1'], lists({ h1: [img('a', { primary: true })] }), { storage });
    expect([...(storage.stores.get(WITHHELD_CACHE)?.keys() ?? [])]).toEqual([]);
    expect((await recallImages('h1', storage))?.map((i) => i.url)).toEqual([url('a')]);
  });

  it('keeps no image there: each record is on the app\'s origin, not the image address, and has no body', async () => {
    const storage = device();
    await syncKeptImages(['h1'], lists({ h1: [img('a', { primary: true })] }), { storage });
    await syncKeptImages(['h1'], lists({ h1: [] }), { storage });
    const records = [...(storage.stores.get(WITHHELD_CACHE)?.entries() ?? [])];
    expect(records.map(([k]) => new URL(k).origin)).toEqual(['http://localhost:3000']);
    expect(await Promise.all(records.map(([, r]) => r.clone().text()))).toEqual(['']);
    for (const name of [OWNED_MEDIA_CACHE, BROWSED_MEDIA_CACHE, IMAGE_LISTS_CACHE, WITHHELD_CACHE]) expect([...(storage.stores.get(name)?.keys() ?? [])]).not.toContain(url('a'));
  });

  it('remembers an address before it evicts its bytes or its shown copy, so the worker never serves it in between', async () => {
    const storage = device();
    await syncKeptImages(['h1'], lists({ h1: [img('a', { primary: true })] }), { storage });
    await shown(storage, url('a'));
    const atDelete: string[] = [];
    const open = storage.open.bind(storage);
    (storage as unknown as { open: (name: string) => Promise<Cache> }).open = async (name: string) => {
      const cache = await open(name);
      if (name !== OWNED_MEDIA_CACHE && name !== BROWSED_MEDIA_CACHE) return cache;
      const del = cache.delete.bind(cache);
      return Object.assign(Object.create(cache) as Cache, {
        delete: async (r: RequestInfo | URL, o?: CacheQueryOptions) => {
          const u = typeof r === 'string' ? r : r instanceof URL ? r.href : r.url;
          atDelete.push(`${name} ${[...(await withheldAmong([u], storage))].length === 1 ? 'remembered' : 'NOT remembered'}`);
          return del(r, o);
        },
      });
    };
    await syncKeptImages(['h1'], lists({ h1: [img('b', { primary: true })] }), { storage });
    expect(atDelete).toEqual([`${OWNED_MEDIA_CACHE} remembered`, `${BROWSED_MEDIA_CACHE} remembered`]);
  });

  /** The kept lists' cache, whose `n`th write (a put or a delete) of the next sync runs `atWrite` first. */
  const onListWrite = (storage: ReturnType<typeof fakeCaches>, atWrite: (n: number) => Promise<void>) => {
    const open = storage.open.bind(storage);
    let writes = 0;
    (storage as unknown as { open: (name: string) => Promise<Cache> }).open = async (name: string) => {
      const cache = await open(name);
      if (name !== IMAGE_LISTS_CACHE) return cache;
      const write =
        <A extends unknown[]>(f: (...a: A) => Promise<unknown>) =>
        async (...a: A) => {
          writes += 1;
          await atWrite(writes);
          return f(...a);
        };
      return Object.assign(Object.create(cache) as Cache, { put: write(cache.put.bind(cache)), delete: write(cache.delete.bind(cache)) });
    };
    return () => {
      (storage as unknown as { open: unknown }).open = open;
    };
  };

  it('remembers what it withholds before it replaces or deletes any kept list', async () => {
    const storage = device();
    await syncKeptImages(['h1', 'h2', 'h3'], lists({ h1: [img('a', { primary: true })], h2: [img('c', { primary: true })], h3: [img('e', { primary: true })] }), { storage });
    const atWrite: string[][] = [];
    onListWrite(storage, async () => {
      atWrite.push(await withheld(storage, ['a', 'c']));
    });
    await syncKeptImages(['h1', 'h2'], lists({ h1: [img('b', { primary: true })], h2: [img('d', { primary: true })] }), { storage });
    // Two lists replaced, the record of the figure that left deleted: each write found both recorded.
    expect(atWrite).toEqual(Array(3).fill([url('a'), url('c')].sort()));
  });

  it('a sync that stops after replacing a kept list (a quota error, the page killed) leaves what it withheld recorded, so a later sync deletes a refill', async () => {
    const storage = device();
    await syncKeptImages(['h1', 'h2'], lists({ h1: [img('a', { primary: true })], h2: [img('c', { primary: true })] }), { storage });
    const restore = onListWrite(storage, async (n) => {
      if (n === 2) throw new DOMException('quota', 'QuotaExceededError');
    });
    const fresh = lists({ h1: [img('b', { primary: true })], h2: [img('d', { primary: true })] });
    await expect(syncKeptImages(['h1', 'h2'], fresh, { storage })).rejects.toThrow('quota');
    restore();
    expect(await withheld(storage, ['a', 'c'])).toEqual([url('a'), url('c')].sort());
    // h1's list was replaced; h2's, whose write was refused, is deleted, so no kept list names c.
    expect((await recallImages('h1', storage))?.map((i) => i.url)).toEqual([url('b')]);
    expect(await recallImages('h2', storage)).toBeUndefined();
    // The next sync completes on the same lists; then an <img> elsewhere refills the browsed cache with one.
    await syncKeptImages(['h1', 'h2'], fresh, { storage });
    expect(await withheld(storage, ['a', 'c'])).toEqual([url('a'), url('c')].sort());
    await shown(storage, url('a'));
    await syncKeptImages(['h1', 'h2'], fresh, { storage });
    expect(browsed(storage)).toEqual([]);
    expect([...(storage.stores.get(OWNED_MEDIA_CACHE)?.keys() ?? [])].sort()).toEqual([url('b'), url('d')].sort());
  });

  /** The cache `name`, whose `n`th put from now on throws the device's quota error where `refuse(n)`. */
  const refusePuts = (storage: ReturnType<typeof fakeCaches>, name: string, refuse: (n: number) => boolean) => {
    const open = storage.open.bind(storage);
    let puts = 0;
    (storage as unknown as { open: (name: string) => Promise<Cache> }).open = async (n: string) => {
      const cache = await open(n);
      if (n !== name) return cache;
      return Object.assign(Object.create(cache) as Cache, {
        put: async (req: RequestInfo | URL, res: Response) => {
          puts += 1;
          if (refuse(puts)) throw new DOMException('quota', 'QuotaExceededError');
          return cache.put(req, res);
        },
      });
    };
    return () => {
      (storage as unknown as { open: unknown }).open = open;
    };
  };
  /** Every address a kept list names, and every address the owned cache holds bytes for. */
  const named = async (storage: ReturnType<typeof fakeCaches>) => {
    const out: string[] = [];
    for (const res of storage.stores.get(IMAGE_LISTS_CACHE)?.values() ?? []) {
      for (const i of JSON.parse(await res.clone().text()) as CachedImage[]) out.push(...(i.maskUrl === undefined ? [i.url] : [i.url, i.maskUrl]));
    }
    return out.sort();
  };
  const owned = (storage: ReturnType<typeof fakeCaches>) => [...(storage.stores.get(OWNED_MEDIA_CACHE)?.keys() ?? [])].sort();

  it('a kept-list write the device refuses (its quota) after the record: nothing it withholds or no longer keeps stays on the device, as bytes, a shown copy, or in a kept list', async () => {
    const storage = device();
    await syncKeptImages(['h1', 'h2', 'h3', 'h4'], lists({ h1: [img('a', { primary: true, mask: mask('f') })], h2: [img('c', { primary: true })], h3: [img('e', { primary: true })], h4: [img('1', { primary: true })] }), { storage });
    for (const c of ['a', 'c', 'e', 'f', '1']) await shown(storage, url(c));
    const restore = refusePuts(storage, IMAGE_LISTS_CACHE, () => true);
    // h1 shows b now (a and its mask f withheld), h2 lists nothing (c withheld), h3 left the collection, h4 is as it was.
    const fresh = lists({ h1: [img('b', { primary: true })], h2: [], h4: [img('1', { primary: true })] });
    await expect(syncKeptImages(['h1', 'h2', 'h4'], fresh, { storage })).rejects.toThrow('quota');
    restore();
    expect(await withheld(storage, ['a', 'c', 'e', 'f'])).toEqual([url('a'), url('c'), url('f')].sort());
    expect(owned(storage)).toEqual([url('1')]);
    expect(browsed(storage)).toEqual([url('1')]);
    expect(await named(storage)).toEqual([url('1')]);
  });

  it('a first record the device refuses (its quota): the sync still deletes what it withholds and no longer keeps, as bytes and shown copies, keeps the kept list naming what it could not record and every other kept figure\'s, writes no kept list, fails, and the next sync records it', async () => {
    const storage = device();
    await syncKeptImages(['h1', 'h3', 'h4'], lists({ h1: [img('a', { primary: true })], h3: [img('e', { primary: true })], h4: [img('4', { primary: true })] }), { storage });
    for (const c of ['a', 'e', '4']) await shown(storage, url(c));
    const restore = refusePuts(storage, WITHHELD_CACHE, () => true);
    // a withheld (h1 shows b now), h3 left the collection, h4 is as it was.
    const fresh = lists({ h1: [img('b', { primary: true })], h4: [img('4', { primary: true })] });
    await expect(syncKeptImages(['h1', 'h4'], fresh, { storage })).rejects.toThrow('quota');
    restore();
    expect(await withheld(storage, ['a', 'e'])).toEqual([]);
    expect(owned(storage)).toEqual([url('4')]);
    expect(browsed(storage)).toEqual([url('4')]);
    expect((await recallImages('h1', storage))?.map((i) => i.url)).toEqual([url('a')]);
    expect(await keptImage('h1', storage)).toBeUndefined();
    expect(await recallImages('h3', storage)).toBeUndefined();
    expect((await recallImages('h4', storage))?.map((i) => i.url)).toEqual([url('4')]);
    await syncKeptImages(['h1', 'h4'], fresh, { storage });
    expect(await withheld(storage, ['a', 'e'])).toEqual([url('a')]);
    expect(await named(storage)).toEqual([url('b'), url('4')].sort());
    expect(owned(storage)).toEqual([url('b'), url('4')].sort());
  });

  it('a record the device refuses after another was written (its quota on the second): the sync deletes as it would, but keeps the kept list naming what it could not record, writes no kept list, fails, and the next sync records it', async () => {
    const storage = device();
    // h2 names a too, and c, which is not its primary; h4 names neither.
    await syncKeptImages(['h1', 'h2', 'h3', 'h4'], lists({ h1: [img('a', { primary: true })], h2: [img('2', { primary: true }), img('c'), img('a')], h3: [img('e', { primary: true })], h4: [img('4', { primary: true })] }), { storage });
    for (const c of ['a', 'c', 'e', '2']) await shown(storage, url(c));
    const restore = refusePuts(storage, WITHHELD_CACHE, (n) => n === 2);
    // a and c withheld (a recorded first), h3 left the collection, h4 is as it was.
    const fresh = lists({ h1: [img('b', { primary: true })], h2: [img('2', { primary: true })], h4: [img('4', { primary: true })] });
    await expect(syncKeptImages(['h1', 'h2', 'h4'], fresh, { storage })).rejects.toThrow('quota');
    restore();
    expect(await withheld(storage, ['a', 'c', 'e'])).toEqual([url('a')]);
    expect(owned(storage)).toEqual([url('2'), url('4')].sort());
    expect(browsed(storage)).toEqual([url('2')]);
    expect(await recallImages('h1', storage)).toBeUndefined();
    expect((await recallImages('h2', storage))?.map((i) => i.url)).toEqual([url('2'), url('c'), url('a')]);
    expect(await recallImages('h3', storage)).toBeUndefined();
    expect((await recallImages('h4', storage))?.map((i) => i.url)).toEqual([url('4')]);
    await syncKeptImages(['h1', 'h2', 'h4'], fresh, { storage });
    expect(await withheld(storage, ['a', 'c', 'e'])).toEqual([url('a'), url('c')].sort());
    expect(await named(storage)).toEqual([url('b'), url('2'), url('4')].sort());
    expect(owned(storage)).toEqual([url('b'), url('2'), url('4')].sort());
  });

  it('a kept-list replacement the device refuses part way: the lists replaced stay, and the refused one and every other list naming a withheld address go, so none names one', async () => {
    const storage = device();
    await syncKeptImages(['h1', 'h2', 'h3'], lists({ h1: [img('a', { primary: true })], h2: [img('c', { primary: true })], h3: [img('e', { primary: true })] }), { storage });
    const restore = refusePuts(storage, IMAGE_LISTS_CACHE, (n) => n === 2);
    const fresh = lists({ h1: [img('b', { primary: true })], h2: [img('d', { primary: true })], h3: [img('f', { primary: true })] });
    await expect(syncKeptImages(['h1', 'h2', 'h3'], fresh, { storage })).rejects.toThrow('quota');
    restore();
    expect(await withheld(storage, ['a', 'c', 'e'])).toEqual([url('a'), url('c'), url('e')].sort());
    expect((await recallImages('h1', storage))?.map((i) => i.url)).toEqual([url('b')]);
    expect(await recallImages('h2', storage)).toBeUndefined();
    expect(await recallImages('h3', storage)).toBeUndefined();
    expect(await named(storage)).toEqual([url('b')]);
  });

  it('deletes a refill of a withheld address from the browsed cache at every later sync', async () => {
    const storage = device();
    await syncKeptImages(['h1'], lists({ h1: [img('a', { primary: true, mask: mask('f') })] }), { storage });
    await syncKeptImages(['h1'], lists({ h1: [img('b', { primary: true })] }), { storage });
    // Refilled after the sync that withheld them (a document still drawing them, an older worker).
    await shown(storage, url('a'));
    await shown(storage, url('f'));
    await shown(storage, url('z'));
    const result = await syncKeptImages(['h1'], lists({ h1: [img('b', { primary: true })] }), { storage });
    expect(browsed(storage)).toEqual([url('z')]);
    expect(result).toMatchObject({ added: 0, evicted: 0 });
    await shown(storage, url('a'));
    await syncKeptImages(['h1'], lists({ h1: [img('b', { primary: true })] }), { storage });
    expect(browsed(storage)).toEqual([url('z')]);
  });

  it('forgets an address once a fresh list carries it again, before it fetches it, and leaves its shown copy', async () => {
    const atFetch: string[][] = [];
    const storage: ReturnType<typeof fakeCaches> = device(async (r) => {
      atFetch.push([...(await withheldAmong([r.url], storage))]);
      return new Response('img');
    });
    await syncKeptImages(['h1'], lists({ h1: [img('a', { primary: true }), img('c')] }), { storage });
    await syncKeptImages(['h1'], lists({ h1: [img('b', { primary: true })] }), { storage });
    expect(await withheld(storage, ['a', 'c'])).toEqual([url('a'), url('c')].sort());
    atFetch.length = 0;
    await syncKeptImages(['h1'], lists({ h1: [img('a', { primary: true })] }), { storage });
    expect(atFetch).toEqual([[]]);
    expect(await withheld(storage, ['a', 'b', 'c'])).toEqual([url('b'), url('c')].sort());
    expect([...(storage.stores.get(OWNED_MEDIA_CACHE)?.keys() ?? [])]).toEqual([url('a')]);
    // Shown again once a fresh list carries it: a later sync leaves that copy where it is.
    await shown(storage, url('c'));
    await syncKeptImages(['h1'], lists({ h1: [img('a', { primary: true }), img('c')] }), { storage });
    await shown(storage, url('a'));
    await syncKeptImages(['h1'], lists({ h1: [img('a', { primary: true }), img('c')] }), { storage });
    expect(browsed(storage)).toEqual([url('a'), url('c')].sort());
  });

  it(`keeps at most MAX_WITHHELD (${MAX_WITHHELD}) addresses, the oldest dropped first`, async () => {
    const storage = device();
    const many = Array.from({ length: MAX_WITHHELD + 1 }, (_, i) => `${D}/${i.toString(16).padStart(64, '0')}`);
    const asImg = (u: string, primary = false) => create(ProductImageSchema, { derivativeId: u.slice(-64), role: 'gallery', primary, url: u, width: 1, height: 1 });
    await syncKeptImages(['h1'], lists({ h1: many.map((u, i) => asImg(u, i === 0)) }), { storage });
    await syncKeptImages(['h1'], lists({ h1: [img('a', { primary: true })] }), { storage });
    expect(storage.stores.get(WITHHELD_CACHE)?.size).toBe(MAX_WITHHELD);
    expect([...(await withheldAmong([many[0]!, many[1]!, many.at(-1)!], storage))]).toEqual([many[1], many.at(-1)]);
    await syncKeptImages(['h1'], lists({ h1: [img('b', { primary: true })] }), { storage });
    expect(storage.stores.get(WITHHELD_CACHE)?.size).toBe(MAX_WITHHELD);
    expect([...(await withheldAmong([many[1]!, many[2]!, url('a')], storage))]).toEqual([many[2], url('a')]);
  });

  it('remembers at most 3000 addresses: two for each of the 1500 figures kept, an image and its mask', () => {
    expect(MAX_KEPT_FIGURES).toBe(1500);
    expect(MAX_WITHHELD).toBe(3000);
  });

  it('reads the remembered addresses in a few cache calls, not one per address', async () => {
    const storage = device();
    const many = Array.from({ length: 500 }, (_, i) => `${D}/${i.toString(16).padStart(64, '0')}`);
    await syncKeptImages(['h1'], lists({ h1: many.map((u, i) => create(ProductImageSchema, { derivativeId: u.slice(-64), role: 'gallery', primary: i === 0, url: u, width: 1, height: 1 })) }), { storage });
    await syncKeptImages(['h1'], lists({ h1: [] }), { storage });
    const calls = countCalls(storage);
    await syncKeptImages(['h1'], lists({ h1: [] }), { storage });
    // two of them for the photos' copies (IMG-S1-D), a cache of their own
    expect(calls.length).toBeLessThanOrEqual(10);
  });

  it('answers nothing withheld where the browser has no Cache API', async () => {
    expect((await withheldAmong([url('a')], undefined)).size).toBe(0);
  });
});

describe('syncs in different documents of the app (a tab, the installed window): one at a time, under a Web Lock', () => {
  const lists = (m: Record<string, ProductImage[]>) => async (heads: readonly string[]) => new Map(heads.filter((h) => h in m).map((h) => [h, m[h]!]));
  const owned = (storage: ReturnType<typeof fakeCaches>) => [...(storage.stores.get(OWNED_MEDIA_CACHE)?.keys() ?? [])].sort();
  const withheld = async (storage: ReturnType<typeof fakeCaches>, cs: string[]) => [...(await withheldAmong(cs.map(url), storage))].sort();
  const settle = () => new Promise((res) => setTimeout(res, 20));
  let uninstall: () => void = () => {};
  afterEach(() => {
    uninstall();
    vi.useRealTimers();
  });
  /** An image link that never answers: only an abort of the request's own signal ends a fetch of these. */
  const stalling = (...cs: string[]) => (req: Request): Promise<Response> =>
    cs.some((c) => req.url === url(c))
      ? new Promise<Response>((_res, rej) => req.signal.addEventListener('abort', () => rej(req.signal.reason)))
      : Promise.resolve(new Response('img'));
  /** Where a sync is, read without waiting for it. */
  function track(p: Promise<unknown>): () => string {
    let state = 'running';
    p.then(() => (state = 'settled'), (e: unknown) => (state = (e as { name?: string }).name ?? 'threw'));
    return () => state;
  }

  /** Another document's CacheStorage over the same caches (one origin), its next open held until released. */
  function otherDocument(storage: ReturnType<typeof fakeCaches>): { storage: CacheStorage; holdNextOpen: () => void; release: () => void } {
    let hold = false;
    let release!: () => void;
    const held = new Promise<void>((res) => (release = res));
    const open = async (name: string) => {
      if (hold) {
        hold = false;
        await held;
      }
      return storage.open(name);
    };
    return { storage: Object.assign(Object.create(storage) as CacheStorage, { open }), holdNextOpen: () => (hold = true), release };
  }

  it('asks for the one lock every document syncs under, by a name that holds across builds', async () => {
    const locks = fakeLocks();
    uninstall = installFakeLocks(locks);
    await syncKeptImages(['h1'], lists({ h1: [img('a', { primary: true })] }), { storage: device() });
    expect(locks.asked).toEqual(['fc-owned-sync']);
  });

  it('a sync that read the lists later writes later: one that read older lists, finishing last, never undoes what the later one withheld', async () => {
    uninstall = installFakeLocks();
    const storage = device();
    await syncKeptImages(['h1'], lists({ h1: [img('a', { primary: true })] }), { storage });
    const events: string[] = [];
    // Document B reads the lists before a display restriction withholds a (it still lists a); its read
    // answers late, and its first cache call after it is slow too.
    const b = otherDocument(storage);
    let answerB!: () => void;
    const bAnswers = new Promise<void>((res) => (answerB = res));
    const syncB = syncKeptImages(['h1'], async () => {
      events.push('B reads');
      await bAnswers;
      b.holdNextOpen();
      return new Map([['h1', [img('a', { primary: true })]]]);
    }, { storage: b.storage }).then(() => events.push('B done'));
    await settle();
    // Document A reads them after: a is withheld, c is the figure's image now.
    const syncA = syncKeptImages(['h1'], async () => {
      events.push('A reads');
      return new Map([['h1', [img('c', { primary: true })]]]);
    }, { storage }).then(() => events.push('A done'));
    await settle();
    answerB();
    await settle();
    b.release();
    await Promise.all([syncA, syncB]);
    expect(events).toEqual(['B reads', 'B done', 'A reads', 'A done']);
    expect(await withheld(storage, ['a', 'c'])).toEqual([url('a')]);
    expect((await recallImages('h1', storage))?.map((i) => i.url)).toEqual([url('c')]);
    expect(owned(storage)).toEqual([url('c')]);
    expect(storage.added.filter((r) => r.url === url('a'))).toHaveLength(1);
  });

  it('a sync waiting for another document\'s stops when its signal aborts: it asks nothing and touches no cache', async () => {
    uninstall = installFakeLocks();
    const storage = device();
    let answerB!: () => void;
    const syncB = syncKeptImages(['h1'], async () => {
      await new Promise<void>((res) => (answerB = res));
      return new Map([['h1', [img('a', { primary: true })]]]);
    }, { storage });
    await settle();
    const abort = new AbortController();
    const fetchA = vi.fn(lists({ h1: [img('c', { primary: true })] }));
    const syncA = syncKeptImages(['h1'], fetchA, { storage, signal: abort.signal });
    const outcome = syncA.then(() => 'synced', (e: unknown) => (e as { name?: string }).name);
    await settle();
    abort.abort();
    // It stops while the other document's sync still holds the lock.
    expect(await Promise.race([outcome, settle().then(() => 'still waiting')])).toBe('AbortError');
    answerB();
    await syncB;
    expect(fetchA).not.toHaveBeenCalled();
    expect(owned(storage)).toEqual([url('a')]);
  });

  it('a sync waits at most 10 s (KEPT_SYNC_WAIT_MS) for another document\'s: then it fails, having asked nothing and touched no cache', async () => {
    expect(KEPT_SYNC_WAIT_MS).toBe(10_000);
    uninstall = installFakeLocks();
    const storage = device();
    let answerB!: () => void;
    const syncB = syncKeptImages(['h1'], async () => {
      await new Promise<void>((res) => (answerB = res));
      return new Map([['h1', [img('a', { primary: true })]]]);
    }, { storage });
    await settle();
    const fetchA = vi.fn(lists({ h1: [img('c', { primary: true })] }));
    const outcome = syncKeptImages(['h1'], fetchA, { storage, lockWaitMs: 30 }).then(() => 'synced', (e: unknown) => (e as { name?: string }).name);
    expect(await Promise.race([outcome, new Promise((res) => setTimeout(() => res('still waiting'), 300))])).toBe('TimeoutError');
    answerB();
    await syncB;
    expect(fetchA).not.toHaveBeenCalled();
    expect(owned(storage)).toEqual([url('a')]);
  });

  it('a sync whose signal is already aborted does not wait for another document\'s: it stops at once, having asked nothing', async () => {
    uninstall = installFakeLocks();
    const storage = device();
    let answerB!: () => void;
    const syncB = syncKeptImages(['h1'], async () => {
      await new Promise<void>((res) => (answerB = res));
      return new Map([['h1', [img('a', { primary: true })]]]);
    }, { storage });
    await settle();
    const abort = new AbortController();
    abort.abort();
    const fetchA = vi.fn(lists({ h1: [img('c', { primary: true })] }));
    const outcome = syncKeptImages(['h1'], fetchA, { storage, signal: abort.signal }).then(() => 'synced', (e: unknown) => (e as { name?: string }).name);
    expect(await Promise.race([outcome, settle().then(() => 'still waiting')])).toBe('AbortError');
    answerB();
    await syncB;
    expect(fetchA).not.toHaveBeenCalled();
  });

  it('a sync waits 10 s (KEPT_SYNC_WAIT_MS) for another document\'s when no wait is given, as the case view syncs: then it fails, having asked nothing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    uninstall = installFakeLocks();
    const storage = device();
    let answerB!: () => void;
    const syncB = syncKeptImages(['h1'], async () => {
      await new Promise<void>((res) => (answerB = res));
      return new Map([['h1', [img('a', { primary: true })]]]);
    }, { storage });
    await vi.advanceTimersByTimeAsync(0);
    const fetchA = vi.fn(lists({ h1: [img('c', { primary: true })] }));
    const a = track(syncKeptImages(['h1'], fetchA, { storage }));
    await vi.advanceTimersByTimeAsync(9_999);
    expect(a()).toBe('running');
    await vi.advanceTimersByTimeAsync(1);
    expect(a()).toBe('TimeoutError');
    answerB();
    await vi.advanceTimersByTimeAsync(0);
    await syncB;
    expect(fetchA).not.toHaveBeenCalled();
  });

  it('a sync whose case view goes away aborts its image fetch in flight, so it lets go of the lock: the next sync runs and records what it withholds', async () => {
    uninstall = installFakeLocks();
    const storage = device(stalling('a'));
    const abort = new AbortController();
    const a = track(syncKeptImages(['h1'], lists({ h1: [img('a', { primary: true })] }), { storage, signal: abort.signal }));
    await settle();
    expect(storage.added.map((r) => r.url)).toEqual([url('a')]);
    expect(storage.added[0]!.signal.aborted).toBe(false);
    abort.abort();
    await settle();
    expect(storage.added[0]!.signal.aborted).toBe(true);
    expect(a()).toBe('settled');
    // A display restriction now withholds a: the next sync, in another document or a new case view here.
    const fetchB = vi.fn(lists({ h1: [img('c', { primary: true })] }));
    const b = await syncKeptImages(['h1'], fetchB, { storage, lockWaitMs: 300 }).then(() => 'synced', (e: unknown) => (e as { name?: string }).name);
    expect(b).toBe('synced');
    expect(fetchB).toHaveBeenCalledTimes(1);
    expect(await withheld(storage, ['a', 'c'])).toEqual([url('a')]);
    expect(owned(storage)).toEqual([url('c')]);
  });

  it('an image fetch that does not arrive within 20 s (KEPT_SYNC_STEP_MS) is abandoned and no other starts after it, so a sync on a stalled link lets go of the lock while its case view stays open', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    uninstall = installFakeLocks();
    const storage = device(stalling('a', 'b', 'd'));
    const a = track(syncKeptImages(['h1', 'h2', 'h3'], lists({ h1: [img('a', { primary: true })], h2: [img('b', { primary: true })], h3: [img('d', { primary: true })] }), { storage, concurrency: 1 }));
    await vi.advanceTimersByTimeAsync(15_000);
    // Another document's sync, the lists now withholding a; it waits KEPT_SYNC_WAIT_MS for this one.
    const fetchB = vi.fn(lists({ h1: [img('c', { primary: true })] }));
    const b = track(syncKeptImages(['h1'], fetchB, { storage }));
    await vi.advanceTimersByTimeAsync(4_999);
    expect([a(), b()]).toEqual(['running', 'running']);
    expect(storage.added.map((r) => r.url)).toEqual([url('a')]);
    await vi.advanceTimersByTimeAsync(1);
    expect([a(), b()]).toEqual(['settled', 'settled']);
    expect(storage.added.map((r) => r.url)).toEqual([url('a'), url('c')]);
    expect(storage.added[0]!.signal.aborted).toBe(true);
    expect(fetchB).toHaveBeenCalledTimes(1);
    expect(await withheld(storage, ['a', 'b', 'c', 'd'])).toEqual([url('a')]);
    expect(owned(storage)).toEqual([url('c')]);
    expect(KEPT_SYNC_STEP_MS).toBe(20_000);
  });

  // PHOTOS1 (Ross 11-04: one silent image stopped every fetch, and the case stood as name cards past the first cabinets)
  it('one image that sends nothing for 20 s (KEPT_SYNC_STEP_MS) is abandoned alone: every other image is still fetched, and the sync ends failed: 1', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    uninstall = installFakeLocks();
    // every other image takes 5 s, so most are still to fetch when c is abandoned, at 25 s
    const stalled = stalling('c');
    const storage = device((req) => (req.url === url('c') ? stalled(req) : new Promise<Response>((res) => setTimeout(() => res(new Response('img')), 5_000))));
    const cs = ['a', 'b', 'c', 'd', 'e', 'f', '0', '1', '2', '3'];
    const heads = cs.map((_, i) => `h${i}`);
    const sync = syncKeptImages(heads, lists(Object.fromEntries(cs.map((c, i) => [`h${i}`, [img(c, { primary: true })]]))), { storage, concurrency: 2 });
    const a = track(sync);
    await vi.advanceTimersByTimeAsync(34_999);
    expect(a()).toBe('running');
    await vi.advanceTimersByTimeAsync(1);
    expect(a()).toBe('settled');
    expect(owned(storage)).toEqual(cs.filter((c) => c !== 'c').map(url).sort());
    expect(await sync).toMatchObject({ added: 9, failed: 1 });
  });

  it('a dead link: once `concurrency` fetches in a row stalled with nothing answered between, no other starts, so the sync lets go of the lock at most 2 x 20 s after the link went quiet', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    uninstall = installFakeLocks();
    const stalled = stalling('a', 'd', 'e', 'g');
    const storage = device((req) => (req.url === url('b') ? new Promise<Response>((res) => setTimeout(() => res(new Response('img')), 15_000)) : stalled(req)));
    const fetchLists = lists({ h1: [img('a', { primary: true })], h2: [img('b', { primary: true })], h3: [img('d', { primary: true })], h4: [img('e', { primary: true })], h5: [img('g', { primary: true })] });
    const sync = syncKeptImages(['h1', 'h2', 'h3', 'h4', 'h5'], fetchLists, { storage, concurrency: 2 });
    const a = track(sync);
    // b answers at 15 s and d starts; a stalls at 20 s, one in a row, and e starts; d stalls at 35 s, two in a row: no other
    // starts, and g is never asked; e, under way, stalls at 40 s
    await vi.advanceTimersByTimeAsync(39_999);
    expect(a()).toBe('running');
    expect(storage.added.map((r) => r.url)).toEqual([url('a'), url('b'), url('d'), url('e')]);
    await vi.advanceTimersByTimeAsync(1);
    expect(a()).toBe('settled');
    expect(await sync).toMatchObject({ added: 1, failed: 3 });
    expect(storage.added.map((r) => r.url)).toEqual([url('a'), url('b'), url('d'), url('e')]);
  });

  it('a slow link that brings each image within 20 s brings them all: the deadline is each fetch\'s, not the sync\'s', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    uninstall = installFakeLocks();
    const storage = device(() => new Promise<Response>((res) => setTimeout(() => res(new Response('img')), 15_000)));
    const sync = syncKeptImages(['h1', 'h2', 'h3'], lists({ h1: [img('a', { primary: true })], h2: [img('b', { primary: true })], h3: [img('d', { primary: true })] }), { storage, concurrency: 1 });
    await vi.advanceTimersByTimeAsync(45_000);
    expect(await sync).toMatchObject({ added: 3, failed: 0 });
    expect(owned(storage)).toEqual([url('a'), url('b'), url('d')]);
  });

  /**
   * A link that answers each image's headers after `headersMs`, then brings `bytes` bytes, one every
   * `everyMs`, and ends the body, or, when it `stalls`, sends nothing more. An abort of the request's
   * own signal ends the fetch, or errors the body, as the browser's does.
   */
  const link = ({ headersMs = 0, bytes = 0, everyMs = 0, stalls = false }) => (req: Request): Promise<Response> =>
    new Promise<Response>((answer, fail) => {
      const timers: ReturnType<typeof setTimeout>[] = [];
      let body: ReadableStreamDefaultController<Uint8Array> | undefined;
      req.signal.addEventListener('abort', () => {
        for (const t of timers) clearTimeout(t);
        fail(req.signal.reason);
        body?.error(req.signal.reason);
      });
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          body = c;
          for (let i = 1; i <= bytes; i += 1) {
            timers.push(setTimeout(() => {
              c.enqueue(new Uint8Array([i]));
              if (i === bytes && !stalls) c.close();
            }, headersMs + i * everyMs));
          }
          if (bytes === 0 && !stalls) c.close();
        },
      });
      timers.push(setTimeout(() => answer(new Response(stream, { headers: { 'Content-Type': 'image/webp' } })), headersMs));
    });

  it('a slow link whose bytes keep coming keeps every image, though each takes longer than 20 s, over successive syncs: the deadline is on the bytes stopping', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    uninstall = installFakeLocks();
    // Four fetches at a time share the link: each image's 5 bytes come one every 5 s, 25 s in all.
    const storage = device(link({ bytes: 5, everyMs: 5_000 }));
    const cs = ['a', 'b', 'c', 'd', 'e', 'f', '1', '2'];
    const heads = cs.map((c) => `h${c}`);
    const fetchLists = lists(Object.fromEntries(cs.map((c) => [`h${c}`, [img(c, { primary: true })]])));
    const sync = syncKeptImages(heads, fetchLists, { storage });
    await vi.advanceTimersByTimeAsync(50_000);
    expect(await sync).toMatchObject({ added: 8, failed: 0 });
    expect(owned(storage)).toEqual(cs.map(url).sort());
    const kept = await (await storage.open(OWNED_MEDIA_CACHE)).match(url('a'));
    expect(new Uint8Array(await kept!.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4, 5]));
    expect(kept!.headers.get('Content-Type')).toBe('image/webp');
    // The next sync over the same link keeps them all, fetching none again.
    const next = syncKeptImages(heads, fetchLists, { storage });
    await vi.advanceTimersByTimeAsync(0);
    expect(await next).toMatchObject({ added: 0, failed: 0, evicted: 0 });
    expect(owned(storage)).toEqual(cs.map(url).sort());
    expect(storage.added).toHaveLength(8);
  });

  it.each([
    ['answers the headers, then sends no byte', { stalls: true }, 20_000],
    ['answers the headers, sends a byte every 5 s for 15 s, then none', { bytes: 3, everyMs: 5_000, stalls: true }, 35_000],
    ['answers the headers only after 15 s, then sends no byte', { headersMs: 15_000, stalls: true }, 35_000],
  ])('an image fetch whose link %s is abandoned 20 s (KEPT_SYNC_STEP_MS) after the last thing it sent, and no other starts after it', async (_name, how, at) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    uninstall = installFakeLocks();
    const stalls = link(how);
    const storage = device((req) => (req.url === url('a') ? stalls(req) : Promise.resolve(new Response('img'))));
    const sync = syncKeptImages(['h1', 'h2'], lists({ h1: [img('a', { primary: true })], h2: [img('b', { primary: true })] }), { storage, concurrency: 1 });
    const a = track(sync);
    await vi.advanceTimersByTimeAsync(at - 1);
    expect(a()).toBe('running');
    await vi.advanceTimersByTimeAsync(1);
    expect(a()).toBe('settled');
    expect(await sync).toMatchObject({ added: 0, failed: 1 });
    expect(storage.added.map((r) => r.url)).toEqual([url('a')]);
    expect(storage.added[0]!.signal.aborted).toBe(true);
    expect(owned(storage)).toEqual([]);
  });

  it('an image the link refuses leaves no deadline behind: a slow image after it, its bytes coming, is kept, and the next is fetched', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    uninstall = installFakeLocks();
    const slow = link({ bytes: 5, everyMs: 5_000 });
    const storage = device((req) => (req.url === url('a') ? Promise.resolve(new Response('', { status: 404 })) : req.url === url('b') ? slow(req) : Promise.resolve(new Response('img'))));
    const sync = syncKeptImages(['h1', 'h2', 'h3'], lists({ h1: [img('a', { primary: true })], h2: [img('b', { primary: true })], h3: [img('c', { primary: true })] }), { storage, concurrency: 1 });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await sync).toMatchObject({ added: 2, failed: 0, absent: 1 });
    expect(owned(storage)).toEqual([url('b'), url('c')]);
  });

  it('a slow write to the owned cache is not a stalled link: the images after it are still fetched', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    uninstall = installFakeLocks();
    const storage = device();
    // Each write of an image's bytes takes 25 s (a device short of space).
    const open = storage.open.bind(storage);
    (storage as unknown as { open: (name: string) => Promise<Cache> }).open = async (name: string) => {
      const cache = await open(name);
      if (name !== OWNED_MEDIA_CACHE) return cache;
      return Object.assign(Object.create(cache) as Cache, {
        put: async (req: RequestInfo | URL, res: Response) => {
          await new Promise((done) => setTimeout(done, 25_000));
          return cache.put(req, res);
        },
      });
    };
    const sync = syncKeptImages(['h1', 'h2'], lists({ h1: [img('a', { primary: true })], h2: [img('b', { primary: true })] }), { storage, concurrency: 1 });
    await vi.advanceTimersByTimeAsync(50_000);
    expect(await sync).toMatchObject({ added: 2, failed: 0 });
    expect(owned(storage)).toEqual([url('a'), url('b')]);
  });

  it('a write of an image\'s bytes the device refuses (its quota) keeps nothing and counts the image failed, not added: the images after it are still fetched', async () => {
    uninstall = installFakeLocks();
    const storage = device();
    const open = storage.open.bind(storage);
    (storage as unknown as { open: (name: string) => Promise<Cache> }).open = async (name: string) => {
      const cache = await open(name);
      if (name !== OWNED_MEDIA_CACHE) return cache;
      return Object.assign(Object.create(cache) as Cache, {
        put: async (req: RequestInfo | URL, res: Response) => {
          if ((req instanceof Request ? req.url : String(req)) === url('a')) throw new DOMException('quota', 'QuotaExceededError');
          return cache.put(req, res);
        },
      });
    };
    const synced = await syncKeptImages(['h1', 'h2'], lists({ h1: [img('a', { primary: true })], h2: [img('b', { primary: true })] }), { storage, concurrency: 1 });
    expect(synced).toMatchObject({ added: 1, failed: 1 });
    expect(owned(storage)).toEqual([url('b')]);
  });

  it('where the browser has no Web Locks, a sync runs at once: syncs in two documents are not serialised', async () => {
    expect((navigator as unknown as { locks?: unknown }).locks).toBeUndefined();
    const storage = device();
    const events: string[] = [];
    let answerB!: () => void;
    const syncB = syncKeptImages(['h1'], async () => {
      await new Promise<void>((res) => (answerB = res));
      return new Map();
    }, { storage }).then(() => events.push('B done'));
    await settle();
    await syncKeptImages(['h1'], lists({ h1: [img('c', { primary: true })] }), { storage }).then(() => events.push('A done'));
    answerB();
    await syncB;
    expect(events).toEqual(['A done', 'B done']);
  });
});

// IMG-FRESH-PERSIST: the record of the last sync that completed, kept with the image caches, so a start inside FRESH_FOR_MS of
// it asks nothing; and a sync that changed nothing shown is quiet.
describe('the record of the last completed sync (IMG-FRESH-PERSIST)', () => {
  const lists = (m: Record<string, ProductImage[]>) => vi.fn(async (heads: readonly string[]) => new Map(heads.filter((h) => h in m).map((h) => [h, m[h]!])));
  const two = () => lists({ h1: [img('a', { primary: true, mask: { maskId: hex('f'), contentType: 'image/png', url: url('f') } }), img('b')], h2: [img('c', { primary: true })] });
  const record = async (storage: ReturnType<typeof fakeCaches>) => {
    const res = await (await storage.open(IMAGE_SYNC_CACHE)).match(new URL('/__fc/image-sync', self.location.href).href);
    return res === undefined ? undefined : (JSON.parse(await res.text()) as Record<string, unknown>);
  };
  const mark = () => syncMark('user-a', ['h1', 'h2'], 'h1=x');
  const settle = () => new Promise((res) => setTimeout(res, 20));

  it('a sync that completes writes ONE record: the account, the kept heads and choices (hashed), when, and how many lists it left', async () => {
    const storage = device();
    const m = await mark();
    const before = Date.now();
    await syncKeptImages(['h1', 'h2'], two(), { storage, mark: m });
    const r = await record(storage);
    expect(r).toMatchObject({ scheme: 1, sub: 'user-a', heads: m.heads, choices: m.choices, lists: 2 });
    expect(r!.completedAt as number).toBeGreaterThanOrEqual(before);
    expect(m.heads).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(r)).not.toContain('h1');
    expect([...(storage.stores.get(IMAGE_SYNC_CACHE)?.keys() ?? [])]).toHaveLength(1);
    expect(await lastSync(m, storage)).toBe(r!.completedAt);
  });

  it('lastSync answers only for the same account, kept heads and choices, over as many lists as it counted', async () => {
    const storage = device();
    await syncKeptImages(['h1', 'h2'], two(), { storage, mark: await mark() });
    expect(await lastSync(await syncMark('user-b', ['h1', 'h2'], 'h1=x'), storage)).toBeUndefined();
    expect(await lastSync(await syncMark('user-a', ['h1'], 'h1=x'), storage)).toBeUndefined();
    expect(await lastSync(await syncMark('user-a', ['h1', 'h2'], 'h1=y'), storage)).toBeUndefined();
    expect(await lastSync(await mark(), storage)).toBeTypeOf('number');
    // an earlier build's account clear knows nothing of the record: it stays over cleared lists
    await storage.delete(IMAGE_LISTS_CACHE);
    expect(await lastSync(await mark(), storage)).toBeUndefined();
    expect(await lastSync(await mark(), undefined)).toBeUndefined();
  });

  it('a record that is not one (another scheme, not JSON, a field missing) answers nothing', async () => {
    const storage = device();
    const m = await mark();
    await syncKeptImages(['h1', 'h2'], two(), { storage, mark: m });
    const cache = await storage.open(IMAGE_SYNC_CACHE);
    const key = new URL('/__fc/image-sync', self.location.href).href;
    const good = (await record(storage))!;
    for (const bad of [JSON.stringify({ ...good, scheme: 2 }), 'not json', JSON.stringify({ ...good, completedAt: 'soon' }), JSON.stringify({ ...good, lists: undefined }), 'null']) {
      await cache.put(key, new Response(bad));
      expect(await lastSync(m, storage)).toBeUndefined();
    }
  });

  it('a sync deletes the record before its first change, so one stopped after it leaves none; one that changed nothing leaves it', async () => {
    const storage = device();
    const m = await mark();
    await syncKeptImages(['h1', 'h2'], two(), { storage, mark: m });
    const was = await record(storage);
    expect(was).toBeDefined();
    // the read fails: no cache is touched, and the record of the caches as they still are stands
    await expect(syncKeptImages(['h1', 'h2'], async () => Promise.reject(new Error('UNAVAILABLE')), { storage, mark: m })).rejects.toThrow('UNAVAILABLE');
    expect(await record(storage)).toEqual(was);
    // a withheld record refused: the record went before the first change, and the failed sync wrote none
    const open = storage.open.bind(storage);
    let seenAtPut: unknown = 'no put';
    storage.open = async (name: string) => {
      const cache = await open(name);
      if (name !== WITHHELD_CACHE) return cache;
      return Object.assign(Object.create(cache) as Cache, {
        put: async () => {
          seenAtPut = await record(storage);
          throw new DOMException('quota', 'QuotaExceededError');
        },
      });
    };
    await expect(syncKeptImages(['h1', 'h2'], lists({ h1: [img('a', { primary: true })], h2: [img('c', { primary: true })] }), { storage, mark: m })).rejects.toThrow('quota');
    expect(seenAtPut).toBeUndefined();
    expect(await record(storage)).toBeUndefined();
    storage.open = open;
    // the case view gone after a list was written: none
    await syncKeptImages(['h1', 'h2'], two(), { storage, mark: m });
    expect(await record(storage)).toBeDefined();
    const stop = new AbortController();
    await expect(
      syncKeptImages(['h1', 'h2', 'h3'], async (heads, onBatch) => {
        onBatch?.(new Map([['h3', [img('e', { primary: true })]]]));
        await new Promise((res) => setTimeout(res, 20));
        stop.abort();
        return new Map([...(await two()(heads)), ['h3', [img('e', { primary: true })]]]);
      }, { storage, mark: m, signal: stop.signal }),
    ).rejects.toThrow();
    expect(await recallImages('h3', storage)).toHaveLength(1);
    expect(await record(storage)).toBeUndefined();
    // a sync given no mark that changes something deletes it too
    await syncKeptImages(['h1', 'h2'], two(), { storage, mark: m });
    await syncKeptImages(['h1'], two(), { storage });
    expect(await record(storage)).toBeUndefined();
  });

  it('with Web Locks, the delete waits for the lock: another document syncing keeps its record until it lets go', async () => {
    const uninstall = installFakeLocks();
    try {
      const storage = device();
      const m = await mark();
      await syncKeptImages(['h1', 'h2'], two(), { storage, mark: m });
      let release!: () => void;
      const holder = (navigator as unknown as { locks: LockManager }).locks.request(OWNED_SYNC_LOCK, {}, () => new Promise<void>((res) => (release = res)));
      const waiting = syncKeptImages(['h1', 'h2'], two(), { storage, mark: m });
      await settle();
      expect(await record(storage)).toBeDefined();
      release();
      await holder;
      await waiting;
      expect(await record(storage)).toBeDefined();
    } finally {
      uninstall();
    }
  });

  it('a sync that leaves an image unfetched, or whose case view goes away, writes no record', async () => {
    const failing = device(async (req) => (req.url === url('c') ? Promise.reject(new TypeError('network')) : new Response('img')));
    const m = await mark();
    const partial = await syncKeptImages(['h1', 'h2'], two(), { storage: failing, mark: m });
    expect(partial.failed).toBeGreaterThan(0);
    expect(await record(failing)).toBeUndefined();
    const storage = device();
    const stop = new AbortController();
    await expect(
      syncKeptImages(['h1', 'h2'], async (heads) => {
        const got = await two()(heads);
        stop.abort();
        return got;
      }, { storage, mark: m, signal: stop.signal }),
    ).rejects.toThrow();
    expect(await record(storage)).toBeUndefined();
  });

  it('a page whose account another page changed writes no record (the write is guarded)', async () => {
    const storage = device();
    staleSession();
    try {
      await syncKeptImages(['h1', 'h2'], two(), { storage, mark: await mark() }).catch(() => undefined);
      expect(await record(storage)).toBeUndefined();
    } finally {
      localSession.value = undefined;
    }
  });

  it('the record\'s delete refused once, at the first early write: a later change deletes it, so no old record stands over changed caches', async () => {
    let failC = false;
    const storage = device(async (req) => (req.url === url('c') && failC ? Promise.reject(new TypeError('network')) : new Response('img')));
    // lists told batch by batch, so a figure kept no list for is written early (keepEarly)
    const batched = (m: Record<string, ProductImage[]>) => async (heads: readonly string[], onBatch?: (b: Map<string, ProductImage[]>) => void) => {
      const out = new Map(heads.filter((h) => h in m).map((h) => [h, m[h]!] as [string, ProductImage[]]));
      onBatch?.(out);
      return out;
    };
    // the last completed sync kept h1 and h9; its record rewritten as one for [h1, h2] over the lists it left
    await syncKeptImages(['h1', 'h9'], batched({ h1: [img('a', { primary: true })], h9: [img('e', { primary: true })] }), { storage, mark: await syncMark('user-a', ['h1', 'h9'], '') });
    const m = await syncMark('user-a', ['h1', 'h2'], '');
    const key = new URL('/__fc/image-sync', self.location.href).href;
    const was = (await record(storage))!;
    await (await storage.open(IMAGE_SYNC_CACHE)).put(key, new Response(JSON.stringify({ ...was, heads: m.heads, choices: m.choices })));
    expect(await lastSync(m, storage)).toBeTypeOf('number');
    // the next sync: h2 new (written early), h9 no longer kept; the record's first delete is refused; c's bytes fail
    failC = true;
    const open = storage.open.bind(storage);
    let refuseOnce = true;
    storage.open = async (name: string) => {
      const cache = await open(name);
      if (name !== IMAGE_SYNC_CACHE) return cache;
      return Object.assign(Object.create(cache) as Cache, {
        delete: async (...a: Parameters<Cache['delete']>) => {
          if (refuseOnce) {
            refuseOnce = false;
            throw new DOMException('storage', 'UnknownError');
          }
          return cache.delete(...a);
        },
      });
    };
    await syncKeptImages(['h1', 'h2'], batched({ h1: [img('a', { primary: true })], h2: [img('c', { primary: true })] }), { storage, mark: m }).catch(() => undefined);
    expect(refuseOnce).toBe(false);
    storage.open = open;
    expect(await lastSync(m, storage)).toBeUndefined();
  });

  it('a record the device refuses to write fails nothing: the sync completes, with no record', async () => {
    const storage = device();
    const open = storage.open.bind(storage);
    storage.open = async (name: string) => {
      const cache = await open(name);
      if (name !== IMAGE_SYNC_CACHE) return cache;
      return Object.assign(Object.create(cache) as Cache, { put: async () => Promise.reject(new DOMException('quota', 'QuotaExceededError')) });
    };
    const synced = await syncKeptImages(['h1', 'h2'], two(), { storage, mark: await mark() });
    expect(synced.failed).toBe(0);
    expect(await record(storage)).toBeUndefined();
  });

  describe('a quiet sync (F12)', () => {
    it('lists all identical and every byte here: quiet, and no kept list is written again', async () => {
      const storage = device();
      const first = await syncKeptImages(['h1', 'h2'], two(), { storage });
      expect(first.quiet).toBeUndefined();
      const open = storage.open.bind(storage);
      const writes: string[] = [];
      storage.open = async (name: string) => {
        const cache = await open(name);
        if (name === IMAGE_SYNC_CACHE) return cache;
        return Object.assign(Object.create(cache) as Cache, {
          put: async (req: RequestInfo | URL, res: Response) => {
            writes.push(`${name} put`);
            return cache.put(req, res);
          },
          delete: async (req: RequestInfo | URL, o?: CacheQueryOptions) => {
            const gone = await cache.delete(req, o);
            if (gone) writes.push(`${name} delete`);
            return gone;
          },
        });
      };
      const again = await syncKeptImages(['h1', 'h2'], two(), { storage });
      expect(again).toMatchObject({ quiet: true, added: 0, evicted: 0, failed: 0 });
      expect(writes).toEqual([]);
    });

    it.each([
      ['a list changed (an image added)', ['h1', 'h2'], { h1: [img('a', { primary: true, mask: { maskId: hex('f'), contentType: 'image/png', url: url('f') } }), img('b'), img('d')], h2: [img('c', { primary: true })] }],
      ['an address withheld (the mask)', ['h1', 'h2'], { h1: [img('a', { primary: true }), img('b')], h2: [img('c', { primary: true })] }],
      ['a figure no longer kept', ['h1'], { h1: [img('a', { primary: true, mask: { maskId: hex('f'), contentType: 'image/png', url: url('f') } }), img('b')] }],
      ['a new figure kept', ['h1', 'h2', 'h3'], { h1: [img('a', { primary: true, mask: { maskId: hex('f'), contentType: 'image/png', url: url('f') } }), img('b')], h2: [img('c', { primary: true })], h3: [img('e', { primary: true })] }],
      ['the grounding measured', ['h1', 'h2'], { h1: [img('a', { primary: true, bottomMarginFrac: 0.1, mask: { maskId: hex('f'), contentType: 'image/png', url: url('f') } }), img('b')], h2: [img('c', { primary: true })] }],
    ] as const)('not quiet when %s', async (_label, heads, next) => {
      const storage = device();
      await syncKeptImages(['h1', 'h2'], two(), { storage });
      const again = await syncKeptImages(heads, lists(next as unknown as Record<string, ProductImage[]>), { storage });
      expect(again.quiet).toBeUndefined();
    });

    it('not quiet when a missing byte was fetched again, nor when one is still missing', async () => {
      let fail = false;
      const storage = device(async (req) => (fail && req.url === url('c') ? Promise.reject(new TypeError('network')) : new Response('img')));
      await syncKeptImages(['h1', 'h2'], two(), { storage });
      await (await storage.open(OWNED_MEDIA_CACHE)).delete(url('c'));
      expect((await syncKeptImages(['h1', 'h2'], two(), { storage })).quiet).toBeUndefined();
      await (await storage.open(OWNED_MEDIA_CACHE)).delete(url('c'));
      fail = true;
      const left = await syncKeptImages(['h1', 'h2'], two(), { storage });
      expect(left).toMatchObject({ failed: 1 });
      expect(left.quiet).toBeUndefined();
    });

    it('not quiet when an address withheld before is carried again (its record forgotten), nor when a stale browsed copy is swept', async () => {
      const storage = device();
      await syncKeptImages(['h1', 'h2'], lists({ h1: [img('a', { primary: true })], h2: [img('c', { primary: true })] }), { storage });
      await syncKeptImages(['h1', 'h2'], lists({ h1: [img('a', { primary: true })], h2: [img('d', { primary: true })] }), { storage });
      expect(await withheldAddresses(storage)).toEqual(new Set([url('c')]));
      expect((await syncKeptImages(['h1', 'h2'], lists({ h1: [img('a', { primary: true })], h2: [img('c', { primary: true }), img('d')] }), { storage })).quiet).toBeUndefined();
      // a browsed copy of the withheld address, refilled after the sync that withheld it
      const s2 = device();
      await syncKeptImages(['h1'], lists({ h1: [img('a', { primary: true }), img('b')] }), { storage: s2 });
      await syncKeptImages(['h1'], lists({ h1: [img('a', { primary: true })] }), { storage: s2 });
      await (await s2.open(BROWSED_MEDIA_CACHE)).put(url('b'), new Response('refill'));
      expect((await syncKeptImages(['h1'], lists({ h1: [img('a', { primary: true })] }), { storage: s2 })).quiet).toBeUndefined();
      expect((await syncKeptImages(['h1'], lists({ h1: [img('a', { primary: true })] }), { storage: s2 })).quiet).toBe(true);
    });
  });
});
