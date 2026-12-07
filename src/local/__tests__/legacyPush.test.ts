// SC-MOBILE-PREFS PR-4 (A6, A7): the one-time push of what this device kept before the account kept it: the theme and
// case look (fc-theme, fc-case-prefs), the recent searches (fc-recent-searches) and the photo picks
// (fc-photo-choices-v1:<sub>). P3 (proved against coordinator ae75d28, ~/tmp/mobile-prefs/pr4/evidence/premise.log):
// minted at the FLOOR version 2026-11-21T00:00:00.000000Z#0000000000#<device>, so every real account event outranks
// it and the server answers STALE where the account holds any event, live or tombstoned.
// Every search term here is synthetic.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { ProductCardSchema, PushOutcome, PushResponseSchema, PushResultSchema, SyncOp, photoPickKey } from '@figurecollecting/fc-api-contract';
import { MEDIA_PUBLIC_BASE_URL } from '../../media/address';
import { PHOTO_CHOICES_KEY } from '../../media/photoChoice';
import { CASE_PREFS_KEY } from '../../components/display/casePrefs';
import { RECENT_SEARCHES_KEY } from '../recentSearches';
import { localSession, type LocalSession } from '../session';
import { FakeCoordinator, MAX_PUSH_EVENTS } from '../../sync/__tests__/fakeCoordinator';
import { FakeClock, OTHER_DEVICE } from '../../sync/__tests__/harness';
import { ManualTimeouts, ManualTimers, rig, seedCopies, uuid, type Rig } from '../../sync/__tests__/engineSupport';
import { openStore } from '../../sync/__tests__/harness';
import { IDBFactory } from 'fake-indexeddb';
import { LOCAL_DB_NAME, openLocalDb } from '../../storage/localDb';
import { SyncEngine } from '../../sync/engine';
import { LEGACY_FLOOR, readLegacy, runLegacyPush } from '../legacyPush';

/** The v3 layout as WK-06b created it (as src/storage/__tests__/localDbV4.test.ts seeds it), holding `rows`. */
async function seedV3(factory: IDBFactory, rows: unknown[]): Promise<void> {
  const open = factory.open(LOCAL_DB_NAME, 3);
  open.onupgradeneeded = () => {
    const db = open.result;
    const facets = db.createObjectStore('facets', { keyPath: ['sub', 'facet_key'] });
    facets.createIndex('by_head', ['sub', 'head_id']);
    facets.createIndex('by_occ', ['sub', 'occ_id']);
    facets.createIndex('by_tag', ['sub', 'tag_id']);
    const outbox = db.createObjectStore('outbox', { keyPath: 'id', autoIncrement: true });
    outbox.createIndex('by_sub', ['sub', 'id']);
    outbox.createIndex('by_sub_state', ['sub', 'state', 'id']);
    outbox.createIndex('by_sub_client', ['sub', 'client_id', 'batch_pos']);
    db.createObjectStore('products', { keyPath: ['sub', 'head_id'] });
    db.createObjectStore('sync_meta', { keyPath: 'sub' });
    db.createObjectStore('device_key', { keyPath: 'sub' });
    db.createObjectStore('auth');
    db.createObjectStore('legacy_pending', { autoIncrement: true });
  };
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  const tx = db.transaction(['facets'], 'readwrite');
  for (const f of rows) tx.objectStore('facets').put(f);
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

const SUB = 'user-a';
const id = (c: string) => c.repeat(64);
const at = (i: string) => `${MEDIA_PUBLIC_BASE_URL}/${i}`;
/** After the floor and every version below: the server's clock and this device's. */
const DECEMBER = Date.UTC(2026, 11, 6, 12);
const STAMP = { edited_at: '2026-12-01T10:00:00.000-06:00', tz: 'America/Chicago' };
const OLD = (n = 0) => `2026-11-30T10:00:0${n}.000000Z#0000000000#${OTHER_DEVICE}`;
const H = (n: number) => uuid(n, 'b');

type Pushed = { facetKey: string; op: number; payload: string; version: string };
const pushed = (server: FakeCoordinator): Pushed[] =>
  server.calls.filter((c) => c.rpc === 'push').flatMap((c) => (c.request as { events: Pushed[] }).events);
const pushedKeys = (server: FakeCoordinator) => pushed(server).map((e) => e.facetKey);

/** A device of `sub` whose engine runs the one-time push after each complete Delta. */
async function device(server: FakeCoordinator, clock: FakeClock, opts: { device?: string; sub?: string } = {}): Promise<Rig> {
  const r = await rig({ server, clock, ...(opts.device === undefined ? {} : { device: opts.device }), deps: { afterPull: (store) => runLegacyPush(store) } });
  return opts.sub === undefined ? r : { ...r, store: await openStore(r.db, { sub: opts.sub, clock }) };
}

/** The device's image caches belong to `sub` (SHOWC-U6a): only then are the kept recents that account's. */
const ownImages = (r: Rig, sub: string | null) => r.db.put('auth', { sub }, 'images');

function legacy(opts: { theme?: string; look?: Record<string, unknown>; recents?: unknown; picks?: Record<string, string>; sub?: string }): void {
  if (opts.theme !== undefined) localStorage.setItem('fc-theme', opts.theme);
  if (opts.look !== undefined) localStorage.setItem(CASE_PREFS_KEY, JSON.stringify(opts.look));
  if (opts.recents !== undefined) localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(opts.recents));
  if (opts.picks !== undefined) localStorage.setItem(PHOTO_CHOICES_KEY(opts.sub ?? SUB), JSON.stringify(opts.picks));
}

