import { afterEach, describe, expect, it, vi } from 'vitest';
import { signal } from '@preact/signals';
import { clone, create, fromJson, toBinary, toJsonString, type DescMessage } from '@bufbuild/protobuf';
import { CatalogService, PushRequestSchema, SyncService, isTraceId, ufFacetKey, type PushRequest } from '@figurecollecting/fc-api-contract';
import { diagIdsClearPending, diagIdsDefault, setDiagIds } from '../../auth/diagIds';
import { AuthRequiredError, NetworkError } from '../../auth/errors';
import type { AuthStatus } from '../../auth/statusGate';
import type { LocalDb } from '../../storage/localDb';
import { UserStore } from '../../storage/userStore';
import { HELD_STATUSES, IDLE_POLL_MS, NotEnrolledError, createBrowserSync, startBrowserSync, storeProvider, type SyncSession } from '../browser';
import { FakeCoordinator } from './fakeCoordinator';
import { DEVICE, OTHER_DEVICE, T0, freshDb, openStore } from './harness';
import { headOf, seedCopies } from './engineSupport';
import { inDiagIdsBuild } from '../../test/diagIdsBuild';
import { Code, ConnectError } from '@connectrpc/connect';
import { networkHint, onMaybeBack, reachHints } from '../../net/reachHints';
import { MEDIA_PUBLIC_BASE_URL } from '../../media/address';

