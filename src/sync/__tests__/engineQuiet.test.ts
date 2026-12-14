// APP-COLDSTART U1 SC-CARDS-QUIET and U3 SC-PASS-QUIET (~/tmp/app-coldstart/DIAGNOSIS.md).
// U1: a card past its TTL is still shown and refreshed in the background: no load bar, at most one batch of 200 a pass,
// oldest first, each card's TTL jittered so they stop falling due together; a schema bump refreshes the same way; an
// unlabelled head the catalogue does not know is asked at most once an hour. Only MISSING cards show the bar, and a
// pull-to-refresh is unchanged.
// U3: `shownChanges`, which the whole-store snapshot follows, moves only when a pass changed what the screens read;
// `changes` still moves after every pass for the readers that retry on the next one.
import { Code, ConnectError } from '@connectrpc/connect';
import { SyncOp, occFacetKey, ufFacetKey } from '@figurecollecting/fc-api-contract';
import { describe, expect, it, vi } from 'vitest';
import { PushOutcome } from '@figurecollecting/fc-api-contract';
import { CARD_SCHEMA_VERSION } from '../../storage/records';
import type { UserStore } from '../../storage/userStore';
import type { ShownPeers } from '../shownPeers';
import { PRODUCT_BATCH, PRODUCT_TTL_JITTER_MS, PRODUCT_TTL_MS, SyncEngine, UNKNOWN_RETRY_MS, cardTtlMs, type CatalogCalls, type SyncState } from '../engine';
import { STAMP, headOf, occOf, rig, seedCopies, serverVersion, type Rig } from './engineSupport';
import { FakeCoordinator } from './fakeCoordinator';
import { FakeClock, T0, openStore } from './harness';

const HOUR = 60 * 60 * 1000;
/** Past every card's TTL, jitter included. */
const ALL_DUE = PRODUCT_TTL_MS + PRODUCT_TTL_JITTER_MS;

/** A rig of `n` held figures with their cards, after the first load; GetProducts notes what the engine said it was loading. */
async function loaded(n: number) {
  const clock = new FakeClock();
  const server = new FakeCoordinator(clock.wall);
  seedCopies(server, n);
  server.seedProducts(Array.from({ length: n }, (_, i) => headOf(i)));
  const seen: Array<{ heads: string[]; loading: SyncState['loading'] }> = [];
  const holder: { r?: Rig } = {};
  const catalog: CatalogCalls = {
    getProducts: (req, opts) => {
      seen.push({ heads: (req.refs ?? []).map((x) => (x.ref as { value: string }).value), loading: holder.r!.engine.state.value.loading });
      return server.catalog.getProducts(req, opts);
    },
  };
  const r = await rig({ server, clock, deps: { catalog } });
  holder.r = r;
  await r.engine.trigger('start');
  expect(seen.flatMap((s) => s.heads)).toHaveLength(n);
  seen.length = 0;
  return { r, seen };
}

/** Rewrite every stored card as fetched `ago` ms before now (head i a further i ms before), or under `schema`. */
async function rewrite(r: Rig, change: { ago?: number; schema?: number; at?: (head: string, i: number) => number }) {
  const rows = await r.store.listProducts();
  for (const [i, rec] of rows.entries()) {
    const fetched_at = change.at?.(rec.head_id, i) ?? (change.ago === undefined ? rec.fetched_at : r.clock.wallMs() - change.ago - i);
    await r.db.put('products', { ...rec, fetched_at, ...(change.schema === undefined ? {} : { card_schema: change.schema }) });
  }
}