const up = (key: string, fields: Record<string, unknown>, version = OLD()) => ({ facetKey: key, version, op: SyncOp.UPSERT, payload: JSON.stringify({ ...fields, ...STAMP }) });
const tomb = (key: string, version = OLD()) => ({ facetKey: key, version, op: SyncOp.DELETE, payload: '' });

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  localSession.value = undefined;
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('A6 floor version', () => {
  it('every one-time event carries the floor version with this device\'s id, and the app\'s own edits never do', async () => {
    legacy({ theme: 'light', recents: ['synthetic one'], picks: { [H(1)]: at(id('a')) } });
    const clock = new FakeClock(DECEMBER);
    const server = new FakeCoordinator(clock.wall);
    const r = await device(server, clock);
    await ownImages(r, SUB);
    await r.engine.trigger('manual');
    const floor = `${LEGACY_FLOOR}#0000000000#${r.store.deviceId}`;
    expect(pushed(server).map((e) => [e.facetKey, e.version]).sort()).toEqual([
      [photoPickKey(H(1)), floor],
      ['pref/recents', floor],
      ['pref/theme', floor],
    ]);
    expect(LEGACY_FLOOR).toBe('2026-11-21T00:00:00.000000Z');
    r.engine.stop();
  });

  it('the payloads are the contract\'s: the theme, the searches, the pick\'s derivative_id (never an address)', async () => {
    legacy({ theme: 'system', recents: ['synthetic one', 'synthetic two'], picks: { [H(1)]: at(id('a')) } });
    const clock = new FakeClock(DECEMBER);
    const server = new FakeCoordinator(clock.wall);
    const r = await device(server, clock);
    await ownImages(r, SUB);
    await r.engine.trigger('manual');
    const byKey = new Map(pushed(server).map((e) => [e.facetKey, JSON.parse(e.payload) as Record<string, unknown>]));
    expect(byKey.get('pref/theme')?.theme).toBe('system');
    expect(byKey.get('pref/recents')?.searches).toEqual(['synthetic one', 'synthetic two']);
    expect(byKey.get(photoPickKey(H(1)))?.derivative_id).toBe(id('a'));
    expect(JSON.stringify([...byKey.values()])).not.toContain('https:');
    r.engine.stop();
  });
});

