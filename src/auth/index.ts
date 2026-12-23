// The page's one AuthSession, wired to the browser. Nothing opens IndexedDB or
// touches the network until the session is first used.
import { openLocalDb, type LocalDb } from '../storage/localDb';
import { configuredOidc } from './config';
import { AuthSession } from './session';

export interface BrowserLike {
  location: { origin: string; assign(url: string): void; reload?(): void };
  fetch: typeof fetch;
  indexedDB: IDBFactory;
  /** Absent where the page is not served securely. */
  caches?: CacheStorage | undefined;
  /** Reading it throws where the browser blocks storage. */
  localStorage?: Storage | undefined;
  /** Likewise. */
  sessionStorage?: Storage | undefined;
  performance?: { getEntriesByType?(type: string): readonly unknown[] } | undefined;
}

/** Whether this document was loaded by a reload, not by a link, an address or a return from another page. */
function wasReloaded(win: BrowserLike): boolean {
  return (win.performance?.getEntriesByType?.('navigation')[0] as { type?: unknown } | undefined)?.type === 'reload';
}

function storageOf(win: BrowserLike, name: 'localStorage' | 'sessionStorage'): Storage | undefined {
  try {
    return win[name];
  } catch {
    return undefined;
  }
}

/**
 * The local store, opened on first use and kept while its connection lives. Another page
 * deleting or upgrading the store, or the browser clearing site data, closes the connection;
 * the next call opens a fresh one. A store a newer build upgraded cannot be opened by this
 * code: `onNewerBuild` hears of it as the newer build asks, that open fails, and the next
 * call retries it. Only the connection the owner currently holds can clear it: a late event
 * from one it already dropped leaves the newer one alone.
 */
export function localDbOwner(factory: IDBFactory, onNewerBuild?: () => void): () => Promise<LocalDb> {
  let db: Promise<LocalDb> | undefined;
  return () => {
    if (db !== undefined) return db;
    const drop = (): void => {
      if (db === mine) db = undefined;
    };
    const onVersionChange = (newVersion: number | null): void => {
      drop();
      // null is a delete: the next open starts an empty store this build can use.
      if (newVersion !== null) onNewerBuild?.();
    };
    const mine: Promise<LocalDb> = openLocalDb({ factory, onVersionChange, onClose: drop }).catch((err: unknown) => {
      drop();
      throw err;
    });
    db = mine;
    return mine;
  };
}

/** SHOWC-U6a F1: the channel each page of the app hears another page's sign-out or sign-in on. */
export const ACCOUNT_CHANNEL = 'fc-account';

/**
 * A page that hears another page's sign-out or sign-in reloads: what it shows, runs and would write for the account it
 * showed ends, and its new start reads the device's account. Returns the announce for this page's own changes.
 */
function accountChannel(win: BrowserLike): (() => void) | undefined {
  if (typeof BroadcastChannel === 'undefined') return undefined;
  const channel = new BroadcastChannel(ACCOUNT_CHANNEL);
  channel.addEventListener('message', () => win.location.reload?.());
  // Node's channel (tests) holds its process open; a browser's has no unref
  (channel as { unref?: () => void }).unref?.();
  return () => channel.postMessage('changed');
}

export function createBrowserSession(win: BrowserLike): AuthSession {
  const local = storageOf(win, 'localStorage');
  const perTab = storageOf(win, 'sessionStorage');
  const announce = accountChannel(win);
  const session: AuthSession = new AuthSession({
    db: localDbOwner(win.indexedDB, () => session.reloadRequired()),
    config: configuredOidc(),
    origin: win.location.origin,
    fetch: (input, init) => win.fetch(input, init),
    navigate: (url) => win.location.assign(url),
    indexedDB: win.indexedDB,
    reloaded: wasReloaded(win),
    ...(win.caches === undefined ? {} : { caches: win.caches }),
    ...(local === undefined ? {} : { localStorage: local }),
    ...(perTab === undefined ? {} : { sessionStorage: perTab }),
    ...(announce === undefined ? {} : { announce }),
  });
  return session;
}

let session: AuthSession | undefined;

export function getAuthSession(): AuthSession {
  session ??= createBrowserSession(window);
  return session;
}
