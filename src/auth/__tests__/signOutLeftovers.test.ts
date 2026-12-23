// What a sign-out or a change of person may leave behind: another person's tokens on the device (R1), a false data error
// (R2), a person still signed in because a renewal hangs (R3), a session on the sign-in server that a reload forgot (R4).
import { decodeJwt } from 'jose';
import { describe, expect, it } from 'vitest';
import { fakeCaches } from '../../test/fakeCaches';
import { OWNED_MEDIA_CACHE } from '../../media/keptImages';
import type { LocalDb } from '../../storage/localDb';
import { oidcConfig, TWO_FACTOR_RETURN } from '../config';
import { AuthRequiredError } from '../errors';
import type { AuthSession, AuthStatus } from '../session';
import { APP_ORIGIN, SUB_A, SUB_B } from './fakes';
import { World, compareInit, compareUrl, type TabOptions } from './world';

const NEW = 'https://login.figurecollecting.com';
const OLD = 'https://auth.mindsignals1.com';
const TEN_MIN = 600_000;
const SUB_C = '33333333-3333-4333-8333-333333333333';
const issuerOf = (origin: string): string => `${origin}/application/o/fc-coordinator/`;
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

const newBuild = (world: World, options: TabOptions = {}): AuthSession => world.tab({ config: oidcConfig(), ...options });
const oldBuild = (world: World, options: TabOptions = {}): AuthSession => world.tab({ config: oidcConfig(OLD), ...options });
const twoHosts = (): Promise<World> => World.create([OLD, NEW]);

/** The `auth` rows, by key. */
async function rows(world: World): Promise<Record<string, Record<string, unknown>>> {
  const db = await world.inspect();
  const [keys, values] = [await db.getAllKeys('auth'), await db.getAll('auth')];
  db.close();
  return Object.fromEntries(keys.map((k, i) => [String(k), values[i] as Record<string, unknown>]));
}

const tokenRows = async (world: World): Promise<string[]> => Object.keys(await rows(world)).filter((k) => k.startsWith('tokens:'));

/** No token of anyone, whatever row it might sit in. */
async function expectNoToken(world: World): Promise<void> {
  expect(JSON.stringify(await rows(world))).not.toMatch(/"rt-\d|"at-\d|eyJ|refreshToken|accessToken|idToken/);
}

/** Holds every renewal on the new host until release(), or fail() as the network does; `asked` resolves as the first one arrives. */
function holdRenewals(world: World): { release: () => void; fail: () => void; asked: Promise<void>; count: () => number } {
  const idp = world.idp.handler;
  let release!: () => void;
  let fail!: () => void;
  let arrived!: () => void;
  let n = 0;
  const gate = new Promise<void>((resolve, reject) => {
    release = resolve;
    fail = () => reject(new TypeError('Failed to fetch'));
  });
  const asked = new Promise<void>((r) => (arrived = r));
  world.net.route(NEW, async (req) => {
    if ((await req.clone().text()).includes('grant_type=refresh_token')) {
      n += 1;
      arrived();
      await gate;
    }
    return idp(req);
  });
  return { release, fail, asked, count: () => n };
}

/** Where the browser ends up, as Authentik 2026.8.7 answers an end-session. */
function answers(href: string): string {
  if (href === `${APP_ORIGIN}/`) return 'app, server not asked';
  const via = new URL(href);
  expect(via.pathname).toBe('/flows/-/cancel/');
  const end = new URL(via.searchParams.get('next')!, via.origin);
  const hint = end.searchParams.get('id_token_hint');
  const back = end.searchParams.get('post_logout_redirect_uri');
  if (hint !== null && decodeJwt(hint).iss !== issuerOf(end.origin)) return 'error page';
  if ((back === null) !== (hint === null)) return 'error page';
  return back === null ? 'server page' : 'app, by way of the server';
}

async function seedOutbox(world: World, sub: string): Promise<void> {
  const db = await world.inspect();
  await db.add('outbox', { sub, facet_key: 'holding/head-1/status', op: 'upsert', payload: '{}', edit_version: 'v1', base_version: null, basis: '', state: 'PENDING', attempts: 0, created_at: 1 });
  db.close();
}