describe('A6 only keys with no account event, live or tombstoned', () => {
  it('a live theme and a tombstoned recents list on the account: neither is pushed; the look is', async () => {
    legacy({ theme: 'light', recents: ['synthetic one'], look: { showEstimated: true } });
    const clock = new FakeClock(DECEMBER);
    const server = new FakeCoordinator(clock.wall);
    server.write([up('pref/theme', { theme: 'system' }), tomb('pref/recents', OLD(1))]);
    const r = await device(server, clock);
    await ownImages(r, SUB);
    await r.engine.trigger('manual');
    expect(pushedKeys(server)).toEqual(['pref/case']);
    r.engine.stop();
  });

  it('picks: a figure any head of whose card holds an event (even a tombstone) is skipped; the card\'s head takes the rest', async () => {
    const [survivor, absorbed, other, plain] = [H(1), H(2), H(3), H(4)];
    legacy({ picks: { [absorbed]: at(id('a')), [other]: at(id('b')), [plain]: at(id('c')) } });
    const clock = new FakeClock(DECEMBER);
    const server = new FakeCoordinator(clock.wall);
    // other's card absorbed a head that holds a tombstone
    server.write([tomb(photoPickKey(H(5)))]);
    const r = await device(server, clock);
    await r.store.putProducts([
      create(ProductCardSchema, { headId: survivor, requestedAs: [{ ref: { case: 'headId', value: absorbed } }] }),
      create(ProductCardSchema, { headId: other, requestedAs: [{ ref: { case: 'headId', value: H(5) } }] }),
    ]);
    await r.engine.trigger('manual');
    expect(pushedKeys(server).sort()).toEqual([photoPickKey(plain), photoPickKey(survivor)].sort());
    r.engine.stop();
  });

  it('the theme and the look at the app default are not pushed (theme.ts writes fc-theme on every start)', async () => {
    legacy({ theme: 'dark', look: { tabOrder: ['view', 'info', 'refine'] } });
    const clock = new FakeClock(DECEMBER);
    const server = new FakeCoordinator(clock.wall);
    const r = await device(server, clock);
    await r.engine.trigger('manual');
    expect(pushedKeys(server)).toEqual([]);
    r.engine.stop();
  });
});

describe('A6 / F1 only after a complete Delta (M1)', () => {
  it('a Delta of three pages with the account\'s theme on page 3: the theme is never pushed over it', async () => {
    legacy({ theme: 'light' });
    const clock = new FakeClock(DECEMBER);
    const server = new FakeCoordinator(clock.wall);
    seedCopies(server, 520);
    server.write([up('pref/theme', { theme: 'system' })]);
    const r = await device(server, clock);
    await r.engine.trigger('manual');
    expect(server.calls.filter((c) => c.rpc === 'delta').length).toBeGreaterThanOrEqual(3);
    expect(pushedKeys(server)).toEqual([]);
    expect((await r.store.getFacet('pref/theme'))?.value?.version).toBe(OLD());
    r.engine.stop();
  }, 30_000);

  it('a Delta cut off at page 2 (offline): nothing is queued; the next complete one queues it', async () => {
    legacy({ theme: 'light' });
    const clock = new FakeClock(DECEMBER);
    const server = new FakeCoordinator(clock.wall);
    seedCopies(server, 300);
    const r = await device(server, clock);
    server.fault('delta', { kind: 'pass' }, { kind: 'throw', error: new ConnectError('down', Code.Unavailable) });
    await r.engine.trigger('manual');
    expect(await r.store.listOutbox()).toEqual([]);
    await r.engine.trigger('manual');
    expect(pushedKeys(server)).toEqual(['pref/theme']);
    r.engine.stop();
  }, 30_000);
});

describe('F7 never while a replay is owed (F4/N1: the old replica is not the account\'s list)', () => {
  it('replay_owed: nothing is queued and nothing is marked; after the replay, only keys the replay left empty go', async () => {
    legacy({ theme: 'light', recents: ['synthetic one'] });
    const clock = new FakeClock(DECEMBER);
    const server = new FakeCoordinator(clock.wall);
    server.write([up('pref/recents', { searches: ['synthetic account'] })]);
    const r = await device(server, clock);
    await ownImages(r, SUB);
    // a sign-out erased the recents row and owes a replay; the next pass's pull IS that replay
    await r.db.put('sync_meta', { ...(await r.store.getMeta()), replay_owed: true });
    expect(await runLegacyPush(r.store)).toBe(false);
    // the check is the store's own, in its transaction: a caller that skips the meta read still queues nothing
    expect(await r.store.enqueueLegacy(readLegacy(SUB)!)).toBeUndefined();
    expect((await r.store.getMeta()).legacy_push).toBeUndefined();
    expect(await r.store.listOutbox()).toEqual([]);
    await r.engine.trigger('manual');
    expect((await r.store.getMeta()).replay_owed).toBeUndefined();
    expect(pushedKeys(server)).toEqual(['pref/theme']);
    r.engine.stop();
  });
});

