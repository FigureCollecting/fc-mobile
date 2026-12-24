// Sign Out ends, one way or the other: every wait of it has a limit, a full disk does not keep the tokens while there are
// pictures to delete, and when the tokens could not be removed it says so instead of claiming a sign-out.
import { describe, expect, it, vi } from 'vitest';
import { fakeCaches, type FakeCaches } from '../../test/fakeCaches';
import { holdKeptImages, OWNED_MEDIA_CACHE } from '../../media/keptImages';
import { ACCOUNT_EPOCH_KEY } from '../../local/accountWrites';
import type { LocalDb } from '../../storage/localDb';
import { runTxWithin } from '../../storage/tx';
import type { AuthSession, AuthStatus } from '../session';
import { AuthStore } from '../store';
import { IDP_ORIGIN, SUB_A, SUB_B } from './fakes';
import { World, compareInit, compareUrl, type TabOptions } from './world';

const TEN_MIN = 600_000;
const never = <T>(): Promise<T> => new Promise<T>(() => undefined);
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v)),
  };
}

async function tokenRows(world: World): Promise<string[]> {
  const db = await world.inspect();
  const keys = (await db.getAllKeys('auth')).map(String).filter((k) => k.startsWith('tokens:') || k === 'current');
  db.close();
  return keys;
}

/** How a promise ends within `ms`. */
const within = (p: Promise<unknown>, ms: number): Promise<string> =>
  Promise.race([p.then(() => 'done', () => 'failed'), wait(ms).then(() => 'STILL WAITING')]);

/** Another window's transaction on the auth store, kept open until release(). A readonly one lets reads through, no write. */
async function holdStore(world: World, mode: 'readonly' | 'readwrite' = 'readwrite'): Promise<{ release: () => void; released: Promise<void> }> {
  return (await otherWindow(world))(mode);
}

/** The same, the other window open already: it asks for the store at the very moment of the call. */
async function otherWindow(world: World): Promise<(mode: 'readonly' | 'readwrite') => { release: () => void; released: Promise<void> }> {
  const raw = await new Promise<IDBDatabase>((resolve) => {
    const req = world.factory.open('fc-mobile');
    req.onsuccess = () => resolve(req.result);
  });
  return (mode) => {
    const tx = raw.transaction('auth', mode);
    let holding = true;
    const again = (): void => {
      if (holding) tx.objectStore('auth').get('current').onsuccess = again;
    };
    again();
    const released = new Promise<void>((resolve) => {
      tx.oncomplete = () => {
        raw.close();
        resolve();
      };
    });
    return { release: () => (holding = false), released };
  };
}

/** The store of a full disk: a transaction that deletes a token row (or puts an `ends:` one) fails with `error(its op)` while it returns one. */
function fullDisk(db: LocalDb, error: (op: 'delete' | 'put') => DOMException | undefined): LocalDb {
  const refuse = <T extends object>(target: T): T =>
    new Proxy(target, {
      get(t, prop) {
        const value: unknown = Reflect.get(t, prop, t);
        if (typeof value !== 'function') return value;
        if (prop === 'transaction' || prop === 'objectStore') return (...a: unknown[]) => refuse(value.apply(t, a) as object);
        if (prop === 'delete')
          return (key: unknown) => {
            const refused = String(key).startsWith('tokens:') ? error('delete') : undefined;
            return refused === undefined ? (value.call(t, key) as unknown) : Promise.reject(refused);
          };
        if (prop === 'put')
          return (...row: unknown[]) => {
            const refused = String(row[1]).startsWith('ends:') ? error('put') : undefined;
            return refused === undefined ? (value.apply(t, row) as unknown) : Promise.reject(refused);
          };
        return value.bind(t) as unknown;
      },
    });
  return refuse(db);
}

interface Device {
  world: World;
  caches: FakeCaches;
  sessionStorage: Storage;
  localStorage: Storage;
  told: () => number;
  tab: (options?: TabOptions) => AuthSession;
}