describe('R1: a sign-in that completes for another person', () => {
  it('deletes the former person’s tokens, and leaves what the app keeps per account', async () => {
    const world = await twoHosts();
    const tab = newBuild(world);
    await world.signIn(tab, SUB_A);
    await seedOutbox(world, SUB_A);
    await world.signIn(tab, SUB_B, TWO_FACTOR_RETURN);
    expect(tab.sub()).toBe(SUB_B);
    expect(await tokenRows(world)).toEqual([`tokens:${SUB_B}`]);
    const db = await world.inspect();
    expect(await db.get('device_key', SUB_A)).toBeDefined();
    expect((await db.getAll('outbox')).map((o) => o.sub)).toEqual([SUB_A]);
    db.close();
    await tab.signOut();
    await expectNoToken(world);
  });

  it('deletes what earlier sign-ins left of anyone else, too', async () => {
    const world = await twoHosts();
    const tab = newBuild(world);
    await world.signIn(tab, SUB_A);
    const db = await world.inspect();
    await db.put('auth', { ...(await rows(world))[`tokens:${SUB_A}`], sub: SUB_C } as never, `tokens:${SUB_C}`);
    db.close();
    await world.signIn(tab, SUB_B);
    expect(await tokenRows(world)).toEqual([`tokens:${SUB_B}`]);
  });

  it.each<[string, (world: World) => void]>([
    ['is answered', () => undefined],
    ['is refused', (world) => world.idp.revokeAll(SUB_A)],
    ['fails on the network', (world) => void (world.net.offline = true)],
  ])('a renewal of the former person in another window that %s afterwards brings nothing back', async (_, arrange) => {
    const world = await twoHosts();
    const first = newBuild(world);
    await world.signIn(first, SUB_A);
    world.t += TEN_MIN;
    const held = holdRenewals(world);
    const call = first.fetch(compareUrl, compareInit()).catch((e: unknown) => e);
    await held.asked;
    const second = newBuild(world);
    await world.signIn(second, SUB_B);
    arrange(world);
    held.release();
    expect(await call).toMatchObject({ name: expect.any(String) as string });
    world.net.offline = false;
    expect(await tokenRows(world)).toEqual([`tokens:${SUB_B}`]);
    expect((await second.fetch(compareUrl, compareInit())).status).toBe(200);
  });

  it.each<[string, (world: World) => void]>([
    ['is answered', () => undefined],
    ['is refused', (world) => world.idp.revokeAll(SUB_A)],
    [
      'fails on the network',
      (world) =>
        world.net.route(NEW, async () => {
          throw new TypeError('Failed to fetch');
        }),
    ],
  ])('a renewal of the former person in the same page that %s afterwards does not change the new person’s status', async (_, arrange) => {
    const world = await twoHosts();
    const tab = newBuild(world);
    await world.signIn(tab, SUB_A);
    world.t += TEN_MIN;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let arrived!: () => void;
    const asked = new Promise<void>((r) => (arrived = r));
    let answer = world.idp.handler;
    world.net.route(NEW, async (req) => {
      if (!(await req.clone().text()).includes('grant_type=refresh_token')) return world.idp.handler(req);
      arrived();
      await gate;
      return answer(req);
    });
    const call = tab.fetch(compareUrl, compareInit()).catch((e: unknown) => e);
    await asked;
    await world.signIn(tab, SUB_B);
    const seen: AuthStatus[] = [];
    tab.status.subscribe((s) => seen.push(s));
    const routed = world.net.route.bind(world.net);
    world.net.route = (_origin, handler) => void (answer = handler);
    arrange(world);
    world.net.route = routed;
    release();
    expect(await call).toMatchObject({ name: expect.any(String) as string });
    expect(seen).toEqual(['signed-in']);
    expect(tab.sub()).toBe(SUB_B);
    expect(await tokenRows(world)).toEqual([`tokens:${SUB_B}`]);
  });

  it('the same person again: the new tokens stand, device key and pictures stay, and a late renewal overwrites nothing', async () => {
    const world = await twoHosts();
    const caches = fakeCaches();
    const tab = newBuild(world, { caches });
    await world.signIn(tab, SUB_A);
    await (await caches.open(OWNED_MEDIA_CACHE)).put('https://img.test/a.jpg', new Response('x'));
    const db = await world.inspect();
    const key = await db.get('device_key', SUB_A);
    world.t += TEN_MIN;
    const held = holdRenewals(world);
    const call = tab.fetch(compareUrl, compareInit());
    await held.asked;
    await world.signIn(newBuild(world, { caches }), SUB_A);
    const signedIn = (await rows(world))[`tokens:${SUB_A}`];
    held.release();
    expect((await call).status).toBe(200);
    expect((await rows(world))[`tokens:${SUB_A}`]).toEqual(signedIn);
    expect(tab.status.value).toBe('signed-in');
    expect(await db.get('device_key', SUB_A)).toEqual(key);
    expect(await caches.keys()).toContain(OWNED_MEDIA_CACHE);
    db.close();
  });

  it('a refused renewal does not mark a newer sign-in of the same person as dead', async () => {
    const world = await twoHosts();
    const tab = newBuild(world);
    await world.signIn(tab, SUB_A);
    world.t += TEN_MIN;
    const held = holdRenewals(world);
    const call = tab.fetch(compareUrl, compareInit());
    await held.asked;
    world.idp.revokeAll(SUB_A);
    await world.signIn(newBuild(world), SUB_A);
    held.release();
    expect((await call).status).toBe(200);
    const kept = (await rows(world))[`tokens:${SUB_A}`]!;
    expect(kept['reauth']).toBeUndefined();
    expect(kept['refreshToken']).toMatch(/^rt-/);
    expect(tab.status.value).toBe('signed-in');
  });

  it('when the former person’s tokens cannot be deleted the sign-in is refused and says so; nothing of the new person is kept', async () => {
    const world = await twoHosts();
    const caches = fakeCaches();
    await world.signIn(newBuild(world, { caches }), SUB_A);
    let failing = false;
    const tab = newBuild(world, { caches, db: async (open) => refusingDelete(await open(), () => failing) });
    await tab.start();
    const before = await rows(world);
    failing = true;
    await expect(world.signIn(tab, SUB_B)).rejects.toMatchObject({ code: 'storage', returnTo: '/', message: expect.stringMatching(/has not changed/) as string });
    failing = false;
    const after = await rows(world);
    // A as before; the pictures are gone, still recorded as A's, so the next change clears again
    expect(after).toEqual(before);
    expect(tab.sub()).toBe(SUB_A);
    expect(tab.status.value).toBe('signed-in');
    expect(await newBuild(world, { caches }).start()).toBe('signed-in');
    await (await caches.open(OWNED_MEDIA_CACHE)).put('https://img.test/a.jpg', new Response('x'));
    await world.signIn(tab, SUB_B);
    expect(await tokenRows(world)).toEqual([`tokens:${SUB_B}`]);
    expect(await caches.keys()).not.toContain(OWNED_MEDIA_CACHE);
  });

  it('two windows that complete a sign-in each, at once: one person’s tokens, and that person is current', async () => {
    const world = await twoHosts();
    await world.signIn(newBuild(world), SUB_C);
    await Promise.all([world.signIn(newBuild(world), SUB_A), signInApart(world, SUB_B)]);
    const all = await rows(world);
    const current = all['current']!['sub'] as string;
    expect(await tokenRows(world)).toEqual([`tokens:${current}`]);
    expect(all['images']).toEqual({ sub: current });
  });

  it('a start deletes token rows an earlier build’s page left of anyone not signed in', async () => {
    const world = await twoHosts();
    await world.signIn(newBuild(world), SUB_A);
    const ofA = (await rows(world))[`tokens:${SUB_A}`];
    const db = await world.inspect();
    await world.signIn(newBuild(world), SUB_B);
    await db.put('auth', ofA as never, `tokens:${SUB_A}`);
    expect(await newBuild(world).boot()).toBe('signed-in');
    // after the start, which does not wait for it
    await expect.poll(() => tokenRows(world)).toEqual([`tokens:${SUB_B}`]);
    await db.delete('auth', 'current');
    db.close();
    expect(await newBuild(world).boot()).toBe('signed-out');
    await expect.poll(() => tokenRows(world)).toEqual([]);
    await expectNoToken(world);
  });
});