describe('A6 the owner rule (M2), F3', () => {
  it('recents go only to the account the device\'s images belong to: none when signed-out typing left them, none for another account', async () => {
    for (const owner of [null, 'user-b']) {
      localStorage.clear();
      legacy({ recents: ['synthetic signed-out'] });
      const clock = new FakeClock(DECEMBER);
      const server = new FakeCoordinator(clock.wall);
      const r = await device(server, clock);
      await ownImages(r, owner);
      await r.engine.trigger('manual');
      expect(pushedKeys(server)).toEqual([]);
      r.engine.stop();
    }
  });

  it('picks go to their own sub only; the theme and look to the FIRST account only (D2)', async () => {
    legacy({ theme: 'light', look: { showEstimated: true }, picks: { [H(1)]: at(id('a')) } });
    legacy({ picks: { [H(2)]: at(id('b')) }, sub: 'user-b' });
    const clock = new FakeClock(DECEMBER);
    const server = new FakeCoordinator(clock.wall);
    const a = await device(server, clock);
    await a.engine.trigger('manual');
    expect(pushedKeys(server).sort()).toEqual([photoPickKey(H(1)), 'pref/case', 'pref/theme'].sort());
    a.engine.stop();

    // user-b signs in on the same device (the same local database): its own picks, no theme or look (claimed by user-a)
    const storeB = await openStore(a.db, { sub: 'user-b', clock });
    expect(await runLegacyPush(storeB)).toBe(true);
    expect((await storeB.listOutbox()).map((e) => e.facet_key)).toEqual([photoPickKey(H(2))]);
    // user-a's legacy picks were never read for user-b
    expect((await storeB.listFacets()).map((f) => f.facet_key)).toEqual([photoPickKey(H(2))]);
  });

  it('a stale tab (another page changed the account) queues nothing', async () => {
    legacy({ theme: 'light' });
    const clock = new FakeClock(DECEMBER);
    const r = await device(new FakeCoordinator(clock.wall), clock);
    localSession.value = { sub: () => SUB, current: () => false } as unknown as LocalSession;
    expect(await runLegacyPush(r.store)).toBe(false);
    expect(await r.store.listOutbox()).toEqual([]);
    expect((await r.store.getMeta()).legacy_push).toBeUndefined();
    r.engine.stop();
  });
});

describe('A6 chunks (M3)', () => {
  it('250 legacy picks: one group each, every Push 100 or fewer, all reach the account', async () => {
    const heads = Array.from({ length: 250 }, (_, i) => H(i + 1));
    legacy({ picks: Object.fromEntries(heads.map((h) => [h, at(id('a'))])) });
    const clock = new FakeClock(DECEMBER);
    const server = new FakeCoordinator(clock.wall);
    const r = await device(server, clock);
    await r.engine.trigger('manual');
    for (let i = 0; i < 5 && (await r.store.listOutbox()).some((e) => e.state === 'PENDING'); i++) await r.engine.trigger('manual');
    const sizes = server.calls.filter((c) => c.rpc === 'push').map((c) => (c.request as { events: unknown[] }).events.length);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(100);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(MAX_PUSH_EVENTS);
    expect(heads.filter((h) => !server.facets.has(photoPickKey(h)))).toEqual([]);
    const rows = await r.store.listOutbox();
    expect(new Set(rows.map((e) => e.group)).size).toBe(rows.length);
    r.engine.stop();
  }, 30_000);
});

