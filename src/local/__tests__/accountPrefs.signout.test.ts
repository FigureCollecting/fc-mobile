// SC-MOBILE-PREFS PR-2 fix round 1: the recents across a sign-out, and the tests the challenger's surviving mutants
// asked for. Synthetic search terms only.
// B2 (C2): the same account signing out and in again on a device gets its real list back, so its next search never
//   pushes a short list over the account's. Until the replay, the list neither shows nor takes a search over nothing.
// S1 (C5): a recents erase that fails still runs the rest of the account clear.
// F3 (C6): B on the same device never sees, stores or pushes what A left in flight.
// S2: K-X3 (the read rule), K-X5 (a load older than a write is dropped), a failed write, a stale clear, two devices.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signal } from '@preact/signals';
import type { AuthStatus } from '../../auth/statusGate';
import { theme } from '../../stores/theme';
import { PREF_HOLD_MS } from '../../storage/userStore';
import { RECENT_SEARCHES_KEY } from '../recentSearches';
import { ACCOUNT_EPOCH_KEY } from '../accountWrites';
import { localSession, type LocalSession } from '../session';
import { FakeCoordinator } from '../../sync/__tests__/fakeCoordinator';
import { FakeClock, OTHER_DEVICE, openStore, status } from '../../sync/__tests__/harness';
import { ManualTimeouts, ManualTimers, rig, type Rig } from '../../sync/__tests__/engineSupport';
import { SyncEngine } from '../../sync/engine';
import { applyAccountCachePolicy } from '../../media/accountImages';
import { accountPrefs, clearRecents, recentSearches, saveRecent, startAccountPrefs } from '../accountPrefs';

let stop: (() => void) | undefined;
let current = true;

function publish(engine: SyncEngine, sub = 'user-a', st: AuthStatus = 'signed-in'): void {
  localSession.value = {
    engine,
    status: signal<AuthStatus>(st),
    sub: () => sub,
    current: () => current,
    signIn: vi.fn(),
    signOut: vi.fn(),
    clients: {} as LocalSession['clients'],
  } as LocalSession;
}

async function device(server: FakeCoordinator, clock: FakeClock, deviceId?: string): Promise<Rig> {
  const r = await rig({ server, clock, ...(deviceId === undefined ? {} : { device: deviceId }) });
  publish(r.engine);
  await vi.waitFor(() => expect(accountPrefs.value).toBeDefined());
  return r;
}

const pushedRecents = (server: FakeCoordinator): string[][] =>
  server.calls
    .filter((c) => c.rpc === 'push')
    .flatMap((c) => (c.request as { events: { facetKey: string; payload: string }[] }).events)
    .filter((e) => e.facetKey === 'pref/recents' && e.payload !== '')
    .map((e) => (JSON.parse(e.payload) as { searches: string[] }).searches);

beforeEach(() => {
  localStorage.clear();
  current = true;
  theme.value = 'dark';
  stop = startAccountPrefs();
});