function session(db: LocalDb, status: AuthStatus = 'signed-in') {
  const state = signal<AuthStatus>(status);
  let sub: string | undefined = 'user-a';
  let deviceId: string | undefined = DEVICE;
  let current = db;
  return {
    status: state,
    // The DPoP fetch reports a request that never got an answer as a NetworkError.
    fetch: vi.fn(async (_input: string, _init?: RequestInit) => {
      throw new NetworkError(new TypeError('Failed to fetch'));
    }),
    sub: () => sub,
    deviceKey: vi.fn(async () => (deviceId === undefined ? {} : { deviceId })),
    localDb: vi.fn(async () => current),
    set: {
      sub: (s: string | undefined) => (sub = s),
      device: (d: string | undefined) => (deviceId = d),
      db: (d: LocalDb) => (current = d),
    },
  } satisfies SyncSession & Record<string, unknown>;
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('storeProvider', () => {
  it('keeps one store while the connection, user and device stay, and opens a fresh one when any changes', async () => {
    const { db } = await freshDb();
    const s = session(db);
    const provide = storeProvider(s);
    const first = await provide();
    expect(await provide()).toBe(first);
    s.set.device(OTHER_DEVICE);
    const second = await provide();
    expect(second).not.toBe(first);
    expect(second.deviceId).toBe(OTHER_DEVICE);
    s.set.sub('user-b');
    const third = await provide();
    expect(third.sub).toBe('user-b');
    const { db: cleared } = await freshDb(); // site data cleared: a new, empty connection
    s.set.db(cleared);
    const fourth = await provide();
    expect(fourth).not.toBe(third);
    expect((await fourth.getMeta()).cursor).toBe('');
  });

  it('refuses until the device is enrolled and a user is signed in', async () => {
    const { db } = await freshDb();
    const s = session(db);
    s.set.device(undefined);
    await expect(storeProvider(s)()).rejects.toBeInstanceOf(NotEnrolledError);
    s.set.device(DEVICE);
    s.set.sub(undefined);
    await expect(storeProvider(s)()).rejects.toThrow('not enrolled');
  });

  it('keeps a newer store when an older open fails after it', async () => {
    const { db } = await freshDb();
    const { db: other } = await freshDb();
    const s = session(db);
    s.localDb.mockResolvedValueOnce(db).mockResolvedValue(other);
    let fail!: (err: Error) => void;
    const real = UserStore.open.bind(UserStore);
    const open = vi
      .spyOn(UserStore, 'open')
      .mockImplementationOnce(() => new Promise((_resolve, reject) => (fail = reject)))
      .mockImplementation(real);
    const provide = storeProvider(s);
    const older = provide();
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    const newer = await provide();
    fail(new Error('the old connection closed'));
    await expect(older).rejects.toThrow('closed');
    expect(await provide()).toBe(newer);
    expect(open).toHaveBeenCalledTimes(2);
    open.mockRestore();
  });

  it('forgets a store that failed to open, so the next call tries again', async () => {
    const { db } = await freshDb();
    const s = session(db);
    const provide = storeProvider(s);
    db.close();
    await expect(provide()).rejects.toThrow();
    const { db: reopened } = await freshDb();
    s.set.db(reopened);
    await expect(provide()).resolves.toBeDefined();
  });
});

describe('createBrowserSync', () => {
  it('holds while the session is loading or needs a sign-in, queues edits, and resumes on signed-in', async () => {
    const { db } = await freshDb();
    const s = session(db, 'loading');
    const server = new FakeCoordinator(T0);
    seedCopies(server, 3);
    const win = new EventTarget();
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
    const { engine, dispose } = createBrowserSync({ session: s, sync: server.sync, catalog: server.catalog, window: win, document: doc });
    await vi.waitFor(() => expect(engine.state.value.phase).toBe('paused'));
    expect(server.calls).toEqual([]);
    s.status.value = 'reauth-required';
    await engine.write((store) => store.writeFacet(ufFacetKey(headOf(0), 'note'), { note: 'kept' }));
    await settle();
    expect(server.calls).toEqual([]);
    expect(engine.state.value.pending).toBe(1);
    s.status.value = 'signed-in';
    await vi.waitFor(() => expect(engine.state.value).toMatchObject({ phase: 'idle', pending: 0, reachability: 'reachable' }));
    expect(server.facets.get(ufFacetKey(headOf(0), 'note'))).toBeDefined();
    expect((await engine.read((store) => store.getView())).copies).toHaveLength(3);
    win.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(server.count('status')).toBe(2));
    dispose();
    s.status.value = 'offline';
    win.dispatchEvent(new Event('online'));
    await settle();
    expect(server.count('status')).toBe(2);
  });

  // OFFLINE-O7/O8: the app's engine hears the hints, and its return to the server is a "maybe back" the photo tiles check on
  it('probes on a network hint while unreachable, says the return as a maybe back, and hears neither once disposed', async () => {
    const { db } = await freshDb();
    const s = session(db, 'signed-in');
    const server = new FakeCoordinator(T0);
    const win = new EventTarget();
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
    const connection = new EventTarget();
    const back = vi.fn();
    const stopBack = onMaybeBack(back);
    server.fault('status', { kind: 'throw', error: new ConnectError('down', Code.Unavailable) });
    const { engine, dispose } = createBrowserSync({ session: s, sync: server.sync, catalog: server.catalog, window: win, document: doc, connection });
    await vi.waitFor(() => expect(engine.state.value.reachability).toBe('connecting'));
    expect(back).not.toHaveBeenCalled();
    connection.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(engine.state.value).toMatchObject({ reachability: 'reachable', phase: 'idle' }));
    // the change itself was a hint (one maybe back), and the engine reaching the server another
    expect(back).toHaveBeenCalledTimes(2);
    dispose();
    const calls = server.count('status');
    networkHint();
    await settle();
    expect(server.count('status')).toBe(calls);
    stopBack();
  });

  // S4 (M35, M36): once disposed, neither the phone's network changing nor a later return of the (stopped) engine's state
  // reaches anyone
  it('once disposed, a network change is no hint and the engine state is no longer watched', async () => {
    const { db } = await freshDb();
    const s = session(db, 'signed-in');
    const server = new FakeCoordinator(T0);
    const win = new EventTarget();
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
    const connection = new EventTarget();
    const removed = vi.spyOn(connection, 'removeEventListener');
    server.fault('status', { kind: 'throw', error: new ConnectError('down', Code.Unavailable) });
    const { engine, dispose } = createBrowserSync({ session: s, sync: server.sync, catalog: server.catalog, window: win, document: doc, connection });
    await vi.waitFor(() => expect(engine.state.value).toMatchObject({ reachability: 'connecting', phase: 'idle' }));
    const hints = vi.fn();
    const stopHints = reachHints.listen(hints);
    dispose();
    expect(removed.mock.calls.map((c) => c[0])).toContain('change');
    connection.dispatchEvent(new Event('change'));
    expect(hints).not.toHaveBeenCalled();
    stopHints();
    const back = vi.fn();
    const stopBack = onMaybeBack(back);
    // the engine's state signal moving after dispose (as a late pass could) is no longer heard
    (engine.state as unknown as { value: { reachability: string } }).value = { ...engine.state.value, reachability: 'reachable' };
    expect(back).not.toHaveBeenCalled();
    stopBack();
  });

  it('watches the image host for answers that came over the network (a hint), and stops with dispose', async () => {
    const { db } = await freshDb();
    const s = session(db, 'signed-in');
    const server = new FakeCoordinator(T0);
    const feeds: Array<(list: { getEntries(): unknown[] }) => void> = [];
    const disconnected = vi.fn();
    class Observer {
      constructor(cb: (list: { getEntries(): unknown[] }) => void) {
        feeds.push(cb);
      }
      observe() {}
      disconnect() {
        disconnected();
      }
    }
    const { dispose } = createBrowserSync({ session: s, sync: server.sync, catalog: server.catalog, connection: new EventTarget(), performanceObserver: Observer as never });
    const hints = vi.fn();
    const stopHints = reachHints.listen(hints);
    feeds[0]!({ getEntries: () => [{ name: `${MEDIA_PUBLIC_BASE_URL}/${'a'.repeat(64)}`, transferSize: 4_000 }] });
    expect(hints).toHaveBeenCalledTimes(1);
    dispose();
    expect(disconnected).toHaveBeenCalledTimes(1);
    stopHints();
  });

  it('runs no pass when the session moves into a status that holds sync', async () => {
    const { db } = await freshDb();
    const s = session(db);
    const server = new FakeCoordinator(T0);
    const { engine, dispose } = createBrowserSync({ session: s, sync: server.sync, catalog: server.catalog });
    await vi.waitFor(() => expect(engine.state.value.phase).toBe('idle'));
    const trigger = vi.spyOn(engine, 'trigger');
    for (const held of ['reauth-required', 'reload-required', 'signed-out', 'loading'] as const) s.status.value = held;
    expect(trigger).not.toHaveBeenCalled();
    s.status.value = 'offline';
    expect(trigger).toHaveBeenCalledWith('auth');
    dispose();
  });

  // SC-PASS-QUIET B1: the open documents share the store and tell each other over a BroadcastChannel; where none can be
  // made, every pass re-reads, as before.
  it('re-reads after an idle pass only where no channel to the other open documents can be made', async () => {
    const quietPass = async (peers: Parameters<typeof createBrowserSync>[0]['peers']) => {
      const { db } = await freshDb();
      const server = new FakeCoordinator(T0);
      const { engine, dispose } = createBrowserSync({ session: session(db), sync: server.sync, catalog: server.catalog, ...(peers === undefined ? {} : { peers }) });
      await vi.waitFor(() => expect(engine.state.value.phase).toBe('idle'));
      const before = engine.shownChanges.value;
      await engine.trigger('poll');
      dispose();
      return engine.shownChanges.value - before;
    };
    expect(await quietPass(null)).toBe(1);
    // the runtime's own channel (Node has one), and one given
    expect(await quietPass(undefined)).toBe(0);
    expect(await quietPass({ post: () => undefined, listen: () => () => undefined })).toBe(0);
    // a runtime with no BroadcastChannel at all
    vi.stubGlobal('BroadcastChannel', undefined);
    try {
      expect(await quietPass(undefined)).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('calls the coordinator through the session DPoP fetch under /api when no clients are given', async () => {
    const { db } = await freshDb();
    const s = session(db);
    const { engine, dispose } = createBrowserSync({ session: s });
    // no server answers: the app's engine reads its first failure as a cold launch still connecting (OFFLINE-BANNER-1)
    await vi.waitFor(() => expect(engine.state.value.reachability).toBe('connecting'));
    expect(String(s.fetch.mock.calls[0]![0])).toBe('/api/coordinator.v1.SyncService/Status');
    dispose();
  });

  it('pulls on an idle interval (F15): after a pass in sync, the next is due in IDLE_POLL_MS', async () => {
    expect(IDLE_POLL_MS).toBe(60_000);
    const { db } = await freshDb();
    const s = session(db);
    const server = new FakeCoordinator(T0);
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
    const set = vi.spyOn(globalThis, 'setTimeout');
    const { engine, dispose } = createBrowserSync({ session: s, sync: server.sync, catalog: server.catalog, document: doc });
    await vi.waitFor(() => expect(engine.state.value).toMatchObject({ phase: 'idle', reachability: 'reachable' }));
    expect(set.mock.calls.map((c) => c[1])).toContain(IDLE_POLL_MS);
    set.mockRestore();
    dispose();
  });

  it('holds in exactly the statuses only a sign-in or reload clears', () => {
    expect([...HELD_STATUSES].sort()).toEqual(['loading', 'reauth-required', 'reload-required', 'signed-out']);
  });
});

describe('startBrowserSync', () => {
  it('is one sync per session on the page window and document', async () => {
    const { db } = await freshDb();
    const s = session(db, 'signed-out');
    const sync = startBrowserSync(s);
    expect(startBrowserSync(s)).toBe(sync);
    const add = vi.spyOn(window, 'addEventListener');
    const other = startBrowserSync(session(db, 'signed-out'));
    expect(other).not.toBe(sync);
    expect(add.mock.calls.map((c) => c[0])).toEqual(['online', 'offline', 'pageshow', 'pagehide']);
    sync.dispose();
    other.dispose();
    add.mockRestore();
  });
});

// LGMOB M2: the Diagnostic ids switch going off reaches the whole device, signed in or not.
describe('the off clear, signed out', () => {
  inDiagIdsBuild();

  afterEach(() => setDiagIds(diagIdsDefault()));

  // Edits two accounts left on this device: user-a's sent batch (the server recorded it, the answer was lost) and queued edit, user-b's queued edit.
  async function leftBehind() {
    const { db } = await freshDb();
    const server = new FakeCoordinator(T0);
    const a = await openStore(db);
    const b = await openStore(db, { sub: 'user-b' });
    await a.writeFacet(ufFacetKey(headOf(0), 'note'), { note: 'sent' });
    await a.onStatus(await server.sync.status({}), 0);
    const sent = await a.nextBatch();
    if (sent.kind !== 'send') throw new Error(sent.kind);
    await server.sync.push(sent.batch.request);
    await a.writeFacet(ufFacetKey(headOf(1), 'note'), { note: 'queued' });
    await b.writeFacet(ufFacetKey(headOf(2), 'note'), { note: 'theirs' });
    const old = (await db.getAll('outbox')).map((e) => e.origin_trace!);
    expect(old.every(isTraceId)).toBe(true);
    const s = session(db, 'signed-out');
    s.set.sub(undefined);
    const sync = createBrowserSync({ session: s, sync: server.sync, catalog: server.catalog });
    await expect(sync.engine.write((store) => store.writeFacet(ufFacetKey(headOf(0), 'score'), { score: 1 }))).rejects.toBeInstanceOf(NotEnrolledError);
    return { db, server, s, sync, old, sentRequest: sent.batch.request };
  }

  async function signIn(s: ReturnType<typeof session>, sync: { engine: { state: { value: unknown } } }) {
    s.set.sub('user-a');
    s.status.value = 'signed-in';
    await vi.waitFor(() => expect(sync.engine.state.value).toMatchObject({ phase: 'idle', pending: 0, reachability: 'reachable' }));
  }

  const stripped = (req: PushRequest): PushRequest => {
    const copy = clone(PushRequestSchema, req);
    for (const e of copy.events) delete e.originTrace;
    return copy;
  };

  it("clears every account's edits with no account store, the sent batch included", async () => {
    const { db, sync } = await leftBehind();
    setDiagIds(false);
    await sync.engine.clearOriginTraces();
    expect((await db.getAll('outbox')).map((e) => [e.sub, e.state, 'origin_trace' in e])).toEqual([
      ['user-a', 'IN_FLIGHT', false],
      ['user-a', 'PENDING', false],
      ['user-b', 'PENDING', false],
    ]);
    sync.dispose();
  });

  it('off while signed out, then on again before signing in: no old id goes out; the sent batch retries with the same events and is a DUPLICATE', async () => {
    const { server, s, sync, old, sentRequest } = await leftBehind();
    const from = server.calls.length;
    setDiagIds(false);
    await sync.engine.clearOriginTraces();
    setDiagIds(true);
    await signIn(s, sync);
    const pushes = server.calls.slice(from).filter((c) => c.rpc === 'push').map((c) => c.request as PushRequest);
    expect(toBinary(PushRequestSchema, pushes[0]!)).toEqual(toBinary(PushRequestSchema, stripped(sentRequest)));
    expect(pushes.flatMap((p) => p.events.map((e) => e.originTrace))).toEqual([undefined, undefined]);
    expect(pushes.flatMap((p) => p.events.map((e) => e.facetKey))).toEqual([ufFacetKey(headOf(0), 'note'), ufFacetKey(headOf(1), 'note')]);
    expect(old.every(isTraceId)).toBe(true);
    expect((await sync.engine.read((store) => store.listOutbox())).map((e) => e.outcome)).toEqual(['DUPLICATE', 'APPLIED']);
    sync.dispose();
  });

  it('an off then on before the next launch, the clear never having run: that start completes it, whatever the switch says', async () => {
    const { db, server, s, sync } = await leftBehind();
    sync.dispose();
    const from = server.calls.length;
    setDiagIds(false);
    setDiagIds(true);
    // The next launch (a reload), signed out and with the switch on: only the marker says a clear is owed.
    const next = createBrowserSync({ session: s, sync: server.sync, catalog: server.catalog });
    await vi.waitFor(async () => expect((await db.getAll('outbox')).map((e) => 'origin_trace' in e)).toEqual([false, false, false]));
    await vi.waitFor(() => expect(diagIdsClearPending()).toBeUndefined());
    await signIn(s, next);
    const pushes = server.calls.slice(from).filter((c) => c.rpc === 'push').map((c) => c.request as PushRequest);
    expect(pushes.flatMap((p) => p.events.map((e) => e.originTrace))).toEqual([undefined, undefined]);
    next.dispose();
  });

  it("P3 at start: an off whose clear never ran (the app closed first) is enforced by the next start, signed out, on every account's rows", async () => {
    const { db, server, s, sync } = await leftBehind();
    sync.dispose();
    const from = server.calls.length;
    setDiagIds(false);
    // The next launch, still signed out: nothing called the clear, and no pass can drain.
    const next = createBrowserSync({ session: s, sync: server.sync, catalog: server.catalog });
    await vi.waitFor(async () => expect((await db.getAll('outbox')).map((e) => 'origin_trace' in e)).toEqual([false, false, false]));
    setDiagIds(true);
    await signIn(s, next);
    const pushes = server.calls.slice(from).filter((c) => c.rpc === 'push').map((c) => c.request as PushRequest);
    expect(pushes.flatMap((p) => p.events.map((e) => e.originTrace))).toEqual([undefined, undefined]);
    next.dispose();
  });
});

/**
 * ACCT-SWITCH: the page's session as its DPoP fetch behaves (src/auth/session.ts; pinnedAccount.test.ts proves it): a
 * call pinned to an account is refused unless that account is the device's; any other goes with the device's account's
 * token. Each account's coordinator answers the calls made with its token, in Connect JSON.
 */
function wiredSession(db: LocalDb, servers: Record<string, FakeCoordinator>, status: AuthStatus = 'signed-in') {
  const s = session(db, status);
  let device = 'user-a';
  let offline = false;
  const sent: Array<[string, string]> = [];
  let before: ((rpc: string) => void) | undefined;
  let after: ((rpc: string) => void) | undefined;
  s.fetch.mockImplementation((async (input: string, init?: RequestInit) => {
    const rpc = input.split('/').at(-1)!;
    before?.(rpc);
    if (offline) throw new NetworkError(new TypeError('Failed to fetch'));
    const pin = (init as { account?: string } | undefined)?.account;
    if (pin !== undefined && pin !== device) throw new AuthRequiredError('account_changed');
    sent.push([rpc, device]);
    const service = input.includes('SyncService') ? SyncService : CatalogService;
    const method = Object.values(service.method).find((m) => m.name === rpc)!;
    const server = servers[device]!;
    const calls = (service === SyncService ? server.sync : server.catalog) as unknown as Record<string, (req: unknown, opts: unknown) => Promise<unknown>>;
    const request = fromJson(method.input as DescMessage, JSON.parse(new TextDecoder().decode(init!.body as Uint8Array)));
    const answer = await calls[method.localName]!(request, { signal: init?.signal });
    const body = toJsonString(method.output as DescMessage, create(method.output as DescMessage, answer as never));
    after?.(rpc);
    return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
  }) as never);
  return {
    s,
    sent,
    /** Runs right before the next call named `rpc` reads its token. */
    at: (rpc: string, run: () => void) => {
      before = (r) => {
        if (r !== rpc) return;
        before = undefined;
        run();
      };
    },
    /** Runs once the next call named `rpc` has been answered (before the pass's next call). */
    afterCall: (rpc: string, run: () => void) => {
      after = (r) => {
        if (r !== rpc) return;
        after = undefined;
        run();
      };
    },
    /** Another page makes `sub` the device's account; this page reads it at its next store read. */
    switchTo: (sub: string) => {
      device = sub;
      s.set.sub(sub);
    },
    offline: (on: boolean) => (offline = on),
  };
}

describe('ACCT-SWITCH: every call of a pass goes only as the account whose store it opened', () => {
  const note = ufFacetKey(headOf(0), 'note');
  const storeOf = (db: LocalDb, sub: string) => UserStore.open(db, { sub, deviceId: DEVICE });
  const outboxOf = async (db: LocalDb, sub: string) => (await db.getAll('outbox')).filter((r) => r.sub === sub);

  async function wired(status: AuthStatus = 'signed-in') {
    const { db } = await freshDb();
    const servers = { 'user-a': new FakeCoordinator(T0), 'user-b': new FakeCoordinator(T0) };
    const w = wiredSession(db, servers, status);
    const sync = createBrowserSync({ session: w.s });
    if (status === 'signed-in') await vi.waitFor(() => expect(sync.engine.state.value).toMatchObject({ phase: 'idle', reachability: 'reachable' }));
    return { db, servers, w, ...sync };
  }

  it("push: the device switches to B before the Push reads its token: A's edit is not sent, stays queued in A's store, B's pass runs, and it goes as A when A is back", async () => {
    const { db, servers, w, engine, dispose } = await wired();
    w.at('Push', () => w.switchTo('user-b'));
    await engine.write((store) => store.writeFacet(note, { note: 'A' }));
    await engine.trigger('manual');
    expect(w.sent.filter(([rpc]) => rpc === 'Push')).toEqual([]);
    expect(servers['user-b'].facets.get(note)).toBeUndefined();
    const kept = await outboxOf(db, 'user-a');
    expect(kept).toHaveLength(1);
    expect(kept.every((r) => r.state !== 'APPLIED')).toBe(true);
    // quiet, as a signed-out pass: no retry of its own
    const calls = w.sent.length;
    await settle();
    expect(w.sent.length).toBe(calls);
    // B's own pass: B's store, B's token, and A's edit stays A's
    await engine.trigger('manual');
    expect(w.sent.slice(calls).length).toBeGreaterThan(0);
    expect(w.sent.slice(calls).every(([, as]) => as === 'user-b')).toBe(true);
    expect(servers['user-b'].facets.get(note)).toBeUndefined();
    // A is back: A's edit goes, with A's token
    w.switchTo('user-a');
    await engine.trigger('manual');
    expect(servers['user-a'].facets.get(note)).toBeDefined();
    expect(w.sent.filter(([rpc]) => rpc === 'Push').map(([, as]) => as)).toEqual(['user-a']);
    expect((await outboxOf(db, 'user-a')).map((r) => r.state)).toEqual(['APPLIED']);
    dispose();
  });

  it("push: the device switches to B between the pass's Status and its Push: the Push goes as the pass's account (A) or not at all, never as B", async () => {
    const { db, servers, w, engine, dispose } = await wired();
    await engine.write((store) => store.writeFacet(note, { note: 'A' }));
    w.afterCall('Status', () => w.switchTo('user-b'));
    await engine.trigger('manual');
    expect(w.sent.filter(([rpc]) => rpc === 'Push')).toEqual([]);
    expect(servers['user-b'].facets.get(note)).toBeUndefined();
    expect((await outboxOf(db, 'user-a')).every((r) => r.state !== 'APPLIED')).toBe(true);
    dispose();
  });

  it("pull: the device switches to B before a Delta reads its token: none of B's rows land in A's store, and B's own pass pulls them into B's", async () => {
    const { db, servers, w, engine, dispose } = await wired();
    seedCopies(servers['user-b'], 3);
    w.at('Delta', () => w.switchTo('user-b'));
    await engine.trigger('manual');
    expect((await (await storeOf(db, 'user-a')).getView()).copies).toHaveLength(0);
    await engine.trigger('manual');
    expect((await (await storeOf(db, 'user-b')).getView()).copies).toHaveLength(3);
    expect((await (await storeOf(db, 'user-a')).getView()).copies).toHaveLength(0);
    dispose();
  });

  it('the first sync after a sign-in goes as the account that signed in', async () => {
    const { servers, w, engine, dispose } = await wired('signed-out');
    w.s.set.sub(undefined);
    await settle();
    expect(w.sent).toEqual([]);
    w.s.set.sub('user-a');
    w.s.status.value = 'signed-in';
    await vi.waitFor(() => expect(engine.state.value).toMatchObject({ phase: 'idle', reachability: 'reachable' }));
    await engine.write((store) => store.writeFacet(note, { note: 'A' }));
    await engine.trigger('manual');
    expect(servers['user-a'].facets.get(note)).toBeDefined();
    expect(w.sent.every(([, as]) => as === 'user-a')).toBe(true);
    dispose();
  });

  it('offline, then online: the edit goes as the same account', async () => {
    const { servers, w, engine, dispose } = await wired();
    w.offline(true);
    await engine.write((store) => store.writeFacet(note, { note: 'A' }));
    await engine.trigger('manual');
    expect(engine.state.value.pending).toBe(1);
    w.offline(false);
    await engine.trigger('manual');
    expect(servers['user-a'].facets.get(note)).toBeDefined();
    expect(engine.state.value.pending).toBe(0);
    expect(w.sent.every(([, as]) => as === 'user-a')).toBe(true);
    dispose();
  });

  it('a re-auth of the same account: held, then its edit goes as that account', async () => {
    const { servers, w, engine, dispose } = await wired();
    w.s.status.value = 'reauth-required';
    await engine.write((store) => store.writeFacet(note, { note: 'A' }));
    await settle();
    expect(servers['user-a'].facets.get(note)).toBeUndefined();
    w.s.status.value = 'signed-in';
    await vi.waitFor(() => expect(servers['user-a'].facets.get(note)).toBeDefined());
    expect(w.sent.every(([, as]) => as === 'user-a')).toBe(true);
    dispose();
  });
});