/** World.signIn, on a session whose navigations are its own (two at once share the world's list). */
async function signInApart(world: World, sub: string): Promise<void> {
  const left: string[] = [];
  const apart = Object.create(world, { navigations: { value: left } }) as World;
  await World.prototype.signIn.call(apart, World.prototype.tab.call(apart, { config: oidcConfig() }), sub);
}

/** The store, refusing every delete of a token row in a transaction while `failing()`, as a damaged or full disk would. */
function refusingDelete(db: LocalDb, failing: () => boolean): LocalDb {
  const refuse = <T extends object>(target: T): T =>
    new Proxy(target, {
      get(t, prop) {
        const value: unknown = Reflect.get(t, prop, t);
        if (prop === 'delete' && failing())
          return (key: unknown) =>
            String(key).startsWith('tokens:') ? Promise.reject(new DOMException('refused', 'UnknownError')) : (value as (k: unknown) => unknown).call(t, key);
        if (prop === 'store') return refuse(value as object);
        if (prop === 'objectStore') return (...a: unknown[]) => refuse((value as (...x: unknown[]) => object).apply(t, a));
        return typeof value === 'function' ? (value as (...x: unknown[]) => unknown).bind(t) : value;
      },
    });
  return new Proxy(db, {
    get(t, prop) {
      const value: unknown = Reflect.get(t, prop, t);
      if (prop === 'transaction') return (...a: unknown[]) => refuse((value as (...x: unknown[]) => object).apply(t, a));
      return typeof value === 'function' ? (value as (...x: unknown[]) => unknown).bind(t) : value;
    },
  });
}

