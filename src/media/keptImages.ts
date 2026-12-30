// ADDR-1: the image, mask and grounding of the KEPT figures, kept so the case view renders offline: every
// figure in the collection, owned, ordered or wished (src/hooks/useCollectionImages.ts), owned first.
//
//   fc-image-lists-v1   one record per kept figure: its image list as the coordinator last sent it
//                       (address, size, role, primary, mask address, grounding). A fresh list REPLACES
//                       the record (catalog.proto DISPLAY RESTRICTIONS). IMG-LIST-VERSION: the record
//                       carries the version its list came with (LIST_VERSION_HEADER), sent back in
//                       known so an unchanged list is not sent again (catalog.proto LIST VERSIONS).
//   fc-owned-media-v1   the bytes of each kept figure's primary image and its mask, fetched by a CORS
//                       request without credentials that neither reads nor fills the browser's HTTP
//                       cache (cache 'no-store': the origin answers immutable, and a copy there would
//                       outlive an eviction here). The service worker reads this cache FIRST for the
//                       public image address and sends this fetch to the origin without storing it
//                       (src/sw.ts). The sync stores the bytes here only; an image an <img> showed
//                       before its figure was kept stays in fc-derivatives-v2 too, until the sync
//                       evicts it (e2e/pwa (b)).
//   fc-derivatives-v2   the worker's cache of what an <img> showed (BROWSED_MEDIA_CACHE). The sync
//                       deletes from it too every address a kept list named and the fresh lists no
//                       longer carry, and every withheld address recorded below.
//   fc-derivative-sizes-v1  the same for photos' smaller copies (SIZED_MEDIA_CACHE): each goes with its photo.
//   fc-withheld-v1      one record per address withheld from a figure still kept (its kept list
//                       named it, no fresh list carries it): keyed on the app's origin, no bytes, at
//                       most MAX_WITHHELD, the oldest dropped first. Written before any kept list is
//                       replaced or any byte evicted, so a sync that stops part way keeps it; then
//                       its bytes and its shown copy are deleted (deletes need no quota), and every
//                       kept list naming it is replaced, or deleted where the device refuses that
//                       write, before any other kept list is written, so a write refused or a case
//                       view gone after that leaves none of them. A record the device refuses, the
//                       first or a later one, still lets every delete run, then the sync fails,
//                       keeping the kept list naming the address it could not record for the next
//                       sync to record: that address's bytes and shown copy are gone, so no kept
//                       answer names it as an image, but a withheld mask is still named with its
//                       figure's kept image until that sync. An address a fresh list carries again
//                       is forgotten before any fetch.
//                       The worker refuses a recorded address (src/sw.ts), and neither keptImages
//                       nor useProductImage online answers it, until a fresh list carries it again.
//
// So at each sync, an image or a mask a display restriction now withholds from an kept figure, or
// that belonged to a figure no longer kept, is deleted from the kept and browsed caches, a withheld
// one recorded first and the kept lists naming it replaced, all before any other kept list is written:
// a write refused after that, or the case view going away, leaves none. A refill of the browsed cache
// after that sync is deleted at the next.
// A figure no longer kept is not recorded: its figure page asks the coordinator, as for any figure
// not kept. Both kept caches hold exactly the kept figures (at most MAX_KEPT_FIGURES of them).
// Where the browser has Web Locks, the documents of the app sync one at a time (syncKeptImages). A list
// call of a sync ends within KEPT_SYNC_STEP_MS, an image fetch once it has received nothing for that
// long, and either as soon as its case view goes away.
// keptImage answers a figure's kept image only if its bytes are here when asked and no sync recorded
// it withheld; otherwise the figure is drawn as its plate. Nothing here is sent anywhere.
// No fetch of the image address, here or in the worker, uses the HTTP cache, so neither answers an
// evicted image from it. A document the worker does not control yet (a first visit before it claims,
// a shift-reload) loads its <img>s through the HTTP cache, where the origin's immutable keeps a copy
// after an eviction here; no fetch here or in the worker reads it. The worker answers the page with a
// copy marked Cache-Control no-store (src/sw.ts), because Chromium's memory cache inside a tab keeps
// an immutable image for a later document of that tab past an eviction here (measured outside the
// suite: src/sw.ts says why); an opaque answer cannot be copied and goes as it is.
import type { ProductImage } from '@figurecollecting/fc-api-contract';
import { isMediaUrl, photoOf } from './address';
import type { PhotoChoices } from './photoChoice';

/** The kept bytes. Named when only owned figures were kept; unchanged, so what a device kept stays valid. */
export const OWNED_MEDIA_CACHE = 'fc-owned-media-v1';
export const IMAGE_LISTS_CACHE = 'fc-image-lists-v1';
/**
 * IMG-LIST-VERSION (catalog.proto LIST VERSIONS): the header of a kept list's record that carries the version its list came
 * with, `<CLIENT_PROJECTION_VERSION>:<the server's version>`, put with the list in one write. The body is the list as before,
 * so an earlier build reads it as it always did. A record with no header holds no version: its list is asked in full.
 */
export const LIST_VERSION_HEADER = 'X-FC-List-Version';
/**
 * IMG-LIST-VERSION F8: which projection of the server's list (toCachedImages) a kept list is. A record of another projection
 * is named in no known, so its list comes in full and is kept as this build projects it. Change it with toCachedImages.
 */
export const CLIENT_PROJECTION_VERSION = 'p1';
/** LIST VERSIONS rule A: a version is 1 to 64 printable ASCII characters; anything else is no version. */
const SERVER_VERSION = /^[\x21-\x7E]{1,64}$/;
/** The service worker's cache of the images an <img> showed (src/sw.ts). */
export const BROWSED_MEDIA_CACHE = 'fc-derivatives-v2';
/** IMG-S1-D: the worker's cache of photos' smaller copies, apart, so they take no whole photo's place. All that treats the one above treats it too. */
export const SIZED_MEDIA_CACHE = 'fc-derivative-sizes-v1';
/** The bound on figures kept for offline: ~2 images each. */
export const MAX_KEPT_FIGURES = 1500;
/** The addresses a sync withheld from a figure still kept: one record each, no bytes (withheldKey). */
export const WITHHELD_CACHE = 'fc-withheld-v1';
/** The bound on the withheld addresses remembered (a full collection's images and masks); the oldest go first. */
export const MAX_WITHHELD = 2 * MAX_KEPT_FIGURES;
/**
 * IMG-FRESH-PERSIST: ONE record of the last sync that completed (syncRecordKey): whose it was, which kept figures and choices
 * (hashed), when, and how many kept lists it left. An account cache (src/media/accountImages.ts), so it goes with the caches
 * it describes; never in IMAGE_LISTS_CACHE, where an earlier build reads every record as a list.
 */
export const IMAGE_SYNC_CACHE = 'fc-image-sync-v1';
/**
 * The most GetProductImages pages one batch may take: a server that never ends is a fault. At
 * IMAGE_PAGE_SIZE rows a page, that is 50 images a figure for a batch of 200 figures.
 */
export const MAX_IMAGE_PAGES = 50;
/** The largest page the coordinator serves (catalog.proto: 0 is its default of 50 rows, capped at 200). */
export const IMAGE_PAGE_SIZE = 200;
const MAX_HEADS_PER_CALL = 200;
/** The Web Lock every document of the app syncs the kept images under: one name across builds (so still 'owned'). */
export const OWNED_SYNC_LOCK = 'fc-owned-sync';
/**
 * How long a sync waits for another document's before it fails, having asked and touched nothing (what
 * the last sync kept then stands). The other lets go when it completes or fails. When its case view
 * goes away, it lets go once its fetches in flight end and the cache work under way is done: a write,
 * or, once it has read the lists, reading the kept lists, recording and deleting what it withholds or
 * no longer keeps and replacing the kept lists that named what it withholds, which an abort never cuts
 * short; it writes no other kept list and starts no fetch after. And at most twice KEPT_SYNC_STEP_MS
 * after its fetches in flight stop receiving anything, or a cache write finishes, whichever is later
 * (syncKeptImages). While their bytes keep coming (a large first sync, a slow link), or a write is
 * slow, it holds the lock, and this wait runs out first. A document whose sync failed here answers from
 * what was kept, the other's sync told to it or not, until a sync of its own: its case view opened
 * again once its answer is ten minutes old, or the kept figures or the reach changing. So a takedown
 * the other's lists did not carry yet lands there only then, as one between two documents' list reads
 * does.
 */
export const KEPT_SYNC_WAIT_MS = 10_000;
/**
 * The longest a GetProductImages call of a sync may take, and the longest an image fetch may go
 * without receiving anything (its headers, a byte of its body). A list call past it fails the sync; an
 * image fetch that receives nothing for that long is abandoned, that address alone (PHOTOS1); as many in a
 * row as run at once, nothing answered between, is a dead link, and no other starts after them.
 */
export const KEPT_SYNC_STEP_MS = 20_000;
/**
 * PHOTOS1: how many image fetches a sync or a fill runs at once (4 before: on 11-05 most of a large first sync's fetches were
 * display copies not made yet, each holding a fetch 115-475 ms for its 404, and the wall filled at about 11 images a second).
 */
export const KEPT_FETCHES = 8;
/**
 * PHOTOS1: how long an address the image origin answered 404 (its display copy not made yet: the server makes them in the
 * background, about 4,500 an hour on 11-05) is not asked for again by this document, so neither a walk nor a pass asks for
 * it in a loop. Remembered per CacheStorage (a device), in memory: a document opened later asks again.
 */
export const ABSENT_RECHECK_MS = 10 * 60_000;
/**
 * PHOTOS1: the most addresses the 404 memory and the refusal memory each hold: as many as a fill may ask for, each kept
 * figure's shown image and the primary it replaces, each with its mask (answerable). A full memory forgets only addresses
 * whose wait is over; while every one it holds is still waiting, it does not remember another. (Forgetting the oldest
 * instead, past 3,000 addresses each one a fill remembered forgot the next it would check, as a fill walks its addresses in
 * the same order each time, and every fill asked every address again.)
 */
