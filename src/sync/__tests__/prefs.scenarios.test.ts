// SC-MOBILE-PREFS PR-1: the outbox under the account preferences and photo picks.
// (a) Coalescing: a write to pref/theme, pref/case, pref/recents or photo/{head}/pick replaces that key's
//     PENDING singleton row in place; a frozen (IN_FLIGHT) batch is never touched, so a lost answer
//     replays byte for byte and is answered DUPLICATE (F4, mutant M4).
// (b) The push hold: pref/recents and pref/case go out once 30 s old, at page hide, or with a batch
//     that goes anyway (F8).
// F5: coalescing never makes a group, so no batch is past 100 (the server refuses past 200).
// Recents are private: every search term here is synthetic.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toBinary } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { PushRequestSchema, SyncOp, photoPickKey, ufFacetKey, type PushRequest, type SyncEvent } from '@figurecollecting/fc-api-contract';
import { setDiagIds } from '../../auth/diagIds';
import { PREF_HOLD_MS, type UserStore } from '../../storage/userStore';
import { inDiagIdsBuild } from '../../test/diagIdsBuild';
import { FakeCoordinator } from './fakeCoordinator';
import { DEVICE, FakeClock, HEAD, OTHER_DEVICE, PushOutcome, T0, freshDb, openStore, result, status } from './harness';
import { headOf, rig } from './engineSupport';

const TRACE_A = '0af7651916cd43dd8448eb211c80319c';
const TRACE_B = 'b7ad6b7169203331b7ad6b7169203331';
const applied = (events: SyncEvent[]) => ({ results: events.map((e) => result(e.facetKey, PushOutcome.APPLIED, e)) });
const pushOf = (clientId: string, events: Array<Partial<SyncEvent>>) => ({ clientId, events }) as unknown as PushRequest;

const LOOK = { pattern: 'ikea-klingsbo', ceiling_tenths_mm: 24384, clearance_tenths_mm: 254, wall: 'cream', wall_custom: '#d8d2c4', arrange: 'series-scale-name', show_estimated: false };
const look = (hex: string) => ({ ...LOOK, wall: 'custom', wall_custom: hex });
const searches = (...xs: string[]) => ({ searches: xs });
const pick = (c: string) => ({ derivative_id: c.repeat(64) });
const PICK = photoPickKey(HEAD[0]);

async function stored(clock = new FakeClock()) {
  const { db } = await freshDb();
  const store = await openStore(db, { clock });
  return { db, store, clock };
}

async function send(store: UserStore, opts: { flush?: boolean } = {}, max = 100) {
  const next = await store.nextBatch(max, opts);
  if (next.kind !== 'send') throw new Error(`expected a batch, got ${next.kind}`);
  return next.batch;
}

const rows = async (store: UserStore) => (await store.listOutbox()).map((e) => [e.id, e.facet_key, e.state, e.op]);