describe('A6 idempotent (F4): two tabs, a crash at every step', () => {
  it('two tabs at once queue the push once', async () => {
    legacy({ theme: 'light', picks: { [H(1)]: at(id('a')), [H(2)]: at(id('b')) } });
    const clock = new FakeClock(DECEMBER);
    const r = await device(new FakeCoordinator(clock.wall), clock);
    const tab2 = await openStore(r.db, { sub: SUB, clock });
    const ran = await Promise.all([runLegacyPush(r.store), runLegacyPush(tab2)]);
    expect(ran.filter(Boolean)).toHaveLength(1);
    expect((await r.store.listOutbox()).map((e) => e.facet_key).sort()).toEqual([photoPickKey(H(1)), photoPickKey(H(2)), 'pref/theme'].sort());
    expect(await runLegacyPush(tab2)).toBe(false);
    expect(await r.store.listOutbox()).toHaveLength(3);
    r.engine.stop();
  });

  it('once queued it never runs again: a pick an old build\'s tab keeps afterwards is not pushed', async () => {
    legacy({ picks: { [H(1)]: at(id('a')) } });
    const clock = new FakeClock(DECEMBER);
    const server = new FakeCoordinator(clock.wall);
    const r = await device(server, clock);
    await r.engine.trigger('manual');
    expect((await r.store.getMeta()).legacy_push?.done).toBe(true);
    legacy({ picks: { [H(9)]: at(id('b')) } });
    await r.engine.trigger('manual');
    expect(pushedKeys(server)).toEqual([photoPickKey(H(1))]);
    // the store's own check, in its transaction: a second tab that read the meta before the first queued
    expect(await r.store.enqueueLegacy(readLegacy(SUB)!)).toBeUndefined();
    expect(await r.store.listOutbox()).toHaveLength(1);
    r.engine.stop();
  });

  it('a write that fails half way (out of space) keeps nothing and marks nothing; the next run queues it all', async () => {
    legacy({ theme: 'light', picks: { [H(1)]: at(id('a')), [H(2)]: at(id('b')) } });
    const clock = new FakeClock(DECEMBER);
    const r = await device(new FakeCoordinator(clock.wall), clock);
    const add = IDBObjectStore.prototype.add;
    let n = 0;
    vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['add']>) {
      if (this.name === 'outbox' && ++n === 2) throw new DOMException('full', 'QuotaExceededError');
      return add.apply(this, args);
    });
    expect(await runLegacyPush(r.store)).toBe(false);
    expect(await r.store.listOutbox()).toEqual([]);
    expect((await r.store.listFacets()).filter((f) => f.value !== null)).toEqual([]);
    expect((await r.store.getMeta()).legacy_push).toBeUndefined();
    vi.restoreAllMocks();
    expect(await runLegacyPush(r.store)).toBe(true);
    expect(await r.store.listOutbox()).toHaveLength(3);
    r.engine.stop();
  });

  it('a crash after the answer and before the device record went: the next run removes it, and pushes nothing again', async () => {
    legacy({ picks: { [H(1)]: at(id('a')) } });
    const clock = new FakeClock(DECEMBER);
    const server = new FakeCoordinator(clock.wall);
    const r = await device(server, clock);
    const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('the page died here');
    });
    await r.engine.trigger('manual');
    expect(localStorage.getItem(PHOTO_CHOICES_KEY(SUB))).not.toBeNull();
    remove.mockRestore();
    await r.engine.trigger('manual');
    expect(localStorage.getItem(PHOTO_CHOICES_KEY(SUB))).toBeNull();
    expect(pushedKeys(server)).toEqual([photoPickKey(H(1))]);
    r.engine.stop();
  });
});

describe('A6 the device records go only once the push is answered', () => {
  it('the pick record and the recents list stay while the push is unanswered, and go after its answer', async () => {
    legacy({ recents: ['synthetic one'], picks: { [H(1)]: at(id('a')) } });
    const clock = new FakeClock(DECEMBER);
    const server = new FakeCoordinator(clock.wall);
    const r = await device(server, clock);
    await ownImages(r, SUB);
    server.fault('push', { kind: 'throw', error: new ConnectError('down', Code.Unavailable) });
    await r.engine.trigger('manual');
    // sent and unanswered: the batch is frozen (IN_FLIGHT) for its replay
    expect((await r.store.listOutbox()).map((e) => e.state)).toEqual(['IN_FLIGHT', 'IN_FLIGHT']);
    expect(await runLegacyPush(r.store)).toBe(false);
    expect(localStorage.getItem(PHOTO_CHOICES_KEY(SUB))).not.toBeNull();
    expect(localStorage.getItem(RECENT_SEARCHES_KEY)).not.toBeNull();
    await r.engine.trigger('manual');
    expect([...server.facets.keys()].sort()).toEqual([photoPickKey(H(1)), 'pref/recents'].sort());
    expect(localStorage.getItem(PHOTO_CHOICES_KEY(SUB))).toBeNull();
    expect(localStorage.getItem(RECENT_SEARCHES_KEY)).toBeNull();
    // the look and theme caches stay: pre-paint and older tabs read them
    r.engine.stop();
  });

  it('nothing queued (every key already held by the account): the pick record goes at once', async () => {
    legacy({ picks: { [H(1)]: at(id('a')) } });
    const clock = new FakeClock(DECEMBER);
    const server = new FakeCoordinator(clock.wall);
    server.write([up(photoPickKey(H(1)), { derivative_id: id('b') })]);
    const r = await device(server, clock);
    await r.engine.trigger('manual');
    expect(pushedKeys(server)).toEqual([]);
    expect(localStorage.getItem(PHOTO_CHOICES_KEY(SUB))).toBeNull();
    r.engine.stop();
  });
});

