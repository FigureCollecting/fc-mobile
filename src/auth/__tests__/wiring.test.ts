import { afterEach, describe, expect, it, vi } from 'vitest';
import { forceCloseDatabase, IDBFactory } from 'fake-indexeddb';
import { createE2eHooks, installE2eHooks } from '../e2eHooks';
import { createBrowserSession, getAuthSession, localDbOwner } from '../index';
import { unwrap } from 'idb';
import { configuredOidc } from '../config';
import { defaultLocks, InTabLocks } from '../locks';
import { NetworkError } from '../errors';
import { LOCAL_DB_VERSION, openLocalDb } from '../../storage/localDb';
import { createClient } from '@connectrpc/connect';
import { CompareService } from '@figurecollecting/fc-api-contract';
import { createCoordinatorTransport } from '../../api/transport';
import { World } from './world';
import { fakeCaches } from '../../test/fakeCaches';
import { OWNED_MEDIA_CACHE } from '../../media/keptImages';
import { APP_ORIGIN, SUB_A } from './fakes';

describe('e2e hooks', () => {
  it('drive a Compare, the session route, sign-in and sign-out through the real session', async () => {
    const world = await World.create();
    const tab = world.tab();
    const hooks = createE2eHooks(tab);
    expect(await hooks.compare('04580416940269')).toMatchObject({ ok: false, code: 'Unauthenticated' });
    await world.signIn(tab);
    expect(hooks.status()).toBe('signed-in');
    expect(hooks.sub()).toBe(SUB_A);
    expect(await hooks.compare('04580416940269')).toEqual({ ok: true, redacted: [] });
    expect(await hooks.session()).toMatchObject({ status: 200, body: { deviceId: expect.any(String) } });
    await hooks.signIn('/x');
    expect(new URL(world.navigations.at(-1)!).searchParams.get('client_id')).toBe('fc-coordinator');
    await hooks.signOut();
    expect(hooks.status()).toBe('signed-out');
  });

  it('report an answer without coverage as nothing redacted', async () => {
    const world = await World.create();
    const tab = world.tab();
    await world.signIn(tab);
    const handler = world.coord.handler;
    world.net.route(APP_ORIGIN, async (req) => {
      const res = await handler(req);
      return res.status === 200 ? Response.json({ resultJson: '{}' }, { headers: res.headers }) : res;
    });
    expect(await createE2eHooks(tab).compare('1')).toEqual({ ok: true, redacted: [] });
  });

  it('install on a target object', () => {
    const target: { __fcAuth?: unknown } = {};
    installE2eHooks({} as never, target);
    expect(target.__fcAuth).toBeDefined();
  });
});