describe('U1: a card past its TTL is refreshed quietly', () => {
  it('jitters each card\'s TTL by its head: in [24 h, 36 h), the same every time, spread so that cards fetched together do not fall due together', () => {
    expect(PRODUCT_TTL_JITTER_MS).toBe(12 * HOUR);
    const ttls = Array.from({ length: 1200 }, (_, i) => cardTtlMs(headOf(i)));
    for (const t of ttls) {
      expect(t).toBeGreaterThanOrEqual(PRODUCT_TTL_MS);
      expect(t).toBeLessThan(PRODUCT_TTL_MS + PRODUCT_TTL_JITTER_MS);
    }
    expect(cardTtlMs(headOf(5))).toBe(cardTtlMs(headOf(5)));
    // 25 h after one load, about 1 in 12 is due, never the lot
    const due = ttls.filter((t) => t <= 25 * HOUR).length;
    expect(due).toBeGreaterThan(1200 * 0.02);
    expect(due).toBeLessThan(1200 * 0.2);
    // every hour of the window gets some
    const hours = new Set(ttls.map((t) => Math.floor((t - PRODUCT_TTL_MS) / HOUR)));
    expect(hours.size).toBe(12);
  });

  it('a card is not due a moment before its own TTL and is due at it', async () => {
    const { r, seen } = await loaded(3);
    const ttl = cardTtlMs(headOf(1));
    await rewrite(r, { at: (h) => (h === headOf(1) ? r.clock.wallMs() - ttl + 1 : r.clock.wallMs()) });
    await r.engine.trigger('manual');
    expect(seen).toEqual([]);
    r.clock.advance(1);
    await r.engine.trigger('manual');
    expect(seen.map((s) => s.heads)).toEqual([[headOf(1)]]);
  });

  it('stale cards: no load bar, one batch of at most 200 in a pass, the oldest first', async () => {
    const { r, seen } = await loaded(450);
    // head i fetched ALL_DUE + i ms ago: the higher i, the older
    await rewrite(r, { at: (h) => r.clock.wallMs() - ALL_DUE - Number.parseInt(h.slice(-12), 16) });
    await r.engine.trigger('manual');
    expect(seen).toHaveLength(1);
    expect(seen[0]!.loading).toBeNull();
    expect(seen[0]!.heads).toHaveLength(PRODUCT_BATCH);
    expect([...seen[0]!.heads].sort()).toEqual(Array.from({ length: PRODUCT_BATCH }, (_, i) => headOf(449 - i)).sort());
    expect(r.engine.state.value.loading).toBeNull();
  });

  it('refreshes the whole set within ceil(N/200) passes, one quiet batch each, and then nothing', async () => {
    const n = 450;
    const { r, seen } = await loaded(n);
    await rewrite(r, { ago: ALL_DUE });
    const passes = Math.ceil(n / PRODUCT_BATCH);
    for (let p = 0; p < passes; p++) await r.engine.trigger('manual');
    expect(seen).toHaveLength(passes);
    expect(seen.every((s) => s.loading === null && s.heads.length <= PRODUCT_BATCH)).toBe(true);
    expect(new Set(seen.flatMap((s) => s.heads)).size).toBe(n);
    await r.engine.trigger('manual');
    expect(seen).toHaveLength(passes);
  });

  it('cards fetched in the same ms go by head id: the same batch on every device', async () => {
    const { r, seen } = await loaded(450);
    const at = r.clock.wallMs() - ALL_DUE;
    await rewrite(r, { at: () => at });
    await r.engine.trigger('manual');
    expect(seen[0]!.heads).toEqual(Array.from({ length: 450 }, (_, i) => headOf(i)).sort().slice(0, PRODUCT_BATCH));
  });

  it('a pull-to-refresh also loads a figure added since, with the rest', async () => {
    const { r, seen } = await loaded(3);
    r.server.write([{ facetKey: occFacetKey(occOf(500), 'head'), version: serverVersion(T0, 7000), op: SyncOp.UPSERT, payload: JSON.stringify({ head_id: headOf(500), ...STAMP }) }]);
    r.server.seedProducts([headOf(500)]);
    r.clock.advance(60_000);
    await r.engine.refreshCards();
    expect(seen.map((s) => s.loading)).toEqual([{ step: 'cards', done: 0, total: 4 }]);
    expect([...seen[0]!.heads].sort()).toEqual([headOf(0), headOf(1), headOf(2), headOf(500)].sort());
  });

  it('keeps a stale card readable until its refresh replaces it', async () => {
    const { r } = await loaded(450);
    await rewrite(r, { ago: ALL_DUE });
    await r.engine.trigger('manual');
    const rows = await r.store.listProducts();
    expect(rows).toHaveLength(450);
    expect(rows.filter((p) => r.clock.wallMs() - p.fetched_at >= ALL_DUE)).toHaveLength(450 - PRODUCT_BATCH);
  });

  it('missing cards show the bar and are all fetched; a stale batch follows, quietly', async () => {
    const { r, seen } = await loaded(260);
    await rewrite(r, { ago: ALL_DUE });
    // 250 new figures, no card yet (another device added them)
    r.server.write(
      Array.from({ length: 250 }, (_, i) => ({
        facetKey: occFacetKey(occOf(1000 + i), 'head'),
        version: serverVersion(T0, 5000 + i),
        op: SyncOp.UPSERT,
        payload: JSON.stringify({ head_id: headOf(1000 + i), ...STAMP }),
      })),
    );
    r.server.seedProducts(Array.from({ length: 250 }, (_, i) => headOf(1000 + i)));
    await r.engine.trigger('manual');
    expect(seen.map((s) => s.loading)).toEqual([{ step: 'cards', done: 0, total: 250 }, { step: 'cards', done: PRODUCT_BATCH, total: 250 }, null]);
    expect(seen.slice(0, 2).flatMap((s) => s.heads).sort()).toEqual(Array.from({ length: 250 }, (_, i) => headOf(1000 + i)).sort());
    expect(seen[2]!.heads).toHaveLength(PRODUCT_BATCH);
    expect(seen[2]!.heads.every((h) => Number.parseInt(h.slice(-12), 16) < 260)).toBe(true);
  });

  it('a card schema bump refreshes in the background: no bar, one batch a pass, older-schema cards first, the old card kept until replaced', async () => {
    const { r, seen } = await loaded(450);
    // fetched a minute ago under an older schema; head 3 is past its TTL at the current schema
    await rewrite(r, { schema: CARD_SCHEMA_VERSION - 1, ago: 60_000 });
    const current = (await r.store.getProduct(headOf(3)))!;
    await r.db.put('products', { ...current, card_schema: CARD_SCHEMA_VERSION, fetched_at: r.clock.wallMs() - ALL_DUE });
    await r.engine.trigger('manual');
    expect(seen).toHaveLength(1);
    expect(seen[0]!.loading).toBeNull();
    expect(seen[0]!.heads).toHaveLength(PRODUCT_BATCH);
    expect(seen[0]!.heads).not.toContain(headOf(3));
    const rows = await r.store.listProducts();
    expect(rows).toHaveLength(450);
    expect(rows.filter((p) => p.card_schema === CARD_SCHEMA_VERSION - 1)).toHaveLength(450 - 1 - PRODUCT_BATCH);
    await r.engine.trigger('manual');
    await r.engine.trigger('manual');
    expect(seen.flatMap((s) => s.heads)).toContain(headOf(3));
    expect((await r.store.listProducts()).every((p) => p.card_schema === CARD_SCHEMA_VERSION)).toBe(true);
  });

  it('a pull-to-refresh is unchanged: every card, in every batch, with the bar', async () => {
    const { r, seen } = await loaded(450);
    r.clock.advance(60_000);
    await r.engine.refreshCards();
    expect(seen.map((s) => s.loading)).toEqual([0, 1, 2].map((b) => ({ step: 'cards', done: b * PRODUCT_BATCH, total: 450 })));
    expect(new Set(seen.flatMap((s) => s.heads)).size).toBe(450);
  });
});

