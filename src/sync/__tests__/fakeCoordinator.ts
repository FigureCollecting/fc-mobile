// An in-memory coordinator.v1 SyncService and CatalogService for the engine tests, after the
// contract's server model: per-facet LWW on the bytewise version order, one feed transaction per
// Push whose last event carries commit_cursor (rule 7), receipts that answer a replayed client_id
// with the recorded outcomes (APPLIED as DUPLICATE), basis required, version_future past now + 5 min.
// 0.10.0 (SC-MOBILE-PREFS): at most 200 events a Push (INVALID_ARGUMENT, as service.ts MAX_BATCH); the
// account preferences and the photo pick checked against their shipped schemas (payload_invalid); and
// RETENTION: a replaced pref/theme, pref/case or pref/recents value becomes an empty DELETE at its own seq.
import { create } from '@bufbuild/protobuf';
import { Code, ConnectError, type CallOptions } from '@connectrpc/connect';
import {
  DeltaResponseSchema,
  GetProductsResponseSchema,
  MAX_FUTURE_SKEW_MS,
  ProductCardSchema,
  ProductRefSchema,
  PushOutcome,
  PushResponseSchema,
  PushResultSchema,
  StatusResponseSchema,
  SyncEventSchema,
  SyncOp,
  compareVersion,
  parseVersion,
  type DeltaResponse,
  type GetProductsResponse,
  type ProductCard,
  type PushRequest,
  type PushResponse,
  type PushResult,
  type StatusResponse,
  type SyncEvent,
} from '@figurecollecting/fc-api-contract';
import photoPick from '@figurecollecting/fc-api-contract/schemas/photo-pick.schema.json?raw';
import prefTheme from '@figurecollecting/fc-api-contract/schemas/pref-theme.schema.json?raw';
import prefCase from '@figurecollecting/fc-api-contract/schemas/pref-case.schema.json?raw';
import prefRecents from '@figurecollecting/fc-api-contract/schemas/pref-recents.schema.json?raw';
import { parseUserFacetKey } from '@figurecollecting/fc-api-contract';
import { kActionTrace } from '../../auth/trace';
import type { CatalogCalls, SyncCalls } from '../engine';
import { compileSchema, type Check } from '../schemaCheck';
import { iso } from './harness';

export const MAX_PUSH_EVENTS = 200;
const RETAINED_LATEST_ONLY = new Set(['pref/theme', 'pref/case', 'pref/recents']);
const CHECKED = new Map<string, Check>(
  Object.entries({ 'photo/pick': photoPick, 'pref/theme': prefTheme, 'pref/case': prefCase, 'pref/recents': prefRecents }).map(([family, text]) => [
    family,
    compileSchema(JSON.parse(text)),
  ]),
);

/** payload_invalid for a preference or pick event its schema refuses (validate.ts checkPayload), else ''. */
function payloadReason(e: Pick<SyncEvent, 'facetKey' | 'op' | 'payload'>): string {
  const check = CHECKED.get(parseUserFacetKey(e.facetKey)?.family ?? '');
  if (check === undefined) return '';
  if (e.op === SyncOp.DELETE) return e.payload === '' ? '' : 'payload_invalid: a DELETE carries no payload';
  let value: unknown;
  try {
    value = JSON.parse(e.payload);
  } catch {
    return 'payload_invalid: not JSON';
  }
  return check(value) === null ? '' : 'payload_invalid: the schema refuses it';
}

interface Stored {
  facetKey: string;
  version: string;
  op: SyncOp;
  payload: string;
}

interface FeedRow extends Stored {
  seq: number;
  commits: boolean;
}

type Rpc = 'status' | 'delta' | 'push' | 'getProducts';

/** What the next call of an rpc does instead of answering. */
export type Fault =
  /** Answer normally (a placeholder to fault a later call). */
  | { kind: 'pass' }
  | { kind: 'throw'; error: unknown }
  /** The server does the work, then the reply is lost (a dropped response). */
  | { kind: 'drop' }
  /** The call never answers until its signal aborts. */
  | { kind: 'hang' };

export interface CallLog {
  rpc: Rpc;
  request: unknown;
  /** The action trace the call was scoped to (kActionTrace), as the transport's interceptor would read it. */
  trace: string | undefined;
}

const encode = (seq: number): string => `c${seq}`;