describe('(a) coalescing: one PENDING row per preference key', () => {
  it('a second theme write replaces the queued row in place: same id, the new value, a newer version, the first write time kept', async () => {
    const { store, clock } = await stored();
    const first = await store.writeFacet('pref/theme', { theme: 'light' });
    clock.advance(5_000);
    const second = await store.writeFacet('pref/theme', { theme: 'dark' });
    expect(second.outbox_id).toBe(first.outbox_id);
    expect(second.version > first.version).toBe(true);
    const outbox = await store.listOutbox();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ id: first.outbox_id, group: first.outbox_id, facet_key: 'pref/theme', state: 'PENDING', op: 'upsert', edit_version: second.version, created_at: T0, attempts: 0 });
    expect(JSON.parse(outbox[0].payload)).toMatchObject({ theme: 'dark' });
    const rec = (await store.getFacet('pref/theme'))!;
    expect(rec).toMatchObject({ pending_id: first.outbox_id, value: { version: second.version, op: 'upsert' } });
  });

  it('takes the basis current at the newer write', async () => {
    const { store } = await stored();
    await store.writeFacet('pref/recents', searches('synthetic one'));
    await store.apply([], { cursor: 'c7' });
    await store.writeFacet('pref/recents', searches('synthetic two', 'synthetic one'));
    const [row] = await store.listOutbox();
    expect(row.basis).toBe('c7');
  });

  it('a clear after a write is one DELETE row, and a write after a clear one UPSERT row', async () => {
    const { store } = await stored();
    await store.writeFacet('pref/recents', searches('synthetic one'));
    await store.writeFacet('pref/recents', null);
    expect(await rows(store)).toEqual([[1, 'pref/recents', 'PENDING', 'delete']]);
    expect((await store.listOutbox())[0].payload).toBe('');
    await store.writeFacet('pref/recents', searches('synthetic two'));
    expect(await rows(store)).toEqual([[1, 'pref/recents', 'PENDING', 'upsert']]);
  });

  it('coalesces each of the four families per key, and never across keys', async () => {
    const { store } = await stored();
    for (const hex of ['#000001', '#000002', '#000003']) await store.writeFacet('pref/case', look(hex));
    await store.writeFacet('pref/theme', { theme: 'light' });
    await store.writeFacet('pref/theme', { theme: 'system' });
    await store.writeFacet(PICK, pick('a'));
    await store.writeFacet(PICK, pick('b'));
    await store.writeFacet(photoPickKey(HEAD[1]), pick('c'));
    await store.writeFacet('pref/recents', searches('synthetic one'));
    await store.writeFacet('pref/recents', searches('synthetic two', 'synthetic one'));
    const outbox = await store.listOutbox();
    expect(outbox.map((e) => e.facet_key)).toEqual(['pref/case', 'pref/theme', PICK, photoPickKey(HEAD[1]), 'pref/recents']);
    expect(JSON.parse(outbox[0].payload).wall_custom).toBe('#000003');
    expect(JSON.parse(outbox[2].payload).derivative_id).toBe('b'.repeat(64));
  });

  it('leaves every other family one row per write (a note keeps its history in the outbox)', async () => {
    const { store } = await stored();
    await store.writeFacet(ufFacetKey(HEAD[0], 'note'), { note: 'one' });
    await store.writeFacet(ufFacetKey(HEAD[0], 'note'), { note: 'two' });
    expect((await store.listOutbox()).map((e) => e.facet_key)).toEqual([ufFacetKey(HEAD[0], 'note'), ufFacetKey(HEAD[0], 'note')]);
  });

  it('does not coalesce into a row that shares its group with another row', async () => {
    const { db, store } = await stored();
    const first = await store.writeFacet('pref/theme', { theme: 'light' });
    // a group of two whose first row is the theme's (no intent writes one today; the guard holds anyway)
    const [{ id: _id, ...row }] = await store.listOutbox();
    await db.add('outbox', { ...row, facet_key: ufFacetKey(HEAD[0], 'note'), payload: JSON.stringify({ note: 'x', edited_at: '2026-09-26T07:00:00.000-05:00', tz: 'UTC' }), group: first.outbox_id });
    const second = await store.writeFacet('pref/theme', { theme: 'dark' });
    expect(second.outbox_id).not.toBe(first.outbox_id);
    expect((await store.listOutbox()).filter((e) => e.facet_key === 'pref/theme')).toHaveLength(2);
  });

  it('does not coalesce into a row whose group is another row\'s', async () => {
    const { db, store } = await stored();
    const note = await store.writeFacet(ufFacetKey(HEAD[0], 'note'), { note: 'x' });
    const theme = await store.writeFacet('pref/theme', { theme: 'light' });
    const row = (await db.get('outbox', theme.outbox_id))!;
    await db.put('outbox', { ...row, group: note.outbox_id });
    const again = await store.writeFacet('pref/theme', { theme: 'dark' });
    expect(again.outbox_id).not.toBe(theme.outbox_id);
  });

  it('coalesces into a queued row stored without a group (a row from before groups) and never into another key\'s row', async () => {
    const { db, store } = await stored();
    const first = await store.writeFacet('pref/theme', { theme: 'light' });
    const { group: _g, ...groupless } = (await db.get('outbox', first.outbox_id))!;
    await db.put('outbox', groupless);
    expect((await store.writeFacet('pref/theme', { theme: 'dark' })).outbox_id).toBe(first.outbox_id);
    // a facet whose pending id names another key's row (never written so; the guard holds anyway)
    const rec = (await db.get('facets', ['user-a', 'pref/theme']))!;
    const other = await store.writeFacet('pref/case', LOOK);
    await db.put('facets', { ...rec, pending_id: other.outbox_id });
    expect((await store.writeFacet('pref/theme', { theme: 'system' })).outbox_id).not.toBe(other.outbox_id);
    expect(JSON.parse((await db.get('outbox', other.outbox_id))!.payload).pattern).toBe('ikea-klingsbo');
  });

  it('a multi-write intent never coalesces into a queued singleton: it is a new group of two, the queued row untouched', async () => {
    const { db, store } = await stored();
    const first = await store.writeFacet('pref/theme', { theme: 'light' });
    const before = (await db.get('outbox', first.outbox_id))!;
    // no intent writes two pref keys today; mutate is the path one would take
    type Mutate = (plan: () => Array<{ key: string; fields: Record<string, unknown> | null }>) => Promise<Array<{ outbox_id: number }>>;
    const mutate = (store as unknown as { mutate: Mutate }).mutate.bind(store);
    const out = await mutate(() => [
      { key: 'pref/theme', fields: { theme: 'dark' } },
      { key: 'pref/case', fields: LOOK },
    ]);
    expect(out.map((o) => o.outbox_id)).not.toContain(first.outbox_id);
    expect(await db.get('outbox', first.outbox_id)).toEqual(before);
    expect((await store.listOutbox()).filter((e) => e.group === out[0].outbox_id)).toHaveLength(2);
  });

  it('never coalesces into another account\'s row, even when a facet names it', async () => {
    const clock = new FakeClock();
    const { db } = await freshDb();
    const a = await openStore(db, { clock, sub: 'user-a' });
    const b = await openStore(db, { clock, sub: 'user-b', deviceId: OTHER_DEVICE });
    const ra = await a.writeFacet('pref/recents', searches('synthetic a'));
    await b.writeFacet('pref/recents', searches('synthetic b'));
    const rec = (await db.get('facets', ['user-b', 'pref/recents']))!;
    await db.put('facets', { ...rec, pending_id: ra.outbox_id });
    const rb = await b.writeFacet('pref/recents', searches('synthetic b2'));
    expect(rb.outbox_id).not.toBe(ra.outbox_id);
    const rowA = (await db.get('outbox', ra.outbox_id))!;
    expect(rowA.sub).toBe('user-a');
    expect(JSON.parse(rowA.payload).searches).toEqual(['synthetic a']);
  });

  it('a stale pending id (its row already answered) gets a new row', async () => {
    const { db, store } = await stored();
    const first = await store.writeFacet('pref/theme', { theme: 'light' });
    const row = (await db.get('outbox', first.outbox_id))!;
    await db.put('outbox', { ...row, state: 'APPLIED' });
    const again = await store.writeFacet('pref/theme', { theme: 'dark' });
    expect(again.outbox_id).not.toBe(first.outbox_id);
  });

});

