// APP-COLDSTART harness: a cold start of the app over a seeded per-account store and a stubbed coordinator, measured.
// No live call leaves the machine: every /api request is answered here, every other off-machine one by a stub page.
// One account holds `figures` owned copies of synthetic figures; the stub serves their Delta feed and cards.
// A scenario signs in, lets the app load everything once, ages the store's cards, then opens the app again in a new
// page (a new JS realm: every in-memory "done recently" marker is gone) and records, from that navigation:
//   - ms to the first figure in the DOM ([data-figure-id]);
//   - the Status, Delta, GetProducts and GetProductImages calls, with the refs each asked for;
//   - the animation frames that drew the catalogue load bar, and the bar's labels;
//   - the snapshot reads (readSnapshot: the facets, products and sync_meta reads opened together).
import { createHash } from 'node:crypto';
import { create, toJson, type JsonValue } from '@bufbuild/protobuf';
import {
  DeltaResponseSchema,
  GetProductImagesResponseSchema,
  GetProductsResponseSchema,
  ProductKind,
  PushResponseSchema,
  StatusResponseSchema,
  SyncEventSchema,
  SyncOp,
} from '@figurecollecting/fc-api-contract';
import type { BrowserContext, Page, Route } from '@playwright/test';
import { seedSignedIn, stubOffMachine } from './signedIn';

export const HOUR = 3_600_000;
export const DEVICE_ID = 'c01d5eed-0000-4000-8000-000000000001';
const VERSION_DEVICE = '00000000000000000000000000000000';
const hex12 = (i: number): string => i.toString(16).padStart(12, '0');
export const headOf = (i: number): string => `c01dbead-0000-4000-8000-${hex12(i)}`;
const occOf = (i: number): string => `c01d0cc0-0000-4000-8000-${hex12(i)}`;

export type ApiMethod = 'Status' | 'Delta' | 'Push' | 'GetProducts' | 'GetProductImages' | 'Enrol' | 'other';

export interface ApiCall {
  method: ApiMethod;
  path: string;
  /** ms since the stub's mark() (the cold navigation). */
  at: number;
  /** The heads the call asked for (GetProducts refs, GetProductImages head ids). */
  heads: string[];
}

export interface StubOptions {
  /** Owned copies, one figure each; the catalogue knows every one of them. */
  figures: number;
  /** More owned copies, of heads the catalogue answers `unresolved` (no uf/label: unlabelled). */
  unknown?: number;
  /** How long each answer takes, ms: a real coordinator's round trip (default 150; the load bar shows after 600 ms). */
  latencyMs?: number;
  /**
   * IMG-FRESH-PERSIST: images per known head (default 0: every list empty, as before). Each is on the public image address,
   * the first the primary with a mask, each with a thumbhash and a colour; GetProductImages pages are image ROWS of the
   * request's page size, cut mid-head as the coordinator cuts them, and every image address answers a tiny PNG.
   */
  images?: number;
  /**
   * IMG-LIST-VERSION: a coordinator of contract 0.11.0 on (LIST VERSIONS): each list sent whole on a page carries a version
   * (sha256 of the stub's JSON of the list as sent), and a request with `known` is answered in versioned mode: pages cut only
   * between heads, a head whose known version is its version now named in unchangedHeadIds instead of sent. Off (default):
   * an old coordinator that ignores known and sends no version, as before.
   */
  listVersions?: boolean;
}

/** The public image address of the test build (src/media/address.ts DEFAULT_MEDIA_PUBLIC_BASE_URL). */
export const MEDIA_BASE = 'https://images.figurecollecting.com/d';
const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
/** A 1×1 PNG. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

/** One image of the stub's list for a head: the stub's own state, sent as catalog.proto's ProductImage. */
interface StubImage {
  id: string;
  primary: boolean;
  mask?: string;
}

const instant = (ms: number): string => new Date(ms).toISOString().replace('Z', '000Z');