describe('U1: an unlabelled head the catalogue does not know backs off', () => {
  const UNKNOWN = 7;
  const asked = (r: Rig) => r.server.calls.filter((c) => c.rpc === 'getProducts').map((c) => (c.request as { refs: Array<{ ref: { value: string } }> }).refs.map((x) => x.ref.value));

  async function holding() {
    const r = await rig();
    r.server.write([
      { facetKey: occFacetKey(occOf(UNKNOWN), 'head'), version: serverVersion(T0 - 60_000, 1), op: SyncOp.UPSERT, payload: JSON.stringify({ head_id: headOf(UNKNOWN), ...STAMP }) },
      { facetKey: occFacetKey(occOf(UNKNOWN), 'status'), version: serverVersion(T0 - 60_000, 2), op: SyncOp.UPSERT, payload: JSON.stringify({ status: 'owned', ...STAMP }) },
    ]);
    await r.engine.trigger('start');
    expect(asked(r)).toEqual([[headOf(UNKNOWN)]]);
    return r;
  }

  it('is asked at most once an hour', async () => {
    expect(UNKNOWN_RETRY_MS).toBe(HOUR);
    const r = await holding();
    for (let p = 0; p < 5; p++) await r.engine.trigger('manual');
    expect(asked(r)).toHaveLength(1);
    r.clock.advance(HOUR - 1);
    await r.engine.trigger('manual');
    expect(asked(r)).toHaveLength(1);
    r.clock.advance(1);
    await r.engine.trigger('manual');
    expect(asked(r)).toEqual([[headOf(UNKNOWN)], [headOf(UNKNOWN)]]);
    await r.engine.trigger('manual');
    expect(asked(r)).toHaveLength(2);
  });

  it('its card lands on the first ask after the hour, and it is forgotten', async () => {
    const r = await holding();
    r.server.seedProducts([headOf(UNKNOWN)]);
    r.clock.advance(HOUR);
    await r.engine.trigger('manual');
    expect((await r.store.listProducts()).map((p) => p.head_id)).toEqual([headOf(UNKNOWN)]);
    expect((await r.store.getMeta()).unresolved).toEqual({});
  });

  it('a re-ask is quiet: no load bar for a head the catalogue said it did not know', async () => {
    const seenLoading: SyncState['loading'][] = [];
    const holder: { r?: Rig } = {};
    const r = await rig({
      deps: {
        catalog: {
          getProducts: (req, opts) => {
            seenLoading.push(holder.r!.engine.state.value.loading);
            return holder.r!.server.catalog.getProducts(req, opts);
          },
        },
      },
    });
    holder.r = r;
    r.server.write([{ facetKey: occFacetKey(occOf(UNKNOWN), 'head'), version: serverVersion(T0 - 60_000, 1), op: SyncOp.UPSERT, payload: JSON.stringify({ head_id: headOf(UNKNOWN), ...STAMP }) }]);
    await r.engine.trigger('start');
    r.clock.advance(HOUR);
    await r.engine.trigger('manual');
    expect(seenLoading).toEqual([{ step: 'cards', done: 0, total: 1 }, null]);
  });

  // Ross 10-18 (STALE-CONTENT): copies held before the server serves their cards. A launch asks once, so a card served
  // since the last session lands on the launch's first pass, not an hour later.
  it('a new launch asks it once at its first pass, quietly, then holds the hour', async () => {
    const r = await holding();
    r.server.seedProducts([headOf(UNKNOWN)]);
    const seenLoading: SyncState['loading'][] = [];
    const launch: SyncEngine = new SyncEngine({
      store: async () => r.store,
      sync: r.server.sync,
      catalog: { getProducts: (req, opts) => (seenLoading.push(launch.state.value.loading), r.server.catalog.getProducts(req, opts)) },
      clock: r.clock,
      timers: r.timers,
      timeoutSignal: r.timeouts.signal,
      random: () => 0.5,
    });
    await launch.trigger('start');
    expect(seenLoading).toEqual([null]);
    expect((await r.store.listProducts()).map((p) => p.head_id)).toEqual([headOf(UNKNOWN)]);
  });

  it('a new launch whose ask is unresolved again waits the hour from it', async () => {
    const r = await holding();
    const launch = new SyncEngine({ store: async () => r.store, sync: r.server.sync, catalog: r.server.catalog, clock: r.clock, timers: r.timers, timeoutSignal: r.timeouts.signal, random: () => 0.5 });
    await launch.trigger('start');
    for (let p = 0; p < 3; p++) await launch.trigger('manual');
    expect(asked(r)).toHaveLength(2);
    r.clock.advance(HOUR);
    await launch.trigger('manual');
    expect(asked(r)).toHaveLength(3);
  });

  it('forgets a head no longer held', async () => {
    const r = await holding();
    expect(Object.keys((await r.store.getMeta()).unresolved ?? {})).toEqual([headOf(UNKNOWN)]);
    r.server.write([{ facetKey: occFacetKey(occOf(UNKNOWN), 'head'), version: serverVersion(T0 + 60_000, 50), op: SyncOp.DELETE, payload: '' }]);
    await r.engine.trigger('manual');
    expect((await r.store.getMeta()).unresolved).toEqual({});
    expect(asked(r)).toHaveLength(1);
  });

  it('a labelled head keeps the 7 d memory', async () => {
    const r = await rig();
    r.server.write([{ facetKey: ufFacetKey(headOf(UNKNOWN), 'label'), version: serverVersion(T0 - 60_000, 1), op: SyncOp.UPSERT, payload: JSON.stringify({ name: 'Mine', ...STAMP }) }]);
    await r.engine.trigger('start');
    r.clock.advance(HOUR);
    await r.engine.trigger('manual');
    expect(asked(r)).toHaveLength(1);
  });
});

