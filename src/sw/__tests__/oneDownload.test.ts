// IMG-S1-A: one download for one picture. The worker's own image route (src/sw.ts) with the real workbox CacheFirst and
// plugins over an in-memory CacheStorage and fake-indexeddb; the network answers when the test says. What a real browser
// does with it is e2e/photos-one-download.spec.ts and e2e/pwa (b).
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeCaches, type FakeCaches } from '../../test/fakeCaches';
import { BROWSED_MEDIA_CACHE, OWNED_MEDIA_CACHE, SIZED_MEDIA_CACHE, WITHHELD_CACHE, withheldKey } from '../../media/keptImages';
import { photoOf } from '../../media/address';
import { ACCOUNT_GENERATION_CACHE, moveAccountGeneration } from '../accountGeneration';

const registerRoute = vi.hoisted(() => vi.fn());
vi.mock('workbox-routing', () => ({ registerRoute, NavigationRoute: class {} }));
vi.mock('workbox-precaching', () => ({ precacheAndRoute: vi.fn(), cleanupOutdatedCaches: vi.fn(), createHandlerBoundToURL: vi.fn() }));
vi.mock('workbox-core', () => ({ clientsClaim: vi.fn() }));

const PHOTO = `https://images.figurecollecting.com/d/${'51'.repeat(32)}`;
const OTHER = `https://images.figurecollecting.com/d/${'52'.repeat(32)}`;

/** jsdom has no worker events; workbox only asks whether an event is one. */
class ExtendableEvent extends Event {
  waitUntil(): void {}
}
class FetchEvent extends ExtendableEvent {}

/** One request that reached the network, answered by the test. */
interface Asked {
  request: Request;
  init: RequestInit | undefined;
  answer: (r: Response) => void;
  fail: () => void;
}
let asked: Asked[];
let storage: FakeCaches;
let route: (o: { request: Request; event: Event }) => Promise<Response>;

const picture = (body: BodyInit = 'bytes') => new Response(body, { status: 200, headers: { 'content-type': 'image/png' } });
const heldIn = (name: string) => [...(storage.stores.get(name)?.keys() ?? [])];
/** What the worker stored of all it showed: whole photos, then copies. */
const stored = () => [...heldIn(BROWSED_MEDIA_CACHE), ...heldIn(SIZED_MEDIA_CACHE)];
/** Nothing of the photo is left from an earlier run. */
const emptied = async (open: CacheStorage['open']) => {
  await (await open(BROWSED_MEDIA_CACHE)).delete(PHOTO, { ignoreVary: true });
  await (await open(SIZED_MEDIA_CACHE)).delete(`${PHOTO}/512`, { ignoreVary: true });
};
/** Every step already possible taken: cache, database and timer turns (real timers). */
const quiet = async () => {
  for (let i = 0; i < 25; i++) await new Promise((r) => setTimeout(r, 0));
};

/** An <img>'s request: Request's own destination is '' outside a browser's fetch. */
function img(url: string, mode: RequestMode = 'cors', signal?: AbortSignal): Request {
  return Object.defineProperty(new Request(url, { mode, ...(signal === undefined ? {} : { signal }) }), 'destination', { value: 'image' });
}
/** What a page gets: the body's text, or 'refused' (a network error, a rejected answer, a body broken off: the same to an <img>). */
function show(request: Request): Promise<string> {
  return route({ request, event: new FetchEvent('fetch') })
    .then((r) => (r.type === 'error' ? 'refused' : r.text()))
    .catch(() => 'refused');
}
const withhold = async (url: string) => (await storage.open(WITHHELD_CACHE)).put(withheldKey(url), new Response(null));

beforeEach(async () => {
  asked = [];
  storage = fakeCaches();
  // the two things of a browser's CacheStorage this fake leaves out: match by cache name, and a put that ends with the body
  storage.match = async (r, o) => (await storage.open(o!.cacheName!)).match(r, o);
  const open = storage.open.bind(storage);
  storage.open = async (name) => {
    const cache = await open(name);
    const put = cache.put.bind(cache);
    cache.put = async (r, res) => put(r, res.body === null ? res : new Response(await res.arrayBuffer(), res));
    return cache;
  };
  vi.stubGlobal('caches', storage);
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('FetchEvent', FetchEvent);
  vi.stubGlobal('ExtendableEvent', ExtendableEvent);
  vi.stubGlobal(
    'fetch',
    vi.fn(
      (request: Request, init?: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          const fail = () => reject(new TypeError('Failed to fetch'));
          request.signal.addEventListener('abort', fail);
          asked.push({ request, init, answer: resolve, fail });
        }),
    ),
  );
  (self as unknown as Record<string, unknown>).__WB_MANIFEST = [];
  vi.spyOn(self, 'addEventListener').mockImplementation(() => undefined);
  registerRoute.mockClear();
  vi.resetModules();
  await import('../../sw');
  route = registerRoute.mock.calls.find(([m]) => typeof m === 'function')![1] as typeof route;
});