describe('(a) coalescing and the Diagnostic ids switch', () => {
  inDiagIdsBuild();
  afterEach(() => {
    setDiagIds(true);
    localStorage.clear();
  });

  it('the row carries the newer action\'s origin_trace, and none once the switch is off', async () => {
    const { store } = await stored();
    await store.withAction(TRACE_A).writeFacet('pref/theme', { theme: 'light' });
    expect((await store.listOutbox())[0].origin_trace).toBe(TRACE_A);
    await store.withAction(TRACE_B).writeFacet('pref/theme', { theme: 'dark' });
    expect((await store.listOutbox())[0].origin_trace).toBe(TRACE_B);
    setDiagIds(false);
    await store.withAction(TRACE_A).writeFacet('pref/theme', { theme: 'system' });
    const outbox = await store.listOutbox();
    expect(outbox).toHaveLength(1);
    expect('origin_trace' in outbox[0]).toBe(false);
  });
});

describe('F4 coalescing never touches a frozen batch: a lost answer replays byte for byte (M4)', () => {
  it('a write after the batch froze goes to a new row, the retry is the same bytes, and the server answers DUPLICATE', async () => {
    const clock = new FakeClock();
    const server = new FakeCoordinator(clock.wall);
    const { store } = await stored(clock);
    await store.writeFacet('pref/theme', { theme: 'light' });
    await store.onStatus(status(T0), 0);
    const frozen = await send(store);
    const bytes = toBinary(PushRequestSchema, frozen.request);
    // the server applies it; the answer is lost
    server.fault('push', { kind: 'drop' });
    await expect(server.sync.push(frozen.request)).rejects.toThrow();
    // the user changes the theme meanwhile
    await store.writeFacet('pref/theme', { theme: 'dark' });
    expect(await rows(store)).toEqual([
      [1, 'pref/theme', 'IN_FLIGHT', 'upsert'],
      [2, 'pref/theme', 'PENDING', 'upsert'],
    ]);
    await store.writeFacet('pref/theme', { theme: 'system' });
    expect((await store.listOutbox()).map((e) => e.id)).toEqual([1, 2]);

    const retry = await send(store);
    expect(retry).toMatchObject({ clientId: frozen.clientId, retry: true });
    expect(toBinary(PushRequestSchema, retry.request)).toEqual(bytes);
    const replay = await server.sync.push(retry.request);
    expect(replay.results.map((r) => r.outcome)).toEqual([PushOutcome.DUPLICATE]);
    await store.recordPush(retry.clientId, replay);

    const next = await send(store);
    const answer = await server.sync.push(next.request);
    await store.recordPush(next.clientId, answer);
    expect(JSON.parse(server.facets.get('pref/theme')!.payload).theme).toBe('system');
    expect(JSON.parse((await store.getFacet('pref/theme'))!.value!.payload).theme).toBe('system');
    expect((await store.listOutbox()).map((e) => [e.state, e.outcome])).toEqual([
      ['APPLIED', 'DUPLICATE'],
      ['APPLIED', 'APPLIED'],
    ]);
  });
});