describe('U3: shownChanges moves only when a pass changed what the screens read', () => {
  async function settled() {
    const r = await rig();
    seedCopies(r.server, 3);
    r.server.seedProducts([headOf(0), headOf(1), headOf(2)]);
    await r.engine.trigger('start');
    return r;
  }

  it('an idle pass (nothing pulled, pushed or fetched) leaves it where it was', async () => {
    const r = await settled();
    const before = r.engine.shownChanges.value;
    await r.engine.trigger('poll');
    await r.engine.trigger('poll');
    expect(r.server.count('status')).toBe(3);
    expect(r.engine.shownChanges.value).toBe(before);
  });

  // One document: nobody else wrote the store since it was read at the launch. Another open document's writes are told by
  // it over the peers channel (the cross-document tests below).
  it('a cold start whose pass finds no change does not move it (the only document, on a store already in sync)', async () => {
    const r = await settled();
    const next = new SyncEngine({ store: async () => r.store, sync: r.server.sync, catalog: r.server.catalog, clock: r.clock, timers: r.timers, timeoutSignal: r.timeouts.signal, random: () => 0.5 });
    await next.trigger('start');
    expect(next.shownChanges.value).toBe(0);
    // the readers that retry on the next pass still hear it
    expect(next.changes.value).toBe(1);
  });

  it('changes still moves after every pass, idle ones included; a write and a dismissal move both', async () => {
    const r = await settled();
    const [changes, shown] = [r.engine.changes.value, r.engine.shownChanges.value];
    await r.engine.trigger('poll');
    expect([r.engine.changes.value, r.engine.shownChanges.value]).toEqual([changes + 1, shown]);
    await r.engine.write((store) => store.writeFacet(ufFacetKey(headOf(0), 'note'), { note: 'w' }));
    expect([r.engine.changes.value, r.engine.shownChanges.value]).toEqual([changes + 2, shown + 1]);
    await r.engine.dismissRejected();
    expect([r.engine.changes.value, r.engine.shownChanges.value]).toEqual([changes + 3, shown + 2]);
  });

  it('a held pass (the session still loading, or sign in to sync) moves changes only: the paused phase re-keys the snapshot', async () => {
    let held = true;
    const r = await rig({ deps: { blocked: () => held } });
    await r.engine.trigger('start');
    expect(r.engine.state.value.phase).toBe('paused');
    expect([r.engine.changes.value, r.engine.shownChanges.value]).toEqual([1, 0]);
    held = false;
    await r.engine.trigger('auth');
    expect(r.engine.shownChanges.value).toBe(0);
  });

  // The screens read through the same store: while it will not open (the device not enrolled yet, no server) their read fails
  // too, and each pass is their retry; the first pass that opens it is the one that lets them read it.
  it('a pass whose store will not open moves it, and so does the first that opens it after; then idle passes do not', async () => {
    const r = await settled();
    let open = false;
    const engine = new SyncEngine({
      store: async () => {
        if (!open) throw new Error('this device is not enrolled yet');
        return r.store;
      },
      sync: r.server.sync,
      catalog: r.server.catalog,
      clock: r.clock,
      timers: r.timers,
      timeoutSignal: r.timeouts.signal,
      random: () => 0.5,
    });
    await engine.trigger('start');
    await engine.trigger('retry');
    expect(engine.shownChanges.value).toBe(2);
    open = true;
    await engine.trigger('retry');
    expect(engine.shownChanges.value).toBe(3);
    await engine.trigger('poll');
    expect(engine.shownChanges.value).toBe(3);
  });

  it('a held pass whose store will not open moves it, and the first held pass that opens it after', async () => {
    let open = false;
    const r = await rig();
    const engine = new SyncEngine({
      store: async () => {
        if (!open) throw new Error('signed out');
        return r.store;
      },
      sync: r.server.sync,
      catalog: r.server.catalog,
      blocked: () => true,
      clock: r.clock,
      timers: r.timers,
      timeoutSignal: r.timeouts.signal,
    });
    await engine.trigger('start');
    expect(engine.shownChanges.value).toBe(1);
    open = true;
    await engine.trigger('auth');
    expect(engine.shownChanges.value).toBe(2);
    await engine.trigger('auth');
    expect(engine.shownChanges.value).toBe(2);
  });

  it('a pass that applies an event moves it exactly once', async () => {
    const r = await settled();
    const before = r.engine.shownChanges.value;
    r.server.write([{ facetKey: ufFacetKey(headOf(0), 'note'), version: serverVersion(T0, 900), op: SyncOp.UPSERT, payload: JSON.stringify({ note: 'n', ...STAMP }) }]);
    await r.engine.trigger('poll');
    expect(r.engine.shownChanges.value).toBe(before + 1);
  });

  it('a pass that puts cards moves it once', async () => {
    const r = await settled();
    r.clock.advance(ALL_DUE);
    const before = r.engine.shownChanges.value;
    await r.engine.trigger('poll');
    expect(r.server.count('getProducts')).toBe(2);
    expect(r.engine.shownChanges.value).toBe(before + 1);
  });

  it('a pass that pushes an edit moves it (the answer changes the outbox)', async () => {
    const r = await settled();
    await r.engine.write((store) => store.writeFacet(ufFacetKey(headOf(1), 'note'), { note: 'mine' }));
    const before = r.engine.shownChanges.value;
    await r.engine.trigger('write');
    expect(r.server.count('push')).toBe(1);
    expect(r.engine.shownChanges.value).toBe(before + 1);
  });

  // The stale flag is part of the snapshot's query key (src/local/useLocal.ts), so its flip re-reads the store once by
  // itself; moving `shownChanges` as well would read it twice.
  it('failed passes that turn the status stale and back leave it where it was: the stale flag re-keys the snapshot', async () => {
    const r = await settled();
    const before = r.engine.shownChanges.value;
    r.server.fault('status', { kind: 'throw', error: new ConnectError('down', Code.Unavailable) }, { kind: 'throw', error: new ConnectError('down', Code.Unavailable) });
    await r.engine.trigger('retry');
    expect(r.engine.state.value.reachability).toBe('unreachable');
    await r.engine.trigger('retry');
    await r.engine.trigger('retry');
    expect(r.engine.state.value.reachability).toBe('reachable');
    expect(r.engine.shownChanges.value).toBe(before);
  });

  it('a Push that fails leaves it: the edit is shown waiting, as it was', async () => {
    const r = await settled();
    await r.engine.write((store) => store.writeFacet(ufFacetKey(headOf(2), 'note'), { note: 'mine' }));
    const before = r.engine.shownChanges.value;
    r.server.fault('push', { kind: 'throw', error: new ConnectError('bad', Code.Internal) });
    await r.engine.trigger('write');
    expect(r.engine.state.value.pending).toBe(1);
    expect(r.engine.shownChanges.value).toBe(before);
  });

  it('a pass that fails after it applied events still moves it', async () => {
    const r = await settled();
    const before = r.engine.shownChanges.value;
    r.server.write([{ facetKey: ufFacetKey(headOf(0), 'note'), version: serverVersion(T0, 901), op: SyncOp.UPSERT, payload: JSON.stringify({ note: 'n', ...STAMP }) }]);
    r.clock.advance(ALL_DUE);
    r.server.fault('getProducts', { kind: 'throw', error: new ConnectError('bad', Code.Internal) });
    await r.engine.trigger('poll');
    expect(r.engine.state.value.lastError).not.toBeNull();
    expect(r.engine.shownChanges.value).toBe(before + 1);
  });

  it('a pass that re-mints a REJECTED version_future edit moves it (the edit shows its new value)', async () => {
    const r = await settled();
    const real = r.store.onStatus.bind(r.store);
    vi.spyOn(r.store, 'onStatus').mockImplementationOnce(async (status, rtt) => ({ ...(await real(status, rtt)), reminted: 1 }));
    const before = r.engine.shownChanges.value;
    await r.engine.trigger('poll');
    expect(r.engine.shownChanges.value).toBe(before + 1);
    await r.engine.trigger('poll');
    expect(r.engine.shownChanges.value).toBe(before + 1);
  });

  it('a replay of the whole feed (a restored server: the cursor refused) moves it, though it applies nothing new', async () => {
    const r = await settled();
    const before = r.engine.shownChanges.value;
    r.server.fault('delta', { kind: 'throw', error: new ConnectError('unknown cursor', Code.InvalidArgument) });
    await r.engine.trigger('poll');
    expect(r.server.count('delta')).toBeGreaterThanOrEqual(3);
    expect(r.engine.shownChanges.value).toBe(before + 1);
  });
});