afterEach(async () => {
  vi.useRealTimers();
  // workbox-expiration's work nobody waits for ends while the caches it reads are still here
  await quiet();
  vi.unstubAllGlobals();
});

describe('a picture an <img> without crossorigin shows (the full-screen viewer)', () => {
  it('is asked in CORS mode without credentials, past the HTTP cache, so its answer is kept and answers the next', async () => {
    const first = show(img(PHOTO, 'no-cors'));
    await quiet();
    expect(asked.map((a) => [a.request.url, a.request.mode, a.request.credentials, a.init])).toEqual([[PHOTO, 'cors', 'omit', { cache: 'no-store' }]]);
    asked[0]!.answer(picture());
    expect(await first).toBe('bytes');
    await quiet();
    expect(stored()).toEqual([PHOTO]);
    expect(await show(img(PHOTO, 'no-cors'))).toBe('bytes');
    expect(asked).toHaveLength(1);
  });

  it('is given up when its page gives it up', async () => {
    const page = new AbortController();
    const first = show(img(PHOTO, 'no-cors', page.signal));
    await quiet();
    page.abort();
    expect(asked[0]!.request.signal.aborted).toBe(true);
    expect(await first).toBe('refused');
  });
});

it('an <img crossorigin> goes out as it came', async () => {
  const request = img(PHOTO);
  void show(request);
  await quiet();
  expect(asked[0]!.request).toBe(request);
});

describe('a second request for a picture under way', () => {
  it('waits for it and is answered from what it stored: one download, whichever of the two is CORS', async () => {
    for (const [a, b, url] of [['cors', 'no-cors', PHOTO], ['no-cors', 'cors', OTHER]] as const) {
      asked = [];
      const first = show(img(url, a));
      await quiet();
      const second = show(img(url, b));
      await quiet();
      expect(asked).toHaveLength(1);
      asked[0]!.answer(picture());
      expect(await Promise.all([first, second])).toEqual(['bytes', 'bytes']);
      expect(asked).toHaveLength(1);
    }
  });

  it('waits past the headers, until the whole picture is stored', async () => {
    let end!: () => void;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode('half,'));
        end = () => {
          c.enqueue(new TextEncoder().encode('whole'));
          c.close();
        };
      },
    });
    const first = show(img(PHOTO));
    await quiet();
    asked[0]!.answer(picture(body));
    await quiet();
    const second = show(img(PHOTO, 'no-cors'));
    await quiet();
    expect(asked).toHaveLength(1);
    end();
    expect(await Promise.all([first, second])).toEqual(['half,whole', 'half,whole']);
    expect(asked).toHaveLength(1);
  });

  it('two that arrive in the same moment are one download', async () => {
    const both = [show(img(PHOTO)), show(img(PHOTO, 'no-cors'))];
    await quiet();
    expect(asked).toHaveLength(1);
    asked[0]!.answer(picture());
    expect(await Promise.all(both)).toEqual(['bytes', 'bytes']);
  });

  it('another picture does not wait, nor does the page\'s own fetch of the same one', async () => {
    void show(img(PHOTO));
    await quiet();
    void show(img(OTHER));
    void show(new Request(PHOTO));
    await quiet();
    // the page's own fetch passes by the strategy, so it may leave before the other picture's
    expect(asked.map((a) => a.request.url).sort()).toEqual([PHOTO, PHOTO, OTHER]);
  });

  it('is answered from the kept figures\' cache if the sync kept the picture meanwhile', async () => {
    const first = show(img(PHOTO));
    await quiet();
    const second = show(img(PHOTO, 'no-cors'));
    await quiet();
    await (await storage.open(OWNED_MEDIA_CACHE)).put(PHOTO, picture('kept'));
    asked[0]!.fail();
    expect(await Promise.all([first, second])).toEqual(['refused', 'kept']);
    expect(asked).toHaveLength(1);
  });
});