const MAX_REMEMBERED = 4 * MAX_KEPT_FIGURES;
/** PHOTOS1: when each address answered 404, per CacheStorage. */
const absentAt = new WeakMap<CacheStorage, Map<string, number>>();
const absentOf = (storage: CacheStorage): Map<string, number> => {
  let seen = absentAt.get(storage);
  if (seen === undefined) absentAt.set(storage, (seen = new Map()));
  return seen;
};
/** PHOTOS1: whether the address answered 404 less than ABSENT_RECHECK_MS ago. */
function knownAbsent(storage: CacheStorage, address: string): boolean {
  const at = absentAt.get(storage)?.get(address);
  return at !== undefined && Date.now() - at < ABSENT_RECHECK_MS;
}
function rememberAbsent(storage: CacheStorage, address: string): void {
  remember(absentOf(storage), address, Date.now(), (at) => Date.now() - at < ABSENT_RECHECK_MS);
}
/** PHOTOS1: `address` remembered last; when the memory is full, those no longer `waiting` are forgotten first, and if none is, it is not remembered. */
function remember<T>(seen: Map<string, T>, address: string, value: T, waiting: (value: T) => boolean): void {
  seen.delete(address);
  if (seen.size >= MAX_REMEMBERED) for (const [other, v] of seen) if (!waiting(v)) seen.delete(other);
  if (seen.size < MAX_REMEMBERED) seen.set(address, value);
}
/** PHOTOS1: the image origin has no display copy at this address yet (a 404). */
class AbsentImage extends Error {}
/**
 * PHOTOS1: how long a fill waits before asking again an address it was refused (a 5xx, a 403, a CORS or network failure, a
 * stall), twice as long after each refusal after, at most REFUSED_WAIT_MAX_MS; an address served forgets its refusals. A
 * sync asks it all the same (the case view opened again, the server reached again), but one that backs off (SyncOptions).
 * Remembered per CacheStorage, in memory, as the 404s are: so an origin refusing every image has each address asked 6 times
 * in the first 10 minutes (the sync, then fills at once and 30 s, 1.5, 3.5 and 7.5 min on: 3,600 requests for 300 figures,
 * not 600 every 30 s), then once every 10 minutes.
 */
export const REFUSED_WAIT_MS = 30_000;
export const REFUSED_WAIT_MAX_MS = 10 * 60_000;
/** PHOTOS1: the addresses a fill (or a sync that backs off) was refused, when each may be asked again and how long it waited last, per CacheStorage. */
const refusedAt = new WeakMap<CacheStorage, Map<string, { until: number; wait: number }>>();
function rememberRefused(storage: CacheStorage, address: string): number {
  let seen = refusedAt.get(storage);
  if (seen === undefined) refusedAt.set(storage, (seen = new Map()));
  const before = seen.get(address);
  const wait = before === undefined ? REFUSED_WAIT_MS : Math.min(2 * before.wait, REFUSED_WAIT_MAX_MS);
  remember(seen, address, { until: Date.now() + wait, wait }, (held) => held.until > Date.now());
  return Date.now() + wait;
}

export interface CachedImage {
  url: string;
  width: number;
  height: number;
  role: string;
  primary: boolean;
  /** The mask's address, when the coordinator sent this caller one. */
  maskUrl?: string;
  /** Grounding (catalog.proto ProductImage), as the coordinator measured it for this caller. */
  bottomMarginFrac?: number;
  contactBand?: { centerXFrac: number; widthFrac: number };
  /** DESK1: the image's dominant colour as the coordinator sent it, "#rrggbb" lowercase: what stands for it while it loads. */
  dominantColor?: string;
  /** DESK1: its ThumbHash (catalog.proto ProductImage.thumbhash) as base64, kept for the blurred placeholder (IMGREND). */
  thumbhash?: string;
}

/** DESK1: a colour as catalog.proto sends it; anything else is never kept, so none reaches a style. */
const HEX_COLOUR = /^#[0-9a-f]{6}$/;
/** DESK1: a ThumbHash is some 25 bytes; one longer than this is no ThumbHash, and is not kept in every list record. */
const MAX_THUMBHASH_BYTES = 64;

export interface KeptImageSync {
  figures: number;
  images: number;
  added: number;
  evicted: number;
  failed: number;
  /** PHOTOS1: images whose display copy is not made yet: answered 404 now, or less than ABSENT_RECHECK_MS ago (not asked again). */
  absent: number;
  /** PHOTOS1: of a sync that backs off (SyncOptions.backOff) and left an address it was refused, when the soonest may be asked again. */
  retryAt?: number;
  /**
   * IMG-FRESH-PERSIST F12: the sync completed and changed nothing shown: no kept list written or deleted, no withheld record
   * written or forgotten, no byte kept or deleted (kept or browsed), every image here. Absent, it may have changed anything.
   */
  quiet?: true;
}

/** PHOTOS1: what a fill fetched (fillKeptImages). */
export type KeptImageFill = Pick<KeptImageSync, 'added' | 'absent' | 'failed'> & {
  /** PHOTOS1: the device refused to keep an image for want of space (QuotaExceededError): the fill started no other fetch. */
  full?: true;
  /** PHOTOS1: of a fill that left an address it was refused (REFUSED_WAIT_MS), the soonest one of them may be asked again. */
  retryAt?: number;
};
/** PHOTOS1: how fetchQueued treats a refusal: held (the address not asked till its wait is over), and a full device ending it. */
interface Refusals {
  backOff: boolean;
  endWhenFull: boolean;
}
const AS_FILL: Refusals = { backOff: true, endWhenFull: true };

/** The images a client may keep: only those on the public image address, a mask only when it is too. */
export function toCachedImages(images: readonly ProductImage[]): CachedImage[] {
  const out: CachedImage[] = [];
  for (const i of images) {
    if (!isMediaUrl(i.url)) continue;
    const c: CachedImage = { url: i.url, width: i.width, height: i.height, role: i.role, primary: i.primary };
    if (i.mask !== undefined && isMediaUrl(i.mask.url)) c.maskUrl = i.mask.url;
    if (i.bottomMarginFrac !== undefined) c.bottomMarginFrac = i.bottomMarginFrac;
    if (i.contactBand !== undefined) c.contactBand = { centerXFrac: i.contactBand.centerXFrac, widthFrac: i.contactBand.widthFrac };
    // (an image shaped by hand, not by the contract's schema, may carry neither field)
    const colour = typeof i.dominantColor === 'string' ? i.dominantColor.toLowerCase() : '';
    if (HEX_COLOUR.test(colour)) c.dominantColor = colour;
    const hash = i.thumbhash instanceof Uint8Array ? i.thumbhash : undefined;
    if (hash !== undefined && hash.length > 0 && hash.length <= MAX_THUMBHASH_BYTES) c.thumbhash = btoa(String.fromCharCode(...hash));
    out.push(c);
  }
  return out;
}

/** The image to show for a figure: the primary, else the first. */
export function primaryImage(list: readonly CachedImage[]): CachedImage | undefined {
  return list.find((i) => i.primary) ?? list[0];
}

/**
 * GALLERY-1: the image to show for a figure whose user may have chosen one (photoChoice.ts): the chosen image while the
 * list names it, else the primary. A choice the list no longer names (taken down, or never there) is no choice.
 */
export function shownImage(list: readonly CachedImage[], choice?: string): CachedImage | undefined {
  return (choice === undefined ? undefined : list.find((i) => i.url === choice)) ?? primaryImage(list);
}

/** Where a figure's shown image stands in line to be answered: the chosen one first, the primary (what it showed before) after it. */
const answerable = (list: readonly CachedImage[], choice: string | undefined): CachedImage[] => {
  const first = shownImage(list, choice);
  const primary = primaryImage(list);
  return first === undefined ? [] : primary === undefined || primary === first ? [first] : [first, primary];
};

let held = false;
/** SHOWC-U6a: while held, this page reads and writes no kept image, as if the browser had no CacheStorage (accountImages.ts). */
export const holdKeptImages = (on: boolean): void => {
  held = on;
};
const browserCaches = (): CacheStorage | undefined => (held || typeof caches === 'undefined' ? undefined : caches);

/** SHOWC-U6a F1: a write this page may no longer make for its account (another page signed it out or in since). */
export class StaleAccountWriteError extends Error {
  constructor() {
    super('another page changed the account: this page keeps nothing more for its own');
    this.name = 'StaleAccountWriteError';
  }
}
/**
 * Asked right before every put and add into a kept cache: src/local/accountWrites.ts sets it (beforeAccountWrite) when it
 * loads, which every page that signs in does (src/auth/session.ts), before it can keep anything. Set from there rather than
 * imported, so this module (and the worker that imports its names) does not load the screens' session.
 */