describe('PR-4 fix round 1 (challenger S1, S2, S3)', () => {
  it('S1 (P2c) a floor pick the server REJECTS keeps the device record: the value reached no account', async () => {
    legacy({ picks: { [H(1)]: at(id('a')) } });
    const clock = new FakeClock(DECEMBER);
    const server = new FakeCoordinator(clock.wall);
    (server.sync as { push: FakeCoordinator['sync']['push'] }).push = async (req) => {
      server.calls.push({ rpc: 'push', request: req, trace: undefined });
      const events = (req as { events: Pushed[] }).events;
      return create(PushResponseSchema, {
        results: events.map((e) => create(PushResultSchema, { facetKey: e.facetKey, outcome: PushOutcome.REJECTED, reason: 'payload_invalid', version: '' })),
      });
    };
    const r = await device(server, clock);
    await r.engine.trigger('manual');
    await r.engine.trigger('manual');
    expect((await r.store.listOutbox()).map((e) => e.state)).toEqual(['REJECTED']);
    expect(server.facets.has(photoPickKey(H(1)))).toBe(false);
    expect(localStorage.getItem(PHOTO_CHOICES_KEY(SUB))).not.toBeNull();
    expect((await r.store.getMeta()).legacy_push?.done).toBeUndefined();
    r.engine.stop();
  });

  it('S2 (P2a) a floor pick answered STALE (another device picked after this Delta) raises no "replaced by another device" notice', async () => {
    legacy({ picks: { [H(1)]: at(id('a')) } });
    const clock = new FakeClock(DECEMBER);
    const server = new FakeCoordinator(clock.wall);
    const r = await rig({
      server,
      clock,
      deps: {
        afterPull: async (store) => {
          const queued = await runLegacyPush(store);
          // the race the floor closes: an explicit pick on another device lands between this Delta and this push
          if (queued) server.write([up(photoPickKey(H(1)), { derivative_id: id('b') }, `2026-12-06T11:00:00.000000Z#0000000000#${OTHER_DEVICE}`)]);
          return queued;
        },
      },
    });
    await r.engine.trigger('manual');
    await r.engine.trigger('manual');
    expect(JSON.parse(server.facets.get(photoPickKey(H(1)))!.payload).derivative_id).toBe(id('b'));
    const rec = await r.store.getFacet(photoPickKey(H(1)));
    expect(JSON.parse(rec!.value!.payload).derivative_id).toBe(id('b'));
    expect(rec!.overwritten).toBeNull();
    expect(r.engine.state.value.overwritten).toBe(0);
    r.engine.stop();
  });

  it('S2: an explicit pick of this device replaced by another device\'s still raises the notice (the contract keeps it for picks)', async () => {
    const clock = new FakeClock(DECEMBER);
    const server = new FakeCoordinator(clock.wall);
    const r = await device(server, clock);
    await r.engine.write((s) => s.writeFacet(photoPickKey(H(1)), { derivative_id: id('a') }));
    await r.engine.trigger('manual');
    clock.advance(60_000);
    server.now = clock.wall;
    server.write([up(photoPickKey(H(1)), { derivative_id: id('b') }, `2026-12-06T12:01:00.000000Z#0000000000#${OTHER_DEVICE}`)]);
    await r.engine.trigger('manual');
    expect((await r.store.getFacet(photoPickKey(H(1))))!.overwritten).not.toBeNull();
    r.engine.stop();
  });

  it('S3 (Q11) the kept recents stay on the device when they were another account\'s, after the push is done', async () => {
    legacy({ recents: ['synthetic other account'], picks: { [H(1)]: at(id('a')) } });
    const clock = new FakeClock(DECEMBER);
    const server = new FakeCoordinator(clock.wall);
    const r = await device(server, clock);
    await ownImages(r, 'user-b');
    await r.engine.trigger('manual');
    expect((await r.store.getMeta()).legacy_push?.done).toBe(true);
    expect(localStorage.getItem(PHOTO_CHOICES_KEY(SUB))).toBeNull();
    expect(JSON.parse(localStorage.getItem(RECENT_SEARCHES_KEY)!)).toEqual(['synthetic other account']);
    expect(pushedKeys(server)).toEqual([photoPickKey(H(1))]);
    r.engine.stop();
  });
});