describe('R2: the pictures are slow to clear', () => {
  it('the page is loading from the press until it leaves, whatever a renewal answers meanwhile', async () => {
    const world = await twoHosts();
    const caches = fakeCaches();
    const tab = newBuild(world, { caches });
    await world.signIn(tab, SUB_A);
    world.t += TEN_MIN;
    const held = holdRenewals(world);
    const call = tab.fetch(compareUrl, compareInit()).catch((e: unknown) => e);
    await held.asked;
    const del = caches.delete.bind(caches);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let entered!: () => void;
    const clearing = new Promise<void>((r) => (entered = r));
    caches.delete = async (name) => {
      entered();
      await gate;
      return del(name);
    };
    const seen: AuthStatus[] = [];
    tab.status.subscribe((s) => seen.push(s));
    const out = tab.signOut();
    await clearing;
    held.release();
    expect(await call).toBeInstanceOf(AuthRequiredError);
    await expect(tab.fetch(compareUrl, compareInit())).rejects.toBeInstanceOf(AuthRequiredError);
    expect(tab.status.value).toBe('loading');
    release();
    await out;
    expect(seen).toEqual(['signed-in', 'loading', 'signed-out']);
  });

  it('a sign-out that cannot delete the tokens shows the account again, as signed in as it was', async () => {
    const world = await twoHosts();
    let failing = false;
    const sessionStorage = memoryStorage();
    const tab = newBuild(world, { sessionStorage, db: async (open) => refusingDelete(await open(), () => failing) });
    await world.signIn(tab, SUB_A);
    const left = world.navigations.length;
    failing = true;
    await expect(tab.signOut()).rejects.toThrow();
    failing = false;
    expect(tab.status.value).toBe('signed-in');
    expect((await tab.fetch(compareUrl, compareInit())).status).toBe(200);
    expect(await newBuild(world, { sessionStorage }).boot()).toBe('signed-in');
    expect(world.navigations).toHaveLength(left);
    await tab.signOut();
    await expectNoToken(world);
  });
});

describe('R3: a renewal already hangs as Sign Out is pressed', () => {
  async function hanging(from: 'old' | 'new') {
    const world = await twoHosts();
    await world.signIn(from === 'old' ? oldBuild(world) : newBuild(world), SUB_A);
    const tab = newBuild(world);
    await tab.start();
    world.t += TEN_MIN;
    const held = holdRenewals(world);
    const call = tab.fetch(compareUrl, compareInit()).catch((e: unknown) => e);
    await held.asked;
    world.navigations.length = 0;
    return { world, tab, held, call };
  }

  it('signs out on this device at once: the app opened again is signed out and holds no token', async () => {
    const { world, tab, held, call } = await hanging('old');
    const out = tab.signOut();
    await wait(300);
    expect(world.navigations).toEqual([]);
    expect(await newBuild(world).boot()).toBe('signed-out');
    await expectNoToken(world);
    held.release();
    await out;
    expect(await call).toBeInstanceOf(AuthRequiredError);
    // the renewal under way gives the ID token: no second one is asked, which the server would refuse
    expect(held.count()).toBe(1);
    expect(world.navigations.map(answers)).toEqual(['app, by way of the server']);
    await expectNoToken(world);
    expect(tab.status.value).toBe('signed-out');
  });

  it('waits 5 s at most for it, and its late answer brings nothing back', async () => {
    const { world, tab, held, call } = await hanging('old');
    const pressed = performance.now();
    await tab.signOut();
    const waited = performance.now() - pressed;
    expect(waited).toBeGreaterThan(4_500);
    expect(waited).toBeLessThan(9_000);
    expect(world.navigations).toEqual([`${APP_ORIGIN}/`]);
    held.release();
    expect(await call).toBeInstanceOf(AuthRequiredError);
    await expectNoToken(world);
    expect(tab.status.value).toBe('signed-out');
  }, 20_000);

  it('does not wait for it at all when the ID token is already the new host’s', async () => {
    const { world, tab, held, call } = await hanging('new');
    await tab.signOut();
    expect(world.navigations.map(answers)).toEqual(['app, by way of the server']);
    held.release();
    expect(await call).toBeInstanceOf(AuthRequiredError);
    await expectNoToken(world);
  });

  it('hanging in another window: this one signs the device out at once, and that window brings nothing back', async () => {
    const { world, held, call } = await hanging('old');
    const second = newBuild(world);
    const out = second.signOut();
    await wait(300);
    expect(await newBuild(world).start()).toBe('signed-out');
    held.release();
    await out;
    expect(await call).toBeInstanceOf(AuthRequiredError);
    await expectNoToken(world);
    expect(world.navigations).toHaveLength(1);
    expect(answers(world.navigations[0]!)).not.toBe('error page');
  });
});