let writeCheck: () => boolean = () => true;
export function checkKeptWrites(check: () => boolean): void {
  writeCheck = check;
}
const WRITES = new Set<PropertyKey>(['put', 'add', 'addAll']);
/** One guard per storage, so what is remembered per storage (absentAt, refusedAt) stays one memory. */
const guards = new WeakMap<CacheStorage, CacheStorage>();
/** The storage with every put and add into one of its caches asked first, right before it lands (writeCheck). */
function guarded(storage: CacheStorage): CacheStorage {
  let guard = guards.get(storage);
  if (guard === undefined) {
    guard = guardOf(storage);
    guards.set(storage, guard);
  }
  return guard;
}
function guardOf(storage: CacheStorage): CacheStorage {
  const cache = (open: Cache): Cache =>
    new Proxy(open, {
      get(target, prop) {
        const value: unknown = Reflect.get(target, prop, target);
        if (typeof value !== 'function') return value;
        if (!WRITES.has(prop)) return value.bind(target);
        return (...args: unknown[]) => (writeCheck() ? value.apply(target, args) : Promise.reject(new StaleAccountWriteError()));
      },
    });
  return new Proxy(storage, {
    get(target, prop) {
      const value: unknown = Reflect.get(target, prop, target);
      if (prop === 'open') return async (name: string) => cache(await target.open(name));
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
const guardedOrNone = (storage: CacheStorage | undefined): CacheStorage | undefined => (storage === undefined ? undefined : guarded(storage));
// The origin answers Vary: Origin; an <img crossorigin> stores its request with an Origin, so a bare
// address finds (or deletes) it only ignoring Vary. The bytes are content-addressed: one per address.
const IGNORE_VARY: CacheQueryOptions = { ignoreVary: true };
const addressesOf = (list: readonly CachedImage[]): string[] => list.flatMap((i) => (i.maskUrl === undefined ? [i.url] : [i.url, i.maskUrl]));
const listKey = (headId: string): Request => new Request(new URL(`/__fc/image-list/${encodeURIComponent(headId)}`, self.location.href));
const headOfKey = (url: string): string => decodeURIComponent(new URL(url).pathname.slice('/__fc/image-list/'.length));
const WITHHELD_PATH = '/__fc/withheld/';
/** A withheld address's record: on the app's origin, so no cache holds the image's own address for it. */
export const withheldKey = (address: string): Request => new Request(new URL(`${WITHHELD_PATH}${encodeURIComponent(new URL(address).href)}`, self.location.href));
const addressOfWithheldKey = (url: string): string => decodeURIComponent(new URL(url).pathname.slice(WITHHELD_PATH.length));

/** Keep (or, for an empty list, forget) a figure's image list. */
export async function rememberImages(headId: string, list: readonly CachedImage[], given: CacheStorage | undefined = browserCaches()): Promise<void> {
  const storage = guardedOrNone(given);
  if (storage === undefined) return;
  const cache = await storage.open(IMAGE_LISTS_CACHE);
  if (list.length === 0) await cache.delete(listKey(headId));
  else await cache.put(listKey(headId), new Response(JSON.stringify(list), { headers: { 'Content-Type': 'application/json' } }));
}

/** IMG-LIST-VERSION: the server version a kept list's record holds, when this build's projection made it (F8). */
function heldVersion(res: Response): string | undefined {
  const value = res.headers.get(LIST_VERSION_HEADER);
  const prefix = `${CLIENT_PROJECTION_VERSION}:`;
  if (value === null || !value.startsWith(prefix)) return undefined;
  const version = value.slice(prefix.length);
  return SERVER_VERSION.test(version) ? version : undefined;
}

/** IMG-LIST-VERSION: a kept list as read, and the version it holds (none for a list kept before versions, or of another projection). */
interface HeldList {
  list: CachedImage[];
  version?: string;
}

/** IMG-LIST-VERSION F2(c): every kept list with its version, read once: the snapshot a sync's known and its diff both read. */
async function readHeld(records: Cache): Promise<Map<string, HeldList>> {
  const out = new Map<string, HeldList>();
  for (const key of await records.keys()) {
    const res = await records.match(key);
    // a record gone meanwhile, or not a list: as readList, none held, and no version sent for it
    out.set(headOfKey(key.url), (res === undefined ? undefined : await heldOf(res)) ?? { list: [] });
  }
  return out;
}
async function heldOf(res: Response): Promise<HeldList | undefined> {
  let list: CachedImage[];
  try {
    list = JSON.parse(await res.text()) as CachedImage[];
  } catch {
    return undefined;
  }
  const version = heldVersion(res);
  return version === undefined ? { list } : { list, version };
}

async function readList(records: Cache, headId: string): Promise<CachedImage[] | undefined> {
  const res = await records.match(listKey(headId));
  if (res === undefined) return undefined;
  try {
    return JSON.parse(await res.text()) as CachedImage[];
  } catch {
    return undefined;
  }
}

/** IMG-FRESH-PERSIST: what a sync's record is for: the account, and the SHA-256 (hex) of the kept heads and of the choices. */
export interface SyncMark {
  sub: string;
  heads: string;
  choices: string;
}
interface SyncRecord extends SyncMark {
  scheme: 1;
  completedAt: number;
  /** How many kept lists the sync left: a record over fewer or more (another build cleared or wrote them) describes other caches. */
  lists: number;
  /** PHOTO-USABLE: the kept figures the server had no photo of; absent in a record of an earlier build. */
  none?: readonly string[];
}
const syncRecordKey = (): Request => new Request(new URL('/__fc/image-sync', self.location.href));
const sha256 = async (text: string): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join('');

/** IMG-FRESH-PERSIST: the mark of a sync of these kept heads (in the order the case view keeps them) and choices, for this account. */
export async function syncMark(sub: string, heads: readonly string[], choiceKey: string): Promise<SyncMark> {
  return { sub, heads: await sha256(heads.join('\n')), choices: await sha256(choiceKey) };
}

/**
 * IMG-FRESH-PERSIST: when the last sync that completed did, if its record is for this mark (the same account, kept heads and
 * choices) and the device holds as many kept lists as it left; otherwise undefined. Whether that is recent is the caller's.
 */
export async function lastSync(mark: SyncMark, storage: CacheStorage | undefined = browserCaches()): Promise<number | undefined> {
  return (await lastRecord(mark, storage))?.completedAt;
}

/** PHOTO-USABLE: the kept figures the server had no photo of at that sync (lastSync); undefined when no record says. */
export async function lastWithoutPhoto(mark: SyncMark, storage: CacheStorage | undefined = browserCaches()): Promise<readonly string[] | undefined> {
  const none = (await lastRecord(mark, storage))?.none;
  return Array.isArray(none) ? none.filter((h) => typeof h === 'string') : undefined;
}

async function lastRecord(mark: SyncMark, storage: CacheStorage | undefined): Promise<Partial<SyncRecord> | undefined> {
  if (storage === undefined) return undefined;
  const res = await (await storage.open(IMAGE_SYNC_CACHE)).match(syncRecordKey());
  if (res === undefined) return undefined;
  let r: Partial<SyncRecord> | null;
  try {
    r = JSON.parse(await res.text()) as Partial<SyncRecord> | null;
  } catch {
    return undefined;
  }
  if (r === null || r.scheme !== 1 || typeof r.completedAt !== 'number' || typeof r.lists !== 'number') return undefined;
  if (r.sub !== mark.sub || r.heads !== mark.heads || r.choices !== mark.choices) return undefined;
  const lists = (await (await storage.open(IMAGE_LISTS_CACHE)).keys()).length;
  return lists === r.lists ? r : undefined;
}

/** A figure's last image list, or undefined when none is kept. */
export async function recallImages(headId: string, storage: CacheStorage | undefined = browserCaches()): Promise<CachedImage[] | undefined> {
  if (storage === undefined) return undefined;
  return readList(await storage.open(IMAGE_LISTS_CACHE), headId);
}

/**
 * Each figure's primary as kept, but only while its bytes are on the device: a kept list whose image
 * never cached (or was evicted) answers nothing, and the figure is drawn as its plate. An address a
 * sync recorded withheld is never answered, though a kept list still names it (another document's
 * sync between its record and its list replacement): the figure is drawn as its plate, or without
 * that mask. Reads only the figures that have a kept list, so a collection with no image costs two
 * cache calls, and the withheld record in two however many figures it answers.
 * GALLERY-1: a figure whose user chose a photo answers it once its bytes are here, and the primary until then (or when the
 * chosen one is withheld), so a choice never leaves the figure as its plate while the chosen photo comes.
 */
export async function keptImages(
  heads: readonly string[],
  storage: CacheStorage | undefined = browserCaches(),
  choices?: PhotoChoices,
): Promise<Map<string, CachedImage>> {
  const out = new Map<string, CachedImage>();
  if (storage === undefined) return out;
  const records = await storage.open(IMAGE_LISTS_CACHE);
  const recorded = new Set((await records.keys()).map((k) => headOfKey(k.url)));
  const wanted = heads.filter((h) => recorded.has(h));
  if (wanted.length === 0) return out;
  const media = await storage.open(OWNED_MEDIA_CACHE);
  const withheld = new Set((await (await storage.open(WITHHELD_CACHE)).keys()).map((k) => addressOfWithheldKey(k.url)));
  for (const head of wanted) {
    for (const image of answerable((await readList(records, head)) ?? [], choices?.get(head))) {
      if (withheld.has(image.url) || (await media.match(image.url, IGNORE_VARY)) === undefined) continue;
      if (image.maskUrl !== undefined && withheld.has(image.maskUrl)) {
        const { maskUrl: _withheld, ...rest } = image;
        out.set(head, rest);
      } else out.set(head, image);
      break;
    }
  }
  return out;
}

/** One figure's kept image (keptImages). */
export async function keptImage(headId: string, storage: CacheStorage | undefined = browserCaches(), choices?: PhotoChoices): Promise<CachedImage | undefined> {
  return (await keptImages([headId], storage, choices)).get(headId);
}

/** Every address a sync withheld and no later sync carried again: one read of the records, as keptImages reads them. */
export async function withheldAddresses(storage: CacheStorage | undefined = browserCaches()): Promise<Set<string>> {
  if (storage === undefined) return new Set();
  return new Set((await (await storage.open(WITHHELD_CACHE)).keys()).map((k) => addressOfWithheldKey(k.url)));
}

/** The addresses among these that a sync withheld and no later sync carried again. */
export async function withheldAmong(addresses: readonly string[], storage: CacheStorage | undefined = browserCaches()): Promise<Set<string>> {
  const out = new Set<string>();
  if (storage === undefined) return out;
  const records = await storage.open(WITHHELD_CACHE);
  for (const address of addresses) if ((await records.match(withheldKey(address))) !== undefined) out.add(address);
  return out;
}

/** The client's slice of CatalogService.GetProductImages. */
export interface ImageListClient {
  getProductImages(
    request: { headIds: string[]; pageSize?: number; pageToken?: string; known?: { headId: string; version: string }[] },
    options?: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<{ products: { headId: string; images: ProductImage[]; version?: string }[]; nextPageToken: string; unchangedHeadIds?: string[] }>;
}

/** IMG-LIST-VERSION: beyond each head's images, what a read of the lists was told of them (LIST VERSIONS). */
export interface ListsMeta {
  /** The version of each list that came whole, on one page of its batch, with a valid version (rule A); no other has one. */
  versions: Map<string, string>;
  /** The heads named unchanged: the list the device holds with the version it sent IS the fresh list (rule D). */
  unchanged: Set<string>;
}
/** IMG-LIST-VERSION: a read of the lists (readImageLists). */
export interface ImageLists extends ListsMeta {
  lists: Map<string, ProductImage[]>;
  /** PHOTO-USABLE: the heads asked for that the server has no photo of, told batch by batch (headsSentNoPhoto). */
  none?: ReadonlySet<string>;
}

/**
 * IMG-LIST-VERSION F6 (rule D): an answer that names a head unchanged though the request named it in no known (or did not
 * ask for it), or names a head both unchanged and in products of the same batch: the batch is no answer, and the sync
 * changes nothing.
 */
export class ImageListFaultError extends Error {
  constructor(what: string) {
    super(`GetProductImages answered a fault: ${what}`);
    this.name = 'ImageListFaultError';
  }
}

/** IMG-LIST-VERSION F6: throws on an unchanged head that was not in known, or that was also sent (rule D). */
function checkUnchanged(unchanged: ReadonlySet<string>, known: ReadonlyMap<string, string>, sent: ReadonlyMap<string, unknown>): void {
  for (const head of unchanged) {
    if (!known.has(head)) throw new ImageListFaultError('a head named unchanged that the request named in no known');
    if (sent.has(head)) throw new ImageListFaultError('a head named both unchanged and in products');
  }
}

/** LOAD2: how many GetProductImages calls of a sync are in flight at once, a batch each (a batch's pages follow one another). */
export const LIST_CALLS_IN_FLIGHT = 3;
/** LOAD2: told batch by batch, the first batches are this small, so the lists of the figures asked first come within a call or two. */
const FIRST_BATCHES = [25, 50, 100];

/**
 * PHOTO-USABLE: which of the heads asked for the server has no photo of, by what it sent for them: the one rule of "No photo yet",
 * for the case and the viewer (readImageLists), the pane and the figure page (useProductPhotos). Not one it sent a photo of,
 * shown here or not; and none at all when it sent photos under a head not asked for: one of them may be merged into that figure.
 */
export function headsSentNoPhoto(asked: readonly string[], sent: ReadonlyMap<string, readonly ProductImage[]>, unchanged: ReadonlySet<string> = new Set()): string[] {
  if ([...sent].some(([head, images]) => images.length > 0 && !asked.includes(head))) return [];
  return asked.filter((head) => !unchanged.has(head) && (sent.get(head) ?? []).length === 0);
}

/**
 * Every head's image list, in batches of 200 heads and pages of IMAGE_PAGE_SIZE rows, every page
 * followed, a head's rows joined across pages. LOAD2 (Ross 11-04: about a minute from the cards to the first photo, 75 calls
 * one after another): up to LIST_CALLS_IN_FLIGHT batches are read at once, and `onBatch` is told each batch's lists once all
 * its pages are read, the first batches then smaller (25, 50, 100 heads). An aborted signal stops it between calls and aborts
 * the calls in flight; a call the coordinator has not answered within KEPT_SYNC_STEP_MS fails it. A call that fails starts no
 * other batch and fails it once the calls in flight end, and no batch is told after it. Given `order`, each batch is formed
 * as it starts, of the heads left that the order names first, then the rest as given; one formed after the order changed
 * (the case view drawn, or moved) is small again (25, 50, 100).
 */
export async function fetchImageLists(
  client: ImageListClient,
  heads: readonly string[],
  signal?: AbortSignal,
  onBatch?: (lists: Map<string, ProductImage[]>) => void,
  order?: () => readonly string[],
): Promise<Map<string, ProductImage[]>> {
  return (await readImageLists(client, heads, { signal, onBatch, order })).lists;
}

/**
 * IMG-LIST-VERSION: fetchImageLists, with what the server said of each list (LIST VERSIONS). Given `known` (head → the version
 * the device holds its list with), each batch sends the entries of its own heads, the same on every page. A list that came
 * whole on one page with a valid version answers it in `versions`; a head named on more than one page, or twice on one, has
 * none (rule A). The heads named unchanged are answered in `unchanged`, and told to `onBatch` with no images. A batch whose
 * answer names a head unchanged that its known did not name, or one both unchanged and sent, fails the read before it is
 * told (ImageListFaultError, rule D). A head unchanged in one batch and sent in another (a merged loser asked in one, its
 * winner in the other) is no fault: it is answered in both, and syncKeptImages keeps the sent list.
 */
export async function readImageLists(
  client: ImageListClient,
  heads: readonly string[],
  options: {
    signal?: AbortSignal;
    onBatch?: (lists: Map<string, ProductImage[]>, meta: ListsMeta) => void;
    order?: () => readonly string[];
    known?: ReadonlyMap<string, string>;
  } = {},
): Promise<ImageLists> {
  const { signal, onBatch, order } = options;
  // each batch formed as it starts: given an order, of the heads it names first (the case view's, as it moves)
  const left = new Set(heads);
  let k = 0;
  let formedBy: readonly string[] | undefined;
  const nextBatch = (): string[] => {
    // PHOTOS1: an order told or changed since the last batch (the case view drawn, or moved) starts small again
    const now = order?.();
    if (now !== undefined && formedBy !== undefined && (now.length !== formedBy.length || now.some((head, i) => head !== formedBy![i]))) k = 0;
    formedBy = now;
    const size = onBatch === undefined ? MAX_HEADS_PER_CALL : (FIRST_BATCHES[k] ?? MAX_HEADS_PER_CALL);
    k += 1;
    const from = now === undefined ? left : namedFirst([...left], now);
    const batch: string[] = [];
    for (const head of from) {
      if (batch.length === size) break;
      batch.push(head);
    }
    for (const head of batch) left.delete(head);
    return batch;
  };
  const read = new Map<string, ProductImage[]>();
  const versions = new Map<string, string>();
  const unchanged = new Set<string>();
  const none = new Set<string>();
  let failure: { error: unknown } | undefined;
  const readBatch = async (headIds: string[]) => {
    const lists = new Map<string, ProductImage[]>();
    // LIST VERSIONS rule F: the known entries of this batch's heads, the same on every page
    const known = new Map(headIds.flatMap((head) => (options.known?.has(head) === true ? [[head, options.known.get(head)!] as const] : [])));
    const ask = known.size === 0 ? {} : { known: [...known].map(([headId, version]) => ({ headId, version })) };
    // how often each head was named in products, and the version it last came with (rule A: a head named more than once has none)
    const named = new Map<string, number>();
    const came = new Map<string, string>();
    const same = new Set<string>();
    let pageToken = '';
    for (let pages = 0; failure === undefined; pages += 1) {
      signal?.throwIfAborted();
      // Over the budget the sync fails before it touches a cache: nothing is evicted, so a kept image a
      // fresh list would now withhold stays until a sync completes (an F6 follow-up of ADDR-1).
      if (pages === MAX_IMAGE_PAGES) throw new Error(`GetProductImages did not end within ${MAX_IMAGE_PAGES} pages`);
      const request = pageToken === '' ? { headIds, pageSize: IMAGE_PAGE_SIZE, ...ask } : { headIds, pageSize: IMAGE_PAGE_SIZE, pageToken, ...ask };
      const res = await client.getProductImages(request, signal === undefined ? { timeoutMs: KEPT_SYNC_STEP_MS } : { signal, timeoutMs: KEPT_SYNC_STEP_MS });
      for (const p of res.products) {
        lists.set(p.headId, [...(lists.get(p.headId) ?? []), ...p.images]);
        named.set(p.headId, (named.get(p.headId) ?? 0) + 1);
        if (typeof p.version === 'string' && SERVER_VERSION.test(p.version)) came.set(p.headId, p.version);
        else came.delete(p.headId);
      }
      for (const head of res.unchangedHeadIds ?? []) same.add(head);
      pageToken = res.nextPageToken;
      if (pageToken === '') break;
    }
    if (failure !== undefined) return;
    // F6: a fault is no answer: the read fails, and this batch is told to no one
    checkUnchanged(same, known, lists);
    const batchVersions = new Map([...came].filter(([head]) => named.get(head) === 1));
    for (const [head, images] of lists) read.set(head, images);
    for (const [head, version] of batchVersions) versions.set(head, version);
    for (const head of same) unchanged.add(head);
    for (const head of headsSentNoPhoto(headIds, lists, same)) none.add(head);
    // every head of the batch, one with no image (or unchanged) as an empty list: its images are not still to come
    onBatch?.(new Map(headIds.map((head) => [head, lists.get(head) ?? []])), { versions: batchVersions, unchanged: same });
  };
  const lanes = Array.from({ length: LIST_CALLS_IN_FLIGHT }, async () => {
    while (failure === undefined && left.size > 0) {
      try {
        await readBatch(nextBatch());
      } catch (error) {
        failure ??= { error };
      }
    }
  });
  await Promise.all(lanes);
  if (failure !== undefined) throw failure.error;
  // in the order asked, whichever batch came first
  const out = new Map<string, ProductImage[]>();
  for (const head of heads) if (read.has(head)) out.set(head, read.get(head)!);
  return { lists: out, versions, unchanged, none };
}

/** LOAD2: the heads `first` names first, in its order, then the rest as given; those given when it names none of them. */
function namedFirst(heads: readonly string[], first: readonly string[] | undefined): readonly string[] {
  const all = new Set(heads);
  const named = new Set((first ?? NO_HEADS).filter((h) => all.has(h)));
  return named.size === 0 ? heads : [...named, ...heads.filter((h) => !named.has(h))];
}

/**
 * The kept figures' lists (fetchImageLists): told batch by batch when it can, so a sync starts on the first figures' images
 * early (LOAD2). IMG-LIST-VERSION: given `known`, the lists as readImageLists reads them, with their versions and the heads
 * named unchanged; a reader that answers only the lists (a Map) answers no version and nothing unchanged.
 */
export type ListsReader = (
  heads: readonly string[],
  onBatch?: (lists: Map<string, ProductImage[]>, meta?: ListsMeta) => void,
  order?: () => readonly string[],
  known?: ReadonlyMap<string, string>,
) => Promise<Map<string, ProductImage[]> | ImageLists>;

/** IMG-LIST-VERSION: a reader's answer as lists with their versions and the heads named unchanged (none, for a bare Map). */
const asRead = (read: Map<string, ProductImage[]> | ImageLists): ImageLists => (read instanceof Map ? { lists: read, versions: new Map(), unchanged: new Set() } : read);

interface SyncOptions {
  storage?: CacheStorage | undefined;
  /** GALLERY-1: the photo the user chose per figure (photoChoice.ts): kept with its mask beside the primary, and shown once its bytes are here. */
  choices?: PhotoChoices;
  max?: number;
  concurrency?: number;
  signal?: AbortSignal;
  /** How long to wait for another document's sync (KEPT_SYNC_WAIT_MS). */
  lockWaitMs?: number;
  /** Called once the sync has read the lists, its signal not aborted, before it touches any cache but a new figure's (LOAD2). */
  onListsRead?: (none: ReadonlySet<string> | undefined) => void;
  /**
   * Told what the device keeps for the kept figures, as keptImages answers it: once every kept list is
   * written, and again as each image lands, so a case view shows them while the rest still come.
   */
  onKept?: (kept: ReadonlyMap<string, CachedImage>) => void;
  /**
   * FETCH-FIRST: the heads whose missing images to fetch first, in this order (the case view's: the figures it shows, then
   * the rest as it stands them), asked as each fetch starts, so a view that moves is followed from the next fetch on. The
   * other kept figures' come after, in the order kept. It orders the fetches only: what is kept is the same either way.
   */
  first?: () => readonly string[];
  /**
   * PHOTOS1 (X2: a figure added every 5 s in an outage, each a new sync asking every refused address): back off as a fill
   * does, an address a fill or such a sync was refused not asked till its wait is over (REFUSED_WAIT_MS), one refused now held
   * as a fill holds it, and `retryAt` answered. For a sync the kept figures or choices started while the case view stays open
   * and in reach; not for one the case view opened again or the server reached again started, which asks every address.
   */
  backOff?: boolean;
  /**
   * LOAD-BOLT: told how many of the kept figures are done, as it grows, at most every DONE_TOLD_EVERY_MS and once more at the
   * end. A figure is done once its list was read in this sync and nothing more comes of any file it shows (its photo and mask,
   * the chosen photo's and the primary's): here, answered 404, or given up. Not told after the signal aborted.
   */
  onDone?: (figures: number) => void;
  /**
   * IMG-FRESH-PERSIST: whose sync this is; once it completes (it read the lists, its signal not aborted, no image left
   * unfetched) it records so (lastSync). Every sync deletes the record as it starts, under the lock, given a mark or not.
   */
  mark?: SyncMark;
}

/**
 * Bring the caches to the kept figures: fetch their lists, record what they withhold, delete what
 * nothing references any more (bytes, the kept list of a figure no longer kept), replace the kept lists
 * that named a recorded address, then write every other figure's fresh list and keep exactly each
 * figure's primary image and its mask, fetching what is missing (`concurrency` at a time). Every
 * address a record named before and no fresh list carries is deleted from the worker's browsed cache
 * too, before any list is written. A record the device refuses, even the first, fails the sync once
 * the deletes ran. `onListsRead` is told once the lists arrived with the signal not aborted, before
 * any cache is touched: from then on the caller tells the sync's end, however it ends.
 * LOAD2: told the lists batch by batch (fetchImageLists' onBatch), the lists of the heads `first` names asked first, a
 * figure the device kept no list for is the exception: it withholds and replaces nothing, so its fresh list is written and
 * its images fetched as soon as its batch is read, while the other lists are still read; so are the shown images a kept
 * figure's kept list and its fresh one both name, not withheld (PHOTOS1). A read of the lists that then
 * fails, or a case view gone meanwhile, leaves those (added, never withheld) and touches nothing else.
 *
 * One document of the app at a time (a tab, the installed window): the sync holds the Web Lock
 * OWNED_SYNC_LOCK from before it reads the lists until its last cache write, so a sync that read the
 * lists later also writes later, and one that read older lists never undoes what a later one
 * withheld. It waits at most `lockWaitMs` for another document's, then fails having asked and
 * touched nothing. Every image fetch carries the sync's signal, so the case view going away aborts
 * the fetches in flight (and fetchImageLists' call), and the sync lets go of the lock once they
 * end and the cache work under way is done (KEPT_SYNC_WAIT_MS): it writes no other kept list and
 * starts no fetch after. An image fetch that receives nothing (its headers, a byte of its body) for
 * KEPT_SYNC_STEP_MS is abandoned, that address alone; `concurrency` abandoned in a row, nothing
 * answered between, is a dead link and no other starts after them (fetchQueued); what is still missing
 * is fetched by a later fill or sync (fillKeptImages). So the sync lets go of the lock at most twice
 * that long after its fetches in flight stop receiving anything, or a cache write finishes, whichever
 * is later, its case view open or not; while their bytes keep coming, however slowly, it fetches on, and a slow but
 * working link keeps every image. A write is not bounded: a slow one holds the lock.
 * Where the browser has no Web Locks (an older browser, a page not served securely), syncs are not
 * serialised, as before the lock: two documents syncing at once can finish in the other order, and
 * the one that read older lists then undoes, until the next sync, what the other withheld.
 */
export async function syncKeptImages(
  keptHeads: readonly string[],
  fetchLists: ListsReader,
  options: SyncOptions = {},
): Promise<KeptImageSync> {
  const storage = guardedOrNone('storage' in options ? options.storage : browserCaches());
  if (storage === undefined) return { figures: 0, images: 0, added: 0, evicted: 0, failed: 0, absent: 0 };
  const locks = (navigator as { locks?: LockManager }).locks;
  if (locks === undefined) return bringToKept(keptHeads, fetchLists, storage, options, false);
  const wait = new AbortController();
  const timer = setTimeout(
    () => wait.abort(new DOMException('another document of the app is still syncing', 'TimeoutError')),
    options.lockWaitMs ?? KEPT_SYNC_WAIT_MS,
  );
  const stop = () => wait.abort(options.signal?.reason);
  if (options.signal?.aborted === true) stop();
  options.signal?.addEventListener('abort', stop, { once: true });
  try {
    // Once the lock is granted, the browser ignores the signal (Web Locks): the timer stops nothing more.
    return await locks.request(OWNED_SYNC_LOCK, { signal: wait.signal }, () => bringToKept(keptHeads, fetchLists, storage, options, true));
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', stop);
  }
}

/** FETCH-FIRST: no head to fetch first, one array for every fetch, so the order is not worked out again at each. */
const NO_HEADS: readonly string[] = [];
/** A kept list's record; IMG-LIST-VERSION: with the version it came with, in the same record (LIST_VERSION_HEADER), when it had one. */
const listOf = (list: readonly CachedImage[], version?: string) =>
  new Response(JSON.stringify(list), {
    headers: version === undefined ? { 'Content-Type': 'application/json' } : { 'Content-Type': 'application/json', [LIST_VERSION_HEADER]: `${CLIENT_PROJECTION_VERSION}:${version}` },
  });

/** One body of the chunks a reader read, in order. */
function joined(chunks: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

const keptListeners = new Set<(address: string) => void>();
/**
 * DESK1: `heard` is told the address of each image whose bytes this document stores in the owned cache (a sync, a fill, a
 * chosen photo), once they are stored, until what this returns is called. The case view reads a mask that failed to load
 * again then (CabinetScene): a CSS mask has no load event of its own.
 */
export function onImageKept(heard: (address: string) => void): () => void {
  keptListeners.add(heard);
  return () => {
    keptListeners.delete(heard);
  };
}
/** DESK1: the bytes at `address` are stored now: each listener hears it (onImageKept). One that throws stops nothing. */
export function imageKept(address: string): void {
  for (const heard of [...keptListeners]) {
    try {
      heard(address);
    } catch {
      // a listener's own failure: the image is kept all the same
    }
  }
}

/**
 * One image into the owned cache, fetched as the sync fetches each: CORS, no credentials, past the HTTP cache, and kept only
 * when the answer is ok with a body, once all of it arrived. Aborted when `signal` aborts, or when it has received nothing
 * (its headers, a byte of its body) for KEPT_SYNC_STEP_MS, `onStall` told first. Throws when nothing was kept.
 */
async function fetchKept(media: Cache, address: string, signal: AbortSignal | undefined, link: { stalled?: () => void; answered?: () => void } = {}): Promise<void> {
  const step = new AbortController();
  let quiet: ReturnType<typeof setTimeout> | undefined;
  const heard = () => {
    clearTimeout(quiet);
    quiet = setTimeout(() => {
      link.stalled?.();
      step.abort(new DOMException('the image link sent nothing in time', 'TimeoutError'));
    }, KEPT_SYNC_STEP_MS);
  };
  const stop = () => step.abort(signal?.reason);
  signal?.addEventListener('abort', stop, { once: true });
  try {
    heard();
    const request = new Request(address, { mode: 'cors', credentials: 'omit', cache: 'no-store', signal: step.signal });
    const res = await fetch(request);
    heard();
    link.answered?.();
    if (res.status === 404) throw new AbsentImage(`no display copy at ${address} yet`);
    if (!res.ok || res.body === null) throw new TypeError(`the image link answered ${res.status} without an image`);
    const chunks: Uint8Array[] = [];
    const reader = res.body.getReader();
    for (let read = await reader.read(); !read.done; read = await reader.read()) {
      heard();
      chunks.push(read.value);
    }
    // All of it arrived: a slow write here is not a stalled link.
    clearTimeout(quiet);
    await media.put(request, new Response(joined(chunks), { status: res.status, statusText: res.statusText, headers: res.headers }));
    imageKept(address);
  } finally {
    clearTimeout(quiet);
    signal?.removeEventListener('abort', stop);
  }
}

/**
 * PICK-CASE-1 (Ross 10-31: he chose a photo with no cut-out, and the case went on drawing the default cut-out): the photo the
 * user chose for each of these figures, and its mask, fetched into the owned cache now when their bytes are not on the device,
 * from the list the device kept for the figure. A choice so reaches the case within an image fetch, never only through a sync
 * that reads every kept figure's list again first: that takes tens of seconds for a large collection, and one list call that
 * fails (a 503) ends it before it fetches anything. A figure with no kept list, a choice its kept list does not name, and an
 * address a sync withheld are left to the sync. The sync keeps what this fetched (the chosen photo and its mask are in what it
 * keeps), so nothing is fetched twice. Not under the sync's lock: another document's sync that read the choices before this one
 * may evict what it fetched, which the sync this document runs next fetches again. Answers how many it kept.
 * PICK-SLOW (Ross 11-19, on cellular: a pick took so long he scrolled away and came back to it): the newest choice first (a
 * choice made again is the newest, photoChoice.ts), so a pick never waits on older choices whose bytes are not here; `onKept`
 * told each figure as soon as all of it that was missing is kept, before the next is asked; and an address the Photos sheet
 * already loaded is kept from the worker's browsed cache (BROWSED_MEDIA_CACHE, a CORS 200 only), not downloaded again. A
 * photo's mask is kept before the photo, and a mask not kept (refused, lost, stalled) leaves its photo to the sync too, so
 * nothing this keeps makes a read answer a cut-out whose mask is not stored. What the reads answer meanwhile is the primary (the
 * chosen photo not here); the case view draws the picture on screen instead (never one a sync recorded withheld, nor its
 * withheld mask) until the chosen photo is kept or its run ends
 * (useCollectionImages). Once that run ends, offline, or after a reload, the reads' rule stands: the primary while the chosen
 * photo is not here, and a chosen photo the sync kept without its mask is answered with its mask's address though the mask is not
 * stored. A photo whose bytes were already here is answered as before (keptImages).
 */
export async function keepChosenPhotos(
  heads: readonly string[],
  choices: PhotoChoices,
  options: { storage?: CacheStorage | undefined; signal?: AbortSignal; onKept?: (head: string) => void | Promise<void> } = {},
): Promise<number> {
  const storage = guardedOrNone('storage' in options ? options.storage : browserCaches());
  const asked = new Set(heads);
  const chosen = [...choices.keys()].filter((h) => asked.has(h)).reverse();
  if (storage === undefined || chosen.length === 0) return 0;
  const records = await storage.open(IMAGE_LISTS_CACHE);
  const media = await storage.open(OWNED_MEDIA_CACHE);
  const browsed = await storage.open(BROWSED_MEDIA_CACHE);
  const tomb = await storage.open(WITHHELD_CACHE);
  let kept = 0;
  for (const head of chosen) {
    const image = ((await readList(records, head)) ?? []).find((i) => i.url === choices.get(head));
    // a photo a sync withheld is not shown: neither it nor its mask is fetched
    if (image === undefined || (await tomb.match(withheldKey(image.url))) !== undefined) continue;
    let keptHere = 0;
    // the mask first: keptImages answers the photo once its bytes are here, and must not while its mask is still to come
    for (const address of addressesOf([image]).reverse()) {
      if (options.signal?.aborted === true) return kept + keptHere;
      // here already, or a withheld mask (the photo is shown without it)
      if ((await media.match(address, IGNORE_VARY)) !== undefined || (await tomb.match(withheldKey(address))) !== undefined) continue;
      try {
        const loaded = await browsed.match(address, IGNORE_VARY);
        if (loaded?.ok === true) {
          await media.put(new Request(address, { mode: 'cors', credentials: 'omit' }), loaded);
          imageKept(address);
        } else await fetchKept(media, address, options.signal);
        keptHere += 1;
      } catch {
        // not kept now: the sync fetches it, and a mask's photo with it (refused, lost or stalled), so no cut-out is answered
        // before its mask is stored
        if (address === image.maskUrl) break;
      }
    }
    kept += keptHere;
    if (keptHere > 0) await options.onKept?.(head);
  }
  return kept;
}

/** No address: nothing withheld. */
const NO_ADDRESSES: ReadonlySet<string> = new Set();

/**
 * What keptImages answers for these kept lists, given the addresses whose bytes are here and those withheld: each figure's
 * shown image (the chosen one, else the primary) whose bytes are here and that is not withheld, without a withheld mask.
 */
function answersOf(
  lists: ReadonlyMap<string, readonly CachedImage[]>,
  choices: PhotoChoices | undefined,
  have: ReadonlySet<string>,
  withheld: ReadonlySet<string>,
): Map<string, CachedImage> {
  const out = new Map<string, CachedImage>();
  for (const [head, list] of lists) {
    const image = answerable(list, choices?.get(head)).find((i) => have.has(i.url) && !withheld.has(i.url));
    if (image === undefined) continue;
    if (image.maskUrl !== undefined && withheld.has(image.maskUrl)) {
      const { maskUrl: _withheld, ...rest } = image;
      out.set(head, rest);
    } else out.set(head, image);
  }
  return out;
}

/**
 * FETCH-FIRST: the addresses to fetch, each taken where the first of the heads it is shown for comes in `first` (asked at
 * each take), then in the order added; an address once added is never added again. LOAD2: added to while the lists are
 * still read, a take waits for more until the queue is closed; closed dropping, what is still queued is not taken.
 */
interface FetchQueue {
  add(addresses: Iterable<string>): void;
  next(): Promise<string | undefined>;
  close(drop?: boolean): void;
  /** Told that a head's list arrived (no longer in `unread`). */
  wake(): void;
}

/** How often a fetch waiting for the case view's first order asks for it again (a new batch of lists asks at once too). */
const ORDER_POLL_MS = 100;

/**
 * `unread`: the heads whose images may still come (their lists not read, or not kept yet): while it names one, no address is
 * taken that `first` ranks after it, so the fetches go in `first` order across the batches the lists come in; and none at
 * all while `first` names nothing yet (the case view not drawn): it may show first a figure whose list is still to come.
 */
function fetchQueue(shownFor: ReadonlyMap<string, readonly string[]>, first: (() => readonly string[]) | undefined, unread: ReadonlySet<string> = NO_ADDRESSES): FetchQueue {
  const queued: string[] = [];
  const addedAt = new Map<string, number>();
  let orderedBy: readonly string[] | undefined;
  let rank = new Map<string, number>();
  const rankOf = (head: string) => rank.get(head) ?? orderedBy!.length;
  let closed = false;
  let waiting: (() => void)[] = [];
  const wake = () => {
    const woken = waiting;
    waiting = [];
    for (const w of woken) w();
  };
  return {
    add(addresses) {
      for (const u of addresses) {
        if (addedAt.has(u)) continue;
        addedAt.set(u, addedAt.size);
        queued.push(u);
      }
      orderedBy = undefined;
      wake();
    },
    async next() {
      for (;;) {
        while (queued.length === 0 && !closed) await new Promise<void>((res) => waiting.push(res));
        const order = first?.() ?? NO_HEADS;
        if (order !== orderedBy) {
          orderedBy = order;
          rank = new Map();
          order.forEach((head, i) => {
            if (!rank.has(head)) rank.set(head, i);
          });
          const at = new Map(queued.map((u) => [u, Math.min(...(shownFor.get(u) ?? NO_HEADS).map(rankOf))]));
          queued.sort((a, b) => at.get(a)! - at.get(b)! || addedAt.get(a)! - addedAt.get(b)!);
        }
        if (queued.length === 0 || closed || unread.size === 0) return queued.shift();
        // a view that has told no order yet: what it will show first may be in a batch still to come; asked again shortly
        if (first !== undefined && order.length === 0) {
          await new Promise<void>((res) => {
            waiting.push(res);
            setTimeout(res, ORDER_POLL_MS);
          });
          continue;
        }
        let bound = Infinity;
        for (const head of unread) bound = Math.min(bound, rankOf(head));
        if (Math.min(...(shownFor.get(queued[0]!) ?? NO_HEADS).map(rankOf)) <= bound) return queued.shift();
        await new Promise<void>((res) => waiting.push(res));
      }
    },
    close(drop = false) {
      closed = true;
      if (drop) queued.length = 0;
      wake();
    },
    wake,
  };
}

/**
 * The queue's addresses fetched into the owned cache, `concurrency` (KEPT_FETCHES) at a time, `landed` told of each kept; one
 * answered 404 is absent, and not asked again for ABSENT_RECHECK_MS. Each fetch is
 * aborted when the signal aborts, or when it has received nothing (its headers, a byte of its body) for KEPT_SYNC_STEP_MS:
 * then that address alone is abandoned (PHOTOS1: one silent image stopped every fetch, and the case stood as name cards past
 * the first cabinets). `concurrency` fetches abandoned in a row, no answer between, is a dead link: no other starts, so the
 * lock is let go at most twice KEPT_SYNC_STEP_MS after the link went quiet. Only an ok answer with a body is kept, once all
 * of it arrived.
 */
async function fetchQueued(
  storage: CacheStorage,
  media: Cache,
  queue: FetchQueue,
  options: { concurrency?: number; signal?: AbortSignal },
  result: KeptImageFill,
  landed: (address: string) => void,
  refusals: Refusals,
  /** LOAD-BOLT: told of each address nothing more comes of here: landed, 404 (now or known), given up or held back. */
  over: (address: string) => void = () => undefined,
): Promise<void> {
  const width = Math.max(1, options.concurrency ?? KEPT_FETCHES);
  // fetches abandoned in a row, with no answer between
  let quiet = 0;
  const refused = refusedAt.get(storage);
  const retryAt = (at: number) => (result.retryAt = Math.min(result.retryAt ?? Infinity, at));
  const stopped = () => options.signal?.aborted === true;
  const workers = Array.from({ length: width }, async () => {
    for (let next = await queue.next(); next !== undefined && !stopped() && quiet < width && result.full !== true; next = await queue.next()) {
      // PHOTOS1: a display copy answered 404 a moment ago is not asked again
      if (knownAbsent(storage, next)) {
        result.absent += 1;
        over(next);
        continue;
      }
      // PHOTOS1: nor by a fill (or a sync that backs off), an address one was refused, until its wait is over
      const held = refusals.backOff ? refused?.get(next) : undefined;
      if (held !== undefined && held.until > Date.now()) {
        result.failed += 1;
        retryAt(held.until);
        over(next);
        continue;
      }
      let stalled = false;
      let answered = false;
      try {
        await fetchKept(media, next, options.signal, { stalled: () => (stalled = true), answered: () => (answered = true) });
        result.added += 1;
        refusedAt.get(storage)?.delete(next);
        landed(next);
      } catch (error) {
        if (error instanceof AbsentImage) {
          rememberAbsent(storage, next);
          result.absent += 1;
        } else {
          result.failed += 1;
          // PHOTOS1: a fill out of space ends (each image after it would be downloaded only to be dropped); a sync fetches on
          if (refusals.endWhenFull && error instanceof DOMException && error.name === 'QuotaExceededError') result.full = true;
          else if (refusals.backOff && !stopped()) retryAt(rememberRefused(storage, next));
        }
      }
      // (one cut off by the signal is not over: the next sync fetches it)
      if (!stopped()) over(next);
      if (stalled) quiet += 1;
      else if (answered) quiet = 0;
    }
  });
  await Promise.all(workers);
}

/**
 * PHOTOS1 (Ross 11-04: past the first cabinets the case stood as name cards, and nothing was asked for as he walked to them):
 * the images of these kept figures that are not on the device, fetched from the lists the device kept, asking the
 * coordinator nothing, so what a sync left unfetched (a stalled or refused fetch) is fetched while the case view stays open.
 * Only the shown image of each figure with a kept list (the chosen one and the primary, each with its mask), never a
 * withheld address; those of the heads `first` names first, in its order, asked as each fetch starts; `onKept` told what
 * keptImages answers as each lands. It runs only while no document of the app holds the sync's lock (OWNED_SYNC_LOCK, asked
 * if available), and holds it till its fetches end, so no sync reads what it withholds or evicts in between; another
 * document's sync holding it, it fetches nothing and answers undefined. Its signal aborts its fetches in flight.
 */
export async function fillKeptImages(
  heads: readonly string[],
  options: { storage?: CacheStorage | undefined; choices?: PhotoChoices; concurrency?: number; signal?: AbortSignal; first?: () => readonly string[]; onKept?: (kept: ReadonlyMap<string, CachedImage>) => void } = {},
): Promise<KeptImageFill | undefined> {
  const storage = guardedOrNone('storage' in options ? options.storage : browserCaches());
  if (storage === undefined) return { added: 0, absent: 0, failed: 0 };
  const locks = (navigator as { locks?: LockManager }).locks;
  if (locks === undefined) return fill(heads, storage, options);
  return locks.request(OWNED_SYNC_LOCK, { ifAvailable: true }, (lock) => (lock === null ? undefined : fill(heads, storage, options)));
}

async function fill(
  heads: readonly string[],
  storage: CacheStorage,
  options: { choices?: PhotoChoices; concurrency?: number; signal?: AbortSignal; first?: () => readonly string[]; onKept?: (kept: ReadonlyMap<string, CachedImage>) => void },
): Promise<KeptImageFill> {
  const result: KeptImageFill = { added: 0, absent: 0, failed: 0 };
  if (options.signal?.aborted === true) return result;
  const records = await storage.open(IMAGE_LISTS_CACHE);
  const recorded = new Set((await records.keys()).map((k) => headOfKey(k.url)));
  const lists = new Map<string, CachedImage[]>();
  for (const head of new Set(heads)) if (recorded.has(head)) lists.set(head, (await readList(records, head)) ?? []);
  if (lists.size === 0) return result;
  const media = await storage.open(OWNED_MEDIA_CACHE);
  const have = new Set((await media.keys()).map((k) => k.url));
  const withheld = new Set((await (await storage.open(WITHHELD_CACHE)).keys()).map((k) => addressOfWithheldKey(k.url)));
  const shownFor = new Map<string, string[]>();
  for (const [head, list] of lists)
    for (const image of answerable(list, options.choices?.get(head)).filter((i) => !withheld.has(i.url)))
      for (const u of addressesOf([image])) if (!have.has(u) && !withheld.has(u)) shownFor.set(u, [...(shownFor.get(u) ?? []), head]);
  const queue = fetchQueue(shownFor, options.first);
  queue.add(shownFor.keys());
  queue.close();
  await fetchQueued(
    storage,
    media,
    queue,
    options,
    result,
    (u) => {
      have.add(u);
      options.onKept?.(answersOf(lists, options.choices, have, withheld));
    },
    AS_FILL,
  );
  return result;
}

/** LISTLESS-RECHECK: of these heads, those the device keeps no list for (a sync found no image it may keep), in the order given. */
export async function unlisted(heads: readonly string[], storage: CacheStorage | undefined = browserCaches()): Promise<string[]> {
  if (storage === undefined) return [];
  const recorded = new Set((await (await storage.open(IMAGE_LISTS_CACHE)).keys()).map((k) => headOfKey(k.url)));
  return heads.filter((h) => !recorded.has(h));
}

/** LISTLESS-RECHECK: what keepListless did: the heads that have a kept list now, and what its fill fetched for them. */
export interface ListlessKept {
  listed: ReadonlySet<string>;
  filled: KeptImageFill;
  /** PHOTO-USABLE: of the heads asked about, those the server has no photo of (ImageLists.none). */
  none?: ReadonlySet<string>;
}

/**
 * LISTLESS-RECHECK (PICS 11-22: figures whose list came back empty stood as plates for as long as the case view stayed open,
 * a later display copy never asked about): the lists of those of these heads the device still keeps no list for, read again
 * (`fetchLists`, a call per 200 heads), each that now names an image the client may keep written as LOAD2 writes a figure with
 * no kept list (it withholds and replaces nothing; an address it carries again is forgotten first), then the shown images of
 * every head with a kept list now fetched as a fill fetches them. Under the fill's lock (OWNED_SYNC_LOCK if available): another
 * document's sync holding it, it asks nothing and answers undefined. A read that fails, or its signal aborted before the
 * writes, throws having written nothing.
 */
export async function keepListless(
  heads: readonly string[],
  fetchLists: (heads: readonly string[]) => Promise<Map<string, ProductImage[]> | ImageLists>,
  options: { storage?: CacheStorage | undefined; choices?: PhotoChoices; signal?: AbortSignal; first?: () => readonly string[] } = {},
): Promise<ListlessKept | undefined> {
  const storage = guardedOrNone('storage' in options ? options.storage : browserCaches());
  if (storage === undefined) return { listed: new Set(), filled: { added: 0, absent: 0, failed: 0 } };
  const locks = (navigator as { locks?: LockManager }).locks;
  if (locks === undefined) return listAgain(heads, fetchLists, storage, options);
  return locks.request(OWNED_SYNC_LOCK, { ifAvailable: true }, (lock) => (lock === null ? undefined : listAgain(heads, fetchLists, storage, options)));
}

async function listAgain(
  heads: readonly string[],
  fetchLists: (heads: readonly string[]) => Promise<Map<string, ProductImage[]> | ImageLists>,
  storage: CacheStorage,
  options: { choices?: PhotoChoices; signal?: AbortSignal; first?: () => readonly string[] },
): Promise<ListlessKept> {
  const ask = await unlisted([...new Set(heads)], storage);
  const listed = new Set(heads.filter((h) => !ask.includes(h)));
  let none: ReadonlySet<string> | undefined;
  if (ask.length > 0) {
    const read = asRead(await fetchLists(ask));
    const { lists, versions } = read;
    none = read.none;
    options.signal?.throwIfAborted();
    const records = await storage.open(IMAGE_LISTS_CACHE);
    const tomb = await storage.open(WITHHELD_CACHE);
    const withheld = new Set((await tomb.keys()).map((k) => addressOfWithheldKey(k.url)));
    for (const head of ask) {
      const list = toCachedImages(lists.get(head) ?? []);
      if (answerable(list, options.choices?.get(head)).length === 0) continue;
      for (const u of addressesOf(list).filter((a) => withheld.has(a))) await tomb.delete(withheldKey(u));
      await records.put(listKey(head), listOf(list, versions.get(head)));
      listed.add(head);
    }
  }
  const filled = listed.size === 0 ? { added: 0, absent: 0, failed: 0 } : await fill([...listed], storage, options);
  return { listed, filled, ...(none === undefined ? {} : { none }) };
}

/**
 * IMG-FRESH-PERSIST: record a sync that completed, through the guarded storage (a page whose account changed writes none). A
 * write the device refuses leaves no record: the next start syncs, as it would have.
 */
async function recordSync(storage: CacheStorage, records: Cache, mark: SyncMark, none: ReadonlySet<string> | undefined): Promise<void> {
  try {
    const record: SyncRecord = { scheme: 1, ...mark, completedAt: Date.now(), lists: (await records.keys()).length, ...(none === undefined ? {} : { none: [...none] }) };
    await (await storage.open(IMAGE_SYNC_CACHE)).put(syncRecordKey(), new Response(JSON.stringify(record), { headers: { 'Content-Type': 'application/json' } }));
  } catch {
    // no record: the next start syncs
  }
}

/** LOAD-BOLT: how often a sync tells how many figures are done, at most. */
export const DONE_TOLD_EVERY_MS = 250;

/** LOAD-BOLT: which figures of a sync are done (SyncOptions.onDone), told to `tell`; `have`: the addresses whose bytes are here. */
function figuresDone(have: ReadonlySet<string>, tell: ((figures: number) => void) | undefined) {
  const done = new Set<string>();
  /** What each figure read and not done still waits for, and the figures that wait for an address. */
  const missing = new Map<string, Set<string>>();
  const waiting = new Map<string, string[]>();
  const over = new Set<string>();
  let told = 0;
  let toldAt = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const say = () => {
    clearTimeout(timer);
    timer = undefined;
    if (done.size === told) return;
    told = done.size;
    toldAt = Date.now();
    try {
      tell?.(told);
    } catch {
      // the listener's own failure: the sync goes on all the same
    }
  };
  const finished = (head: string) => {
    done.add(head);
    missing.delete(head);
    timer ??= setTimeout(say, Math.max(0, toldAt + DONE_TOLD_EVERY_MS - Date.now()));
  };
  return {
    /** A figure's list was read: these are the files it shows. Read again (its list changed), what it waits for is replaced. */
    read(head: string, addresses: readonly string[]) {
      if (done.has(head)) return;
      const left = new Set(addresses.filter((u) => !have.has(u) && !over.has(u)));
      if (left.size === 0) return finished(head);
      missing.set(head, left);
      for (const u of left) waiting.set(u, [...(waiting.get(u) ?? []), head]);
    },
    over(address: string) {
      over.add(address);
      for (const head of waiting.get(address) ?? []) {
        const left = missing.get(head);
        if (left?.delete(address) === true && left.size === 0) finished(head);
      }
      waiting.delete(address);
    },
    /** The sync is over: the last word now, or none (it was stopped). */
    end(stopped: boolean) {
      if (stopped) clearTimeout(timer);
      else say();
    },
  };
}

async function bringToKept(keptHeads: readonly string[], fetchLists: ListsReader, storage: CacheStorage, options: SyncOptions, locked: boolean): Promise<KeptImageSync> {
  const result: KeptImageSync = { figures: 0, images: 0, added: 0, evicted: 0, failed: 0, absent: 0 };
  /**
   * IMG-LIST-VERSION F2(c): under the Web Lock only, the kept lists with their versions, read once before the lists are asked:
   * the versions sent in known come from it, and the diff reads it (early.before, beforeOf), so an unchanged head's fresh list
   * is exactly the list whose version was sent. Without Web Locks another document may replace a list meanwhile: no known.
   */
  let held: Map<string, HeldList> | undefined;
  const known = new Map<string, string>();
  /** F12: whether this sync changed anything shown (a list, a withheld record, a byte deleted; result.added counts bytes kept). */
  let changed = false;
  /**
   * IMG-FRESH-PERSIST F6: before this sync's first change to a list, a withheld record or a byte deleted, under the lock, the
   * record of the last completed sync is deleted (deletes need no guard), so a sync stopped or killed after it leaves none. One
   * that changes nothing (its read failed, its case view gone first) leaves the caches, and so the record, as they were.
   * Marked changed only once the delete is done, so a delete the device refused is tried again at the next change.
   */
  const touch = async (): Promise<void> => {
    if (changed) return;
    await (await storage.open(IMAGE_SYNC_CACHE)).delete(syncRecordKey());
    changed = true;
  };
  const heads = [...new Set(keptHeads)].slice(0, options.max ?? MAX_KEPT_FIGURES);
  const headSet = new Set(heads);
  // the kept figures each kept address is shown for (FETCH-FIRST: it is fetched where the first of them comes)
  const shownFor = new Map<string, string[]>();
  // the heads whose images may still come before the lists are all read: those whose lists did not come, or were kept before
  const unread = new Set(heads);
  const queue = fetchQueue(shownFor, options.first, unread);
  // the addresses whose bytes are here: of the kept figures once the lists are read
  const have = new Set<string>();
  const figures = figuresDone(have, options.onDone);
  let tell = () => {};
  let pool: Promise<void> | undefined;
  const fetching = (media: Cache) =>
    (pool ??= fetchQueued(
      storage,
      media,
      queue,
      options,
      result,
      (u) => {
        have.add(u);
        tell();
      },
      { backOff: options.backOff === true, endWhenFull: false },
      figures.over,
    ));
  // LOAD2 (Ross 11-04: about a minute from the cards to the first photo, every list read before any image was fetched): a
  // figure the device kept no list for withholds nothing and replaces nothing, so once its batch is read its list is kept
  // and its images fetched, while the other lists are still read. What the device held before this sync is read first, once,
  // before anything is written. A figure it kept a list for waits for every list, as what it withholds is read from all of
  // them, but for the shown images its kept list and its fresh one both name (PHOTOS1). A write the device refuses here stops this and is left to the writes below. The fetches still go in `first` order
  // across batches (fetchQueue's unread): one is not taken while a head ranked before it may still bring images.
  let early: { records: Cache; media: Cache; tomb: Cache; before: Map<string, CachedImage[]>; lists: Map<string, CachedImage[]>; withheld: Set<string>; written: Set<string> } | undefined;
  let earlyStopped = false;
  let keeping: Promise<void> = Promise.resolve();
  const aborted = () => options.signal?.aborted === true;
  const keepEarly = async (batch: Map<string, ProductImage[]>, meta: ListsMeta | undefined) => {
    if (earlyStopped || aborted()) return;
    if (early === undefined) {
      const records = await storage.open(IMAGE_LISTS_CACHE);
      const before = new Map<string, CachedImage[]>();
      if (held !== undefined) for (const [head, { list }] of held) before.set(head, list);
      else for (const key of await records.keys()) before.set(headOfKey(key.url), (await readList(records, headOfKey(key.url))) ?? []);
      const media = await storage.open(OWNED_MEDIA_CACHE);
      for (const key of await media.keys()) have.add(key.url);
      const tomb = await storage.open(WITHHELD_CACHE);
      const withheld = new Set((await tomb.keys()).map((k) => addressOfWithheldKey(k.url)));
      // what keptImages answers for the kept figures meanwhile: their lists as kept, a new one's once written
      early = { records, media, tomb, before, lists: new Map([...before].filter(([head]) => headSet.has(head))), withheld, written: new Set() };
      const { lists } = early;
      tell = () => options.onKept?.(answersOf(lists, options.choices, have, withheld));
    }
    for (const [head, images] of batch) {
      if (!headSet.has(head) || aborted()) continue;
      const keptList = early.before.get(head);
      if (keptList !== undefined) {
        // PHOTOS1 (a returning device, the installed app: its in-view photos still missing waited for every list): the shown
        // images its kept list and its fresh one both name, not withheld, are fetched now; keptImages answers each as it
        // lands, from the kept list. Neither is touched: an image its fresh list changes waits for every list, as does a
        // figure ranked after it while it may still bring one. IMG-LIST-VERSION F3: an unchanged head's fresh list is its kept one.
        const fresh = addressesOf(answerable(meta?.unchanged.has(head) === true ? keptList : toCachedImages(images), options.choices?.get(head)));
        const kept = new Set(addressesOf(answerable(keptList, options.choices?.get(head))).filter((u) => !early!.withheld.has(u)));
        const now = fresh.filter((u) => kept.has(u) && !have.has(u));
        for (const u of now) shownFor.set(u, [...(shownFor.get(u) ?? []), head]);
        figures.read(head, fresh);
        queue.add(now);
        if (fresh.every((u) => kept.has(u))) unread.delete(head);
        continue;
      }
      const list = toCachedImages(images);
      const shown = answerable(list, options.choices?.get(head));
      if (shown.length === 0) {
        unread.delete(head);
        figures.read(head, []);
        continue;
      }
      await touch();
      // an address a fresh list carries again is forgotten before it is fetched
      for (const u of addressesOf(list).filter((a) => early!.withheld.has(a))) {
        await early.tomb.delete(withheldKey(u));
        early.withheld.delete(u);
      }
      await early.records.put(listKey(head), listOf(list, meta?.versions.get(head)));
      early.written.add(head);
      early.lists.set(head, list);
      for (const u of addressesOf(shown)) if (!have.has(u)) shownFor.set(u, [...(shownFor.get(u) ?? []), head]);
      unread.delete(head);
      figures.read(head, addressesOf(shown));
      queue.add(addressesOf(shown).filter((u) => !have.has(u)));
    }
    queue.wake();
    tell();
    void fetching(early.media);
  };
  const onBatch = (batch: Map<string, ProductImage[]>, meta?: ListsMeta) => {
    keeping = keeping.then(() => keepEarly(batch, meta)).catch(() => {
      earlyStopped = true;
    });
  };
  const stop = () => queue.close(true);
  options.signal?.addEventListener('abort', stop, { once: true });
  try {
    return await keepTheLists();
  } catch (error) {
    queue.close(true);
    throw error;
  } finally {
    queue.close();
    options.signal?.removeEventListener('abort', stop);
    // the fetches under way end before the lock is let go
    await pool;
    figures.end(aborted());
  }

  async function keepTheLists(): Promise<KeptImageSync> {
    let read: ImageLists;
    try {
      if (locked) {
        held = await readHeld(await storage.open(IMAGE_LISTS_CACHE));
        for (const head of heads) {
          const version = held.get(head)?.version;
          if (version !== undefined) known.set(head, version);
        }
      }
      const order = namedFirst(heads, options.first?.());
      read = asRead(await (locked ? fetchLists(order, onBatch, options.first, known) : fetchLists(order, onBatch, options.first)));
      // F6: an answer naming unchanged a head this sync named in no known is no answer. Both unchanged and sent is a fault
      // per batch only (rule D, checked by readImageLists): across batches (a merged loser asked in one, its winner in
      // another) the sent list and its version win, the one that may withhold under replica skew.
      checkUnchanged(read.unchanged, known, new Map());
      const { lists } = read;
      read = { ...read, unchanged: new Set([...read.unchanged].filter((head) => !lists.has(head))) };
      // Cancelled (the case view went away, or a newer sync replaced this one): no cache is touched but a new figure's (LOAD2).
      options.signal?.throwIfAborted();
      options.onListsRead?.(read.none);
    } catch (error) {
      // no early write starts after a failure, and the one under way ends first
      earlyStopped = true;
      throw error;
    } finally {
      await keeping;
    }
    // Cancelled while a new figure's list was written: nothing else is touched.
    options.signal?.throwIfAborted();

    // Every address the device holds for a kept figure before this sync: each record's, each kept byte's.
    const records = await storage.open(IMAGE_LISTS_CACHE);
    const media = await storage.open(OWNED_MEDIA_CACHE);
    const before = new Set<string>();
    const beforeOf = new Map<string, string[]>();
    if (early !== undefined) for (const [head, list] of early.before) beforeOf.set(head, addressesOf(list));
    else if (held !== undefined) for (const [head, { list }] of held) beforeOf.set(head, addressesOf(list));
    else for (const key of await records.keys()) beforeOf.set(headOfKey(key.url), addressesOf((await readList(records, headOfKey(key.url))) ?? []));
    for (const addresses of beforeOf.values()) for (const u of addresses) before.add(u);
    const writtenEarly = early?.written ?? new Set<string>();
    const mediaKeys = await media.keys();
    for (const key of mediaKeys) before.add(key.url);

    // A figure with no image costs nothing here: only a non-empty list is written, and every record
    // of a figure that is not kept (no image now, or no longer kept) is deleted below.
    const keep = new Set<string>();
    const kept = new Map<string, CachedImage[]>();
    const fresh = new Set<string>();
    const keepFor = (u: string, head: string) => {
      keep.add(u);
      shownFor.set(u, [...(shownFor.get(u) ?? []), head]);
    };
    for (const head of heads) {
      // IMG-LIST-VERSION F3: an unchanged head's fresh list is the list it holds (in known, so in the snapshot): its addresses
      // are fresh, nothing of it is withheld or evicted. ABSENCE IS NEVER UNCHANGED (F2(a)): a head in neither is an empty list.
      const list = read.unchanged.has(head) ? held!.get(head)!.list : toCachedImages(read.lists.get(head) ?? []);
      const shown = answerable(list, options.choices?.get(head));
      if (shown.length === 0) continue;
      for (const u of addressesOf(list)) fresh.add(u);
      kept.set(head, list);
      // the chosen photo and the primary it replaces (shown till the chosen one is here), each with its mask
      for (const image of shown) {
        keepFor(image.url, head);
        if (image.maskUrl !== undefined) keepFor(image.maskUrl, head);
      }
    }

    // Withheld: an address the kept list of a figure still kept named and no fresh list carries. It is
    // remembered before any kept list is replaced or any byte evicted, so a sync that stops part way
    // (a quota error, the page killed) loses no record of it, and the worker refuses it from then on
    // (src/sw.ts). An address a fresh list carries again is forgotten before any fetch below. When a
    // record cannot be written, the first or a later one, the deletes below still run, then the sync
    // fails.
    const tomb = await storage.open(WITHHELD_CACHE);
    const remembered = (await tomb.keys()).map((k) => addressOfWithheldKey(k.url));
    const withheld = new Set<string>();
    for (const head of heads) for (const u of beforeOf.get(head) ?? []) if (!fresh.has(u)) withheld.add(u);
    for (const u of remembered) {
      if (!fresh.has(u)) continue;
      await touch();
      await tomb.delete(withheldKey(u));
    }
    // Oldest first. A withheld address was named by a list this sync replaced, so it is normally not
    // recorded yet; the Set keeps one of each.
    const recorded = new Set(remembered.filter((u) => !fresh.has(u)));
    const unrecorded = new Set(withheld);
    let refused: { error: unknown } | undefined;
    if (withheld.size > 0) await touch();
    try {
      for (const u of withheld) {
        await tomb.put(withheldKey(u), new Response(null));
        unrecorded.delete(u);
        recorded.add(u);
      }
    } catch (error) {
      // The deletes below run, then the sync fails.
      refused = { error };
    }
    const oldestFirst = [...recorded];
    for (const u of oldestFirst.slice(0, Math.max(0, oldestFirst.length - MAX_WITHHELD))) {
      await touch();
      await tomb.delete(withheldKey(u));
    }

    // Deletes need no quota, and every one comes before the first kept list is written: what this sync
    // withholds, and what it no longer keeps, leaves the device even when a later write fails. The kept
    // list of a figure no longer kept is deleted, and when a record was refused, so is one that names a
    // recorded address; but not one that names an address the device refused to record: the next sync
    // records that from it. That address's bytes and shown copy are deleted all the same (keptImages
    // then answers no image of it; a mask of it stays named with its figure's image until then).
    const namesRecorded = (head: string) => (beforeOf.get(head) ?? []).some((u) => recorded.has(u));
    for (const [head, names] of beforeOf) {
      if ((!kept.has(head) || (refused !== undefined && namesRecorded(head))) && !names.some((u) => unrecorded.has(u))) {
        await touch();
        await records.delete(listKey(head));
      }
    }
    for (const key of mediaKeys) {
      if (keep.has(key.url)) have.add(key.url);
      else {
        have.delete(key.url);
        await touch();
        if (await media.delete(key, IGNORE_VARY)) result.evicted += 1;
      }
    }
    // From the worker's two caches of shown pictures: every address gone since the last sync, and every withheld one
    // remembered, so a refill after the sync that withheld it goes at the next. A size goes with its photo (IMG-S1-D).
    const sweep = new Set([...before].filter((u) => !fresh.has(u)));
    for (const u of recorded) sweep.add(u);
    if (sweep.size > 0) {
      for (const shown of [await storage.open(BROWSED_MEDIA_CACHE), await storage.open(SIZED_MEDIA_CACHE)]) {
        for (const key of await shown.keys()) {
          if (!sweep.has(photoOf(key.url))) continue;
          await touch();
          await shown.delete(key, IGNORE_VARY);
        }
      }
    }
    if (refused !== undefined) throw refused.error;

    // A kept list naming a recorded address is replaced next, the case view gone or not; one the device
    // refuses to write is deleted instead, with every such list not written yet, and the sync fails. So
    // no kept list names a recorded address once these writes end, however the sync ends.
    const replaced = [...kept.keys()].filter(namesRecorded);
    const replacedFirst = new Set(replaced);
    let at = 0;
    if (replaced.length > 0) await touch();
    try {
      for (; at < replaced.length; at += 1) await records.put(listKey(replaced[at]!), listOf(kept.get(replaced[at]!)!, read.versions.get(replaced[at]!)));
    } catch (error) {
      for (const head of replaced.slice(at)) await records.delete(listKey(head));
      throw error;
    }
    for (const [head, list] of kept) {
      // IMG-LIST-VERSION F3: an unchanged head's list is kept as it is held, its version with it
      if (replacedFirst.has(head) || writtenEarly.has(head) || read.unchanged.has(head)) continue;
      // Cancelled (the case view went away): no other kept list is written, and nothing is fetched.
      options.signal?.throwIfAborted();
      const record = listOf(list, read.versions.get(head));
      // F12: a list kept exactly as the fresh one is not written again. IMG-LIST-VERSION: one whose version alone changed (or
      // came with none) has its record written again with it, which changes nothing shown: no touch, the sync still quiet.
      const stored = await records.match(listKey(head));
      if (stored !== undefined && (await stored.text()) === JSON.stringify(list)) {
        if (stored.headers.get(LIST_VERSION_HEADER) !== record.headers.get(LIST_VERSION_HEADER)) await records.put(listKey(head), record);
        continue;
      }
      await touch();
      await records.put(listKey(head), record);
    }
    // Each fresh list's primary whose bytes are here (none of them is withheld): what keptImages would answer now.
    tell = () => options.onKept?.(answersOf(kept, options.choices, have, NO_ADDRESSES));
    tell();
    queue.add([...keep].filter((u) => !have.has(u)));
    for (const head of heads) figures.read(head, addressesOf(answerable(kept.get(head) ?? [], options.choices?.get(head))));
    queue.close();
    unread.clear();
    await fetching(media);
    result.figures = kept.size;
    result.images = keep.size;
    if (result.failed === 0 && !aborted()) {
      if (!changed && result.added === 0) result.quiet = true;
      if (options.mark !== undefined) await recordSync(storage, records, options.mark, read.none);
    }
    return result;
  }
}