/** A device with A signed in and one of A's pictures kept. */
async function device(options: TabOptions = {}): Promise<Device & { page: AuthSession }> {
  const world = await World.create();
  const caches = fakeCaches();
  const [sessionStorage, localStorage] = [memoryStorage(), memoryStorage()];
  let told = 0;
  const tab = (more: TabOptions = {}): AuthSession => world.tab({ caches, sessionStorage, localStorage, announce: () => void (told += 1), ...more });
  const page = tab(options);
  await world.signIn(page, SUB_A);
  await (await caches.open(OWNED_MEDIA_CACHE)).put('https://img.test/a.jpg', new Response('x'));
  told = 0;
  world.navigations.length = 0;
  return { world, caches, sessionStorage, localStorage, told: () => told, tab, page };
}

describe('every wait of Sign Out has a limit', () => {
  it('the picture clear never ends: signed out, the other windows told, off to the server, and the next page starts', async () => {
    const d = await device();
    d.caches.delete = () => never();
    expect(await within(d.page.signOut(), 6_000)).toBe('done');
    expect(await tokenRows(d.world)).toEqual([]);
    expect(d.told()).toBe(1);
    expect(d.world.navigations).toHaveLength(1);
    expect(d.page.status.value).toBe('signed-out');
    const next = d.tab();
    expect(await within(next.boot(), 6_000)).toBe('done');
    expect(next.status.value).toBe('signed-out');
  }, 20_000);

  it('the other windows are told while the pictures are still being cleared', async () => {
    const d = await device();
    let toldAtClear: number | undefined;
    const del = d.caches.delete.bind(d.caches);
    d.caches.delete = async (name) => {
      toldAtClear ??= d.told();
      return del(name);
    };
    await d.page.signOut();
    expect(toldAtClear).toBe(1);
    expect(await d.caches.keys()).not.toContain(OWNED_MEDIA_CACHE);
  });

  it('another window holds the store: it fails within the limit, says so, and the delete does not land afterwards', async () => {
    const d = await device();
    const held = await holdStore(d.world);
    expect(await within(d.page.signOut(), 6_000)).toBe('failed');
    expect(d.page.status.value).toBe('signed-in');
    expect(d.world.navigations).toEqual([]);
    expect(d.told()).toBe(0);
    held.release();
    await held.released;
    await wait(50);
    expect(await tokenRows(d.world)).toEqual(['current', `tokens:${SUB_A}`]);
    expect((await d.page.fetch(compareUrl, compareInit())).status).toBe(200);
    // and pressed again, it goes through
    await d.page.signOut();
    expect(await tokenRows(d.world)).toEqual([]);
    expect(d.world.navigations).toHaveLength(1);
  }, 20_000);

  it('the store does not open any more: it fails within the limit, and works once the store does', async () => {
    let stuck = false;
    const d = await device({ db: (open) => (stuck ? never() : open()) });
    stuck = true;
    expect(await within(d.page.signOut(), 8_000)).toBe('failed');
    expect(d.page.status.value).toBe('signed-in');
    stuck = false;
    await d.page.signOut();
    expect(await tokenRows(d.world)).toEqual([]);
  }, 20_000);

  it('a start that hangs on the pictures of an earlier build does not hold it, nor sign the page in again later', async () => {
    const d = await device();
    const db = await d.world.inspect();
    await db.delete('auth', 'images');
    db.close();
    let clear!: () => void;
    const gate = new Promise<void>((r) => (clear = r));
    const del = d.caches.delete.bind(d.caches);
    d.caches.delete = async (name) => {
      await gate;
      return del(name);
    };
    d.caches.has = () => never();
    const page = d.tab();
    const boot = page.boot();
    const seen: AuthStatus[] = [];
    page.status.subscribe((s) => seen.push(s));
    expect(await within(page.signOut(), 9_000)).toBe('done');
    clear();
    // the start gives up on the pictures too, after the tokens are gone
    expect(await within(boot, 6_000)).toBe('done');
    expect(await tokenRows(d.world)).toEqual([]);
    expect(seen).not.toContain('signed-in');
    expect(page.status.value).toBe('signed-out');
    expect(page.sub()).toBeUndefined();
    holdKeptImages(false);
  }, 30_000);
});