/** The coordinator, as far as a signed-in app's start and sync reach it. */
export class CoordinatorStub {
  readonly heads: string[];
  readonly unknownHeads: Set<string>;
  readonly calls: ApiCall[] = [];
  /** false: every /api call fails as a dropped network would. */
  online = true;
  /** IMG-FRESH-PERSIST: each known head's image list as the stub serves it now (the mutators change it). */
  readonly lists = new Map<string, StubImage[]>();
  /** Bytes of the answers' bodies, per method, since mark(). */
  readonly bytes: Partial<Record<ApiMethod, number>> = {};
  /** IMG-LIST-VERSION: bytes of the requests' bodies, per method, since mark() (known travels up). */
  readonly requestBytes: Partial<Record<ApiMethod, number>> = {};
  /** The image addresses fetched by a sync or a fill (not an <img>), in order, since mark(). */
  readonly fetched: string[] = [];
  /** IMG-LIST-VERSION: see StubOptions.listVersions; switch it off to roll back to an old coordinator. */
  listVersions: boolean;
  /** IMG-LIST-VERSION, since mark(): the known entries GetProductImages was sent, the heads it named unchanged, and those it sent images of. */
  readonly answered = { known: 0, unchanged: [] as string[], sent: [] as string[] };
  private readonly events: JsonValue[];
  private readonly latencyMs: number;
  private t0 = Date.now();

  constructor(opts: StubOptions) {
    this.latencyMs = opts.latencyMs ?? 150;
    this.listVersions = opts.listVersions ?? false;
    const total = opts.figures + (opts.unknown ?? 0);
    this.heads = Array.from({ length: total }, (_, i) => headOf(i));
    this.unknownHeads = new Set(this.heads.slice(opts.figures));
    for (const head of this.heads.slice(0, opts.figures)) {
      this.lists.set(
        head,
        Array.from({ length: opts.images ?? 0 }, (_, i) => ({ id: sha256(`${head}:${i}`), primary: i === 0, ...(i === 0 ? { mask: sha256(`${head}:${i}:mask`) } : {}) })),
      );
    }
    let counter = 0;
    const version = (): string => `2026-10-01T00:00:00.000000Z#${String(++counter).padStart(10, '0')}#${VERSION_DEVICE}`;
    const stamp = { edited_at: '2026-10-01T00:00:00.000+00:00', tz: 'UTC' };
    const raw = this.heads.flatMap((head, i) => [
      { facetKey: `occ/${occOf(i)}/head`, payload: JSON.stringify({ head_id: head, ...stamp }) },
      { facetKey: `occ/${occOf(i)}/status`, payload: JSON.stringify({ status: 'owned', ...stamp }) },
    ]);
    this.events = raw.map((e, i) =>
      toJson(SyncEventSchema, create(SyncEventSchema, { ...e, version: version(), op: SyncOp.UPSERT, commitCursor: `c${i + 1}` })),
    );
  }

  /** Another device adds an owned copy of a new figure: two events at the end of the feed, a card for it in the catalogue. */
  addFigure(): string {
    const i = this.heads.length;
    const head = headOf(i);
    this.heads.push(head);
    const stamp = { edited_at: '2026-10-02T00:00:00.000+00:00', tz: 'UTC' };
    const n = this.events.length;
    [
      { facetKey: `occ/${occOf(i)}/head`, payload: JSON.stringify({ head_id: head, ...stamp }) },
      { facetKey: `occ/${occOf(i)}/status`, payload: JSON.stringify({ status: 'owned', ...stamp }) },
    ].forEach((e, k) =>
      this.events.push(
        toJson(
          SyncEventSchema,
          create(SyncEventSchema, {
            ...e,
            version: `2026-10-02T00:00:00.000000Z#${String(n + k + 1).padStart(10, '0')}#${VERSION_DEVICE}`,
            op: SyncOp.UPSERT,
            commitCursor: `c${n + k + 1}`,
          }),
        ),
      ),
    );
    return head;
  }