describe('the first download comes to nothing', () => {
  it('failed: the one that waited loads the picture itself', async () => {
    const first = show(img(PHOTO));
    await quiet();
    const second = show(img(PHOTO, 'no-cors'));
    await quiet();
    asked[0]!.fail();
    expect(await first).toBe('refused');
    await quiet();
    expect(asked).toHaveLength(2);
    asked[1]!.answer(picture());
    expect(await second).toBe('bytes');
    await quiet();
    expect(stored()).toEqual([PHOTO]);
  });

  it('given up by its page (the sheet closed): the same', async () => {
    const sheet = new AbortController();
    const first = show(img(PHOTO, 'cors', sheet.signal));
    await quiet();
    const second = show(img(PHOTO, 'no-cors'));
    await quiet();
    sheet.abort();
    expect(await first).toBe('refused');
    await quiet();
    expect(asked).toHaveLength(2);
    asked[1]!.answer(picture());
    expect(await second).toBe('bytes');
  });

  it('broken off half way through the picture: the same, and the half is not kept', async () => {
    let cut!: () => void;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode('half,'));
        cut = () => c.error(new TypeError('network error'));
      },
    });
    const first = show(img(PHOTO));
    await quiet();
    asked[0]!.answer(picture(body));
    await quiet();
    const second = show(img(PHOTO, 'no-cors'));
    await quiet();
    cut();
    expect(await first).toBe('refused');
    await quiet();
    expect(stored()).toEqual([]);
    expect(asked).toHaveLength(2);
    asked[1]!.answer(picture());
    expect(await second).toBe('bytes');
  });

  it('two that waited: exactly one new download, which answers both', async () => {
    const first = show(img(PHOTO));
    await quiet();
    const waited = [show(img(PHOTO, 'no-cors')), show(img(PHOTO, 'no-cors'))];
    await quiet();
    asked[0]!.fail();
    expect(await first).toBe('refused');
    await quiet();
    expect(asked).toHaveLength(2);
    asked[1]!.answer(picture());
    expect(await Promise.all(waited)).toEqual(['bytes', 'bytes']);
    expect(asked).toHaveLength(2);
  });

  it('answered 404: the one that waited asks once itself and gets the 404, nothing kept', async () => {
    const first = show(img(PHOTO));
    await quiet();
    const second = show(img(PHOTO, 'no-cors'));
    await quiet();
    asked[0]!.answer(new Response('gone', { status: 404 }));
    expect(await first).toBe('gone');
    await quiet();
    expect(asked).toHaveLength(2);
    asked[1]!.answer(new Response('gone', { status: 404 }));
    expect(await second).toBe('gone');
    await quiet();
    expect(stored()).toEqual([]);
  });

});