describe('a start while another window keeps every write of the store waiting', () => {
  it.each([false, true])('knows who is signed in at once (a token row of somebody else left: %s)', async (left) => {
    const d = await device();
    const stray = `tokens:${SUB_B}`;
    if (left) {
      const db = await d.world.inspect();
      await db.put('auth', { ...((await db.get('auth', `tokens:${SUB_A}`)) as object), sub: SUB_B } as never, stray);
      db.close();
    }
    const held = await holdStore(d.world, 'readonly');
    const page = d.tab();
    expect(await within(page.boot(), 1_500)).toBe('done');
    expect(page.status.value).toBe('signed-in');
    expect(page.sub()).toBe(SUB_A);
    held.release();
    await held.released;
    await vi.waitFor(async () => expect(await tokenRows(d.world)).toEqual(['current', `tokens:${SUB_A}`]));
  }, 20_000);

  it('a token row without a current account signs nobody in', async () => {
    const d = await device();
    const db = await d.world.inspect();
    await db.delete('auth', 'current');
    await db.put('auth', { sub: null }, 'images');
    db.close();
    const held = await holdStore(d.world, 'readonly');
    const page = d.tab();
    expect(await within(page.boot(), 1_500)).toBe('done');
    expect(page.status.value).toBe('signed-out');
    expect(page.sub()).toBeUndefined();
    held.release();
    await held.released;
    await vi.waitFor(async () => expect(await tokenRows(d.world)).toEqual([]));
  }, 20_000);
});

describe('the disk is full', () => {
  const quota = (): DOMException => new DOMException('no space', 'QuotaExceededError');

  it('makes room with the pictures, then deletes the tokens', async () => {
    let caches: FakeCaches | undefined;
    const d = await device({ db: async (open) => fullDisk(await open(), () => (caches?.stores.has(OWNED_MEDIA_CACHE) === true ? quota() : undefined)) });
    caches = d.caches;
    await d.page.signOut();
    expect(await tokenRows(d.world)).toEqual([]);
    expect(d.page.status.value).toBe('signed-out');
    expect(d.world.navigations).toHaveLength(1);
  });

  it.each([
    ['ever', () => true, []],
    ['until the tokens are gone', (puts: number) => puts <= 1, [true]],
  ] as const)('no room to note the end of the sign-in %s: the tokens go, and the pictures only as at every sign-out', async (_, refuses, noted) => {
    let puts = 0;
    const d = await device({ db: async (open) => fullDisk(await open(), (op) => (op === 'put' && refuses((puts += 1)) ? quota() : undefined)) });
    d.world.net.offline = true;
    const deletes = vi.spyOn(d.caches, 'delete');
    let rowsAtClear: string[] | undefined;
    deletes.mockImplementation(async () => {
      rowsAtClear ??= await tokenRows(d.world);
      return true;
    });
    await d.page.signOut();
    expect(puts).toBe(2);
    expect(rowsAtClear?.filter((k) => k.startsWith('tokens:')) ?? []).toEqual([]);
    expect(await tokenRows(d.world)).toEqual([]);
    expect(d.page.status.value).toBe('signed-out');
    const db = await d.world.inspect();
    const row = (await db.get('auth', `ends:${SUB_A}`)) as { ends: { owed: boolean }[] } | undefined;
    const { full } = await new AuthStore(db).beforeSignIn();
    db.close();
    expect((row?.ends ?? []).map((e) => e.owed)).toEqual(noted);
    // noted a moment late, it still makes the next sign-in a full one: nobody gets the last person's session at the sign-in server
    expect(full).toBe(noted.length > 0);
  });

  it('no room to be made: it fails, still signed in, the unsynced edits kept, nobody told, and it works once there is room', async () => {
    let full = false;
    const d = await device({ db: async (open) => fullDisk(await open(), () => (full ? quota() : undefined)) });
    const db = await d.world.inspect();
    await db.add('outbox', { sub: SUB_A, facet_key: 'holding/h/status', op: 'upsert', payload: '{}', edit_version: 'v1', base_version: null, basis: '', state: 'PENDING', attempts: 0, created_at: 1 });
    full = true;
    expect(await within(d.page.signOut(), 6_000)).toBe('failed');
    expect(d.page.status.value).toBe('signed-in');
    expect(await tokenRows(d.world)).toEqual(['current', `tokens:${SUB_A}`]);
    expect(await db.count('outbox')).toBe(1);
    expect(await db.get('device_key', SUB_A)).toBeDefined();
    db.close();
    expect(d.told()).toBe(0);
    expect(d.world.navigations).toEqual([]);
    // the page still writes for its account, and a reload owes no server sign-out
    expect(d.page.current()).toBe(true);
    expect(d.sessionStorage.length).toBe(0);
    full = false;
    await d.page.signOut();
    expect(await tokenRows(d.world)).toEqual([]);
  });

  it('no room, and the pictures cannot be deleted either: it still ends', async () => {
    const d = await device({ db: async (open) => fullDisk(await open(), quota) });
    d.caches.delete = () => never();
    expect(await within(d.page.signOut(), 6_000)).toBe('failed');
    expect(d.page.status.value).toBe('signed-in');
  }, 20_000);
});