afterEach(() => {
  stop?.();
  localSession.value = undefined;
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('B2 (C2) sign out and in again as the same account, then one search', () => {
  it('the device shows the account list again, and the account keeps every earlier term on a fresh device', async () => {
    const clock = new FakeClock();
    const server = new FakeCoordinator(clock.wall);
    const x = await device(server, clock);
    saveRecent('synthetic one');
    saveRecent('synthetic two');
    saveRecent('synthetic three');
    await vi.waitFor(async () => expect(JSON.parse((await x.store.getFacet('pref/recents'))!.value!.payload).searches).toHaveLength(3));
    clock.advance(PREF_HOLD_MS);
    await x.engine.trigger('manual');
    expect(pushedRecents(server).at(-1)).toEqual(['synthetic three', 'synthetic two', 'synthetic one']);

    const y = await device(server, clock, OTHER_DEVICE);
    await y.engine.trigger('manual');
    await vi.waitFor(() => expect(recentSearches()).toEqual(['synthetic three', 'synthetic two', 'synthetic one']));

    publish(y.engine, 'user-a', 'signed-out');
    await applyAccountCachePolicy('user-a', null, { localStorage, localDb: async () => y.db });
    publish(y.engine, 'user-a', 'signed-in');
    await y.engine.trigger('manual');
    await vi.waitFor(() => expect(accountPrefs.value).toBeDefined());
    saveRecent('synthetic four');
    await vi.waitFor(() => expect(recentSearches()).toEqual(['synthetic four', 'synthetic three', 'synthetic two', 'synthetic one']));
    clock.advance(PREF_HOLD_MS);
    await y.engine.trigger('manual');
    x.engine.stop();
    y.engine.stop();

    const z = await device(server, clock, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    await z.engine.trigger('manual');
    await vi.waitFor(async () => expect((await z.store.getFacet('pref/recents'))?.value?.op).toBe('upsert'));
    expect(JSON.parse((await z.store.getFacet('pref/recents'))!.value!.payload).searches).toEqual(['synthetic four', 'synthetic three', 'synthetic two', 'synthetic one']);
    z.engine.stop();
  });

  it('until the replay, the list shows nothing and a search waits for it (never pushed over nothing)', async () => {
    const clock = new FakeClock();
    const server = new FakeCoordinator(clock.wall);
    const x = await device(server, clock);
    saveRecent('synthetic one');
    await vi.waitFor(async () => expect(await x.store.listOutbox()).toHaveLength(1));
    clock.advance(PREF_HOLD_MS);
    await x.engine.trigger('manual');
    expect(server.facets.has('pref/recents')).toBe(true);
    publish(x.engine, 'user-a', 'signed-out');
    await applyAccountCachePolicy('user-a', null, { localStorage, localDb: async () => x.db });
    // back in, offline: no replay yet
    server.fault('status', { kind: 'throw', error: new Error('offline') });
    publish(x.engine, 'user-a', 'signed-in');
    await vi.waitFor(() => expect(accountPrefs.value).toBeDefined());
    expect(recentSearches()).toEqual([]);
    saveRecent('synthetic two');
    // a pass while still offline replays nothing: the search still waits
    await x.engine.trigger('retry');
    expect(recentSearches()).toEqual([]);
    expect(JSON.stringify(await x.store.listOutbox())).not.toContain('synthetic two');
    await x.engine.trigger('online');
    await vi.waitFor(() => expect(recentSearches()).toEqual(['synthetic two', 'synthetic one']));
    await vi.waitFor(async () => expect(JSON.parse((await x.store.getFacet('pref/recents'))!.value!.payload).searches).toEqual(['synthetic two', 'synthetic one']));
    x.engine.stop();
  });

  it('a search waiting for the replay is dropped if the account changes first', async () => {
    const clock = new FakeClock();
    const x = await device(new FakeCoordinator(clock.wall), clock);
    saveRecent('synthetic one');
    await vi.waitFor(async () => expect(await x.store.listOutbox()).toHaveLength(1));
    publish(x.engine, 'user-a', 'signed-out');
    await applyAccountCachePolicy('user-a', null, { localStorage, localDb: async () => x.db });
    publish(x.engine, 'user-a', 'signed-in');
    await vi.waitFor(() => expect(accountPrefs.value).toBeDefined());
    saveRecent('synthetic waiting');
    publish(x.engine, 'user-a', 'signed-out');
    await vi.waitFor(() => expect(accountPrefs.value).toBeUndefined());
    publish(x.engine, 'user-a', 'signed-in');
    await x.engine.trigger('manual');
    await new Promise((res) => setTimeout(res, 30));
    expect(JSON.stringify(await x.store.listOutbox())).not.toContain('synthetic waiting');
    x.engine.stop();
  });
});

describe('recheck F1/F2: the unknown window', () => {
  /** A device of the account whose list was erased at a sign-out and is signed in again, its replay still owed. */
  async function owed() {
    const clock = new FakeClock();
    const server = new FakeCoordinator(clock.wall);
    const x = await device(server, clock);
    saveRecent('synthetic one');
    await vi.waitFor(async () => expect(await x.store.listOutbox()).toHaveLength(1));
    clock.advance(PREF_HOLD_MS);
    await x.engine.trigger('manual');
    publish(x.engine, 'user-a', 'signed-out');
    await applyAccountCachePolicy('user-a', null, { localStorage, localDb: async () => x.db });
    publish(x.engine, 'user-a', 'signed-in');
    await vi.waitFor(() => expect(accountPrefs.value?.recentsUnknown).toBe(true));
    return { x };
  }

  it('F1 (R3): a search that waited is not written once the tab went stale before the replay landed', async () => {
    const { x } = await owed();
    saveRecent('synthetic typed before the tab went stale');
    current = false;
    await x.engine.trigger('manual');
    expect((await x.store.getMeta()).replay_owed).toBeUndefined();
    await vi.waitFor(() => expect(accountPrefs.value?.recentsUnknown).toBe(false));
    await new Promise((res) => setTimeout(res, 30));
    expect(JSON.stringify([await x.store.listOutbox(), await x.store.getFacet('pref/recents')])).not.toContain('synthetic typed before the tab went stale');
    x.engine.stop();
  });

  it('F2 (Y6): while the list is unknown a non-empty device list is not shown either', async () => {
    const { x } = await owed();
    localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(['synthetic legacy in the window']));
    expect(recentSearches()).toEqual([]);
    x.engine.stop();
  });

  it('searches that waited and would change nothing write nothing', async () => {
    const { x } = await owed();
    saveRecent('synthetic one');
    await x.engine.trigger('manual');
    await vi.waitFor(() => expect(recentSearches()).toEqual(['synthetic one']));
    await new Promise((res) => setTimeout(res, 30));
    expect((await x.store.listOutbox()).filter((e) => e.state === 'PENDING')).toEqual([]);
    x.engine.stop();
  });
});

describe('S1 (C5) a recents erase that fails still clears the rest', () => {
  it('the legacy list goes and the epoch moves, then the failure is reported so the account stays recorded', async () => {
    localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(['synthetic of a']));
    localStorage.setItem(ACCOUNT_EPOCH_KEY, '5');
    const failing = { localStorage, localDb: async () => Promise.reject(new DOMException('closing', 'InvalidStateError')) };
    await expect(applyAccountCachePolicy('user-a', null, failing)).rejects.toMatchObject({ name: 'InvalidStateError' });
    expect({ legacy: localStorage.getItem(RECENT_SEARCHES_KEY), epoch: localStorage.getItem(ACCOUNT_EPOCH_KEY) }).toEqual({ legacy: null, epoch: '6' });
    expect(recentSearches()).toEqual([]);
  });

  it('the image caches are deleted too', async () => {
    const deleted: string[] = [];
    const caches = { has: async () => false, delete: async (n: string) => (deleted.push(n), true) } as unknown as CacheStorage;
    await applyAccountCachePolicy('user-a', null, { caches, localStorage, localDb: async () => Promise.reject(new DOMException('quota', 'QuotaExceededError')) }).catch(() => undefined);
    expect(deleted.length).toBeGreaterThan(0);
  });
});

describe('F3 (C6) A leaves a search in flight and signs out; B signs in on the same device', () => {
  it('B never sees, stores or pushes A’s terms', async () => {
    const clock = new FakeClock();
    const a: Rig = await rig({ server: new FakeCoordinator(clock.wall), clock });
    publish(a.engine, 'user-a');
    await vi.waitFor(() => expect(accountPrefs.value).toBeDefined());
    saveRecent('synthetic of a');
    await vi.waitFor(async () => expect((await a.store.listOutbox()).length).toBe(1));
    await a.store.onStatus(status(clock.wall), 0);
    expect((await a.store.nextBatch(100, { flush: true })).kind).toBe('send');
    a.engine.stop();
    publish(a.engine, 'user-a', 'signed-out');
    await applyAccountCachePolicy('user-a', null, { localStorage, localDb: async () => a.db });
    await vi.waitFor(() => expect(accountPrefs.value).toBeUndefined());
    expect(recentSearches()).toEqual([]);

    const bServer = new FakeCoordinator(clock.wall);
    const bStore = await openStore(a.db, { sub: 'user-b', deviceId: OTHER_DEVICE, clock, newClientId: () => crypto.randomUUID() });
    const b = new SyncEngine({ store: async () => bStore, localDb: async () => a.db, sync: bServer.sync, catalog: bServer.catalog, clock, timers: new ManualTimers(), timeoutSignal: new ManualTimeouts().signal, random: () => 0.5 });
    await applyAccountCachePolicy(null, 'user-b', { localStorage, localDb: async () => a.db });
    publish(b, 'user-b');
    await vi.waitFor(() => expect(accountPrefs.value).toBeDefined());
    const shown = recentSearches();
    saveRecent('synthetic of b');
    await vi.waitFor(async () => expect((await bStore.getFacet('pref/recents'))?.value?.op).toBe('upsert'));
    clock.advance(PREF_HOLD_MS);
    await b.trigger('manual');
    const bRows = JSON.stringify([await bStore.listFacets(), await bStore.listOutbox()]);
    const pushed = JSON.stringify(bServer.calls.filter((c) => c.rpc === 'push').map((c) => c.request));
    expect(shown).toEqual([]);
    expect(bRows).not.toContain('synthetic of a');
    expect(pushed).toContain('synthetic of b');
    expect(pushed).not.toContain('synthetic of a');
    b.stop();
  });
});

describe('S2 the read rule and the load order (K-X3, K-X5)', () => {
  it('K-X3: the account list beats a non-empty device list, and an account DELETE hides the device list', async () => {
    localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(['synthetic legacy']));
    const r = await device(new FakeCoordinator(Date.now()), new FakeClock());
    expect(recentSearches()).toEqual(['synthetic legacy']);
    await r.engine.write((s) => s.writeFacet('pref/recents', { searches: ['synthetic account'] }));
    await vi.waitFor(() => expect(accountPrefs.value?.recents).toEqual(['synthetic account']));
    expect(recentSearches()).toEqual(['synthetic account']);
    await r.engine.write((s) => s.writeFacet('pref/recents', null));
    await vi.waitFor(() => expect(accountPrefs.value?.recents).toEqual([]));
    expect(recentSearches()).toEqual([]);
    r.engine.stop();
  });

  it('K-X5: a load that started before a local write is dropped, so a second quick search builds on the first', async () => {
    const r = await device(new FakeCoordinator(Date.now()), new FakeClock());
    const gates: Array<() => void> = [];
    const read = r.engine.read.bind(r.engine);
    vi.spyOn(r.engine, 'read').mockImplementation(async (fn) => {
      const out = await read(fn);
      await new Promise<void>((res) => gates.push(res));
      return out;
    });
    await r.engine.trigger('manual');
    await vi.waitFor(() => expect(gates.length).toBeGreaterThanOrEqual(1));
    const before = gates.length;
    saveRecent('synthetic first');
    expect(recentSearches()).toEqual(['synthetic first']);
    await vi.waitFor(async () => expect((await r.store.getFacet('pref/recents'))?.value?.op).toBe('upsert'));
    for (const g of gates.splice(0, before)) g();
    await new Promise((res) => setTimeout(res, 20));
    saveRecent('synthetic second');
    vi.restoreAllMocks();
    for (const g of gates.splice(0)) g();
    await vi.waitFor(async () => expect(JSON.parse((await r.store.getFacet('pref/recents'))!.value!.payload).searches[0]).toBe('synthetic second'));
    expect(JSON.parse((await r.store.getFacet('pref/recents'))!.value!.payload).searches).toEqual(['synthetic second', 'synthetic first']);
    r.engine.stop();
  });
});