  /** A display restriction now withholds a head's image `i` (its address and mask): the primary passes to the next (catalog.proto). */
  withhold(head: string, i: number): string {
    const list = this.lists.get(head)!;
    const [gone] = list.splice(i, 1);
    if (gone!.primary && list[0] !== undefined) list[0] = { ...list[0], primary: true };
    return `${MEDIA_BASE}/${gone!.id}`;
  }

  /** A restriction now withholds a head's mask: the image stays, without it. Answers the mask's address. */
  unmask(head: string): string {
    const list = this.lists.get(head)!;
    const at = list.findIndex((i) => i.mask !== undefined);
    const mask = list[at]!.mask!;
    list[at] = { id: list[at]!.id, primary: list[at]!.primary };
    return `${MEDIA_BASE}/${mask}`;
  }

  /** A new image for a head, last in its list. */
  addImage(head: string): string {
    const list = this.lists.get(head)!;
    const id = sha256(`${head}:added:${list.length}`);
    list.push({ id, primary: false });
    return `${MEDIA_BASE}/${id}`;
  }

  /** Calls from now on are timed from now. */
  mark(): void {
    this.t0 = Date.now();
    this.calls.length = 0;
    this.fetched.length = 0;
    for (const key of Object.keys(this.bytes)) delete this.bytes[key as ApiMethod];
    for (const key of Object.keys(this.requestBytes)) delete this.requestBytes[key as ApiMethod];
    this.answered.known = 0;
    this.answered.unchanged.length = 0;
    this.answered.sent.length = 0;
  }

  count(method: ApiMethod, withinMs = Infinity): number {
    return this.calls.filter((c) => c.method === method && c.at <= withinMs).length;
  }

