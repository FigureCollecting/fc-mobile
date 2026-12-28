/// <reference lib="webworker" />
import { clientsClaim } from 'workbox-core';
import { registerQuotaErrorCallback } from 'workbox-core/registerQuotaErrorCallback.js';
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { CacheFirst, type StrategyOptions } from 'workbox-strategies';
import { CacheableResponsePlugin } from 'workbox-cacheable-response';
import { ExpirationPlugin } from 'workbox-expiration';
import { API_NAVIGATION, isDerivativeRequest } from './sw/routes';
import { accountGenerationPlugin, readAccountGeneration } from './sw/accountGeneration';
import { photoOf } from './media/address';
import { BROWSED_MEDIA_CACHE, OWNED_MEDIA_CACHE, SIZED_MEDIA_CACHE, WITHHELD_CACHE, withheldKey } from './media/keptImages';

declare const self: ServiceWorkerGlobalScope;

// Workbox precaching (injected by VitePWA injectManifest). The old build's
// entries stay until this worker activates, so an open old shell keeps working.
precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();

// Deep links cold-start offline from the precached shell. /api is the
// coordinator on this origin: never answered here, online or off.
registerRoute(new NavigationRoute(createHandlerBoundToURL('/index.html'), { denylist: [API_NAVIGATION] }));

// Derivatives and masks on the one public image address. An address the last image sync withheld (a
// record in fc-withheld-v1, src/media/keptImages.ts) is refused first, a network error: no cache
// answers it, nothing is fetched or stored, online or offline. The kept figures' images come next,
// from the cache the page fills and evicts with the collection. Any other image an <img> shows is
// CacheFirst in its own bounded cache. The page's own fetch of an image (the
// image sync's fetch) goes to the origin and is never stored here a second time. Every fetch this
// route sends is cache 'no-store', so it neither reads nor fills the browser's HTTP cache: the origin
// answers immutable, and a copy there would outlive the sync's eviction. For the same reason the page
// gets every answer as a copy marked Cache-Control: no-store. Chromium's memory cache inside a tab
// keeps an immutable image and draws it in a later document of that tab without asking the worker,
// after an eviction too; that was measured outside the suite only, as every e2e context is routed and
// a route turns that cache off. A document also draws again, without a request, an image it already
// decoded (measured outside the suite too). The <img>s of the case view, the figure page, JustifiedRows
// and DetailPane set crossorigin (their tests pin it). PhotoSwipe's <img> in the Collection's
// FigureViewer does not, and the case's CSS background photos (CabinetScene) cannot, so they ask in
// no-cors mode; the worker asks the origin for them in CORS mode all the same (asCors), so their answers
// are copied, stored (in the browsed cache's 200 at most) and served offline like any other. Only a no-cors
// fetch() of the page's own could still get an opaque answer, which cannot be copied and goes as it is.
// One picture is downloaded once: a second <img> request for an address under way waits for that
// download and is then answered from what it stored (downloads). src/sw/__tests__/sw.test.ts pins the refusal, the
// fetches and the copies, oneDownload.test.ts the waiting; e2e/pwa (b) checks the header on every answer, the refusal online and
// offline, and, with Chromium's caches off, the worker's caches. A document the worker does not
// control yet (a first visit before clientsClaim, a shift-reload) loads its <img>s through the HTTP
// cache, and that copy outlives an eviction; no fetch of this route or the sync reads it.
// IMG-S1-D: a size of a photo (src/media/address.ts) is a picture like any other here, but for three things. The record that
// withholds it is its photo's. The photo itself, where a cache holds it, answers for it. And a size the origin does not have
// (a 404) is answered with the photo, downloaded once and kept under the photo's own address. Sizes have a cache of their own.
// Only a CORS 200 is kept: an opaque response (status 0) can be neither measured nor composited, and
// costs ~7 MB of quota each. Both caches ignore Vary: the origin sends Vary: Origin, and an <img
// crossorigin> request then misses a response a fetch() stored (measured in e2e/pwa (b)); the bytes
// are content-addressed and a worker serves one origin.
const IGNORE_VARY = { ignoreVary: true };
const NO_STORE: RequestInit = { cache: 'no-store' };
/** Status 0, no headers or body to copy: an opaque answer, an opaque redirect, a network error. */
const UNCOPYABLE: ReadonlySet<ResponseType> = new Set(['opaque', 'opaqueredirect', 'error']);
/** The answer the page gets: a copy marked no-store, the status, body and other headers as they were. */
function forThePage(response: Response): Response {
  if (UNCOPYABLE.has(response.type)) return response;
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'no-store');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
/** Whether a sync withheld the picture an address is of: a size goes with its photo (IMG-S1-D). */
const isWithheld = async (url: string): Promise<boolean> => (await (await self.caches.open(WITHHELD_CACHE)).match(withheldKey(photoOf(url)))) !== undefined;
const wholeOnes = new ExpirationPlugin({ maxEntries: 200 });
const copies = new ExpirationPlugin({ maxEntries: 600 });
// The device is full: the photos' copies go first and alone. Whole photos go only once no copy is left; the kept figures' never.
// Emptied by the cache itself: the plugin knows only a cache this life of the worker has stored in.
registerQuotaErrorCallback(async () => {
  const sized = (await (await self.caches.open(SIZED_MEDIA_CACHE)).keys()).length > 0;
  await (sized ? copies : wholeOnes).deleteCacheAndMetadata();
  await self.caches.delete(sized ? SIZED_MEDIA_CACHE : BROWSED_MEDIA_CACHE);
});
/** The strategy of one of the two caches of what an <img> showed: whole photos and masks, or their copies (IMG-S1-D). */
const shownPictures = (cache: StrategyOptions, expiration: ExpirationPlugin) => new CacheFirst({
  ...cache,
  matchOptions: IGNORE_VARY,
  fetchOptions: NO_STORE,
  plugins: [
    // The signs of life of a download (doneOrSilent). Here, before workbox makes its copy for the cache, each piece is seen
    // as it arrives: the copy takes them all at once, however slowly the page reads its own.
    {
      fetchDidSucceed: async ({ event, response }) => {
        const sign = () => {
          const download = downloadOf.get(event);
          if (download !== undefined) download.lastSign = performance.now();
        };
        sign();
        if (response.body === null) return response;
        const seen = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
          transform(piece, out) {
            sign();
            out.enqueue(piece);
          },
        });
        return new Response(response.body.pipeThrough(seen), response);
      },
    },
    new CacheableResponsePlugin({ statuses: [200] }),
    // A picture a sync withheld while it was on its way is not kept. After the write: that is when its last byte is here.
    {
      cacheDidUpdate: async ({ cacheName, request }) => {
        if (await isWithheld(request.url)) await (await self.caches.open(cacheName)).delete(request, IGNORE_VARY);
      },
    },
    expiration,
    // ACCT-SWITCH: last, so it undoes what ExpirationPlugin booked for an answer the account changed under
    accountGenerationPlugin(self.caches, self.indexedDB, (event) => accountOf.get(event)),
  ],
});
const browsed = shownPictures({ cacheName: BROWSED_MEDIA_CACHE }, wholeOnes);
const sizes = shownPictures({ cacheName: SIZED_MEDIA_CACHE }, copies);
/**
 * ACCT-SWITCH: the account generation each <img> request came under, by its event, read before anything else of it. An
 * account changed since, in a wait or between two reads of the caches: the request is answered, its picture never kept.
 */