describe('browser wiring', () => {
  it("lends the session's local store to the sync engine: one connection while it lives", async () => {
    const session = createBrowserSession({ location: { origin: APP_ORIGIN, assign: vi.fn() }, fetch: vi.fn(), indexedDB: new IDBFactory() });
    const db = await session.localDb();
    expect(db.version).toBe(LOCAL_DB_VERSION);
    expect(await session.localDb()).toBe(db);
  });

  it('getAuthSession is one session per page, on the configured IdP, that opens nothing until used', () => {
    const session = getAuthSession();
    expect(getAuthSession()).toBe(session);
    expect(session.status.value).toBe('loading');
    expect(session.config).toEqual(configuredOidc());
  });

  it("leaves the page's fetch as the browser gave it: the trace header is added inside the DPoP fetch only", async () => {
    const original = window.fetch;
    const session = createBrowserSession(window);
    const client = createClient(CompareService, createCoordinatorTransport(session.fetch));
    await expect(client.compare({})).rejects.toMatchObject({ name: 'ConnectError' });
    expect(window.fetch).toBe(original);
    expect(globalThis.fetch).toBe(original);
  });

  it('createBrowserSession uses the window it is given for storage, fetch and navigation', async () => {
    const assign = vi.fn();
    const fetchFn = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const session = createBrowserSession({ location: { origin: APP_ORIGIN, assign }, fetch: fetchFn, indexedDB: new IDBFactory() });
    expect(await session.start()).toBe('signed-out');
    await session.signIn('/');
    const authorize = new URL(assign.mock.calls[0]![0] as string);
    expect(authorize.searchParams.get('redirect_uri')).toBe(`${APP_ORIGIN}/callback`);
    const state = authorize.searchParams.get('state')!;
    const err = await session.completeSignIn(`${APP_ORIGIN}/callback?code=c&state=${state}`).catch((e: unknown) => e);
    expect((err as Error).cause).toBeInstanceOf(NetworkError);
    expect(fetchFn).toHaveBeenCalledWith(configuredOidc().tokenEndpoint, expect.objectContaining({ method: 'POST' }));
  });

  it("SHOWC-U6a: clears the window's image caches for an account they were not filled for, and starts without CacheStorage", async () => {
    const factory = new IDBFactory();
    await seedSignedIn(factory);
    const storage = fakeCaches();
    await (await storage.open(OWNED_MEDIA_CACHE)).put('https://images.figurecollecting.com/d/aaaa', new Response('a'));
    const page = { location: { origin: APP_ORIGIN, assign: vi.fn() }, fetch: vi.fn(), indexedDB: factory };
    expect(await createBrowserSession({ ...page, caches: storage }).start()).toBe('signed-in');
    expect(storage.stores.has(OWNED_MEDIA_CACHE)).toBe(false);
    expect(await createBrowserSession({ ...page, caches: undefined }).start()).toBe('signed-in');
  });

  it("SHOWC-U6a: forgets the recent searches in the window's localStorage, and starts where reading it throws", async () => {
    const factory = new IDBFactory();
    await seedSignedIn(factory);
    localStorage.setItem('fc-recent-searches', '["a"]');
    localStorage.setItem('fc-theme', 'light');
    const page = { location: { origin: APP_ORIGIN, assign: vi.fn() }, fetch: vi.fn(), indexedDB: factory };
    const blocked = Object.defineProperty({ ...page }, 'localStorage', {
      get: () => {
        throw new DOMException('storage is blocked', 'SecurityError');
      },
    });
    expect(await createBrowserSession(blocked).start()).toBe('signed-in');
    expect(localStorage.getItem('fc-recent-searches')).toBe('["a"]');
    await (await openLocalDb({ factory })).delete('auth', 'images');
    expect(await createBrowserSession({ ...page, localStorage }).start()).toBe('signed-in');
    expect(localStorage.getItem('fc-recent-searches')).toBeNull();
    expect(localStorage.getItem('fc-theme')).toBe('light');
  });
});