describe('F5 coalescing makes no group: every batch is 100 or fewer, and nothing wedges', () => {
  // ~260 IndexedDB writes: slow under a loaded machine, so the timeout is generous
  it('201 picks on 201 figures and 60 searches go in batches of at most 100, all applied', { timeout: 30_000 }, async () => {
    const clock = new FakeClock();
    const server = new FakeCoordinator(clock.wall);
    const { store } = await stored(clock);
    for (let i = 0; i < 201; i++) await store.writeFacet(photoPickKey(headOf(i)), pick((i % 16).toString(16)));
    for (let i = 0; i < 60; i++) await store.writeFacet('pref/recents', searches(`synthetic ${i}`));
    expect(await store.listOutbox()).toHaveLength(202);
    expect(new Set((await store.listOutbox()).map((e) => e.group)).size).toBe(202);
    await store.onStatus(status(T0), 0);
    const sizes: number[] = [];
    for (;;) {
      const next = await store.nextBatch(100, { flush: true });
      if (next.kind !== 'send') break;
      sizes.push(next.batch.request.events.length);
      await store.recordPush(next.batch.clientId, await server.sync.push(next.batch.request));
    }
    expect(sizes).toEqual([100, 100, 2]);
    expect((await store.listOutbox()).every((e) => e.state === 'APPLIED')).toBe(true);
  });

  it('the fake coordinator refuses a batch past 200, as the server does', async () => {
    const server = new FakeCoordinator(T0);
    const events = Array.from({ length: 201 }, (_, i) => ({ facetKey: photoPickKey(headOf(i)), version: `2026-09-26T12:00:00.000000Z#0000000000#${DEVICE}`, op: SyncOp.DELETE, payload: '', basis: '' }));
    const err = await server.sync.push(pushOf('big', events)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConnectError);
    expect((err as ConnectError).code).toBe(Code.InvalidArgument);
  });
});