const accountOf = new WeakMap<ExtendableEvent, Promise<string | null>>();
/**
 * An <img> download. `done` settles, never rejects, when the picture is stored or it came to nothing; `lastSign` is when it
 * last showed life (performance.now()): asked for, the head of the answer here, or a further piece of the picture.
 */
interface Download {
  done: Promise<void>;
  lastSign: number;
}
/** The <img> downloads under way, by address. */
const downloads = new Map<string, Download>();
/** The same by the event that asked: one given up may still answer, and its signs are not those of the one that replaced it. */
const downloadOf = new WeakMap<ExtendableEvent, Download>();
/** A download this long without a sign of life has a silent connection: a second download is then the lesser evil. */
const SILENCE_MS = 5_000;
/** Until the download is done, or silent for SILENCE_MS, however long it takes while the picture keeps coming. */
async function doneOrSilent(download: Download): Promise<void> {
  let left: number;
  while ((left = download.lastSign + SILENCE_MS - performance.now()) > 0) {
    if (await Promise.race([download.done.then(() => true), new Promise<boolean>((resolve) => setTimeout(resolve, left, false))])) return;
  }
}
/**
 * What to ask the origin for an <img>, at its own address or its photo's: its own request where that is CORS and at that
 * address, else one in CORS mode, given up when the page gives the <img> up.
 */
const asCors = (request: Request, address: string): Request =>
  request.mode === 'cors' && request.url === address ? request : new Request(address, { mode: 'cors', credentials: 'omit', signal: request.signal });