describe('R4: a reload while the sign-out still waits', () => {
  /** A sign-out waiting for its renewal; the page is then gone, as a reload drops it. */
  async function reloadedMidway() {
    const world = await twoHosts();
    await world.signIn(oldBuild(world), SUB_A);
    const sessionStorage = memoryStorage();
    const page = newBuild(world, { sessionStorage });
    await page.start();
    const held = holdRenewals(world);
    world.navigations.length = 0;
    const out = page.signOut();
    await held.asked;
    const reload = (): AuthSession => newBuild(world, { sessionStorage, reloaded: true });
    return { world, sessionStorage, reload, held, out };
  }

  it('also when the browser, as it reloads, first fails the renewal of the page it drops', async () => {
    const { world, reload, held, out } = await reloadedMidway();
    held.fail();
    // the page asks for nothing at first, which would take the reload's place (WebKit); what it asks for later goes nowhere
    await wait(500);
    expect(world.navigations).toEqual([]);
    await out;
    expect(world.navigations.splice(0)).toEqual([`${APP_ORIGIN}/`]);
    expect(await reload().boot()).toBe('signed-out');
    expect(world.navigations.map(answers)).toEqual(['server page']);
  });

  it('a sign-out that came back to the app by itself, the server out of reach, is over: nothing is taken up later', async () => {
    const { world, sessionStorage, reload, held, out } = await reloadedMidway();
    held.fail();
    await out;
    expect(world.navigations.splice(0)).toEqual([`${APP_ORIGIN}/`]);
    expect(await newBuild(world, { sessionStorage }).boot()).toBe('signed-out');
    expect(sessionStorage.length).toBe(0);
    await reload().boot();
    expect(world.navigations).toEqual([]);
  });

  it('still ends the server’s session, once', async () => {
    const { world, sessionStorage, reload } = await reloadedMidway();
    expect(JSON.stringify([sessionStorage.length, sessionStorage.getItem(sessionStorage.key(0) ?? '')])).toBe('[1,"1"]');
    const again = newBuild(world, { sessionStorage, reloaded: true, localStorage: memoryStorage() });
    const seen: AuthStatus[] = [];
    again.status.subscribe((s) => seen.push(s));
    await again.boot();
    expect(world.navigations.map(answers)).toEqual(['server page']);
    expect(seen.at(-1)).toBe('signed-out');
    // it leaves: a Sign in pressed now would replace the sign-out
    await again.signIn('/');
    expect(world.navigations).toHaveLength(1);
    // back in the app afterwards, reloaded as well
    expect(await reload().boot()).toBe('signed-out');
    expect(world.navigations).toHaveLength(1);
  });

  it('is not taken up by another window, which the sign-out makes reload as well', async () => {
    const { world } = await reloadedMidway();
    expect(await newBuild(world, { sessionStorage: memoryStorage(), reloaded: true }).boot()).toBe('signed-out');
    expect(world.navigations).toEqual([]);
  });

  it('with the server out of reach: stays in the app, signed out, able to sign in, and the next reload sends it', async () => {
    const { world, reload } = await reloadedMidway();
    world.net.offline = true;
    expect(await reload().boot()).toBe('signed-out');
    expect(world.navigations).toEqual([]);
    world.net.offline = false;
    expect(await reload().boot()).toBe('signed-out');
    expect(world.navigations.map(answers)).toEqual(['server page']);
  });

  it('a sign-in started instead settles it: nothing cuts into that sign-in', async () => {
    const { world, reload } = await reloadedMidway();
    world.net.offline = true;
    const page = reload();
    await page.boot();
    world.net.offline = false;
    await page.signIn('/');
    expect(world.navigations.map((u) => new URL(u).pathname)).toEqual(['/application/o/authorize/']);
    await reload().boot();
    expect(world.navigations).toHaveLength(1);
  });

  it('is dropped once somebody signed in in another window', async () => {
    const { world, sessionStorage, reload } = await reloadedMidway();
    await world.signIn(newBuild(world), SUB_B);
    world.navigations.length = 0;
    expect(await reload().boot()).toBe('signed-in');
    expect(sessionStorage.length).toBe(0);
    expect(world.navigations).toEqual([]);
  });

  it('a sign-out that ran to its end leaves nothing to take up', async () => {
    const world = await twoHosts();
    const sessionStorage = memoryStorage();
    const page = newBuild(world, { sessionStorage });
    await world.signIn(page, SUB_A);
    await page.signOut();
    expect(sessionStorage.length).toBe(0);
    const left = world.navigations.length;
    await newBuild(world, { sessionStorage, reloaded: true }).boot();
    expect(world.navigations).toHaveLength(left);
  });

  it('an end-session endpoint the app may not leave for is not taken up', async () => {
    const { world, sessionStorage } = await reloadedMidway();
    const config = { ...oidcConfig(), endSessionEndpoint: 'https://elsewhere.test/end-session/' };
    expect(await world.tab({ config, sessionStorage, reloaded: true }).boot()).toBe('signed-out');
    expect(world.navigations).toEqual([]);
    expect(sessionStorage.length).toBe(0);
  });

  it('a browser that refuses sessionStorage signs out as before', async () => {
    const world = await twoHosts();
    const refuse = (): never => {
      throw new DOMException('storage is blocked', 'SecurityError');
    };
    const page = newBuild(world, { sessionStorage: { getItem: refuse, setItem: refuse, removeItem: refuse } as unknown as Storage });
    expect(await page.boot()).toBe('signed-out');
    await world.signIn(page, SUB_A);
    await page.signOut();
    expect(answers(world.navigations.at(-1)!)).toBe('app, by way of the server');
  });
});