  async install(context: BrowserContext): Promise<void> {
    await stubOffMachine(context);
    await context.route('**/api/**', (route) => this.answer(route));
    // registered after stubOffMachine, so it answers first: our own image address, a tiny PNG each, never off the machine
    await context.route(`${MEDIA_BASE}/*`, (route) => {
      // the sync's and fills' fetches (src/media/keptImages.ts), not an <img> drawing (the worker is blocked here)
      if (route.request().resourceType() === 'fetch') this.fetched.push(route.request().url());
      return route.fulfill({ status: 200, contentType: 'image/png', headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=31536000, immutable' }, body: PNG });
    });
  }

  /** One image as catalog.proto's ProductImage sends it. */
  private sent(image: StubImage): Record<string, unknown> {
    return {
      derivativeId: image.id,
      role: 'gallery',
      primary: image.primary,
      url: `${MEDIA_BASE}/${image.id}`,
      width: 600,
      height: 800,
      thumbhash: new Uint8Array(Buffer.from(image.id.slice(0, 24), 'hex')),
      dominantColor: `#${image.id.slice(0, 6)}`,
      ...(image.mask === undefined ? {} : { mask: { maskId: image.mask, contentType: 'image/png', url: `${MEDIA_BASE}/${image.mask}` } }),
    };
  }

  /** IMG-LIST-VERSION: a head's version: over its whole list as sent (opaque to the app). */
  versionOf(head: string): string {
    return `1.${sha256(JSON.stringify((this.lists.get(head) ?? []).map((i) => this.sent(i)))).slice(0, 32)}`;
  }

  /**
   * The rows of these heads' lists from `offset`, at most `size` of them, grouped per head in order. Without known (or as an
   * old coordinator) a head may span pages; with known (LIST VERSIONS rule B) pages are cut only between heads, and a head
   * whose known version is its version now is named unchanged (on the first page) instead of sent. A head whose whole list
   * is on the page carries its version (rule A).
   */
  private imagePage(
    heads: string[],
    offset: number,
    size: number,
    known: ReadonlyMap<string, string>,
  ): { products: { headId: string; images: unknown[]; version?: string }[]; next: number | undefined; unchanged: string[] } {
    const listed = heads.filter((head) => !this.unknownHeads.has(head) && (this.lists.get(head) ?? []).length > 0);
    const versioned = this.listVersions && known.size > 0;
    const unchanged = versioned ? listed.filter((head) => known.get(head) === this.versionOf(head)) : [];
    const rows = listed.filter((head) => !unchanged.includes(head)).flatMap((head) => this.lists.get(head)!.map((image) => ({ head, image })));
    let end = Math.min(offset + size, rows.length);
    if (versioned) {
      end = offset;
      while (end < rows.length) {
        const n = this.lists.get(rows[end]!.head)!.length;
        if (end + n - offset > size) {
          if (end === offset) throw new Error('stub: a head larger than a page is not modelled');
          break;
        }
        end += n;
      }
    }
    const products: { headId: string; images: unknown[]; version?: string }[] = [];
    for (const { head, image } of rows.slice(offset, end)) {
      if (products.at(-1)?.headId !== head) products.push({ headId: head, images: [] });
      products.at(-1)!.images.push(this.sent(image));
    }
    if (this.listVersions) for (const p of products) if (p.images.length === this.lists.get(p.headId)!.length) p.version = this.versionOf(p.headId);
    return { products, next: end < rows.length ? end : undefined, unchanged: offset === 0 ? unchanged : [] };
  }

  private record(method: ApiMethod, path: string, heads: string[] = []): void {
    this.calls.push({ method, path, at: Date.now() - this.t0, heads });
  }

  private json(route: Route, body: unknown, status = 200, method?: ApiMethod): Promise<void> {
    const text = JSON.stringify(body);
    if (method !== undefined) this.bytes[method] = (this.bytes[method] ?? 0) + Buffer.byteLength(text);
    return route.fulfill({ status, contentType: 'application/json', body: text });
  }

  private async answer(route: Route): Promise<void> {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    const method: ApiMethod =
      path === '/api/auth/devices'
        ? 'Enrol'
        : ((['Status', 'Delta', 'Push', 'GetProducts', 'GetProductImages'] as const).find((m) => path.endsWith(`/${m}`)) ?? 'other');
    const heads =
      method === 'GetProducts'
        ? ((body.refs as { headId?: string }[] | undefined) ?? []).flatMap((r) => (r.headId === undefined ? [] : [r.headId]))
        : method === 'GetProductImages'
          ? ((body.headIds as string[] | undefined) ?? [])
          : [];
    this.record(method, path, heads);
    this.requestBytes[method] = (this.requestBytes[method] ?? 0) + Buffer.byteLength(route.request().postData() ?? '');
    if (!this.online) return route.abort('internetdisconnected');
    if (this.latencyMs > 0) await new Promise((resolve) => setTimeout(resolve, this.latencyMs));
    switch (method) {
      case 'Enrol':
        return this.json(route, { deviceId: DEVICE_ID, enrolledAt: new Date().toISOString() }, 201);
      case 'Status':
        return this.json(route, toJson(StatusResponseSchema, create(StatusResponseSchema, { cursor: `c${this.events.length}`, serverNowIso: instant(Date.now()), pendingReview: 0n })));
      case 'Delta': {
        const from = typeof body.cursor === 'string' && body.cursor !== '' ? Number(body.cursor.slice(1)) : 0;
        const limit = typeof body.limit === 'number' ? body.limit : 500;
        const page = this.events.slice(from, from + limit);
        const end = from + page.length;
        return this.json(route, { events: page, nextCursor: `c${end}`, hasMore: end < this.events.length });
      }
      case 'Push':
        return this.json(route, toJson(PushResponseSchema, create(PushResponseSchema, {})));
      case 'GetProducts': {
        const known = heads.filter((h) => !this.unknownHeads.has(h));
        const res = create(GetProductsResponseSchema, {
          products: known.map((h) => ({
            headId: h,
            requestedAs: [{ ref: { case: 'headId', value: h } }],
            title: { value: `Synthetic figure ${h.slice(-4)}` },
            manufacturer: { value: 'Synthetic Works' },
            scale: { value: '1/7' },
            kind: ProductKind.FIGURE,
            heightMm: 240,
            widthMm: 110,
            depthMm: 110,
          })),
          unresolved: heads.filter((h) => this.unknownHeads.has(h)).map((h) => ({ ref: { case: 'headId', value: h } })),
        });
        return this.json(route, toJson(GetProductsResponseSchema, res));
      }
      case 'GetProductImages': {
        const size = typeof body.pageSize === 'number' && body.pageSize > 0 ? Math.min(body.pageSize, 200) : 50;
        const offset = typeof body.pageToken === 'string' && body.pageToken !== '' ? Number(body.pageToken) : 0;
        const asked = (body.known as { headId: string; version: string }[] | undefined) ?? [];
        this.answered.known += asked.length;
        const known = new Map(this.listVersions ? asked.map((k) => [k.headId, k.version]) : []);
        const { products, next, unchanged } = this.imagePage(heads, offset, size, known);
        this.answered.unchanged.push(...unchanged);
        this.answered.sent.push(...products.map((p) => p.headId));
        // built by the contract's schema, so the app parses what a coordinator would send
        const res = create(GetProductImagesResponseSchema, { products: products as never, nextPageToken: next === undefined ? '' : String(next), unchangedHeadIds: unchanged });
        return this.json(route, toJson(GetProductImagesResponseSchema, res), 200, 'GetProductImages');
      }
      default:
        return this.json(route, { code: 'unimplemented', message: 'not stubbed' }, 404);
    }
  }
}

/** What the page measured since its navigation began. */
export interface PageMeasure {
  /** ms from navigation start to the first [data-figure-id] in the DOM; null when none came. */
  firstFigureMs: number | null;
  frames: number;
  barFrames: number;
  barLabels: string[];
  snapshotReads: number;
  /** ms from navigation start of each snapshot read. */
  readsAt: number[];
}

/** IMG-FRESH-PERSIST: what the page did with its image caches and the image channel, per cache name / message. */
export interface ImageMeasure {
  opens: Record<string, number>;
  puts: Record<string, number>;
  deletes: Record<string, number>;
  /** Messages posted on the image channel (src/hooks/imageAnswers.ts OWNED_SYNC_CHANNEL). */
  posts: Record<string, number>;
}

declare global {
  interface Window {
    __cold?: PageMeasure;
    __img?: ImageMeasure;
  }
}

/** Installed on every page of the context before the app's first script. */
function instrument(): void {
  const m: PageMeasure = { firstFigureMs: null, frames: 0, barFrames: 0, barLabels: [], snapshotReads: 0, readsAt: [] };
  window.__cold = m;
  // IMG-FRESH-PERSIST: every cache open, put and delete by cache name, and every message on the image channel
  const img: ImageMeasure = { opens: {}, puts: {}, deletes: {}, posts: {} };
  window.__img = img;
  const bump = (into: Record<string, number>, key: string): void => {
    into[key] = (into[key] ?? 0) + 1;
  };
  if (typeof CacheStorage !== 'undefined') {
    const openCache = CacheStorage.prototype.open;
    CacheStorage.prototype.open = async function (this: CacheStorage, name: string) {
      bump(img.opens, name);
      const cache = await openCache.call(this, name);
      const put = cache.put.bind(cache);
      const del = cache.delete.bind(cache);
      cache.put = (...a: Parameters<Cache['put']>) => {
        bump(img.puts, name);
        return put(...a);
      };
      cache.delete = async (...a: Parameters<Cache['delete']>) => {
        const gone = await del(...a);
        if (gone) bump(img.deletes, name);
        return gone;
      };
      return cache;
    };
  }
  const post = BroadcastChannel.prototype.postMessage;
  BroadcastChannel.prototype.postMessage = function (this: BroadcastChannel, message: unknown) {
    if (this.name === 'fc-owned-images') bump(img.posts, String(message));
    return post.call(this, message);
  };
  const look = (): void => {
    if (m.firstFigureMs === null && document.querySelector('[data-figure-id]') !== null) m.firstFigureMs = Math.round(performance.now());
  };
  new MutationObserver(look).observe(document, { childList: true, subtree: true });
  const frame = (): void => {
    m.frames++;
    const bar = document.querySelector('.catalogue-loadbar');
    if (bar !== null) {
      m.barFrames++;
      const label = bar.textContent ?? '';
      if (!m.barLabels.includes(label)) m.barLabels.push(label);
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  // readSnapshot (src/local/useLocal.ts) opens its facets, products and sync_meta reads in one synchronous run; no other
  // reader opens those three together, so each such run is one snapshot read.
  const open = IDBDatabase.prototype.transaction;
  let run: string[] = [];
  IDBDatabase.prototype.transaction = function (this: IDBDatabase, names: string | string[], mode?: IDBTransactionMode, ...rest: unknown[]) {
    const list = typeof names === 'string' ? [names] : [...names];
    if ((mode ?? 'readonly') === 'readonly' && list.length === 1) {
      if (run.length === 0) {
        queueMicrotask(() => {
          if (run.join(',').includes('facets,products,sync_meta')) {
            m.snapshotReads++;
            m.readsAt.push(Math.round(performance.now()));
          }
          run = [];
        });
      }
      run.push(list[0]!);
    }
    return (open as (...a: unknown[]) => IDBTransaction).call(this, names, mode, ...rest);
  } as typeof IDBDatabase.prototype.transaction;
}

export async function instrumentContext(context: BrowserContext): Promise<void> {
  await context.addInitScript(instrument);
}

/** Rows in the account's products store, and how many were fetched before `before` (ms). */
export async function productRows(page: Page, before = 0): Promise<{ rows: number; older: number }> {
  return page.evaluate(async (cut) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('fc-mobile');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      const rows = await new Promise<{ fetched_at: number }[]>((resolve, reject) => {
        const req = db.transaction('products', 'readonly').objectStore('products').getAll();
        req.onsuccess = () => resolve(req.result as { fetched_at: number }[]);
        req.onerror = () => reject(req.error);
      });
      return { rows: rows.length, older: rows.filter((r) => r.fetched_at < cut).length };
    } finally {
      db.close();
    }
  }, before);
}

/** Rewrite every stored card: `fetchedAgoMs` before now (each a little apart, as one load stores them), and/or its schema. */
export async function ageCards(page: Page, change: { fetchedAgoMs?: number; cardSchema?: number; drop?: boolean }): Promise<void> {
  await page.evaluate(async (c) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('fc-mobile');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('products', 'readwrite');
        const store = tx.objectStore('products');
        const req = store.openCursor();
        const now = Date.now();
        req.onsuccess = () => {
          const cur = req.result;
          if (cur === null) return;
          if (c.drop === true) cur.delete();
          else {
            const row = cur.value as { fetched_at: number; card_schema?: number };
            if (c.fetchedAgoMs !== undefined) row.fetched_at = now - c.fetchedAgoMs;
            if (c.cardSchema !== undefined) row.card_schema = c.cardSchema;
            cur.update(row);
          }
          cur.advance(1);
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }, change);
}

/** Sign in as E2E_SUB with the stub serving, and wait until the app holds every card the catalogue knows. */
export async function firstLoad(page: Page, stub: CoordinatorStub, timeoutMs = 120_000): Promise<void> {
  await seedSignedIn(page);
  const want = stub.heads.length - stub.unknownHeads.size;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const ready = await page
      .evaluate(async () => (await indexedDB.databases()).some((d) => d.name === 'fc-mobile'))
      .then((has) => (has ? productRows(page) : { rows: 0, older: 0 }))
      .catch(() => ({ rows: 0, older: 0 }));
    if (ready.rows >= want) return;
    if (Date.now() > deadline) throw new Error(`firstLoad: ${ready.rows} of ${want} cards after ${timeoutMs} ms`);
    await page.waitForTimeout(250);
  }
}

export interface ColdStartResult extends PageMeasure {
  status: number;
  delta: number;
  getProducts: number;
  getProductImages: number;
  /** Distinct heads GetProductImages asked for. */
  imageHeads: number;
  /** Heads GetProducts asked for, in calls. */
  productsAsked: number[];
  push: number;
  /** Each call as `method@ms`, in order. */
  timeline: string[];
  other: string[];
}

/** Open the app again in a new page of the same context (the old one closed), and measure `windowMs` from navigation. */
export async function coldStart(context: BrowserContext, previous: Page, stub: CoordinatorStub, windowMs = 15_000): Promise<{ page: Page; result: ColdStartResult }> {
  await previous.close();
  const page = await context.newPage();
  stub.mark();
  await page.goto('/');
  await page.waitForTimeout(Math.max(0, windowMs - 0));
  return { page, result: await measure(page, stub, windowMs) };
}

export async function measure(page: Page, stub: CoordinatorStub, windowMs = Infinity): Promise<ColdStartResult> {
  const m = (await page.evaluate(() => window.__cold!)) as PageMeasure;
  const within = stub.calls.filter((c) => c.at <= windowMs);
  return {
    ...m,
    status: within.filter((c) => c.method === 'Status').length,
    delta: within.filter((c) => c.method === 'Delta').length,
    getProducts: within.filter((c) => c.method === 'GetProducts').length,
    getProductImages: within.filter((c) => c.method === 'GetProductImages').length,
    imageHeads: new Set(within.filter((c) => c.method === 'GetProductImages').flatMap((c) => c.heads)).size,
    productsAsked: within.filter((c) => c.method === 'GetProducts').map((c) => c.heads.length),
    push: within.filter((c) => c.method === 'Push').length,
    timeline: within.filter((c) => c.method !== 'GetProductImages').map((c) => `${c.method}@${c.at}`),
    other: within.filter((c) => c.method === 'other').map((c) => c.path),
  };
}

/** One more sync pass now (the engine syncs on 'online'), resolved once its Status has been answered and `settleMs` passed. */
export async function nudgePass(page: Page, stub: CoordinatorStub, settleMs = 2_000): Promise<void> {
  const before = stub.count('Status');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  const deadline = Date.now() + 15_000;
  while (stub.count('Status') === before) {
    if (Date.now() > deadline) throw new Error('nudgePass: no Status within 15 s');
    await page.waitForTimeout(100);
  }
  await page.waitForTimeout(settleMs);
}

/** IMG-FRESH-PERSIST: resolved once no list call and no image fetch has come for `quietMs`, after at least one list call. */
export async function imagesSettled(page: Page, stub: CoordinatorStub, quietMs = 3_000, timeoutMs = 240_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let seen = '';
  let since = Date.now();
  for (;;) {
    const now = `${stub.count('GetProductImages')}/${stub.fetched.length}`;
    if (now !== seen) {
      seen = now;
      since = Date.now();
    } else if (stub.count('GetProductImages') > 0 && Date.now() - since >= quietMs) return;
    if (Date.now() > deadline) throw new Error(`imagesSettled: still busy after ${timeoutMs} ms (${now})`);
    await page.waitForTimeout(250);
  }
}

/** The record of the last completed image sync (src/media/keptImages.ts), aged to `agoMs` before now; false where there is none. */
export async function ageSyncRecord(page: Page, agoMs: number): Promise<boolean> {
  return page.evaluate(async (ago) => {
    const cache = await caches.open('fc-image-sync-v1');
    const key = new URL('/__fc/image-sync', location.href).href;
    const res = await cache.match(key);
    if (res === undefined) return false;
    const record = (await res.json()) as Record<string, unknown>;
    await cache.put(key, new Response(JSON.stringify({ ...record, completedAt: Date.now() - ago }), { headers: { 'Content-Type': 'application/json' } }));
    return true;
  }, agoMs);
}

/** The record's account rewritten (another account's record left behind). */
export async function foreignSyncRecord(page: Page): Promise<boolean> {
  return page.evaluate(async () => {
    const cache = await caches.open('fc-image-sync-v1');
    const key = new URL('/__fc/image-sync', location.href).href;
    const res = await cache.match(key);
    if (res === undefined) return false;
    await cache.put(key, new Response(JSON.stringify({ ...((await res.json()) as object), sub: 'someone-else' })));
    return true;
  });
}

/** IMG-LIST-VERSION: the kept lists: how many, the heads whose record carries a list version, and a digest of every body. */
export async function listState(page: Page): Promise<{ lists: number; versioned: string[]; bodies: string }> {
  return page.evaluate(async () => {
    const cache = await caches.open('fc-image-lists-v1');
    const versioned: string[] = [];
    const parts: string[] = [];
    for (const key of await cache.keys()) {
      const res = (await cache.match(key))!;
      const head = decodeURIComponent(new URL(key.url).pathname.slice('/__fc/image-list/'.length));
      if (res.headers.get('X-FC-List-Version') !== null) versioned.push(head);
      parts.push(`${head}\n${await res.text()}`);
    }
    parts.sort();
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(parts.join('\n\n'))));
    return { lists: parts.length, versioned: versioned.sort(), bodies: [...digest].map((b) => b.toString(16).padStart(2, '0')).join('') };
  });
}