describe('(b) the push hold: recents and the case look wait 30 s', () => {
  it('holds a recents write until it is 30 s old, then sends it', async () => {
    const { store, clock } = await stored();
    await store.writeFacet('pref/recents', searches('synthetic one'));
    await store.onStatus(status(T0), 0);
    expect(await store.nextBatch()).toEqual({ kind: 'held', until: T0 + PREF_HOLD_MS });
    clock.advance(PREF_HOLD_MS - 1);
    expect((await store.nextBatch()).kind).toBe('held');
    clock.advance(1);
    expect((await send(store)).request.events.map((e) => e.facetKey)).toEqual(['pref/recents']);
  });

  it('holds the case look the same way, and a colour drag is one event', async () => {
    const { store, clock } = await stored();
    for (let i = 0; i < 40; i++) {
      await store.writeFacet('pref/case', look(`#0000${i.toString(16).padStart(2, '0')}`));
      clock.advance(100);
    }
    await store.onStatus(status(T0), 0);
    expect((await store.nextBatch()).kind).toBe('held');
    clock.advance(PREF_HOLD_MS);
    const batch = await send(store);
    expect(batch.request.events).toHaveLength(1);
    expect(JSON.parse(batch.request.events[0].payload).wall_custom).toBe('#000027');
  });

  it('with two held rows, the older is due at its own 30 s and carries the younger with it', async () => {
    const { store, clock } = await stored();
    await store.writeFacet('pref/recents', searches('synthetic one'));
    clock.advance(10_000);
    await store.writeFacet('pref/case', LOOK);
    await store.onStatus(status(T0), 0);
    expect(await store.nextBatch()).toEqual({ kind: 'held', until: T0 + PREF_HOLD_MS });
    clock.advance(PREF_HOLD_MS - 10_000);
    expect((await send(store)).request.events.map((e) => e.facetKey)).toEqual(['pref/recents', 'pref/case']);
  });

  it('sends a held row at once on a flush (page hide)', async () => {
    const { store } = await stored();
    await store.writeFacet('pref/recents', searches('synthetic one'));
    await store.onStatus(status(T0), 0);
    expect((await send(store, { flush: true })).request.events.map((e) => e.facetKey)).toEqual(['pref/recents']);
  });

  it('sends a held row with a batch that goes anyway', async () => {
    const { store } = await stored();
    await store.writeFacet('pref/recents', searches('synthetic one'));
    await store.writeFacet(ufFacetKey(HEAD[0], 'note'), { note: 'x' });
    await store.onStatus(status(T0), 0);
    expect((await send(store)).request.events.map((e) => e.facetKey)).toEqual(['pref/recents', ufFacetKey(HEAD[0], 'note')]);
  });

  it('never holds the theme or a pick', async () => {
    const { store } = await stored();
    await store.writeFacet('pref/theme', { theme: 'light' });
    await store.writeFacet(PICK, pick('a'));
    await store.onStatus(status(T0), 0);
    expect((await send(store)).request.events.map((e) => e.facetKey)).toEqual(['pref/theme', PICK]);
  });

  it('measures the hold from the first unsent write: a stream of searches still goes every 30 s', async () => {
    const { store, clock } = await stored();
    await store.onStatus(status(T0), 0);
    let sent = 0;
    // a search every second for 65 s: due at 30 s, then 30 s after the first search the batch did not carry
    for (let s = 0; s < 65; s++) {
      await store.writeFacet('pref/recents', searches(`synthetic ${s}`));
      const next = await store.nextBatch();
      if (next.kind === 'send') {
        sent += next.batch.request.events.length;
        await store.recordPush(next.batch.clientId, applied(next.batch.request.events));
      }
      clock.advance(1_000);
    }
    expect(sent).toBe(2);
  });

  it('reads a row stamped in the future (the wall clock went back) as due', async () => {
    const { store, clock } = await stored(new FakeClock(T0 + 60_000));
    await store.writeFacet('pref/recents', searches('synthetic one'));
    clock.wall = T0;
    await store.onStatus(status(T0), 0);
    expect((await store.nextBatch()).kind).toBe('send');
  });

  it('a frozen batch is retried whatever the hold', async () => {
    const { store } = await stored();
    await store.writeFacet('pref/recents', searches('synthetic one'));
    await store.onStatus(status(T0), 0);
    const first = await send(store, { flush: true });
    const again = await send(store);
    expect(again).toMatchObject({ clientId: first.clientId, retry: true });
  });

  it('holdsHeld says whether a held row waits', async () => {
    const { store } = await stored();
    expect(await store.holdsHeld()).toBe(false);
    await store.writeFacet('pref/theme', { theme: 'light' });
    expect(await store.holdsHeld()).toBe(false);
    await store.writeFacet('pref/case', LOOK);
    expect(await store.holdsHeld()).toBe(true);
  });
});