describe('how long a request waits: as long as the first download shows signs of life, 5 s without one', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  });
  /** `ms` gone by, then every step possible at that moment taken (the database's turns are real ones). */
  const pass = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    for (let i = 0; i < 25; i++) {
      await new Promise((r) => setImmediate(r));
      await vi.advanceTimersByTimeAsync(0);
    }
  };
  /** A picture whose head is here and whose body comes when the test says. */
  const headOnly = () => {
    let more!: (text: string) => void;
    let end!: () => void;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        more = (text) => c.enqueue(new TextEncoder().encode(text));
        end = () => c.close();
      },
    });
    return { response: picture(body), more, end };
  };

  it('a silent first: the two that waited make exactly one new download at 5 s, which a late answer of the first leaves alone', async () => {
    const first = show(img(PHOTO));
    await pass(0);
    const waited = [show(img(PHOTO, 'no-cors')), show(img(PHOTO, 'no-cors'))];
    await pass(4_900);
    expect(asked).toHaveLength(1);
    await pass(200);
    expect(asked).toHaveLength(2);
    // the silent one answers after all: a third request still waits for the new download, not for nothing
    asked[0]!.fail();
    expect(await first).toBe('refused');
    const third = show(img(PHOTO, 'no-cors'));
    await pass(0);
    expect(asked).toHaveLength(2);
    asked[1]!.answer(picture());
    await pass(0);
    expect(await Promise.all([...waited, third])).toEqual(['bytes', 'bytes', 'bytes']);
    expect(asked).toHaveLength(2);
  });

  it('a silent first: the time already gone counts (asked 4 s later, waits 1 s; asked 6 s later, not at all)', async () => {
    void show(img(PHOTO));
    void show(img(OTHER));
    await pass(4_000);
    void show(img(PHOTO, 'no-cors'));
    await pass(900);
    expect(asked).toHaveLength(2);
    await pass(200);
    expect(asked.map((a) => a.request.url).slice(2)).toEqual([PHOTO]);
    await pass(900);
    void show(img(OTHER, 'no-cors'));
    await pass(10);
    expect(asked.map((a) => a.request.url).slice(2)).toEqual([PHOTO, OTHER]);
  });

  it('a head after 4 s and a body that trickles for 60 s: one download, for one that asked at once and one that asked after 40 s, each drawn as it ends', async () => {
    const first = show(img(PHOTO));
    await pass(0);
    const all = [first, show(img(PHOTO, 'no-cors'))];
    await pass(4_000);
    const { response, more, end } = headOnly();
    asked[0]!.answer(response);
    for (let i = 0; i < 15; i++) {
      await pass(4_000);
      more(`${i},`);
      if (i === 9) all.push(show(img(PHOTO, 'no-cors')));
    }
    await pass(1_000);
    expect(asked).toHaveLength(1);
    end();
    await pass(0);
    const whole = '0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,';
    expect(await Promise.all(all)).toEqual([whole, whole, whole]);
    expect(asked).toHaveLength(1);
  });

  it('a body that stops midway: the two that waited make exactly one new download, 5 s after its last byte', async () => {
    void show(img(PHOTO));
    await pass(0);
    const waited = [show(img(PHOTO, 'no-cors')), show(img(PHOTO, 'no-cors'))];
    const { response, more } = headOnly();
    asked[0]!.answer(response);
    await pass(4_000);
    more('some,');
    await pass(3_000);
    more('more,');
    await pass(4_900);
    expect(asked).toHaveLength(1);
    await pass(200);
    expect(asked).toHaveLength(2);
    // the first shows life again: it is no longer the one waited for, and its signs keep nobody waiting on the new one
    more('late,');
    asked[1]!.answer(picture());
    await pass(0);
    expect(await Promise.all(waited)).toEqual(['bytes', 'bytes']);
    expect(asked).toHaveLength(2);
  });

  it('bytes of a download given up do not count as signs of the one that replaced it', async () => {
    void show(img(PHOTO));
    await pass(0);
    const { response, more } = headOnly();
    asked[0]!.answer(response);
    await pass(5_100);
    // the second replaces the first at once; it is silent, while the first comes to life again
    void show(img(PHOTO, 'no-cors'));
    await pass(0);
    void show(img(PHOTO, 'no-cors'));
    expect(asked).toHaveLength(2);
    for (let i = 0; i < 5; i++) {
      await pass(1_000);
      more('late,');
    }
    await pass(200);
    expect(asked).toHaveLength(3);
  });

  it('a page that never reads its own answer does not make the download look silent', async () => {
    void route({ request: img(PHOTO), event: new FetchEvent('fetch') });
    await pass(0);
    const second = show(img(PHOTO, 'no-cors'));
    const { response, more, end } = headOnly();
    asked[0]!.answer(response);
    for (let i = 0; i < 4; i++) {
      await pass(3_000);
      more(`${i},`);
    }
    end();
    await pass(0);
    expect(await second).toBe('0,1,2,3,');
    expect(asked).toHaveLength(1);
  });

  it('an answer without a body goes as it is: status and headers, nothing kept', async () => {
    const first = route({ request: img(PHOTO), event: new FetchEvent('fetch') });
    await pass(0);
    asked[0]!.answer(new Response(null, { status: 204, headers: { 'x-origin': 'here' } }));
    await pass(0);
    const response = await first;
    expect([response.status, response.headers.get('x-origin'), response.body]).toEqual([204, 'here', null]);
    expect(stored()).toEqual([]);
  });
});