/** IMG-LIST-VERSION: resolved once the page's sync told its end on the image channel (it writes the lists before it tells). */
export async function syncTold(page: Page, timeoutMs = 60_000): Promise<ImageMeasure['posts']> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const posts = (await imageMeasure(page)).posts;
    if (Object.keys(posts).length > 0) return posts;
    if (Date.now() > deadline) throw new Error(`syncTold: no sync told its end within ${timeoutMs} ms`);
    await page.waitForTimeout(250);
  }
}

export async function imageMeasure(page: Page): Promise<ImageMeasure> {
  return page.evaluate(() => JSON.parse(JSON.stringify(window.__img)) as ImageMeasure);
}

/** How many elements of the page draw an image from the public image address (an <img> src or a background). */
export async function drawnImages(page: Page): Promise<number> {
  return page.evaluate((base) => [...document.querySelectorAll('*')].filter((e) => (e.getAttribute('src') ?? '').startsWith(base) || (e.getAttribute('style') ?? '').includes(base)).length, MEDIA_BASE);
}

/** Where a withheld address stands on the device: recorded withheld, named by a kept list, drawn by the page. */
export async function withheldState(page: Page, address: string): Promise<{ recorded: boolean; listed: boolean; drawn: boolean }> {
  return page.evaluate(async (u) => {
    const tomb = await caches.open('fc-withheld-v1');
    const recorded = (await tomb.keys()).some((k) => decodeURIComponent(new URL(k.url).pathname).endsWith(u));
    const lists = await caches.open('fc-image-lists-v1');
    let listed = false;
    for (const k of await lists.keys()) if ((await (await lists.match(k))!.text()).includes(u)) listed = true;
    const drawn = [...document.querySelectorAll('*')].some((e) => (e.getAttribute('src') ?? '') === u || (e.getAttribute('style') ?? '').includes(u));
    return { recorded, listed, drawn };
  }, address);
}
