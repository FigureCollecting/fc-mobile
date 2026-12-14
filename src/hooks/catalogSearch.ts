// Catalog-wide search in the client (WK-17 B2): CatalogService.SearchProducts, one search at a time.
// A query is sent in the spine's form (NFKC, then trimmed of Unicode White_Space; the spine takes 1
// to 256 code points) once typing pauses. The client's own minimum is 2 code points, or one Han,
// kana or Hangul character, so a single Latin letter is never sent. A newer query, going offline or
// disposing cancels the search in flight, and its late answer is never shown. Pages hold at most 50
// figures; next_page_token is followed on request, and ANY INVALID_ARGUMENT on a later page (the
// usual one is a stale token, TOKEN_EXPIRED_OR_REBASED; its ErrorInfo is not read) restarts once
// from page one. ADD-SEARCH: nothing fails silently any more. A catalog that cannot answer
// (unreachable, not served, too slow) says so ('unavailable'), a refused session asks for a sign-in
// ('signin'), on page one and on that restart alike; only a store that needs a reload hides the
// section (the app asks for the reload); any other error says the search failed.
import { Code, ConnectError } from '@connectrpc/connect';
import type { ProductCard, SearchProductsResponse } from '@figurecollecting/fc-api-contract';

export const CATALOG_DEBOUNCE_MS = 300;
/** The contract's cap on a page. */
export const CATALOG_PAGE_SIZE = 50;
/** The spine's bound on a query, in code points of its normalized form. */
export const CATALOG_QUERY_MAX = 256;
export const CATALOG_TIMEOUT_MS = 15_000;

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const EDGE_SPACE = /^\p{White_Space}+|\p{White_Space}+$/gu;
/** Codes that mean the catalog cannot answer now: the section says so. */
const UNAVAILABLE = new Set([Code.Unavailable, Code.Unimplemented, Code.DeadlineExceeded]);

/** The query as the spine reads it, or null when it is not one to send. */
export function catalogQuery(input: string): string | null {
  const q = input.normalize('NFKC').replace(EDGE_SPACE, '');
  const points = [...q].length;
  if (points > CATALOG_QUERY_MAX) return null;
  return points >= 2 || CJK.test(q) ? q : null;
}

export type CatalogView =
  | { kind: 'hidden'; reason: 'idle' | 'offline' | 'reload' }
  | { kind: 'searching'; query: string }
  | { kind: 'hits'; query: string; hits: ProductCard[]; more: boolean; loadingMore: boolean; moreFailed: boolean }
  | { kind: 'unavailable'; query: string }
  | { kind: 'signin'; query: string }
  | { kind: 'failed'; query: string };

export interface CatalogSearchDeps {
  search(req: { query: string; pageSize: number; pageToken: string }, opts: { signal: AbortSignal }): Promise<SearchProductsResponse>;
  timers?: { setTimeout(fn: () => void, ms: number): unknown; clearTimeout(id: unknown): void };
}

type Outcome = { ok: true; page: SearchProductsResponse } | { ok: false; code: Code };

const realTimers = { setTimeout: (fn: () => void, ms: number): unknown => setTimeout(fn, ms), clearTimeout: (id: unknown) => clearTimeout(id as number) };

/** At most a page's worth of the figures not already listed, each once. */
function fresh(have: readonly ProductCard[], cards: readonly ProductCard[]): ProductCard[] {
  const seen = new Set(have.map((c) => c.headId));
  const out: ProductCard[] = [];
  for (const c of cards) {
    if (out.length === CATALOG_PAGE_SIZE) break;
    if (seen.has(c.headId)) continue;
    seen.add(c.headId);
    out.push(c);
  }
  return out;
}

export class CatalogSearch {
  #view: CatalogView = { kind: 'hidden', reason: 'idle' };
  readonly #listeners = new Set<(view: CatalogView) => void>();
  readonly #deps: CatalogSearchDeps;
  readonly #timers: NonNullable<CatalogSearchDeps['timers']>;
  #key: string | undefined;
  #token = '';
  #debounce: unknown;
  #inFlight: { abort: AbortController; timeout: unknown } | undefined;
  #disposed = false;

  constructor(deps: CatalogSearchDeps) {
    this.#deps = deps;
    this.#timers = deps.timers ?? realTimers;
  }

  get view(): CatalogView {
    return this.#view;
  }