describe('every sign-out ends signed out, with no token left', () => {
  const renewals: [string, (w: World) => unknown][] = [
    ['good', () => undefined],
    ['refused', (w) => w.idp.revokeAll(SUB_A)],
    ['502 with an HTML body', (w) => w.net.route(NEW, async () => new Response('<html>bad gateway', { status: 502 }))],
    [
      'blocked by the browser',
      (w) =>
        w.net.route(NEW, async () => {
          throw new TypeError('Failed to fetch');
        }),
    ],
    ['offline', (w) => (w.net.offline = true)],
    ['no ID token', (w) => (w.idp.bareRefresh = true)],
    ['the old issuer', async (w) => (w.idp.idTokenOverride = await w.idp.idToken(SUB_A, issuerOf(OLD)))],
    ['another person', async (w) => (w.idp.idTokenOverride = await w.idp.idToken(SUB_B, issuerOf(NEW)))],
    ['a garbage ID token', (w) => (w.idp.idTokenOverride = 'not.a.jwt')],
    ['neither host', async (w) => (w.idp.idTokenOverride = await w.idp.idToken(SUB_A, 'https://evil.example/application/o/fc-coordinator/'))],
  ];
  for (const from of ['old', 'new'] as const) {
    it.each(renewals)(`${from}-host tokens, renewal: %s`, async (_, arrange) => {
      const world = await twoHosts();
      await world.signIn(from === 'old' ? oldBuild(world) : newBuild(world), SUB_A);
      const tab = newBuild(world);
      expect(await tab.start()).toBe('signed-in');
      await arrange(world);
      world.navigations.length = 0;
      await tab.signOut();
      expect(world.navigations).toHaveLength(1);
      expect(answers(world.navigations[0]!)).not.toBe('error page');
      expect(tab.status.value).toBe('signed-out');
      await expectNoToken(world);
      expect(await newBuild(world).start()).toBe('signed-out');
    });
  }
});