describe('F2 / M5 races', () => {
  it('M5: an explicit edit on another device after this one\'s Delta and before its push wins (floor, not a tick)', async () => {
    legacy({ theme: 'light' });
    const clock = new FakeClock(DECEMBER);
    const server = new FakeCoordinator(clock.wall);
    const other = await rig({ server, clock, device: OTHER_DEVICE });
    let raced = false;
    const r = await rig({
      server,
      clock,
      deps: {
        afterPull: async (store) => {
          if (raced) return runLegacyPush(store);
          raced = true;
          // the explicit edit lands on the account between this device's Delta and its one-time push
          await other.engine.write((s) => s.writeFacet('pref/theme', { theme: 'system' }));
          await other.engine.trigger('manual');
          // a minute later on both clocks: a value minted now would be the newer one
          clock.advance(60_000);
          server.now = clock.wall;
          return runLegacyPush(store);
        },
      },
    });
    await r.engine.trigger('manual');
    expect(JSON.parse(server.facets.get('pref/theme')!.payload).theme).toBe('system');
    await r.engine.trigger('manual');
    expect(JSON.parse((await r.store.getFacet('pref/theme'))!.value!.payload).theme).toBe('system');
    r.engine.stop();
    other.engine.stop();
  });

  it('two devices on their first sign-in with different themes converge on one value', async () => {
    const clock = new FakeClock(DECEMBER);
    const server = new FakeCoordinator(clock.wall);
    const x = await device(server, clock);
    const y = await device(server, clock, { device: OTHER_DEVICE });
    // both read an empty account and queue their own theme before either push is answered
    const down = { kind: 'throw' as const, error: new ConnectError('down', Code.Unavailable) };
    server.fault('push', down, down);
    localStorage.setItem('fc-theme', 'light');
    await x.engine.trigger('manual');
    localStorage.setItem('fc-theme', 'system');
    await y.engine.trigger('manual');
    expect(await x.store.listOutbox()).toHaveLength(1);
    expect(await y.store.listOutbox()).toHaveLength(1);
    await x.engine.trigger('manual');
    await y.engine.trigger('manual');
    await x.engine.trigger('manual');
    const themeOf = async (r: Rig) => JSON.parse((await r.store.getFacet('pref/theme'))!.value!.payload).theme as string;
    expect(await themeOf(x)).toBe(await themeOf(y));
    expect(JSON.parse(server.facets.get('pref/theme')!.payload).theme).toBe(await themeOf(x));
    x.engine.stop();
    y.engine.stop();
  });

  it('an explicit edit while a one-time value is still unsent replaces it in place: only the edit goes', async () => {
    legacy({ theme: 'light' });
    const clock = new FakeClock(DECEMBER);
    const server = new FakeCoordinator(clock.wall);
    const r = await device(server, clock);
    expect(await runLegacyPush(r.store)).toBe(true);
    await r.engine.write((s) => s.writeFacet('pref/theme', { theme: 'system' }));
    const rows = await r.store.listOutbox();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.edit_version.startsWith(LEGACY_FLOOR)).toBe(false);
    await r.engine.trigger('manual');
    expect(pushed(server).map((e) => JSON.parse(e.payload).theme)).toEqual(['system']);
    r.engine.stop();
  });

  it('a later explicit edit outranks a one-time value queued (and sent, unanswered) before it', async () => {
    legacy({ theme: 'light' });
    const clock = new FakeClock(DECEMBER);
    const server = new FakeCoordinator(clock.wall);
    const r = await device(server, clock);
    server.fault('push', { kind: 'throw', error: new ConnectError('down', Code.Unavailable) });
    await r.engine.trigger('manual');
    await r.engine.write((s) => s.writeFacet('pref/theme', { theme: 'system' }));
    await r.engine.trigger('manual');
    const sent = pushed(server).filter((e) => e.facetKey === 'pref/theme');
    expect(sent.at(-1)?.version.startsWith(LEGACY_FLOOR)).toBe(false);
    expect(JSON.parse(server.facets.get('pref/theme')!.payload).theme).toBe('system');
    expect((await r.store.listOutbox()).filter((e) => e.state === 'PENDING' || e.state === 'IN_FLIGHT')).toEqual([]);
    r.engine.stop();
  });
});