const settle = <T>(req: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

async function seedSignedIn(factory: IDBFactory): Promise<void> {
  const seed = await openLocalDb({ factory });
  await seed.put('auth', { sub: SUB_A, accessToken: 'at', refreshToken: 'rt', expiresAt: Date.now() + 600_000, scope: 'openid' }, `tokens:${SUB_A}`);
  await seed.put('auth', { sub: SUB_A }, 'current');
  seed.close();
}

/** Every connection the factory opens from here on, in order. */
function recordOpens(factory: IDBFactory): IDBDatabase[] {
  const opened: IDBDatabase[] = [];
  const open = factory.open.bind(factory);
  factory.open = (name: string, version?: number) => {
    const req = open(name, version);
    req.addEventListener('success', () => opened.push(req.result));
    return req;
  };
  return opened;
}

describe('browser wiring: SHOWC-U6a F1, the other pages of a sign-out or sign-in', () => {
  const page = (factory: IDBFactory, caches = fakeCaches()) => {
    const location = { origin: APP_ORIGIN, assign: vi.fn(), reload: vi.fn() };
    return { location, session: createBrowserSession({ location, fetch: vi.fn(), indexedDB: factory, caches, localStorage }) };
  };

  it('a sign-out reloads every other page of the app, which then shows and keeps nothing more of the account; not itself', async () => {
    const factory = new IDBFactory();
    await seedSignedIn(factory);
    const caches = fakeCaches();
    const stale = page(factory, caches);
    const here = page(factory, caches);
    expect(await stale.session.start()).toBe('signed-in');
    expect(await here.session.start()).toBe('signed-in');
    expect(stale.session.current()).toBe(true);
    await here.session.signOut();
    // before the message arrives, the epoch already stops the other page's writes
    expect(stale.session.current()).toBe(false);
    await vi.waitFor(() => expect(stale.location.reload).toHaveBeenCalledTimes(1));
    expect(here.location.reload).not.toHaveBeenCalled();
    expect(here.session.current()).toBe(true);
  });

  it('a page that started after the sign-out writes for the device again', async () => {
    const factory = new IDBFactory();
    await seedSignedIn(factory);
    const caches = fakeCaches();
    const here = page(factory, caches);
    await here.session.start();
    await here.session.signOut();
    const next = page(factory, caches);
    expect(await next.session.start()).toBe('signed-out');
    expect(next.session.current()).toBe(true);
  });

  it('a page where the browser has no BroadcastChannel still signs out', async () => {
    const factory = new IDBFactory();
    await seedSignedIn(factory);
    vi.stubGlobal('BroadcastChannel', undefined);
    try {
      const here = page(factory);
      await here.session.start();
      await expect(here.session.signOut()).resolves.toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('browser wiring: a sign-out the tab still owes the sign-in server', () => {
  const boot = async (type: string | undefined): Promise<string[]> => {
    sessionStorage.setItem('fc-sign-out-owed', '1');
    const assign = vi.fn();
    const performance = type === undefined ? undefined : { getEntriesByType: () => [{ type }] };
    const page = { location: { origin: APP_ORIGIN, assign }, fetch: vi.fn(async () => new Response()), indexedDB: new IDBFactory(), sessionStorage, performance };
    expect(await createBrowserSession(page).boot()).toBe('signed-out');
    expect(sessionStorage.getItem('fc-sign-out-owed')).toBeNull();
    return assign.mock.calls.map(([url]) => new URL(url as string).pathname);
  };

  it('is taken up by a page the browser reloaded, and by no other', async () => {
    expect(await boot('reload')).toEqual(['/flows/-/cancel/']);
    expect(await boot('navigate')).toEqual([]);
    expect(await boot('back_forward')).toEqual([]);
    expect(await boot(undefined)).toEqual([]);
  });
});

describe('browser wiring: the store closed by another page', () => {
  it('createBrowserSession reopens it on the next call instead of failing on the closed connection', async () => {
    const factory = new IDBFactory();
    await seedSignedIn(factory);
    const fetchFn = vi.fn(async () => new Response(null, { status: 500 }));
    const session = createBrowserSession({ location: { origin: APP_ORIGIN, assign: vi.fn() }, fetch: fetchFn, indexedDB: factory });
    expect(await session.start()).toBe('signed-in');
    await new Promise<void>((resolve, reject) => {
      const req = factory.deleteDatabase('fc-mobile');
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('blocked'));
    });
    await expect(session.fetch(`${APP_ORIGIN}/api/auth/session`)).rejects.toMatchObject({ reason: 'signed_out' });
    expect(session.status.value).toBe('signed-out');
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('createBrowserSession retries a failed open on the next call instead of keeping the failure', async () => {
    const factory = new IDBFactory();
    await seedSignedIn(factory);
    const fetchFn = vi.fn(async () => new Response(null, { status: 500 }));
    const session = createBrowserSession({ location: { origin: APP_ORIGIN, assign: vi.fn() }, fetch: fetchFn, indexedDB: factory });
    expect(await session.start()).toBe('signed-in');
    // A newer build upgrades the store: this build cannot open it, and asks for a reload.
    (await settle(factory.open('fc-mobile', LOCAL_DB_VERSION + 1))).close();
    expect(session.status.value).toBe('reload-required');
    await expect(session.fetch(`${APP_ORIGIN}/api/auth/session`)).rejects.toMatchObject({
      name: 'ReloadRequiredError',
      cause: expect.objectContaining({ name: 'VersionError' }),
    });
    // The newer store goes away: the next call opens a fresh one.
    await settle(factory.deleteDatabase('fc-mobile'));
    await expect(session.fetch(`${APP_ORIGIN}/api/auth/session`)).rejects.toMatchObject({ reason: 'signed_out' });
    expect(session.status.value).toBe('signed-out');
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('createBrowserSession recovers a page loaded while a newer build owns the store, once that store is gone', async () => {
    const factory = new IDBFactory();
    (await settle(factory.open('fc-mobile', LOCAL_DB_VERSION + 1))).close();
    const fetchFn = vi.fn(async () => new Response(null, { status: 500 }));
    const session = createBrowserSession({ location: { origin: APP_ORIGIN, assign: vi.fn() }, fetch: fetchFn, indexedDB: factory });
    await expect(session.start()).rejects.toMatchObject({ name: 'ReloadRequiredError' });
    expect(session.status.value).toBe('reload-required');
    await settle(factory.deleteDatabase('fc-mobile'));
    await expect(session.fetch(`${APP_ORIGIN}/api/auth/session`)).rejects.toMatchObject({ reason: 'signed_out' });
    expect(await session.start()).toBe('signed-out');
    expect(session.status.value).toBe('signed-out');
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('createBrowserSession keeps one connection while the store stays open', async () => {
    const factory = new IDBFactory();
    await seedSignedIn(factory);
    const opened = recordOpens(factory);
    const assign = vi.fn();
    const session = createBrowserSession({ location: { origin: APP_ORIGIN, assign }, fetch: vi.fn(async () => new Response(null)), indexedDB: factory });
    expect(await session.start()).toBe('signed-in');
    await session.signIn('/');
    await session.signIn('/');
    expect(assign).toHaveBeenCalledTimes(2);
    expect(opened).toHaveLength(1);
  });

  it('createBrowserSession reopens after the browser force-closes the store, and is then signed out', async () => {
    const factory = new IDBFactory();
    await seedSignedIn(factory);
    const opened = recordOpens(factory);
    const fetchFn = vi.fn(async () => new Response(null, { status: 500 }));
    const session = createBrowserSession({ location: { origin: APP_ORIGIN, assign: vi.fn() }, fetch: fetchFn, indexedDB: factory });
    expect(await session.start()).toBe('signed-in');
    // Site data cleared while the page is open: the browser closes the connection and deletes the store.
    const closed = new Promise<void>((resolve) => opened[0]!.addEventListener('close', () => resolve()));
    forceCloseDatabase(opened[0] as never);
    await closed;
    await settle(factory.deleteDatabase('fc-mobile'));
    await expect(session.fetch(`${APP_ORIGIN}/api/auth/session`)).rejects.toMatchObject({ reason: 'signed_out' });
    expect(session.status.value).toBe('signed-out');
    expect(opened).toHaveLength(2);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe('localDbOwner: only the memoised connection clears the memo', () => {
  it('ignores a late close from a connection it already dropped, and keeps the newer one', async () => {
    const factory = new IDBFactory();
    await seedSignedIn(factory);
    const opened = recordOpens(factory);
    const owner = localDbOwner(factory);
    const a = await owner();
    // Another page deletes the store: a gets versionchange, closes itself, and is dropped.
    await settle(factory.deleteDatabase('fc-mobile'));
    const b = await owner();
    expect(b).not.toBe(a);
    // The browser then reports a forced close of a, the connection already gone.
    forceCloseDatabase(unwrap(a) as never);
    expect(await owner()).toBe(b);
    expect(opened).toHaveLength(2);
  });
});

describe('locks', () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'locks');
  });

  it('use Web Locks when the browser has them', async () => {
    const request = vi.fn((_name: string, cb: () => Promise<number>) => cb());
    Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true });
    expect(await defaultLocks().request('n', async () => 7)).toBe(7);
    expect(request).toHaveBeenCalledWith('n', expect.any(Function));
  });

  it('fall back to an in-tab queue that keeps running after a failure', async () => {
    const locks = defaultLocks();
    expect(locks).toBeInstanceOf(InTabLocks);
    const order: string[] = [];
    const first = locks.request('n', async () => {
      order.push('a');
      throw new Error('a failed');
    });
    const second = locks.request('n', async () => {
      order.push('b');
      return 'b';
    });
    await expect(first).rejects.toThrow('a failed');
    expect(await second).toBe('b');
    expect(order).toEqual(['a', 'b']);
  });
});