describe('(b) the engine: a held row goes at 30 s or at page hide', () => {
  function env() {
    const win = new EventTarget();
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
    return { win, doc };
  }

  it('a pass pushes nothing held, and a timer for the rest of the hold pushes it', async () => {
    const r = await rig();
    await r.engine.write((s) => s.writeFacet('pref/recents', searches('synthetic one')));
    r.clock.advance(1_000);
    await r.engine.trigger('write');
    expect(r.server.count('push')).toBe(0);
    expect(r.timers.delays()).toContain(PREF_HOLD_MS - 1_000);
    r.clock.advance(PREF_HOLD_MS - 1_000);
    r.timers.fireAll();
    await vi.waitFor(() => expect(r.server.count('push')).toBe(1));
    expect(r.server.facets.has('pref/recents')).toBe(true);
    r.engine.stop();
  });

  it('page hide flushes a held row at once', async () => {
    const { win, doc } = env();
    const r = await rig({ deps: { window: win, document: doc } });
    r.engine.start();
    await vi.waitFor(() => expect(r.server.count('status')).toBe(1));
    await r.engine.write((s) => s.writeFacet('pref/case', LOOK));
    doc.visibilityState = 'hidden';
    doc.dispatchEvent(new Event('visibilitychange'));
    await vi.waitFor(() => expect(r.server.count('push')).toBe(1));
    expect(r.server.facets.has('pref/case')).toBe(true);
    r.engine.stop();
  });

  it('pagehide flushes too', async () => {
    const { win, doc } = env();
    const r = await rig({ deps: { window: win, document: doc } });
    r.engine.start();
    await vi.waitFor(() => expect(r.server.count('status')).toBe(1));
    await r.engine.write((s) => s.writeFacet('pref/recents', searches('synthetic one')));
    win.dispatchEvent(new Event('pagehide'));
    await vi.waitFor(() => expect(r.server.count('push')).toBe(1));
    r.engine.stop();
  });

  it('page hide with nothing held runs no pass', async () => {
    const { win, doc } = env();
    const r = await rig({ deps: { window: win, document: doc } });
    r.engine.start();
    await vi.waitFor(() => expect(r.server.count('status')).toBe(1));
    await vi.waitFor(() => expect(r.server.count('delta')).toBe(1));
    doc.visibilityState = 'hidden';
    doc.dispatchEvent(new Event('visibilitychange'));
    win.dispatchEvent(new Event('pagehide'));
    await new Promise((res) => setTimeout(res, 50));
    expect(r.server.count('status')).toBe(1);
    r.engine.stop();
  });

  it('page hide while the store cannot open does not throw', async () => {
    const { win, doc } = env();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const r = await rig({ deps: { window: win, document: doc, store: () => Promise.reject(new Error('signed out')) } });
    r.engine.start();
    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    doc.visibilityState = 'hidden';
    expect(() => doc.dispatchEvent(new Event('visibilitychange'))).not.toThrow();
    await new Promise((res) => setTimeout(res, 20));
    expect(r.server.count('push')).toBe(0);
    r.engine.stop();
    warn.mockRestore();
  });

  it('F8 50 searches in a minute online send at most 3 events; 50 offline send 1', async () => {
    const pushed = (r: { server: FakeCoordinator }) =>
      r.server.calls.filter((c) => c.rpc === 'push').reduce((n, c) => n + (c.request as PushRequest).events.length, 0);
    // online: a search every 1.2 s for a minute, each followed by the pass its write timer runs
    const on = await rig();
    for (let s = 0; s < 50; s++) {
      await on.engine.write((st) => st.writeFacet('pref/recents', searches(`synthetic ${s}`)));
      on.clock.advance(1_200);
      on.timers.pending.clear();
      await on.engine.trigger('write');
    }
    expect(pushed(on)).toBeGreaterThanOrEqual(1);
    expect(pushed(on)).toBeLessThanOrEqual(3);
    on.engine.stop();

    // offline: no pass reaches the server; back online, the 50 go as one event
    const off = await rig();
    off.server.fault('status', ...Array.from({ length: 50 }, () => ({ kind: 'throw' as const, error: new ConnectError('down', Code.Unavailable) })));
    for (let s = 0; s < 50; s++) {
      await off.engine.write((st) => st.writeFacet('pref/recents', searches(`synthetic ${s}`)));
      off.clock.advance(1_200);
      off.timers.pending.clear();
      await off.engine.trigger('write');
    }
    expect(pushed(off)).toBe(0);
    expect(await off.store.listOutbox()).toHaveLength(1);
    off.clock.advance(PREF_HOLD_MS);
    await off.engine.trigger('online');
    expect(pushed(off)).toBe(1);
    off.engine.stop();
  });
});