/** A store that refuses some deletes: `refuses(key, nth)` is asked with the key and which delete of its transaction it is. */
function refusing(db: LocalDb, refuses: (key: string, nth: number) => boolean): LocalDb {
  return new Proxy(db, {
    get(t, prop) {
      const value: unknown = Reflect.get(t, prop, t);
      if (typeof value !== 'function') return value;
      if (prop !== 'transaction') return value.bind(t) as unknown;
      return (...a: unknown[]) => {
        let n = 0;
        const tx = value.apply(t, a) as object;
        return new Proxy(tx, {
          get(x, p) {
            const v: unknown = Reflect.get(x, p, x);
            if (p !== 'objectStore') return typeof v === 'function' ? (v.bind(x) as unknown) : v;
            return (...names: unknown[]) =>
              new Proxy((v as (...n: unknown[]) => object).apply(x, names), {
                get(s, q) {
                  const w: unknown = Reflect.get(s, q, s);
                  if (typeof w !== 'function') return w;
                  if (q !== 'delete') return w.bind(s) as unknown;
                  return (key: unknown) => {
                    n += 1;
                    return refuses(String(key), n) ? Promise.reject(new DOMException('no space', 'QuotaExceededError')) : (w.call(s, key) as unknown);
                  };
                },
              });
          },
        });
      };
    },
  });
}

describe('one small delete still fits on the full disk', () => {
  it('several in one transaction do not: the tokens go all the same, with a row of somebody else’s', async () => {
    const d = await device({ db: async (open) => refusing(await open(), (_, nth) => nth > 1) });
    const db = await d.world.inspect();
    await db.put('auth', { ...((await db.get('auth', `tokens:${SUB_A}`)) as object), sub: SUB_B } as never, `tokens:${SUB_B}`);
    db.close();
    await d.page.signOut();
    expect(await tokenRows(d.world)).toEqual([]);
    expect(d.page.status.value).toBe('signed-out');
  });

  it('only the first gets through: that is a sign-out, and the next start does the rest', async () => {
    const d = await device({ db: async (open) => refusing(await open(), (key) => key === 'current') });
    await d.page.signOut();
    expect(await tokenRows(d.world)).toEqual(['current']);
    expect(d.page.status.value).toBe('signed-out');
    expect(d.told()).toBe(1);
    expect(d.world.navigations).toHaveLength(1);
    const next = d.tab();
    expect(await next.boot()).toBe('signed-out');
    await vi.waitFor(async () => expect(await tokenRows(d.world)).toEqual([]));
  });
});