/** Open documents' peers over one in-memory channel: each post reaches every other listener, never the poster's own. */
function peerHub() {
  const listeners: Array<{ owner: number; heard: (sub: string) => void }> = [];
  const posts: Array<{ from: number; sub: string }> = [];
  let next = 0;
  const peers = (): ShownPeers => {
    const owner = ++next;
    return {
      post: (sub) => {
        posts.push({ from: owner, sub });
        for (const l of [...listeners]) if (l.owner !== owner) l.heard(sub);
      },
      listen: (heard) => {
        const entry = { owner, heard };
        listeners.push(entry);
        return () => void listeners.splice(listeners.indexOf(entry), 1);
      },
    };
  };
  return { peers, posts, listeners };
}

describe('B1: another open document (a second tab, the installed app beside a tab) shares the store', () => {
  /** Tab A and tab B, two engines over one store, each with its own peers on one hub; A after its first pass. */
  async function twoTabs(opts: { store?: () => Promise<UserStore> } = {}) {
    const hub = peerHub();
    const r = await rig({ deps: { peers: hub.peers(), ...(opts.store === undefined ? {} : { store: opts.store }) } });
    seedCopies(r.server, 3);
    r.server.seedProducts([headOf(0), headOf(1), headOf(2), headOf(3)]);
    await r.engine.trigger('start');
    const tabB = new SyncEngine({ store: async () => r.store, sync: r.server.sync, catalog: r.server.catalog, clock: r.clock, timers: r.timers, timeoutSignal: r.timeouts.signal, random: () => 0.5, peers: hub.peers() });
    await tabB.trigger('start');
    return { r, tabA: r.engine, tabB, hub };
  }

  const addFigure = (r: Rig, i: number, counter: number) =>
    r.server.write([
      { facetKey: occFacetKey(occOf(i), 'head'), version: serverVersion(T0, counter), op: SyncOp.UPSERT, payload: JSON.stringify({ head_id: headOf(i), ...STAMP }) },
      { facetKey: occFacetKey(occOf(i), 'status'), version: serverVersion(T0, counter + 1), op: SyncOp.UPSERT, payload: JSON.stringify({ status: 'owned', ...STAMP }) },
    ]);

  it("a figure tab B pulls moves tab A's shownChanges at once, though A's own passes apply nothing (CHAL1 P1)", async () => {
    const { r, tabA, tabB } = await twoTabs();
    const before = tabA.shownChanges.value;
    addFigure(r, 3, 9001);
    await tabB.trigger('poll');
    expect(tabA.shownChanges.value).toBe(before + 1);
    await tabA.trigger('poll');
    await tabA.trigger('visible');
    expect(tabA.shownChanges.value).toBe(before + 1);
  });

  it("tab B's write, its pushed answer and its card refresh each reach tab A", async () => {
    const { r, tabA, tabB } = await twoTabs();
    let before = tabA.shownChanges.value;
    await tabB.write((store) => store.writeFacet(ufFacetKey(headOf(0), 'note'), { note: 'from B' }));
    expect(tabA.shownChanges.value).toBe(before + 1);
    before = tabA.shownChanges.value;
    await tabB.trigger('write');
    expect(r.server.count('push')).toBe(1);
    expect(tabA.shownChanges.value).toBe(before + 1);
    before = tabA.shownChanges.value;
    r.clock.advance(ALL_DUE);
    await tabB.trigger('poll');
    expect(tabA.shownChanges.value).toBe(before + 1);
  });

  it('a heard change is not told on (no echo), and an idle pass tells nothing', async () => {
    const { r, tabA, tabB, hub } = await twoTabs();
    hub.posts.length = 0;
    addFigure(r, 3, 9101);
    await tabB.trigger('poll');
    expect(hub.posts).toHaveLength(1);
    await tabA.trigger('poll');
    await tabB.trigger('poll');
    expect(hub.posts).toHaveLength(1);
  });

  it("another account's change is not heard: an account switch in one tab, or a tab signed in as someone else", async () => {
    const { r, tabA, tabB, hub } = await twoTabs();
    const other = await openStore(r.db, { sub: 'user-b', clock: r.clock });
    const tabC = new SyncEngine({ store: async () => other, sync: r.server.sync, catalog: r.server.catalog, clock: r.clock, timers: r.timers, timeoutSignal: r.timeouts.signal, peers: hub.peers() });
    await tabC.write((store) => store.writeFacet(ufFacetKey(headOf(1), 'note'), { note: 'from user-b' }));
    expect(hub.posts.at(-1)!.sub).toBe('user-b');
    const [a, b] = [tabA.shownChanges.value, tabB.shownChanges.value];
    await tabC.write((store) => store.writeFacet(ufFacetKey(headOf(2), 'note'), { note: 'again' }));
    expect([tabA.shownChanges.value, tabB.shownChanges.value]).toEqual([a, b]);
    expect(tabC.shownChanges.value).toBe(2);
  });

  it('a tab that switched account hears its new account, not the old one', async () => {
    let current: UserStore | undefined;
    const { r, tabA, tabB } = await twoTabs({ store: async () => current! });
    current = r.store;
    await tabA.trigger('poll');
    const switched = await openStore(r.db, { sub: 'user-b', clock: r.clock });
    current = switched;
    await tabA.trigger('poll');
    const before = tabA.shownChanges.value;
    await tabB.write((store) => store.writeFacet(ufFacetKey(headOf(0), 'note'), { note: "user-a's" }));
    expect(tabA.shownChanges.value).toBe(before);
  });

  it('a tab signed out (no store opens) hears nothing, and hears its account again once it opens', async () => {
    let open = true;
    const holder: { r?: Rig } = {};
    const { r, tabA, tabB } = await twoTabs({
      store: async () => {
        if (!open) throw new Error('signed out');
        return holder.r!.store;
      },
    });
    holder.r = r;
    open = false;
    await tabA.trigger('poll');
    let before = tabA.shownChanges.value;
    await tabB.write((store) => store.writeFacet(ufFacetKey(headOf(0), 'note'), { note: 'while A is out' }));
    expect(tabA.shownChanges.value).toBe(before);
    open = true;
    await tabA.trigger('poll');
    before = tabA.shownChanges.value;
    await tabB.write((store) => store.writeFacet(ufFacetKey(headOf(0), 'note'), { note: 'A is back' }));
    expect(tabA.shownChanges.value).toBe(before + 1);
  });

  it('a stopped tab hears nothing', async () => {
    const { tabA, tabB, hub } = await twoTabs();
    const listening = hub.listeners.length;
    tabA.stop();
    expect(hub.listeners.length).toBe(listening - 1);
    const before = tabA.shownChanges.value;
    await tabB.write((store) => store.writeFacet(ufFacetKey(headOf(0), 'note'), { note: 'n' }));
    expect(tabA.shownChanges.value).toBe(before);
  });

  it('with no channel to hear other tabs on, every pass moves shownChanges, as before SC-PASS-QUIET (held passes too)', async () => {
    let held = false;
    const r = await rig({ deps: { everyPassShown: true, blocked: () => held } });
    seedCopies(r.server, 2);
    await r.engine.trigger('start');
    const before = r.engine.shownChanges.value;
    await r.engine.trigger('poll');
    await r.engine.trigger('poll');
    held = true;
    await r.engine.trigger('auth');
    expect(r.engine.shownChanges.value).toBe(before + 3);
  });

  // S2: with no channel heard, a change of what waits that another tab made is still seen by this tab's own counts.
  it("this tab's pass sees another tab's queued edit in the counts of what waits, even when its push fails", async () => {
    const r = await rig();
    seedCopies(r.server, 2);
    await r.engine.trigger('start');
    const tabB = new SyncEngine({ store: async () => r.store, sync: r.server.sync, catalog: r.server.catalog, clock: r.clock, timers: r.timers, timeoutSignal: r.timeouts.signal });
    await tabB.write((store) => store.writeFacet(ufFacetKey(headOf(0), 'note'), { note: 'from B' }));
    const before = r.engine.shownChanges.value;
    r.server.fault('push', { kind: 'throw', error: new ConnectError('bad', Code.Internal) });
    await r.engine.trigger('retry');
    expect(r.engine.state.value.pending).toBe(1);
    expect(r.engine.shownChanges.value).toBe(before + 1);
  });

  it("this tab's pass sees another tab's REJECTED edit in its counts", async () => {
    const r = await rig();
    seedCopies(r.server, 2);
    await r.engine.trigger('start');
    const real = r.server.sync.push;
    const push: typeof real = async (req, opts) => {
      const res = await real(req, opts);
      res.results[0]!.outcome = PushOutcome.REJECTED;
      res.results[0]!.reason = 'payload_invalid: test';
      return res;
    };
    const tabB = new SyncEngine({ store: async () => r.store, sync: { ...r.server.sync, push }, catalog: r.server.catalog, clock: r.clock, timers: r.timers, timeoutSignal: r.timeouts.signal });
    await r.store.writeFacet(ufFacetKey(headOf(0), 'note'), { note: 'refused' });
    // tab A counts it waiting; tab B sends it and it is refused; another edit then waits, so only the rejected list differs
    await r.engine.dismissRejected();
    expect(r.engine.state.value.pending).toBe(1);
    await tabB.trigger('write');
    expect(tabB.state.value.rejected).toHaveLength(1);
    await r.store.writeFacet(ufFacetKey(headOf(1), 'note'), { note: 'waiting' });
    const before = r.engine.shownChanges.value;
    r.server.fault('push', { kind: 'throw', error: new ConnectError('bad', Code.Internal) });
    await r.engine.trigger('retry');
    expect(r.engine.state.value.pending).toBe(1);
    expect(r.engine.state.value.rejected).toHaveLength(1);
    expect(r.engine.shownChanges.value).toBe(before + 1);
  });
});