describe('F2 two devices on one account: the later preference wins on both, never merged', () => {
  it('converges two devices on the later recents list, with RETENTION erasing the replaced value in the feed', async () => {
    const clock = new FakeClock();
    const server = new FakeCoordinator(clock.wall);
    const a = await stored(clock);
    const { db: dbB } = await freshDb();
    const b = await openStore(dbB, { clock, deviceId: OTHER_DEVICE });
    const sync = async (store: UserStore) => {
      await store.onStatus(await server.sync.status({}), 0);
      for (;;) {
        const next = await store.nextBatch(100, { flush: true });
        if (next.kind !== 'send') break;
        await store.recordPush(next.batch.clientId, await server.sync.push(next.batch.request));
      }
      const page = await server.sync.delta({ cursor: (await store.getMeta()).cursor, limit: 500 });
      await store.apply(page.events, { cursor: page.nextCursor });
    };
    await a.store.writeFacet('pref/recents', searches('synthetic a1'));
    await sync(a.store);
    clock.advance(1_000);
    await b.writeFacet('pref/recents', searches('synthetic b1', 'synthetic x'));
    await sync(b);
    await sync(a.store);
    const shown = async (s: UserStore) => JSON.parse((await s.getFacet('pref/recents'))!.value!.payload).searches;
    expect(await shown(a.store)).toEqual(['synthetic b1', 'synthetic x']);
    expect(await shown(b)).toEqual(['synthetic b1', 'synthetic x']);
    expect((await a.store.getFacet('pref/recents'))!.overwritten).toBeNull();
    // RETENTION: the replaced list is an empty DELETE at its own seq; a fresh device replays to the latest
    const recents = server.feed.filter((r) => r.facetKey === 'pref/recents');
    expect(recents.map((r) => [r.op, r.payload === ''])).toEqual([
      [SyncOp.DELETE, true],
      [SyncOp.UPSERT, false],
    ]);
    const { db: dbC } = await freshDb();
    const c = await openStore(dbC, { clock, deviceId: '1'.repeat(32) });
    await sync(c);
    expect(await shown(c)).toEqual(['synthetic b1', 'synthetic x']);
  });

  it('the fake coordinator refuses an invalid preference payload as payload_invalid, as the server does', async () => {
    const server = new FakeCoordinator(T0);
    const version = `2026-09-26T12:00:00.000000Z#0000000000#${DEVICE}`;
    const answer = await server.sync.push(
      pushOf('bad', [
        { facetKey: 'pref/theme', version, op: SyncOp.UPSERT, payload: '"dark"', basis: '' },
        { facetKey: 'pref/recents', version, op: SyncOp.DELETE, payload: '[]', basis: '' },
        { facetKey: PICK, version, op: SyncOp.UPSERT, payload: JSON.stringify({ derivative_id: 'a'.repeat(64), edited_at: '2026-09-26T07:00:00-05:00', tz: 'UTC' }), basis: '' },
      ]),
    );
    expect(answer.results.map((r) => [r.outcome, r.reason.split(':')[0]])).toEqual([
      [PushOutcome.REJECTED, 'payload_invalid'],
      [PushOutcome.REJECTED, 'payload_invalid'],
      [PushOutcome.APPLIED, ''],
    ]);
  });
});
