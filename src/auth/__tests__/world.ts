// One simulated device-and-network: a fake IdP and coordinator behind a routed
// fetch, a shared IndexedDB (fake-indexeddb) and a shared lock manager, so two
// AuthSessions built here behave like two tabs of the same origin.
import { IDBFactory } from 'fake-indexeddb';
import { openLocalDb, type LocalDb } from '../../storage/localDb';
import type { OidcConfig } from '../config';
import { localDbOwner } from '../index';
import { AuthSession } from '../session';
import { APP_ORIGIN, FakeCoordinator, FakeIdp, FakeNet, MemoryLocks, SUB_A, T0 } from './fakes';

export interface TabOptions {
  /** Device clock minus the servers' clock. */
  skewMs?: number;
  /** Omit to exercise the no-Web-Locks fallback. */
  locks?: MemoryLocks | null;
  timeoutMs?: number;
  /** Stands in for the store owner, given the default one. */
  db?: (open: () => Promise<LocalDb>) => Promise<LocalDb>;
  /** The device's CacheStorage (src/test/fakeCaches.ts); the device's IndexedDB is the world's own. */
  caches?: CacheStorage;
  /** The device's localStorage. */
  localStorage?: Storage;
  /** The browser tab's sessionStorage: a reload of the page finds the same one. */
  sessionStorage?: Storage;
  /** The page was loaded by a reload. */
  reloaded?: boolean;
  /** Told when this tab changes the account (createBrowserSession tells the other pages). */
  announce?: () => void;
  /** The build's sign-in server; the fake IdP's own by default. */
  config?: OidcConfig;
}

export class World {
  t = T0;
  readonly net = new FakeNet();
  readonly locks = new MemoryLocks();
  readonly factory = new IDBFactory();
  readonly navigations: string[] = [];

  readonly idp: FakeIdp;
  readonly coord: FakeCoordinator;

  private constructor(idp: FakeIdp, coord: FakeCoordinator) {
    this.idp = idp;
    this.coord = coord;
  }

  /** `idpHosts`: more hosts the one IdP answers on (its move to a new host). */
  static async create(idpHosts: string[] = []): Promise<World> {
    const idp = await FakeIdp.create();
    const coord = new FakeCoordinator(idp);
    const world = new World(idp, coord);
    idp.now = () => world.t;
    coord.serverNow = () => world.t;
    for (const host of idpHosts) idp.origins.add(host);
    for (const host of idp.origins) world.net.route(host, idp.handler);
    world.net.route(APP_ORIGIN, coord.handler);
    return world;
  }

  tab(options: TabOptions = {}): AuthSession {
    // The page's own store owner, so every tab here loses and reopens its store as a page does,
    // and learns of a newer build taking the store as createBrowserSession's tab does.
    let tab: AuthSession | undefined;
    const open = localDbOwner(this.factory, () => tab?.reloadRequired());
    tab = new AuthSession({
      db: options.db === undefined ? open : () => options.db!(open),
      config: options.config ?? this.idp.config,
      origin: APP_ORIGIN,
      fetch: this.net.fetch,
      navigate: (url) => {
        this.navigations.push(url);
        // a sign-out that reaches the sign-in server ends its session in this browser
        if (new URL(url).pathname === '/flows/-/cancel/' && !this.net.offline) this.idp.browser = undefined;
      },
      ...(options.locks === null ? {} : { locks: options.locks ?? this.locks }),
      now: () => this.t + (options.skewMs ?? 0),
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      ...(options.caches === undefined ? {} : { caches: options.caches, indexedDB: this.factory }),
      ...(options.localStorage === undefined ? {} : { localStorage: options.localStorage }),
      ...(options.sessionStorage === undefined ? {} : { sessionStorage: options.sessionStorage }),
      ...(options.reloaded === undefined ? {} : { reloaded: options.reloaded }),
      ...(options.announce === undefined ? {} : { announce: options.announce }),
    });
    return tab;
  }

  /** Sign in through the IdP the way the browser would: navigate, authorize, come back to /callback. */
  async signIn(session: AuthSession, sub = SUB_A, returnTo = '/'): Promise<{ sub: string; returnTo: string }> {
    await session.signIn(returnTo);
    const callback = this.idp.authorize(this.navigations.at(-1)!, sub);
    return session.completeSignIn(callback);
  }

  /** A second connection for looking at what the store holds. */
  inspect(): Promise<LocalDb> {
    return openLocalDb({ factory: this.factory });
  }

  /** Another page deletes the whole store, as a 'remove data from this device' action would. */
  deleteStore(): Promise<void> {
    return new Promise((resolve, reject) => {
      const req = this.factory.deleteDatabase('fc-mobile');
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('delete blocked by an open connection'));
    });
  }

  statuses(from = 0): number[] {
    return this.coord.log.slice(from).map((e) => e.status);
  }
}

export const compareUrl = `${APP_ORIGIN}/api/coordinator.v1.CompareService/Compare`;

export const compareInit = (gtin14 = '04580416940269'): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', 'connect-protocol-version': '1' },
  body: JSON.stringify({ gtin14 }),
});