describe('S1: held heads the catalogue no longer knows keep their cards and their back-off', () => {
  const asksFor = (seen: Array<{ heads: string[] }>, head: string) => seen.flat().filter((s) => s.heads.includes(head)).length;

  it('an unlabelled held head with an old card, answered unresolved, is asked at most once an hour (CHAL1 P2a)', async () => {
    const { r, seen } = await loaded(3);
    r.server.products.delete(headOf(1));
    r.clock.advance(ALL_DUE);
    await r.engine.trigger('poll');
    for (let k = 0; k < 5; k++) {
      r.clock.advance(60_000);
      await r.engine.trigger('poll');
    }
    expect(asksFor(seen, headOf(1))).toBe(1);
    expect((await r.store.getProduct(headOf(1)))?.head_id, 'its card is kept').toBe(headOf(1));
    r.clock.advance(UNKNOWN_RETRY_MS);
    await r.engine.trigger('poll');
    expect(asksFor(seen, headOf(1))).toBe(2);
  });

  it('200 such heads do not starve the other stale cards: every live card refreshes within the passes it needs (CHAL1 P2b)', async () => {
    const n = PRODUCT_BATCH + 50;
    const { r, seen } = await loaded(n);
    const gone = new Set(Array.from({ length: PRODUCT_BATCH }, (_, i) => headOf(i)));
    for (const h of gone) r.server.products.delete(h);
    await rewrite(r, { at: (h) => (gone.has(h) ? r.clock.wallMs() - ALL_DUE - 10 * HOUR : r.clock.wallMs() - ALL_DUE) });
    for (let k = 0; k < 10; k++) {
      r.clock.advance(60_000);
      await r.engine.trigger('poll');
    }
    const live = Array.from({ length: 50 }, (_, i) => headOf(PRODUCT_BATCH + i));
    const refreshed = (await r.store.listProducts()).filter((p) => live.includes(p.head_id) && r.clock.wallMs() - p.fetched_at < cardTtlMs(p.head_id));
    expect(refreshed).toHaveLength(50);
    expect(seen.every((s) => s.heads.length <= PRODUCT_BATCH)).toBe(true);
    // the lost heads were asked once, then held back for the hour
    expect(Math.max(...[...gone].map((h) => asksFor(seen, h)))).toBe(1);
  });

  it('a labelled held head with a card, answered unresolved, keeps the 7 d memory', async () => {
    const { r, seen } = await loaded(2);
    r.server.write([{ facetKey: ufFacetKey(headOf(0), 'label'), version: serverVersion(T0, 7100), op: SyncOp.UPSERT, payload: JSON.stringify({ name: 'Mine', ...STAMP }) }]);
    r.server.products.delete(headOf(0));
    r.clock.advance(ALL_DUE);
    await r.engine.trigger('poll');
    expect(asksFor(seen, headOf(0))).toBe(1);
    r.clock.advance(2 * UNKNOWN_RETRY_MS);
    await r.engine.trigger('poll');
    expect(asksFor(seen, headOf(0))).toBe(1);
  });
});