it('another window takes the store right after the tokens’ delete: the sign-out goes on, and the rest is cleaned up later', async () => {
  let hold: Awaited<ReturnType<typeof otherWindow>> | undefined;
  let held: ReturnType<NonNullable<typeof hold>> | undefined;
  const d = await device({
    db: async (open) =>
      refusing(await open(), (key) => {
        // asked for while that delete's transaction runs, so it is next in line, before anything else of the sign-out
        if (key.startsWith('tokens:')) held ??= hold?.('readwrite');
        return false;
      }),
  });
  hold = await otherWindow(d.world);
  const out = d.page.signOut();
  // at once, not behind the clean-up: this page may be closed any moment
  await vi.waitFor(() => expect({ revoked: d.world.idp.revocations.length, told: d.told() }).toEqual({ revoked: 1, told: 1 }), { timeout: 1_500 });
  expect(await within(out, 9_000)).toBe('done');
  expect(held).toBeDefined();
  expect(d.told()).toBe(1);
  expect(d.world.navigations).toHaveLength(1);
  expect(d.page.status.value).toBe('signed-out');
  held!.release();
  await held!.released;
  await vi.waitFor(async () => expect(await tokenRows(d.world)).toEqual([]));
}, 20_000);

it.each(['this page', 'another window'])('a current account whose tokens are gone is nobody: %s asks nothing and keeps nothing for it', async (where) => {
  let left = false;
  // the tokens go, the current account's row stays: refused here, for as long as the test wants it to stand
  const d = await device({ db: async (open) => refusing(await open(), (key) => left && key === 'current') });
  const other = d.tab();
  await other.boot();
  left = true;
  const caller = where === 'this page' ? d.page : other;
  await d.page.signOut();
  const db = await d.world.inspect();
  expect(await db.get('auth', 'current')).toEqual({ sub: SUB_A });
  await db.clear('device_key');
  const before = d.world.net.sent.length;
  await expect(caller.fetch(compareUrl, compareInit())).rejects.toMatchObject({ name: 'AuthRequiredError' });
  await expect(caller.deviceKey(false)).rejects.toMatchObject({ name: 'AuthRequiredError' });
  expect(caller.sub()).toBeUndefined();
  expect(await db.count('device_key')).toBe(0);
  expect(d.world.net.sent.slice(before).map((r) => r.url)).toEqual([]);
  db.close();
  // and the next sign-in in this page is as ever
  left = false;
  await d.world.signIn(d.tab(), SUB_A);
  expect(await tokenRows(d.world)).toEqual(['current', `tokens:${SUB_A}`]);
}, 20_000);

it.each<[string, (page: AuthSession) => Promise<unknown>]>([
  ['a request', (page) => page.fetch(compareUrl, compareInit())],
  ['a device key', (page) => page.deviceKey(false)],
])('safeguard: a read that answers late, after the sign-out, does not bring the person back (%s)', async (_, call) => {
  const d = await device();
  const db = await d.world.inspect();
  await db.clear('device_key');
  // it has read who is signed in, and goes on only once the sign-out is over
  let goOn!: () => void;
  const gate = new Promise<void>((r) => (goOn = r));
  let read!: () => void;
  const hasRead = new Promise<void>((r) => (read = r));
  const ask = AuthStore.prototype.getCurrentSub;
  const late = vi.spyOn(AuthStore.prototype, 'getCurrentSub').mockImplementationOnce(async function (this: AuthStore) {
    const sub = await ask.call(this);
    read();
    await gate;
    return sub;
  });
  try {
    const before = d.world.net.sent.length;
    const asked = call(d.page).then(
      () => 'answered',
      (e: unknown) => (e as Error).name,
    );
    await hasRead;
    await d.page.signOut();
    goOn();
    expect(await asked).toBe('AuthRequiredError');
    expect(d.page.sub()).toBeUndefined();
    expect(d.page.status.value).toBe('signed-out');
    expect(await db.count('device_key')).toBe(0);
    expect(d.world.net.sent.slice(before).filter((r) => r.url.includes('/api/'))).toEqual([]);
  } finally {
    late.mockRestore();
    db.close();
  }
}, 20_000);