describe('S2 failure paths and two devices', () => {
  it('a write the store refuses leaves the next load to show what the store holds, and nothing is thrown', async () => {
    const r = await device(new FakeCoordinator(Date.now()), new FakeClock());
    vi.spyOn(r.engine, 'write').mockRejectedValueOnce(new DOMException('quota', 'QuotaExceededError'));
    expect(() => saveRecent('synthetic refused')).not.toThrow();
    expect(recentSearches()).toEqual(['synthetic refused']);
    await r.engine.trigger('manual');
    await vi.waitFor(() => expect(recentSearches()).toEqual([]));
    expect(await r.store.listOutbox()).toEqual([]);
    r.engine.stop();
  });

  it('a stale tab’s clear writes nothing and keeps the list it shows', async () => {
    const r = await device(new FakeCoordinator(Date.now()), new FakeClock());
    saveRecent('synthetic kept');
    await vi.waitFor(async () => expect(await r.store.listOutbox()).toHaveLength(1));
    current = false;
    clearRecents();
    await new Promise((res) => setTimeout(res, 20));
    expect((await r.store.listOutbox()).map((e) => e.op)).toEqual(['upsert']);
    expect(recentSearches()).toEqual(['synthetic kept']);
    r.engine.stop();
  });

  it('F2: two devices on one account: the later list wins on both, never merged', async () => {
    const clock = new FakeClock();
    const server = new FakeCoordinator(clock.wall);
    const x = await device(server, clock);
    saveRecent('synthetic x1');
    await vi.waitFor(async () => expect(await x.store.listOutbox()).toHaveLength(1));
    clock.advance(PREF_HOLD_MS);
    await x.engine.trigger('manual');
    const y = await device(server, clock, OTHER_DEVICE);
    await y.engine.trigger('manual');
    await vi.waitFor(() => expect(recentSearches()).toEqual(['synthetic x1']));
    saveRecent('synthetic y1');
    await vi.waitFor(async () => expect(await y.store.listOutbox()).toHaveLength(1));
    clock.advance(PREF_HOLD_MS);
    await y.engine.trigger('manual');
    y.engine.stop();
    publish(x.engine);
    await x.engine.trigger('manual');
    await vi.waitFor(() => expect(recentSearches()).toEqual(['synthetic y1', 'synthetic x1']));
    expect(JSON.parse((await x.store.getFacet('pref/recents'))!.value!.payload).searches).toEqual(['synthetic y1', 'synthetic x1']);
    expect((await x.store.getFacet('pref/recents'))!.overwritten).toBeNull();
    x.engine.stop();
  });
});