describe('a size of a photo (IMG-S1-D)', () => {
  const SMALL = `${PHOTO}/512`;
  const MIDDLE = `${PHOTO}/2048`;
  const none = () => new Response('no such size', { status: 404 });
  const urls = () => asked.map((a) => a.request.url);

  it('is asked for, kept under its own address and answered from there, as a photo is', async () => {
    const first = show(img(SMALL));
    await quiet();
    expect(asked.map((a) => [a.request.url, a.init])).toEqual([[SMALL, { cache: 'no-store' }]]);
    asked[0]!.answer(picture('small'));
    expect(await first).toBe('small');
    await quiet();
    expect(stored()).toEqual([SMALL]);
    expect(await show(img(SMALL, 'no-cors'))).toBe('small');
    expect(asked).toHaveLength(1);
  });

  it('one download for one size; another size is another picture', async () => {
    const two = [show(img(SMALL)), show(img(SMALL, 'no-cors'))];
    const other = show(img(MIDDLE));
    await quiet();
    expect(urls().sort()).toEqual([MIDDLE, SMALL]);
    for (const a of asked) a.answer(picture(a.request.url === SMALL ? 'small' : 'middle'));
    expect(await Promise.all([...two, other])).toEqual(['small', 'small', 'middle']);
  });

  it('is not asked for when the photo itself is on the phone, kept or shown before: the photo answers', async () => {
    await (await storage.open(OWNED_MEDIA_CACHE)).put(PHOTO, picture('kept photo'));
    expect(await show(img(SMALL))).toBe('kept photo');
    await (await storage.open(OWNED_MEDIA_CACHE)).delete(PHOTO);
    await (await storage.open(BROWSED_MEDIA_CACHE)).put(PHOTO, picture('shown photo'));
    expect(await show(img(SMALL))).toBe('shown photo');
    expect(await show(img(MIDDLE, 'no-cors'))).toBe('shown photo');
    expect(asked).toEqual([]);
    expect(stored()).toEqual([PHOTO]);
  });

  it('has a cache of its own: copies never take the place of whole photos', async () => {
    const all = [show(img(SMALL)), show(img(OTHER))];
    await quiet();
    for (const a of asked) a.answer(picture());
    await Promise.all(all);
    await quiet();
    expect(heldIn(SIZED_MEDIA_CACHE)).toEqual([SMALL]);
    expect(heldIn(BROWSED_MEDIA_CACHE)).toEqual([OTHER]);
  });

  it.each([['a copy', SMALL], ['a whole photo', PHOTO]])('the device is full as %s is stored: it is shown, the copies are emptied first and alone, whole photos only once no copy is left, the kept ones never', async (_, url) => {
    // a copy and a photo of others, stored by an earlier life of the worker: this one has not touched their caches
    await (await storage.open(SIZED_MEDIA_CACHE)).put(`${OTHER}/512`, picture());
    await (await storage.open(BROWSED_MEDIA_CACHE)).put(OTHER, picture());
    await (await storage.open(OWNED_MEDIA_CACHE)).put(OTHER, picture());
    const open = storage.open;
    storage.open = async (name) => {
      const cache = await open(name);
      return Object.assign(cache, { put: async () => Promise.reject(Object.assign(new Error('full'), { name: 'QuotaExceededError' })) });
    };
    const left = async () => {
      const shown = show(img(url));
      await quiet();
      asked.at(-1)!.answer(picture('shown'));
      expect(await shown).toBe('shown');
      await quiet();
      return [SIZED_MEDIA_CACHE, BROWSED_MEDIA_CACHE, OWNED_MEDIA_CACHE].map((name) => heldIn(name).length);
    };
    expect(await left()).toEqual([0, 1, 1]);
    expect(await left()).toEqual([0, 0, 1]);
  });

  it('a photo asked for whole is never answered with a size', async () => {
    await (await storage.open(SIZED_MEDIA_CACHE)).put(SMALL, picture('small'));
    const whole = show(img(PHOTO));
    await quiet();
    expect(urls()).toEqual([PHOTO]);
    asked[0]!.answer(picture('whole'));
    expect(await whole).toBe('whole');
  });

  it('there is none (404): the photo is answered, kept under its own address only, and no size of it is asked for again', async () => {
    const tile = show(img(SMALL));
    await quiet();
    asked[0]!.answer(none());
    await quiet();
    expect(urls()).toEqual([SMALL, PHOTO]);
    expect(asked[1]!.init).toEqual({ cache: 'no-store' });
    // the large picture asks for its own size while the photo is still on its way
    const large = show(img(MIDDLE, 'no-cors'));
    await quiet();
    expect(urls()).toEqual([SMALL, PHOTO]);
    asked[1]!.answer(picture('whole'));
    expect(await Promise.all([tile, large])).toEqual(['whole', 'whole']);
    await quiet();
    expect(stored()).toEqual([PHOTO]);
    expect(await show(img(SMALL))).toBe('whole');
    expect(asked).toHaveLength(2);
  });

  it('there is none, and two waited for it: one 404 and one photo for all three', async () => {
    const all = [show(img(SMALL)), show(img(SMALL, 'no-cors')), show(img(SMALL))];
    await quiet();
    asked[0]!.answer(none());
    await quiet();
    expect(urls()).toEqual([SMALL, PHOTO]);
    asked[1]!.answer(picture('whole'));
    expect(await Promise.all(all)).toEqual(['whole', 'whole', 'whole']);
    expect(asked).toHaveLength(2);
  });

  it('there is none, and the photo is withheld while another request waits for it: that one is refused', async () => {
    const tile = show(img(SMALL));
    await quiet();
    asked[0]!.answer(none());
    await quiet();
    const large = show(img(MIDDLE, 'no-cors'));
    await quiet();
    await withhold(PHOTO);
    asked[1]!.answer(picture('whole'));
    expect(await tile).toBe('whole');
    expect(await large).toBe('refused');
    await quiet();
    expect(urls()).toEqual([SMALL, PHOTO]);
    expect(stored()).toEqual([]);
  });

  it('there is none, and no photo either: the photo\'s own 404 is the answer, nothing kept', async () => {
    const tile = show(img(SMALL));
    await quiet();
    asked[0]!.answer(none());
    await quiet();
    asked[1]!.answer(new Response('gone', { status: 404 }));
    expect(await tile).toBe('gone');
    await quiet();
    expect(stored()).toEqual([]);
  });

  // the small copies are made first: 512 is there while 1024 is still a 404
  it('a copy already stored answers though a larger one was missing: at once while the photo is on its way, and with no connection', async () => {
    const LARGER = `${PHOTO}/1024`;
    const tile = show(img(SMALL));
    await quiet();
    asked[0]!.answer(picture('small'));
    expect(await tile).toBe('small');
    await quiet();
    const large = show(img(LARGER, 'no-cors'));
    await quiet();
    asked[1]!.answer(none());
    await quiet();
    expect(urls()).toEqual([SMALL, LARGER, PHOTO]);
    // the photo still on its way: the tile does not wait for it
    expect(await show(img(SMALL))).toBe('small');
    asked[2]!.fail();
    expect(await large).toBe('refused');
    await quiet();
    expect(await show(img(SMALL))).toBe('small');
    expect(asked).toHaveLength(3);
    // a withheld photo's stored copy is refused all the same
    await withhold(PHOTO);
    expect(await show(img(SMALL))).toBe('refused');
  });

  it('a size missing once is asked for again after ten minutes: they are made photo by photo', async () => {
    const now = vi.spyOn(performance, 'now');
    const start = performance.now();
    const at = (ms: number) => now.mockReturnValue(start + ms);
    at(0);
    const tile = show(img(SMALL));
    await quiet();
    asked[0]!.answer(none());
    await quiet();
    asked[1]!.answer(new Response('gone', { status: 404 }));
    await tile;
    at(9 * 60_000);
    void show(img(SMALL));
    await quiet();
    expect(urls().slice(2)).toEqual([PHOTO]);
    asked[2]!.answer(new Response('gone', { status: 404 }));
    await quiet();
    at(11 * 60_000);
    void show(img(SMALL));
    await quiet();
    expect(urls().slice(3)).toEqual([SMALL]);
  });

  it('remembers a thousand photos without sizes, then starts anew rather than grow for ever', async () => {
    const nth = (i: number) => `https://images.figurecollecting.com/d/${i.toString(16).padStart(64, '0')}`;
    vi.mocked(fetch).mockImplementation(async (r) => (photoOf((r as Request).url) === (r as Request).url ? new Response('gone', { status: 404 }) : (asked.push({ request: r as Request } as Asked), none())));
    for (let i = 0; i <= 1000; i++) await show(img(`${nth(i)}/512`));
    expect(asked).toHaveLength(1001);
    // the last is remembered still, the first no more
    await show(img(`${nth(1000)}/1024`));
    expect(asked).toHaveLength(1001);
    await show(img(`${nth(0)}/1024`));
    expect(asked).toHaveLength(1002);
  }, 60_000);

  it('a failure that is no 404 (the link, a 5xx) is the size\'s own: the whole photo is not loaded for it', async () => {
    const broken = show(img(SMALL));
    await quiet();
    asked[0]!.fail();
    expect(await broken).toBe('refused');
    const busy = show(img(SMALL));
    await quiet();
    asked[1]!.answer(new Response('busy', { status: 503 }));
    expect(await busy).toBe('busy');
    expect(urls()).toEqual([SMALL, SMALL]);
    await quiet();
    expect(stored()).toEqual([]);
  });

  it('of a withheld photo is refused, from no cache and with no request, whether it or the photo is on the phone', async () => {
    await (await storage.open(SIZED_MEDIA_CACHE)).put(SMALL, picture('small'));
    await (await storage.open(BROWSED_MEDIA_CACHE)).put(PHOTO, picture('whole'));
    await withhold(PHOTO);
    for (const request of [img(SMALL), img(MIDDLE, 'no-cors'), new Request(SMALL)]) expect(await show(request)).toBe('refused');
    expect(asked).toEqual([]);
  });

  it.each([['served', true], ['missing', false]])('the photo withheld, or the account changed, before any single cache step of two requests (the size %s): never kept, never asked for again once withheld', async (_, served) => {
    /** One run, the event before the k-th cache step. */
    const run = async (kind: 'withheld' | 'account', k: number) => {
      const raw = storage.open;
      let step = 0;
      let notes = 0;
      let begun = 0;
      const seen = { came: false, after: Infinity, open: false };
      storage.open = async (name) => {
        const cache = await raw(name);
        const before = async () => {
          step += 1;
          if (step !== k) return;
          if (kind === 'withheld') {
            await withhold(PHOTO);
            Object.assign(seen, { came: true, after: asked.length });
          } else {
            const generation = await raw(ACCOUNT_GENERATION_CACHE);
            // a request that came and had not noted its account yet, or one that is still to come: the next account's
            Object.assign(seen, { came: true, open: begun < 2 || notes < 2 });
            await generation.put('/__fc/account-generation', new Response(`moved ${k}`));
          }
          await emptied(raw);
        };
        return {
          match: async (r: RequestInfo, o?: CacheQueryOptions) => {
            await before();
            if (name === ACCOUNT_GENERATION_CACHE) notes += 1;
            return cache.match(r, o);
          },
          put: async (r: RequestInfo, res: Response) => (await before(), cache.put(r, res)),
          delete: async (r: RequestInfo, o?: CacheQueryOptions) => (await before(), cache.delete(r, o)),
        } as unknown as Cache;
      };
      const from = asked.length;
      begun = 1;
      const all = [show(img(SMALL))];
      await quiet();
      begun = 2;
      all.push(show(img(SMALL, 'no-cors')));
      await quiet();
      for (let i = from; i < from + 6; i++) {
        asked[i]?.answer(asked[i]!.request.url === SMALL && !served ? none() : picture());
        await quiet();
      }
      const got = await Promise.all(all);
      await quiet();
      const kept = stored();
      storage.open = raw;
      await emptied(raw);
      await (await raw(WITHHELD_CACHE)).delete(withheldKey(PHOTO));
      // the memory of a missing size is the worker's: a fresh worker for the next run
      vi.resetModules();
      registerRoute.mockClear();
      await import('../../sw');
      route = registerRoute.mock.calls.find(([m]) => typeof m === 'function')![1] as typeof route;
      return { ...seen, got, kept, askedAfter: asked.length - seen.after };
    };
    for (const kind of ['withheld', 'account'] as const) {
      const wrong: string[] = [];
      let places = 0;
      for (let k = 1; ; k++) {
        const r = await run(kind, k);
        if (!r.came) {
          expect(r.got).toEqual(['bytes', 'bytes']);
          expect(r.kept).toEqual([served ? SMALL : PHOTO]);
          break;
        }
        places += 1;
        if (r.kept.length > 0 && !r.open) wrong.push(`${kind} before step ${k}: kept ${r.kept.map((u) => u.slice(-6)).join()}`);
        // the strategy had its last look at the record before the event: that one request, and no other, may still leave
        if (kind === 'withheld' && r.askedAfter > 1) wrong.push(`${kind} before step ${k}: ${r.askedAfter} requests after it`);
      }
      expect(places).toBeGreaterThan(10);
      expect(wrong).toEqual([]);
    }
  }, 90_000);
});

