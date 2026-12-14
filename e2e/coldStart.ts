// APP-COLDSTART harness: a cold start of the app over a seeded per-account store and a stubbed coordinator, measured.
// No live call leaves the machine: every /api request is answered here, every other off-machine one by a stub page.
// One account holds `figures` owned copies of synthetic figures; the stub serves their Delta feed and cards.
// A scenario signs in, lets the app load everything once, ages the store's cards, then opens the app again in a new
// page (a new JS realm: every in-memory "done recently" marker is gone) and records, from that navigation:
//   - ms to the first figure in the DOM ([data-figure-id]);
//   - the Status, Delta, GetProducts and GetProductImages calls, with the refs each asked for;
//   - the animation frames that drew the catalogue load bar, and the bar's labels;
//   - the snapshot reads (readSnapshot: the facets, products and sync_meta reads opened together).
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
}

const instant = (ms: number): string => new Date(ms).toISOString().replace('Z', '000Z');

/** The coordinator, as far as a signed-in app's start and sync reach it. */
export class CoordinatorStub {
  readonly heads: string[];
  readonly unknownHeads: Set<string>;
  readonly calls: ApiCall[] = [];
  /** false: every /api call fails as a dropped network would. */
  online = true;
  private readonly events: JsonValue[];
  private readonly latencyMs: number;
  private t0 = Date.now();

  constructor(opts: StubOptions) {
    this.latencyMs = opts.latencyMs ?? 150;
    const total = opts.figures + (opts.unknown ?? 0);
    this.heads = Array.from({ length: total }, (_, i) => headOf(i));
    this.unknownHeads = new Set(this.heads.slice(opts.figures));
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

  /** Calls from now on are timed from now. */
  mark(): void {
    this.t0 = Date.now();
    this.calls.length = 0;
  }

  count(method: ApiMethod, withinMs = Infinity): number {
    return this.calls.filter((c) => c.method === method && c.at <= withinMs).length;
  }

  async install(context: BrowserContext): Promise<void> {
    await stubOffMachine(context);
    await context.route('**/api/**', (route) => this.answer(route));
  }

  private record(method: ApiMethod, path: string, heads: string[] = []): void {
    this.calls.push({ method, path, at: Date.now() - this.t0, heads });
  }

  private json(route: Route, body: unknown, status = 200): Promise<void> {
    return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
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
      case 'GetProductImages':
        return this.json(route, toJson(GetProductImagesResponseSchema, create(GetProductImagesResponseSchema, { products: heads.map((headId) => ({ headId })) })));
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

declare global {
  interface Window {
    __cold?: PageMeasure;
  }
}

/** Installed on every page of the context before the app's first script. */
function instrument(): void {
  const m: PageMeasure = { firstFigureMs: null, frames: 0, barFrames: 0, barLabels: [], snapshotReads: 0, readsAt: [] };
  window.__cold = m;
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