/** The photos a size was missing of (a 404), and when: none of their sizes is asked for until they may have been made. */
const withoutSizes = new Map<string, number>();
const SIZES_RECHECK_MS = 10 * 60_000;
/** Far more photos than a person looks at in that time; past it the memory starts anew. */
const MAX_WITHOUT_SIZES = 1000;
const hasNoSizes = (photo: string): boolean => performance.now() - (withoutSizes.get(photo) ?? -Infinity) < SIZES_RECHECK_MS;
const rememberNoSizes = (photo: string): void => {
  if (withoutSizes.size >= MAX_WITHOUT_SIZES) withoutSizes.clear();
  withoutSizes.set(photo, performance.now());
};

registerRoute(isDerivativeRequest, async (options: { request: Request; event: ExtendableEvent }) => {
  const { request } = options;
  const photo = photoOf(request.url);
  // the address to answer from: a size's own, or its photo's once the photo stands in for it
  let url = request.url;
  if (request.destination === 'image') accountOf.set(options.event, readAccountGeneration(self.caches));
  for (;;) {
    // read again after each wait: a sync may have withheld the picture, or kept it, meanwhile
    if (await isWithheld(photo)) return Response.error();
    const owned = await (await self.caches.open(OWNED_MEDIA_CACHE)).match(photo, IGNORE_VARY);
    if (owned !== undefined) return forThePage(owned);
    if (request.destination !== 'image') return forThePage(await fetch(request, NO_STORE));
    // the photo stands in for a size where it is stored, or where one of its sizes was missing and this one is not stored
    // either: the small ones are made first, so a tile's may be here while a larger one is not made yet
    if (url !== photo) {
      const missing = hasNoSizes(photo) && (await (await self.caches.open(SIZED_MEDIA_CACHE)).match(url, IGNORE_VARY)) === undefined;
      if (missing || (await (await self.caches.open(BROWSED_MEDIA_CACHE)).match(photo, IGNORE_VARY)) !== undefined) url = photo;
    }
    const underWay = downloads.get(url);
    // no await from here to downloads.set: of two that waited for a download that failed, one asks and the other waits for it
    if (underWay !== undefined) {
      await doneOrSilent(underWay);
      // done or silent: the next to ask makes a new one
      if (downloads.get(url) === underWay) downloads.delete(url);
      continue;
    }
    const answer = await download(options, url);
    if (url === photo || answer.status !== 404) return forThePage(answer);
    // this size is not made (yet): the photo itself, from the top, as it may be under way or withheld by now
    rememberNoSizes(photo);
  }
});

/** An <img>'s picture at this address, from its cache of shown pictures or the origin; under way (downloads) from this call on. */
function download(options: { request: Request; event: ExtendableEvent }, url: string): Promise<Response> {
  const [response, done] = (photoOf(url) === url ? browsed : sizes).handleAll({ ...options, request: asCors(options.request, url) } as never);
  const underWay: Download = {
    lastSign: performance.now(),
    done: done
      .catch(() => undefined)
      .then(() => {
        if (downloads.get(url) === underWay) downloads.delete(url);
      }),
  };
  downloads.set(url, underWay);
  downloadOf.set(options.event, underWay);
  return response;
}

clientsClaim();

// Prompt-style update: the new worker waits until the page asks. All state is
// in IndexedDB, so the reload that follows loses nothing. No Background Sync:
// the outbox holds intent and flushes from the page.
self.addEventListener('message', (event) => {
  if ((event.data as { type?: string } | null)?.type === 'SKIP_WAITING') void self.skipWaiting();
});

// ─── Push Notification Handler ──────────────────────────────────────────────

self.addEventListener('push', (event) => {
  const data = event.data?.json() ?? {};
  event.waitUntil(
    self.registration.showNotification(data.title ?? 'FigureCollecting', {
      body: data.body,
      icon: data.icon ?? '/icons/icon-192.png',
      badge: data.badge ?? '/icons/badge-72.png',
      data: { url: data.url },
      tag: data.tag,
    }),
  );
});

// ─── Notification Click Handler ─────────────────────────────────────────────

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url ?? '/';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      // If the app is already open, focus it and navigate
      for (const client of windowClients) {
        if ('focus' in client) {
          client.focus();
          client.navigate(url);
          return;
        }
      }
      // Otherwise open a new window
      return self.clients.openWindow(url);
    }),
  );
});