describe('F7 malformed or oversized legacy values (none throws; each is mapped, clamped or dropped)', () => {
  it.each([
    ['a theme that is not one', { theme: 'blue' }, []],
    ['recents that are not a list', { recents: { not: 'a list' } }, []],
    ['recents with a tab, a NUL, 300 characters and a lone surrogate', { recents: ['synthetic\tx', 'a\u0000b', 'x'.repeat(300), '\ud800', ' synthetic ok '] }, ['pref/recents']],
    ['a pick on a foreign base, an uppercase id and a bare id', { picks: { [H(1)]: `https://elsewhere.example/d/${id('a')}`, [H(2)]: at(id('A')), [H(3)]: id('a') } }, []],
    ['a pick under a head that is no uuid', { picks: { 'not-a-head': at(id('a')), [H(4)]: at(id('b')) } }, [photoPickKey(H(4))]],
    ['a ceiling of 0 and of 20 m, an uppercase colour', { look: { ceilingMm: 20_000, wall: 'custom', wallCustom: '#ABCDEF' } }, ['pref/case']],
  ])('%s', async (_name, record, keys) => {
    legacy(record as Parameters<typeof legacy>[0]);
    const clock = new FakeClock(DECEMBER);
    const server = new FakeCoordinator(clock.wall);
    const r = await device(server, clock);
    await ownImages(r, SUB);
    await r.engine.trigger('manual');
    expect(pushedKeys(server).sort()).toEqual([...keys].sort());
    for (const e of pushed(server)) {
      const body = JSON.parse(e.payload) as Record<string, unknown>;
      if (e.facetKey === 'pref/recents') expect(body.searches).toEqual(['synthetic ok']);
      if (e.facetKey === 'pref/case') {
        expect(body.ceiling_tenths_mm).toBeLessThanOrEqual(100_000);
        expect(JSON.stringify(body)).not.toMatch(/[A-F]{6}/);
      }
    }
    r.engine.stop();
  });

  it('readLegacy never throws on a damaged record', () => {
    localStorage.setItem(PHOTO_CHOICES_KEY(SUB), '{not json');
    localStorage.setItem(RECENT_SEARCHES_KEY, '[[[');
    localStorage.setItem(CASE_PREFS_KEY, 'null');
    expect(() => readLegacy(SUB)).not.toThrow();
    expect(readLegacy(SUB)).toEqual({ picks: new Map() });
  });
});

describe('F9 localStorage unavailable', () => {
  it('a storage that throws: nothing is queued and nothing is marked, so the next start tries again', async () => {
    legacy({ theme: 'light' });
    const clock = new FakeClock(DECEMBER);
    const r = await device(new FakeCoordinator(clock.wall), clock);
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    expect(await runLegacyPush(r.store)).toBe(false);
    expect((await r.store.getMeta()).legacy_push).toBeUndefined();
    get.mockRestore();
    expect(await runLegacyPush(r.store)).toBe(true);
    r.engine.stop();
  });
});

describe('M7 a row an old build stored, reindexed at v4', () => {
  it('an account pick a 0.7.0 build stored (no family) on another head of the card: the legacy pick is not pushed', async () => {
    const [survivor, absorbed, held] = [H(1), H(2), H(3)];
    legacy({ picks: { [absorbed]: at(id('a')) } });
    const clock = new FakeClock(DECEMBER);
    const server = new FakeCoordinator(clock.wall);
    // a v3 store as a 0.7.0 build left it: the pick row with no family and no head
    const factory = new IDBFactory();
    const value = { version: OLD(), op: 'upsert', payload: JSON.stringify({ derivative_id: id('c'), ...STAMP }) };
    await seedV3(factory, [{ sub: SUB, facet_key: photoPickKey(held), value, known: value, pending_id: null, overwritten: null }]);
    const db = await openLocalDb({ factory });
    const store = await openStore(db, { sub: SUB, clock });
    await store.putProducts([
      create(ProductCardSchema, { headId: survivor, requestedAs: [{ ref: { case: 'headId', value: absorbed } }, { ref: { case: 'headId', value: held } }] }),
    ]);
    const engine = new SyncEngine({
      store: async () => store,
      localDb: async () => db,
      sync: server.sync,
      catalog: server.catalog,
      clock,
      timers: new ManualTimers(),
      timeoutSignal: new ManualTimeouts().signal,
      random: () => 0.5,
      afterPull: (s) => runLegacyPush(s),
    });
    await engine.trigger('manual');
    expect(pushedKeys(server)).toEqual([]);
    engine.stop();
    db.close();
  });
});