describe('what changes while a request waits', () => {
  it('the picture withheld by a sync: refused, not asked for again, and the bytes of the first download are not kept', async () => {
    const first = show(img(PHOTO));
    await quiet();
    const second = show(img(PHOTO, 'no-cors'));
    await quiet();
    await withhold(PHOTO);
    asked[0]!.answer(picture());
    await first;
    expect(await second).toBe('refused');
    expect(asked).toHaveLength(1);
    await quiet();
    expect(stored()).toEqual([]);
  });

  it('the account: the one that waited is answered from the network and nothing is kept for the next account', async () => {
    const first = show(img(PHOTO));
    await quiet();
    const second = show(img(PHOTO, 'no-cors'));
    await quiet();
    await moveAccountGeneration(storage);
    asked[0]!.answer(picture());
    expect(await first).toBe('bytes');
    await quiet();
    expect(asked.map((a) => [a.request.mode, a.init])).toEqual([
      ['cors', { cache: 'no-store' }],
      ['cors', { cache: 'no-store' }],
    ]);
    asked[1]!.answer(picture());
    expect(await second).toBe('bytes');
    await quiet();
    expect(stored()).toEqual([]);
  });

  /** The account changes as the kept figures' cache is next opened: after a request's own first reads, before the strategy starts. */
  const accountChangesAtTheKeptRead = () => {
    const open = storage.open;
    storage.open = async (name) => {
      if (name === OWNED_MEDIA_CACHE) {
        storage.open = open;
        await moveAccountGeneration(storage);
      }
      return open(name);
    };
  };

  it('the account, after the wait and before the new download begins: answered, not kept', async () => {
    const first = show(img(PHOTO));
    await quiet();
    const second = show(img(PHOTO, 'no-cors'));
    await quiet();
    accountChangesAtTheKeptRead();
    asked[0]!.fail();
    expect(await first).toBe('refused');
    await quiet();
    asked[1]!.answer(picture());
    expect(await second).toBe('bytes');
    await quiet();
    expect(stored()).toEqual([]);
  });

  it('the account, as a request that waits for nobody is still reading the caches: answered, not kept', async () => {
    accountChangesAtTheKeptRead();
    const first = show(img(PHOTO));
    await quiet();
    asked[0]!.answer(picture());
    expect(await first).toBe('bytes');
    await quiet();
    expect(stored()).toEqual([]);
  });

  /**
   * The account cleared before the k-th cache read or write of the first request and those that wait for it, the first
   * answered or failed: whether it was cleared at all, whether every request had come by then and had noted its account, and
   * whether the picture was kept. (One that comes after the change is the next account's own: its picture may be kept.)
   */
  async function clearedBefore(k: number, waiting: number, firstFails: boolean): Promise<{ cleared: boolean; come: boolean; noted: boolean; kept: boolean }> {
    const raw = storage.open;
    let step = 0;
    let notes = 0;
    const all: Promise<string>[] = [];
    const seen = { cleared: false, come: false, noted: false, kept: false };
    storage.open = async (name) => {
      const cache = await raw(name);
      const before = async () => {
        step += 1;
        if (step !== k) return;
        const generation = await raw(ACCOUNT_GENERATION_CACHE);
        // read off right at the write: requests go on while a clear is on its way
        Object.assign(seen, { cleared: true, come: all.length > waiting, noted: notes > waiting });
        await generation.put('/__fc/account-generation', new Response(`moved ${k}`));
        await (await raw(BROWSED_MEDIA_CACHE)).delete(PHOTO, { ignoreVary: true });
      };
      return {
        match: async (r: RequestInfo, o?: CacheQueryOptions) => {
          await before();
          // the requests' own notes are the first reads of this cache: the store checks read it only once an answer is here
          if (name === ACCOUNT_GENERATION_CACHE) notes += 1;
          return cache.match(r, o);
        },
        put: async (r: RequestInfo, res: Response) => (await before(), cache.put(r, res)),
        delete: async (r: RequestInfo, o?: CacheQueryOptions) => (await before(), cache.delete(r, o)),
      } as unknown as Cache;
    };
    const from = asked.length;
    all.push(show(img(PHOTO)));
    await quiet();
    for (let i = 0; i < waiting; i++) all.push(show(img(PHOTO, 'no-cors')));
    await quiet();
    for (let i = from; i <= from + waiting; i++) {
      if (firstFails && i === from) asked[i]!.fail();
      else asked[i]?.answer(picture());
      await quiet();
    }
    expect(await Promise.all(all)).toEqual([firstFails ? 'refused' : 'bytes', ...Array<string>(waiting).fill('bytes')]);
    await quiet();
    seen.kept = stored().includes(PHOTO);
    storage.open = raw;
    await (await raw(BROWSED_MEDIA_CACHE)).delete(PHOTO, { ignoreVary: true });
    return seen;
  }

  for (const waiting of [1, 2]) {
    for (const firstFails of [false, true]) {
      it(`the account, before any single read or write of ${waiting + 1} requests, the first ${firstFails ? 'failed' : 'answered'}: never kept once each has noted its account`, async () => {
        const keptAt: number[] = [];
        const keptBeforeANote: number[] = [];
        let places = 0;
        for (let k = 1; ; k++) {
          const { cleared, come, noted, kept } = await clearedBefore(k, waiting, firstFails);
          if (!cleared) {
            // the control: no change of account, so the picture is kept
            expect(kept).toBe(true);
            break;
          }
          places += 1;
          if (kept && come) (noted ? keptAt : keptBeforeANote).push(k);
        }
        expect(places).toBeGreaterThan(10);
        expect(keptAt, `kept after the notes, of ${places} places`).toEqual([]);
        // the one gap left: the account changes after a request reached the worker and before that request's own first read
        // (two that come together read in turn, so the second's gap spans the first's reads)
        expect(keptBeforeANote.length, `kept before a note, at ${keptBeforeANote.join()}`).toBeLessThanOrEqual(2 * waiting - 1);
      }, 60_000);
    }
  }

  it('the account and a sync that withheld the picture: refused, not asked for again', async () => {
    const first = show(img(PHOTO));
    await quiet();
    const second = show(img(PHOTO, 'no-cors'));
    await quiet();
    await moveAccountGeneration(storage);
    await withhold(PHOTO);
    asked[0]!.fail();
    await first;
    await quiet();
    expect(asked).toHaveLength(1);
    expect(await second).toBe('refused');
  });

  it('an account that cannot be read counts as changed: answered, not kept', async () => {
    const open = storage.open;
    storage.open = async (name) => {
      if (name === ACCOUNT_GENERATION_CACHE) throw new DOMException('quota', 'QuotaExceededError');
      return open(name);
    };
    const first = show(img(PHOTO));
    await quiet();
    const second = show(img(PHOTO, 'no-cors'));
    await quiet();
    asked[0]!.answer(picture());
    expect(await first).toBe('bytes');
    // readable again before the second would store: still not kept
    await quiet();
    storage.open = open;
    asked[1]!.answer(picture());
    expect(await second).toBe('bytes');
    await quiet();
    expect(stored()).toEqual([]);
  });
});