function decode(cursor: string): number | undefined {
  if (cursor === '') return 0;
  const m = /^c(\d+)$/.exec(cursor);
  return m === null ? undefined : Number(m[1]);
}

const toEvent = (s: Stored, commitCursor = ''): SyncEvent =>
  create(SyncEventSchema, { facetKey: s.facetKey, version: s.version, op: s.op, payload: s.payload, commitCursor });

function aborted(signal: AbortSignal | undefined): Promise<never> {
  return new Promise((_, reject) => {
    const fail = () => reject(new ConnectError('the call was aborted', Code.Canceled));
    if (signal?.aborted) fail();
    signal?.addEventListener('abort', fail, { once: true });
  });
}

export class FakeCoordinator {
  /** Server wall clock (ms); every Status samples it. */
  now: number;
  readonly facets = new Map<string, Stored>();
  readonly feed: FeedRow[] = [];
  readonly receipts = new Map<string, { events: string; results: PushResult[] }>();
  readonly calls: CallLog[] = [];
  readonly products = new Map<string, ProductCard>();
  /** Redirects: a merged head id answers with its survivor's card. */
  readonly redirects = new Map<string, string>();
  private readonly faults = new Map<Rpc, Fault[]>();

  constructor(now: number) {
    this.now = now;
  }

  /** Queue a fault for the next call(s) of `rpc`, in order. */
  fault(rpc: Rpc, ...faults: Fault[]): void {
    this.faults.set(rpc, [...(this.faults.get(rpc) ?? []), ...faults]);
  }

  seedProducts(heads: string[]): void {
    for (const h of heads) {
      this.products.set(h, create(ProductCardSchema, { headId: h, requestedAs: [{ ref: { case: 'headId', value: h } }], title: { value: `Figure ${h.slice(0, 8)}`, asOf: iso(this.now) } }));
    }
  }

  /** A server transaction of its own (another device, the import): applied by LWW, one commit marker. */
  write(events: Stored[]): void {
    const rows: Stored[] = [];
    for (const e of events) if (this.lww(e)) rows.push(e);
    this.append(rows);
  }

  count(rpc: Rpc): number {
    return this.calls.filter((c) => c.rpc === rpc).length;
  }

  readonly sync: SyncCalls = {
    status: (req, opts) => this.call('status', req, opts, () => this.status()),
    delta: (req, opts) => this.call('delta', req, opts, () => this.delta(req.cursor ?? '', req.limit ?? 0)),
    push: (req, opts) => this.call('push', req, opts, () => this.push(req as PushRequest)),
  };

  readonly catalog: CatalogCalls = {
    getProducts: (req, opts) =>
      this.call('getProducts', req, opts, () => this.getProducts((req.refs ?? []).map((r) => (r.ref as { value: string }).value))),
  };

  private async call<T>(rpc: Rpc, request: unknown, opts: CallOptions | undefined, answer: () => T): Promise<T> {
    const signal = opts?.signal;
    this.calls.push({ rpc, request, trace: opts?.contextValues?.get(kActionTrace) });
    await Promise.resolve();
    const fault = this.faults.get(rpc)?.shift();
    if (fault?.kind === 'hang') return aborted(signal);
    if (fault?.kind === 'throw') throw fault.error;
    const out = answer();
    if (fault?.kind === 'drop') throw new ConnectError('connection reset after the server answered', Code.Unavailable);
    return out;
  }

  private status(): StatusResponse {
    return create(StatusResponseSchema, { cursor: encode(this.feed.at(-1)?.seq ?? 0), serverNowIso: iso(this.now), pendingReview: 0n });
  }

  private delta(cursor: string, limit: number): DeltaResponse {
    const after = decode(cursor);
    if (after === undefined || after > (this.feed.at(-1)?.seq ?? 0)) {
      throw new ConnectError('unreadable cursor: replay from an empty cursor', Code.InvalidArgument);
    }
    const size = limit === 0 ? 500 : limit;
    const rest = this.feed.filter((r) => r.seq > after);
    const page = rest.slice(0, size);
    return create(DeltaResponseSchema, {
      events: page.map((r) => toEvent(r, r.commits ? encode(r.seq) : '')),
      nextCursor: encode(page.at(-1)?.seq ?? after),
      hasMore: rest.length > page.length,
    });
  }