it('a picture clear that ends after somebody signed in in another window leaves the pictures theirs', async () => {
  const d = await device();
  let clear!: () => void;
  const gate = new Promise<void>((r) => (clear = r));
  const del = d.caches.delete.bind(d.caches);
  d.caches.delete = async (name) => {
    await gate;
    return del(name);
  };
  const out = d.page.signOut();
  await vi.waitFor(() => expect(d.told()).toBe(1));
  await d.world.signIn(d.tab({ caches: fakeCaches() }), SUB_B);
  clear();
  await out;
  await wait(50);
  const db = await d.world.inspect();
  expect(await db.get('auth', 'images')).toEqual({ sub: SUB_B });
  db.close();
}, 20_000);

describe('runTxWithin', () => {
  const dbOf = (tx: object): LocalDb => ({ transaction: () => tx }) as unknown as LocalDb;

  it('a transaction that can no longer be aborted is being committed: its real end counts', async () => {
    const abort = vi.fn(() => {
      throw new DOMException('committing', 'InvalidStateError');
    });
    expect(await runTxWithin(dbOf({ done: wait(60), abort }), ['auth'], 40, async () => 'gone')).toBe('gone');
    expect(abort).toHaveBeenCalledTimes(1);
  });

  it('says it ran out of time when the abort’s own event never comes', async () => {
    const abort = vi.fn();
    await expect(runTxWithin(dbOf({ done: never(), abort }), ['auth'], 20, async () => 'gone')).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(abort).toHaveBeenCalledTimes(1);
  });
});

describe('left over from the review of #208', () => {
  it('a renewal that fails while the tokens are being deleted does not write its status over the sign-out', async () => {
    const d = await device();
    d.world.t += TEN_MIN;
    let fail!: () => void;
    const gate = new Promise<void>((_, reject) => (fail = () => reject(new TypeError('Failed to fetch'))));
    let asked!: () => void;
    const underWay = new Promise<void>((r) => (asked = r));
    d.world.net.route(IDP_ORIGIN, async (req) => {
      if (!(await req.clone().text()).includes('grant_type=refresh_token')) return d.world.idp.handler(req);
      asked();
      await gate;
      return new Response();
    });
    const call = d.page.fetch(compareUrl, compareInit()).catch((e: unknown) => e);
    await underWay;
    const held = await holdStore(d.world);
    const seen: AuthStatus[] = [];
    d.page.status.subscribe((s) => seen.push(s));
    const out = d.page.signOut();
    await vi.waitFor(() => expect(seen.at(-1)).toBe('loading'));
    fail();
    await call;
    held.release();
    await out;
    expect(seen).toEqual(['signed-in', 'loading', 'signed-out']);
  });

  it('a server sign-out taken up after a reload marks the account change, so Back to that page loads it anew', async () => {
    const d = await device();
    d.sessionStorage.setItem('fc-sign-out-owed', '1');
    const db = await d.world.inspect();
    await db.delete('auth', 'current');
    db.close();
    await d.tab().start();
    const page = d.tab({ reloaded: true });
    await page.start();
    const before = d.localStorage.getItem(ACCOUNT_EPOCH_KEY);
    await page.boot();
    expect(d.world.navigations).toHaveLength(1);
    expect(d.localStorage.getItem(ACCOUNT_EPOCH_KEY)).not.toBe(before);
  });
});

it('a sign-in as another person after a sign-out that left the pictures clears them first', async () => {
  const d = await device();
  const del = d.caches.delete.bind(d.caches);
  d.caches.delete = () => never();
  await d.page.signOut();
  d.caches.delete = del;
  expect(await d.caches.keys()).toContain(OWNED_MEDIA_CACHE);
  await d.world.signIn(d.tab(), SUB_B);
  expect(await d.caches.keys()).not.toContain(OWNED_MEDIA_CACHE);
}, 20_000);