  subscribe(listener: (view: CatalogView) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** The text in the search field and whether the catalog can be reached. */
  set(input: string, online: boolean): void {
    if (this.#disposed) return;
    const query = catalogQuery(input);
    const key = `${online ? 1 : 0}${query ?? ''}`;
    if (key === this.#key) return;
    this.#key = key;
    this.#cancel();
    if (query === null) return this.#show({ kind: 'hidden', reason: 'idle' });
    if (!online) return this.#show({ kind: 'hidden', reason: 'offline' });
    this.#show({ kind: 'searching', query });
    this.#debounce = this.#timers.setTimeout(() => {
      this.#debounce = undefined;
      void this.#first(query);
    }, CATALOG_DEBOUNCE_MS);
  }

  /** The next page, when the last one said there are more. */
  more(): void {
    const v = this.#view;
    if (this.#disposed || v.kind !== 'hits' || !v.more || v.loadingMore) return;
    this.#show({ ...v, loadingMore: true, moreFailed: false });
    void this.#next(v.query);
  }

  /** Search again after a failure, or after the catalog was unavailable. */
  retry(): void {
    const v = this.#view;
    if (this.#disposed || (v.kind !== 'failed' && v.kind !== 'unavailable')) return;
    this.#show({ kind: 'searching', query: v.query });
    void this.#first(v.query);
  }

  dispose(): void {
    this.#disposed = true;
    this.#cancel();
    this.#listeners.clear();
  }

  async #first(query: string): Promise<void> {
    const got = await this.#fetch(query, '');
    if (got === undefined) return;
    if (!got.ok) return this.#failed(query, got.code);
    this.#page(query, [], got.page);
  }

  async #next(query: string): Promise<void> {
    const got = await this.#fetch(query, this.#token);
    if (got === undefined) return;
    const v = this.#view as Extract<CatalogView, { kind: 'hits' }>;
    if (got.ok) return this.#page(query, v.hits, got.page);
    if (got.code !== Code.InvalidArgument) return this.#show({ ...v, loadingMore: false, moreFailed: true });
    // Taken as a stale token (the spine's keyset was rebased): start again from page one.
    const restart = await this.#fetch(query, '');
    if (restart === undefined) return;
    if (!restart.ok) return this.#failed(query, restart.code);
    this.#page(query, [], restart.page);
  }

  #failed(query: string, code: Code): void {
    if (UNAVAILABLE.has(code)) return this.#show({ kind: 'unavailable', query });
    if (code === Code.Unauthenticated) return this.#show({ kind: 'signin', query });
    if (code === Code.FailedPrecondition) return this.#show({ kind: 'hidden', reason: 'reload' });
    this.#show({ kind: 'failed', query });
  }

  #page(query: string, have: ProductCard[], page: SearchProductsResponse): void {
    this.#token = page.nextPageToken;
    this.#show({ kind: 'hits', query, hits: [...have, ...fresh(have, page.products)], more: page.nextPageToken !== '', loadingMore: false, moreFailed: false });
  }

  /** One request; undefined when it was cancelled (a newer query, offline, disposed). */
  async #fetch(query: string, pageToken: string): Promise<Outcome | undefined> {
    const abort = new AbortController();
    const timeout = this.#timers.setTimeout(() => abort.abort(new ConnectError('catalog search timed out', Code.DeadlineExceeded)), CATALOG_TIMEOUT_MS);
    const mine = { abort, timeout };
    this.#inFlight = mine;
    let outcome: Outcome;
    try {
      outcome = { ok: true, page: await this.#deps.search({ query, pageSize: CATALOG_PAGE_SIZE, pageToken }, { signal: abort.signal }) };
    } catch (err) {
      outcome = { ok: false, code: ConnectError.from(err).code };
    }
    this.#timers.clearTimeout(timeout);
    if (this.#inFlight !== mine) return undefined;
    this.#inFlight = undefined;
    // Our own timeout aborted it: the catalog was too slow, which says it is unavailable.
    if (abort.signal.aborted) return { ok: false, code: Code.DeadlineExceeded };
    return outcome;
  }

  #cancel(): void {
    if (this.#debounce !== undefined) this.#timers.clearTimeout(this.#debounce);
    this.#debounce = undefined;
    const flight = this.#inFlight;
    this.#inFlight = undefined;
    if (flight === undefined) return;
    this.#timers.clearTimeout(flight.timeout);
    flight.abort.abort();
  }

  #show(view: CatalogView): void {
    this.#view = view;
    for (const l of this.#listeners) l(view);
  }
}