  private push(req: PushRequest): PushResponse {
    if (req.events.length > MAX_PUSH_EVENTS) throw new ConnectError(`a batch carries at most ${MAX_PUSH_EVENTS} events`, Code.InvalidArgument);
    // A batch's replay identity leaves origin_trace out, as the contract says (0.7.0) and the coordinator
    // does (C3): a resend under the same client_id that adds, changes or drops it is a replay, never
    // INVALID_ARGUMENT, so an app update or rollback cannot strand a batch sent before it.
    const fingerprint = JSON.stringify(req.events.map((e) => [e.facetKey, e.version, e.op, e.payload, e.basis ?? null]));
    const receipt = this.receipts.get(req.clientId);
    if (receipt !== undefined) {
      if (receipt.events !== fingerprint) throw new ConnectError('client_id was already used for a different batch', Code.InvalidArgument);
      return create(PushResponseSchema, {
        results: receipt.results.map((r) => {
          const current = this.facets.get(r.facetKey);
          return create(PushResultSchema, {
            facetKey: r.facetKey,
            outcome: r.outcome === PushOutcome.APPLIED ? PushOutcome.DUPLICATE : r.outcome,
            reason: r.reason,
            version: current?.version ?? '',
            ...(current === undefined ? {} : { current: toEvent(current) }),
          });
        }),
      });
    }
    const results: PushResult[] = [];
    const rows: Stored[] = [];
    const bound = this.now + MAX_FUTURE_SKEW_MS;
    for (const e of req.events) {
      const stored: Stored = { facetKey: e.facetKey, version: e.version, op: e.op, payload: e.payload };
      const at = parseVersion(e.version);
      let reason = '';
      if (at === undefined || at.deviceId === null) reason = 'version_malformed';
      else if (Number(at.micros / 1000n) > bound) reason = 'version_future';
      else reason = payloadReason(e);
      if (reason === '' && e.basis === undefined) reason = 'basis_missing';
      let outcome: PushOutcome;
      if (reason !== '') outcome = PushOutcome.REJECTED;
      else if (this.lww(stored)) {
        outcome = PushOutcome.APPLIED;
        rows.push(stored);
      } else outcome = PushOutcome.STALE;
      const current = this.facets.get(e.facetKey);
      results.push(
        create(PushResultSchema, {
          facetKey: e.facetKey,
          outcome,
          reason,
          version: current?.version ?? '',
          ...(current === undefined ? {} : { current: toEvent(current) }),
        }),
      );
    }
    this.append(rows);
    this.receipts.set(req.clientId, { events: fingerprint, results });
    return create(PushResponseSchema, { results });
  }

  private getProducts(heads: string[]): GetProductsResponse {
    if (heads.length > 200) throw new ConnectError('at most 200 refs per call', Code.InvalidArgument);
    const products: ProductCard[] = [];
    const unresolved = [];
    for (const h of heads) {
      const card = this.products.get(this.redirects.get(h) ?? h);
      if (card === undefined) unresolved.push({ ref: { case: 'headId' as const, value: h } });
      else
        products.push(
          create(ProductCardSchema, {
            ...card,
            requestedAs: [...card.requestedAs, ...(card.headId === h ? [] : [create(ProductRefSchema, { ref: { case: 'headId', value: h } })])],
          }),
        );
    }
    return create(GetProductsResponseSchema, { products, unresolved });
  }

  private lww(e: Stored): boolean {
    const held = this.facets.get(e.facetKey);
    if (held !== undefined && compareVersion(e.version, held.version) <= 0) return false;
    this.facets.set(e.facetKey, e);
    // RETENTION (0010): the replaced value is erased in place; its seq and commit marker stay.
    if (held?.op === SyncOp.UPSERT && RETAINED_LATEST_ONLY.has(e.facetKey)) {
      const row = this.feed.findLast((r) => r.facetKey === e.facetKey && r.version === held.version);
      if (row !== undefined) Object.assign(row, { op: SyncOp.DELETE, payload: '' });
    }
    return true;
  }

  private append(rows: Stored[]): void {
    let seq = this.feed.at(-1)?.seq ?? 0;
    rows.forEach((r, i) => this.feed.push({ ...r, seq: ++seq, commits: i === rows.length - 1 }));
  }
}
