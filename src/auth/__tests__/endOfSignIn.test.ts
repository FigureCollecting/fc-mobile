// The end of a sign-in, both ways round: Sign Out tells the coordinator that this sign-in has ended, now or at the next
// chance, and the app follows when the coordinator says that a sign-in has ended or that it cannot tell.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SIGN_OUT_EVERYWHERE_RETURN } from '../config';
import { AuthRequiredError, LoginError, NetworkError, SignInUnconfirmedError } from '../errors';
import { recentTraces } from '../../report/traces';
import { inDiagIdsBuild } from '../../test/diagIdsBuild';
import type { AuthSession } from '../session';
import { APP_ORIGIN, IDP_ORIGIN, SUB_A, SUB_B } from './fakes';
import { World, compareInit, compareUrl, type TabOptions } from './world';

const MIN = 60_000;
const END = `POST ${APP_ORIGIN}/api/auth/session/end`;
const EARLIER = `POST ${APP_ORIGIN}/api/auth/session/end-earlier`;
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const seconds = (world: World): number => Math.floor(world.t / 1000);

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

/** A sign-in server that keeps the browser's session, and a coordinator that refuses ended sign-ins. */
async function strictWorld(): Promise<World> {
  const world = await World.create();
  world.idp.keepsBrowser = true;
  world.coord.signInCheck = 'enforce';
  return world;
}

/** Follows every authorize the app asks for, until it stays; returns the authorize addresses. */
async function signInFully(world: World, tab: AuthSession, sub = SUB_A, returnTo = '/'): Promise<URL[]> {
  const from = world.navigations.length;
  await tab.signIn(returnTo);
  for (let at = from; at < world.navigations.length; at++) await tab.completeSignIn(world.idp.authorize(world.navigations[at]!, sub));
  return world.navigations.slice(from).map((n) => new URL(n));
}

async function signedIn(options: TabOptions = {}): Promise<{ world: World; tab: AuthSession; authTime: number }> {
  const world = await strictWorld();
  const tab = world.tab(options);
  await signInFully(world, tab);
  world.navigations.length = 0;
  world.net.calls.length = 0;
  return { world, tab, authTime: seconds(world) };
}

async function rows(world: World): Promise<Record<string, unknown>> {
  const db = await world.inspect();
  const keys = (await db.getAllKeys('auth')).map(String);
  const all = Object.fromEntries(await Promise.all(keys.map(async (k) => [k, await db.get('auth', k)] as const)));
  db.close();
  return all;
}

interface EndsRow {
  ends: { authTime: number; owed: boolean }[];
}
const owed = async (world: World, sub = SUB_A): Promise<number[]> =>
  (((await rows(world))[`ends:${sub}`] as EndsRow | undefined)?.ends ?? []).filter((e) => e.owed).map((e) => e.authTime);

const count = (world: World, call: string): number => world.net.calls.filter((c) => c === call).length;
/** The reports of an earlier end the coordinator took up: a first call without its nonce is sent again, and is none. */
const reports = (world: World): number => world.coord.log.filter((e) => e.path === new URL(EARLIER.slice(5)).pathname && e.status !== 401).length;
/** A full sign-in: a max_age of 10 to 60 seconds. */
const forced = (url: URL): boolean => {
  const maxAge = Number(url.searchParams.get('max_age') ?? 0);
  return maxAge >= 10 && maxAge <= 60;
};

/** Signed out with no connection, `later` ms after the sign-in, and online again. */
async function signedOutOffline(later = 5 * MIN): Promise<{ world: World; authTime: number }> {
  const { world, tab, authTime } = await signedIn();
  world.t += later;
  world.net.offline = true;
  await tab.signOut();
  world.net.offline = false;
  world.navigations.length = 0;
  world.net.calls.length = 0;
  return { world, authTime };
}

afterEach(() => void vi.restoreAllMocks());

describe('Sign Out ends the sign-in at the coordinator', () => {
  it('online: asked once with the token just taken, before the page leaves, and nothing is owed', async () => {
    const { world, tab, authTime } = await signedIn();
    const coord = world.coord.handler;
    let left: number | undefined;
    world.net.route(APP_ORIGIN, async (req) => {
      if (req.url.endsWith('/session/end')) left = world.navigations.length;
      return coord(req);
    });
    await tab.signOut();
    expect(left).toBe(0);
    expect(count(world, END)).toBe(1);
    const req = world.net.sent.find((r) => r.url.endsWith('/session/end'))!;
    expect([req.keepalive, req.redirect]).toEqual([true, 'error']);
    await vi.waitFor(async () => expect(await owed(world)).toEqual([]));
    expect(world.coord.ended).toEqual(new Set([`${SUB_A} ${authTime}`]));
    expect((await rows(world))[`tokens:${SUB_A}`]).toBeUndefined();
    expect(tab.status.value).toBe('signed-out');
  });

  it('names the sign-in itself, so a renewal of it that is still on its way ends with it', async () => {
    const { world, tab } = await signedIn();
    const refreshToken = ((await rows(world))[`tokens:${SUB_A}`] as { refreshToken: string }).refreshToken;
    const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: world.idp.config.clientId });
    const renewed = (await (await world.net.fetch(world.idp.config.tokenEndpoint, { method: 'POST', body })).json()) as { access_token: string };
    await tab.signOut();
    const claims = world.idp.accessClaims(renewed.access_token)!;
    await vi.waitFor(() => expect(world.coord.ended.has(`${claims.sub} ${claims.authTime}`)).toBe(true));
  });

  it('offline: signed out here at once, and only the account and the time of the sign-in are kept', async () => {
    const { world, authTime } = await signedOutOffline();
    const kept = await rows(world);
    expect(kept[`ends:${SUB_A}`]).toEqual({ ends: [{ authTime, owed: true }] });
    expect(Object.keys(kept).filter((k) => k.startsWith('tokens:'))).toEqual([]);
    expect(JSON.stringify(kept)).not.toMatch(/at-\d|rt-\d|eyJ/);
    expect(await world.tab().start()).toBe('signed-out');
  });

  it('with an expired access token: nothing is sent, it counts as unsent', async () => {
    const { world, tab, authTime } = await signedIn();
    world.t += 11 * MIN;
    await tab.signOut();
    expect(count(world, END)).toBe(0);
    expect(await owed(world)).toEqual([authTime]);
  });

  it('a coordinator that never answers costs the person nothing: signed out in under 300 ms, the end noted as owed', async () => {
    const { world, tab, authTime } = await signedIn();
    world.net.hanging.add(APP_ORIGIN);
    const pressed = performance.now();
    await tab.signOut();
    expect(performance.now() - pressed).toBeLessThan(300);
    expect(count(world, END)).toBe(1);
    expect(world.navigations).toHaveLength(1);
    expect(tab.status.value).toBe('signed-out');
    expect(await owed(world)).toEqual([authTime]);
  });

  it('a slow answer strikes the owed end when it comes, the page having left before it', async () => {
    const { world, tab, authTime } = await signedIn();
    const coord = world.coord.handler;
    let answer!: () => void;
    const held = new Promise<void>((r) => (answer = r));
    world.net.route(APP_ORIGIN, async (req) => {
      if (req.url.endsWith('/session/end')) await held;
      return coord(req);
    });
    await tab.signOut();
    expect(world.navigations).toHaveLength(1);
    expect(await owed(world)).toEqual([authTime]);
    answer();
    await vi.waitFor(async () => expect(await owed(world)).toEqual([]));
  });

  it('the page does not leave before the request is on its way, however slow the device', async () => {
    let slow = false;
    const { world, tab } = await signedIn({
      db: async (open) =>
        new Proxy(await open(), {
          get: (t, p) => {
            const v: unknown = Reflect.get(t, p, t);
            if (typeof v !== 'function') return v;
            if (p !== 'get') return v.bind(t) as unknown;
            return async (...args: unknown[]) => {
              if (slow && args[0] === 'device_key') await wait(150);
              return v.apply(t, args) as unknown;
            };
          },
        }),
    });
    slow = true;
    world.net.hanging.add(APP_ORIGIN);
    await tab.signOut();
    expect(count(world, END)).toBe(1);
  });

  it.each([
    ['no such call', async (world: World) => void (world.coord.signInCheck = 'absent')],
    ['a dropped connection', async (world: World) => world.net.route(APP_ORIGIN, async () => Promise.reject(new TypeError('Failed to fetch')))],
    ['an answer that says nothing', async (world: World) => world.net.route(APP_ORIGIN, async () => new Response('<html>', { status: 200 }))],
  ])('%s: the end stays owed', async (_, arrange) => {
    const { world, tab, authTime } = await signedIn();
    await arrange(world);
    await tab.signOut();
    expect(tab.status.value).toBe('signed-out');
    expect(await owed(world)).toEqual([authTime]);
  });

  it('a device that was never enrolled sends nothing and keeps the end', async () => {
    const world = await strictWorld();
    world.net.route(APP_ORIGIN, async () => new Response('{}', { status: 503 }));
    const tab = world.tab();
    await signInFully(world, tab);
    await tab.signOut();
    expect(count(world, END)).toBe(0);
    expect(await owed(world)).toEqual([seconds(world)]);
  });

  it('a coordinator without the call: signed out as before, and the person can sign in again', async () => {
    const { world, tab } = await signedIn();
    world.coord.signInCheck = 'absent';
    await tab.signOut();
    expect(tab.status.value).toBe('signed-out');
    world.t += 5 * MIN;
    const next = world.tab();
    await signInFully(world, next);
    expect(next.status.value).toBe('signed-in');
    expect((await next.fetch(compareUrl, compareInit())).status).toBe(200);
  });
});

describe('an end that could not be sent', () => {
  it('goes out once after the next sign-in, which is a full one, and not again after a restart', async () => {
    const { world, authTime } = await signedOutOffline();
    const asked = await signInFully(world, world.tab());
    expect(asked.map(forced)).toEqual([true]);
    expect(world.idp.logins).toBe(2);
    await vi.waitFor(() => expect(world.coord.ended).toEqual(new Set([`${SUB_A} ${authTime}`])));
    await vi.waitFor(async () => expect(await owed(world)).toEqual([]));
    const next = world.tab();
    expect(await next.boot()).toBe('signed-in');
    await wait(30);
    expect(reports(world)).toBe(1);
    expect((await next.fetch(compareUrl, compareInit())).status).toBe(200);
  });

  it('waits through a restart: refused at first, then sent once although two windows start', async () => {
    const { world, authTime } = await signedOutOffline();
    world.coord.earlierAnswers.push({ status: 503, body: { error: 'signin_unconfirmed' } });
    await signInFully(world, world.tab());
    await vi.waitFor(() => expect(reports(world)).toBe(1));
    await wait(20);
    expect(await owed(world)).toEqual([authTime]);
    const windows = [world.tab(), world.tab()];
    await Promise.all(windows.map((w) => w.boot()));
    await vi.waitFor(async () => expect(await owed(world)).toEqual([]));
    await wait(30);
    expect(reports(world)).toBe(2);
    expect(world.coord.ended).toEqual(new Set([`${SUB_A} ${authTime}`]));
  });

  it('is tried again after a renewal', async () => {
    const { world, authTime } = await signedOutOffline();
    world.coord.earlierAnswers.push({ status: 429, body: { error: 'too_many_reported' } });
    const tab = world.tab();
    await signInFully(world, tab);
    await vi.waitFor(() => expect(reports(world)).toBe(1));
    world.t += 11 * MIN;
    await tab.accessToken();
    await vi.waitFor(async () => expect(await owed(world)).toEqual([]));
    expect(world.coord.ended).toEqual(new Set([`${SUB_A} ${authTime}`]));
  });

  it('never goes out for another account: it waits for its own', async () => {
    const { world, authTime } = await signedOutOffline();
    const b = world.tab();
    await signInFully(world, b, SUB_B);
    expect(b.sub()).toBe(SUB_B);
    await wait(30);
    expect(reports(world)).toBe(0);
    expect(world.coord.ended.size).toBe(0);
    expect(await owed(world)).toEqual([authTime]);
    await b.signOut();
    world.t += 5 * MIN;
    world.idp.browser = undefined;
    await signInFully(world, world.tab(), SUB_A);
    await vi.waitFor(async () => expect(await owed(world)).toEqual([]));
    expect(world.coord.ended).toContain(`${SUB_A} ${authTime}`);
    expect([...world.coord.ended].filter((e) => e === `${SUB_B} ${authTime}`)).toEqual([]);
  });

  it('a report still waiting as another person signs in on the device does not go out with their token', async () => {
    const { world, authTime } = await signedOutOffline();
    world.coord.earlierAnswers.push({ status: 503, body: { error: 'signin_unconfirmed' } });
    const a = world.tab();
    await signInFully(world, a);
    await vi.waitFor(() => expect(reports(world)).toBe(1));
    let release!: () => void;
    const held = world.locks.request(`fc-auth-ends:${SUB_A}`, () => new Promise<void>((r) => (release = r)));
    const waiting = world.tab();
    await waiting.boot();
    await vi.waitFor(() => expect(world.locks.requested.filter((n) => n === `fc-auth-ends:${SUB_A}`)).toHaveLength(3));
    world.idp.browser = undefined;
    await signInFully(world, world.tab(), SUB_B);
    release();
    await held;
    await wait(50);
    expect(reports(world)).toBe(1);
    expect(world.coord.ended.size).toBe(0);
    expect(await owed(world)).toEqual([authTime]);
  });

  it.each([
    [400, { error: 'invalid_auth_time' }, 'dropped'],
    [400, { error: 'bad_request' }, 'kept'],
    [404, { error: 'not_found' }, 'kept'],
    [429, { error: 'too_many_reported' }, 'kept'],
    [503, { error: 'signin_unconfirmed' }, 'kept'],
  ] as const)('answered %d %o: %s, and nobody is signed out by it', async (status, body, then) => {
    const { world, authTime } = await signedOutOffline();
    world.coord.earlierAnswers.push({ status, body });
    const tab = world.tab();
    await signInFully(world, tab);
    await vi.waitFor(() => expect(reports(world)).toBe(1));
    await wait(30);
    expect(await owed(world)).toEqual(then === 'kept' ? [authTime] : []);
    expect(reports(world)).toBe(1);
    expect(['signed-in', 'unconfirmed']).toContain(tab.status.value);
  });

  it('a second offline sign-out in the same server session brings a new sign-in as well, not the ended one', async () => {
    const { world } = await signedOutOffline();
    const tab = world.tab();
    await signInFully(world, tab);
    world.t += 5 * MIN;
    const second = seconds(world) - 5 * 60;
    world.net.offline = true;
    await tab.signOut();
    world.net.offline = false;
    const again = world.tab();
    await signInFully(world, again);
    expect(world.idp.logins).toBe(3);
    await vi.waitFor(() => expect(world.coord.ended).toContain(`${SUB_A} ${second}`));
    expect((await again.fetch(compareUrl, compareInit())).status).toBe(200);
    expect(again.status.value).toBe('signed-in');
  });

  it.each([
    [429, { error: 'too_many_reported' }],
    [503, { error: 'signin_unconfirmed' }],
  ])('with two of them, answered %d %o at the first: the second is not sent either, and both stay owed', async (status, body) => {
    const { world, authTime } = await signedOutOffline();
    const db = await world.inspect();
    await db.put('auth', { ends: [{ authTime: authTime - 60, owed: true }, { authTime, owed: true }] } as never, `ends:${SUB_A}`);
    db.close();
    world.coord.earlierAnswers.push({ status, body });
    await signInFully(world, world.tab());
    await vi.waitFor(() => expect(reports(world)).toBe(1));
    await wait(50);
    expect(reports(world)).toBe(1);
    expect(await owed(world)).toEqual([authTime - 60, authTime]);
  });

  it('one that was the sign-in in use as it was sent, another window having signed in anew by the answer: the new one stays', async () => {
    const { world, authTime } = await signedIn();
    const db = await world.inspect();
    await db.put('auth', { ends: [{ authTime, owed: true }] } as never, `ends:${SUB_A}`);
    db.close();
    world.t += 5 * MIN;
    const coord = world.coord.handler;
    const other = world.tab();
    let answered = false;
    world.net.route(APP_ORIGIN, async (req) => {
      if (answered || !req.url.endsWith('/end-earlier')) return coord(req);
      const answer = await coord(req);
      if (answer.status !== 200) return answer;
      answered = true;
      await signInFully(world, other);
      return answer;
    });
    const next = world.tab();
    await next.boot();
    await vi.waitFor(async () => expect(await owed(world)).toEqual([]));
    await wait(50);
    expect([answered, world.idp.logins]).toEqual([true, 2]);
    expect(((await rows(world))[`tokens:${SUB_A}`] as { reauth?: boolean }).reauth).toBeUndefined();
    expect([next.status.value, other.status.value]).toEqual(['signed-in', 'signed-in']);
    expect((await next.fetch(compareUrl, compareInit())).status).toBe(200);
  });

  it('one that is the sign-in now used after all ends it: the coordinator says so', async () => {
    const { world, tab, authTime } = await signedIn();
    const db = await world.inspect();
    await db.put('auth', { ends: [{ authTime, owed: true }] } as never, `ends:${SUB_A}`);
    db.close();
    const next = world.tab();
    await next.boot();
    await vi.waitFor(() => expect(next.status.value).toBe('reauth-required'));
    expect(await owed(world)).toEqual([]);
    await expect(tab.accessToken()).rejects.toBeInstanceOf(AuthRequiredError);
  });
});

describe('the coordinator says the sign-in has ended', () => {
  it('asks for a new one without a renewal and without leaving the page, and keeps the rest of the device', async () => {
    const { world, tab, authTime } = await signedIn();
    world.coord.ended.add(`${SUB_A} ${authTime}`);
    const renewals = world.idp.refreshCount();
    const before = await world.inspect();
    const key = await before.get('device_key', SUB_A);
    const res = await tab.fetch(compareUrl, compareInit());
    expect(res.status).toBe(401);
    expect(world.idp.refreshCount()).toBe(renewals);
    expect(tab.status.value).toBe('reauth-required');
    expect(world.navigations).toEqual([]);
    expect(await before.get('device_key', SUB_A)).toEqual(key);
    before.close();
    const kept = (await rows(world))[`tokens:${SUB_A}`] as { reauth?: boolean; refreshToken?: string };
    expect([kept.reauth, kept.refreshToken]).toEqual([true, undefined]);
    // nothing more is sent until the person signs in
    const sent = world.net.sent.length;
    for (let i = 0; i < 5; i++) await expect(tab.fetch(compareUrl, compareInit())).rejects.toBeInstanceOf(AuthRequiredError);
    expect(world.net.sent.length).toBe(sent);
    expect(await world.tab().start()).toBe('reauth-required');
  });

  it('two tries: once silently, then at once a full sign-in, which works', async () => {
    const { world, tab, authTime } = await signedIn();
    world.t += 5 * MIN;
    world.coord.ended.add(`${SUB_A} ${authTime}`);
    await tab.fetch(compareUrl, compareInit());
    const asked = await signInFully(world, tab, SUB_A, '/figure/7');
    expect(asked.map(forced)).toEqual([false, true]);
    expect(tab.status.value).toBe('signed-in');
    expect((await tab.fetch(compareUrl, compareInit())).status).toBe(200);
    // the tokens of the refused try are not kept, and the server is asked to revoke them
    await vi.waitFor(() => expect(world.idp.activeRefreshTokens()).toHaveLength(1 + 1));
    const held = ((await rows(world))[`tokens:${SUB_A}`] as { refreshToken: string }).refreshToken;
    expect(world.idp.activeRefreshTokens()).toContain(held);
  });

  it('one try is enough when the sign-in server has a newer sign-in: nobody has to sign in again', async () => {
    const { world, tab, authTime } = await signedIn();
    world.t += 5 * MIN;
    world.coord.ended.add(`${SUB_A} ${authTime}`);
    await tab.fetch(compareUrl, compareInit());
    world.idp.browser = { ...world.idp.browser!, authTime: seconds(world), uid: 99 };
    const logins = world.idp.logins;
    expect((await signInFully(world, tab)).map(forced)).toEqual([false]);
    expect(world.idp.logins).toBe(logins);
    expect(tab.status.value).toBe('signed-in');
  });

  it('a silent sign-in whose token says it has ended leads to the full one', async () => {
    const world = await strictWorld();
    const tab = world.tab();
    await world.idp.authorize(`${IDP_ORIGIN}/application/o/authorize/?client_id=fc-coordinator&response_type=code&code_challenge_method=S256&redirect_uri=${APP_ORIGIN}/callback`);
    world.t += 5 * MIN;
    world.idp.notBefore.set(SUB_A, seconds(world));
    const asked = await signInFully(world, tab);
    expect(asked.map(forced)).toEqual([false, true]);
    expect((await tab.fetch(compareUrl, compareInit())).status).toBe(200);
  });

  it('the full one leads back to the page the person was on', async () => {
    const { world, tab, authTime } = await signedIn();
    world.coord.ended.add(`${SUB_A} ${authTime}`);
    world.t += 5 * MIN;
    await tab.fetch(compareUrl, compareInit());
    await tab.signIn('/figure/7');
    expect(await tab.completeSignIn(world.idp.authorize(world.navigations[0]!))).toEqual({ sub: SUB_A, returnTo: '/figure/7', leaving: true });
    expect(await tab.completeSignIn(world.idp.authorize(world.navigations[1]!))).toEqual({ sub: SUB_A, returnTo: '/figure/7' });
  });

  it('a call whose token is replaced each time it is refused goes out twice, not for ever', async () => {
    const { world, tab, authTime } = await signedIn();
    world.coord.ended.add(`${SUB_A} ${authTime}`);
    const held = await tab.accessToken();
    let asked = 0;
    vi.spyOn(tab, 'signInEnded').mockImplementation(async () => ((asked += 1) < 6 ? held : undefined));
    const from = world.coord.log.length;
    expect((await tab.fetch(compareUrl, compareInit())).status).toBe(401);
    expect([world.statuses(from), asked]).toEqual([[401, 401], 2]);
  });

  it('never a third: a full sign-in that brings the ended one again stops with an error', async () => {
    const { world, tab, authTime } = await signedIn();
    world.coord.ended.add(`${SUB_A} ${authTime}`);
    await tab.fetch(compareUrl, compareInit());
    // a sign-in server that asks nothing whatever the address says
    const plain = (url: string): string => world.idp.authorize(url.replace(/&(prompt|max_age)=\w+/g, ''));
    await tab.signIn();
    await tab.completeSignIn(plain(world.navigations[0]!));
    expect(world.navigations).toHaveLength(2);
    const failed = await tab.completeSignIn(plain(world.navigations[1]!)).catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(LoginError);
    expect((failed as LoginError).code).toBe('signin_ended');
    await wait(20);
    expect(world.navigations).toHaveLength(2);
    expect(tab.status.value).toBe('reauth-required');
  });

  it('the full sign-in is not judged here by signin_ok: the coordinator decides', async () => {
    const world = await strictWorld();
    world.coord.signInCheck = 'off';
    world.idp.notBefore.set(SUB_A, seconds(world) + 3_600);
    const tab = world.tab();
    expect((await signInFully(world, tab)).map(forced)).toEqual([false, true]);
    expect(tab.status.value).toBe('signed-in');
    expect((await tab.fetch(compareUrl, compareInit())).status).toBe(200);
  });

  it('two windows: neither leaves by itself, and one sign-in serves both', async () => {
    const { world, tab, authTime } = await signedIn();
    const other = world.tab();
    await other.start();
    world.t += 5 * MIN;
    world.coord.ended.add(`${SUB_A} ${authTime}`);
    await Promise.all([tab.fetch(compareUrl, compareInit()), other.fetch(compareUrl, compareInit()).catch(() => undefined)]);
    expect([tab.status.value, other.status.value]).toEqual(['reauth-required', 'reauth-required']);
    expect(world.navigations).toEqual([]);
    expect(await signInFully(world, tab)).toHaveLength(2);
    expect((await other.fetch(compareUrl, compareInit())).status).toBe(200);
    expect(world.navigations).toHaveLength(2);
  });

  it('an answer to a token another window has replaced ends nothing: the call goes once more with the new one', async () => {
    const { world, tab, authTime } = await signedIn();
    const other = world.tab();
    await other.start();
    world.t += 5 * MIN;
    const coord = world.coord.handler;
    let first = true;
    world.net.route(APP_ORIGIN, async (req) => {
      if (first && req.url === compareUrl) {
        first = false;
        world.coord.ended.add(`${SUB_A} ${authTime}`);
        const answer = await coord(req);
        world.idp.browser = undefined;
        await signInFully(world, tab);
        return answer;
      }
      return coord(req);
    });
    expect((await other.fetch(compareUrl, compareInit())).status).toBe(200);
    expect(other.status.value).toBe('signed-in');
  });
});

describe('a new device key needs a sign-in made just now', () => {
  const maxAge = (url: URL): string | null => url.searchParams.get('max_age');
  const HOUR = 60 * MIN;
  /** The sign-in server has a session of this account from an hour ago, made for another site. */
  const elsewhere = (world: World, sub = SUB_A): void => {
    world.idp.browser = { sub, authTime: seconds(world), uid: 50 };
    world.t += HOUR;
  };

  it('first sign-in on a device: asks for a sign-in at most 5 minutes old, and the person signs in once', async () => {
    const world = await strictWorld();
    const tab = world.tab();
    const asked = await signInFully(world, tab);
    expect(asked.map((u) => [maxAge(u), u.searchParams.get('prompt')])).toEqual([['300', null]]);
    expect(world.idp.logins).toBe(1);
    expect(world.coord.devices.size).toBe(1);
  });

  it('a sign-in a few seconds old is not asked for again', async () => {
    const world = await strictWorld();
    world.idp.browser = { sub: SUB_A, authTime: seconds(world), uid: 50 };
    world.t += 5_000;
    await signInFully(world, world.tab());
    expect(world.idp.logins).toBe(0);
    expect(world.coord.devices.size).toBe(1);
  });

  it('a device whose key is live asks for no age: the sign-in stays silent', async () => {
    const { world, tab } = await signedIn();
    world.t += HOUR;
    expect((await signInFully(world, tab)).map(maxAge)).toEqual([null]);
    expect(world.idp.logins).toBe(1);
  });

  it('the store wiped while the sign-in server has a session of an hour ago: one question, one new key, no refusal', async () => {
    const { world, tab } = await signedIn();
    void tab;
    world.t += HOUR;
    await world.deleteStore().catch(() => undefined);
    const db = await world.inspect();
    await Promise.all([db.clear('auth'), db.clear('device_key')]);
    db.close();
    const from = world.coord.log.length;
    const next = world.tab();
    expect((await signInFully(world, next)).map(maxAge)).toEqual(['300']);
    expect(world.idp.logins).toBe(2);
    expect(world.coord.log.slice(from).filter((e) => e.error === 'signin_ended')).toEqual([]);
    expect((await next.fetch(compareUrl, compareInit())).status).toBe(200);
  });

  it('a second account signs in after a sign-out: one question though the sign-in server has an old session of it, and its own key', async () => {
    const { world, tab } = await signedIn();
    await tab.signOut();
    elsewhere(world, SUB_B);
    const logins = world.idp.logins;
    const b = world.tab();
    expect((await signInFully(world, b, SUB_B)).map(forced)).toEqual([true]);
    expect(world.idp.logins - logins).toBe(1);
    expect(b.sub()).toBe(SUB_B);
    expect(world.coord.devices.size).toBe(2);
  });

  it('a second account comes silently from an old session: the full sign-in follows at once, no refusal, and it gets its own key', async () => {
    const { world, tab, authTime } = await signedIn();
    world.coord.ended.add(`${SUB_A} ${authTime}`);
    await tab.fetch(compareUrl, compareInit());
    elsewhere(world, SUB_B);
    const from = world.coord.log.length;
    const b = world.tab();
    const asked = await signInFully(world, b, SUB_B);
    expect(asked.map(forced)).toEqual([false, true]);
    expect(b.sub()).toBe(SUB_B);
    expect(world.coord.devices.size).toBe(2);
    expect(world.coord.log.slice(from).filter((e) => e.error === 'signin_ended')).toEqual([]);
  });

  it('refused all the same: straight to the full sign-in, and refused again it stops and says so', async () => {
    const world = await strictWorld();
    const coord = world.coord.handler;
    let refusals = 0;
    world.net.route(APP_ORIGIN, async (req) => {
      if (!req.url.endsWith('/api/auth/devices')) return coord(req);
      refusals += 1;
      return new Response('{"error":"signin_ended"}', { status: 401, headers: { 'www-authenticate': 'DPoP error="invalid_token"' } });
    });
    const tab = world.tab();
    await tab.signIn('/figure/7');
    expect(await tab.completeSignIn(world.idp.authorize(world.navigations[0]!))).toMatchObject({ leaving: true });
    expect(world.navigations.map((n) => forced(new URL(n)))).toEqual([false, true]);
    world.t += 2 * MIN;
    const failed = await tab.completeSignIn(world.idp.authorize(world.navigations[1]!)).catch((e: unknown) => e);
    expect(failed).toMatchObject({ code: 'device_refused', returnTo: '/figure/7' });
    expect(refusals).toBe(2);
    for (let i = 0; i < 5; i++) await expect(tab.fetch(compareUrl, compareInit())).rejects.toBeInstanceOf(AuthRequiredError);
    await wait(20);
    expect([refusals, world.navigations.length, tab.status.value]).toEqual([2, 2, 'reauth-required']);
    // the server takes the key again: a press a minute later is a full sign-in from the first try on, and works
    world.net.route(APP_ORIGIN, coord);
    world.t += MIN + 5_000;
    const logins = world.idp.logins;
    expect((await signInFully(world, tab)).map(forced)).toEqual([true]);
    expect(world.idp.logins - logins).toBe(1);
    expect((await tab.fetch(compareUrl, compareInit())).status).toBe(200);
  });

  it('the first try failed and the next comes 11 minutes later: asked for a full sign-in, nothing deleted, and then it works', async () => {
    const world = await strictWorld();
    world.net.route(APP_ORIGIN, async () => new Response('{}', { status: 502 }));
    const tab = world.tab();
    await signInFully(world, tab);
    world.net.route(APP_ORIGIN, world.coord.handler);
    world.t += 11 * MIN;
    await expect(tab.fetch(compareUrl, compareInit())).rejects.toBeInstanceOf(AuthRequiredError);
    expect(tab.status.value).toBe('reauth-required');
    const kept = (await rows(world))[`tokens:${SUB_A}`] as { refreshToken?: string };
    expect(kept.refreshToken).toBeDefined();
    expect((await rows(world))[`ends:${SUB_A}`]).toBeUndefined();
    expect(await world.tab().start()).toBe('reauth-required');
    expect((await signInFully(world, tab)).map(forced)).toEqual([true]);
    expect((await tab.fetch(compareUrl, compareInit())).status).toBe(200);
  });

  it('a late refusal says nothing about a newer sign-in made in another window meanwhile', async () => {
    const world = await strictWorld();
    world.net.route(APP_ORIGIN, async () => new Response('{}', { status: 502 }));
    const tab = world.tab();
    await signInFully(world, tab);
    const coord = world.coord.handler;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let refused = 0;
    world.net.route(APP_ORIGIN, async (req) => {
      const answer = await coord(req);
      if (answer.status === 401 && ((await answer.clone().json()) as { error: string }).error === 'signin_ended') {
        refused += 1;
        await gate;
      }
      return answer;
    });
    world.t += 11 * MIN;
    const late = tab.fetch(compareUrl, compareInit()).catch(() => undefined);
    await vi.waitFor(() => expect(refused).toBe(1));
    world.idp.browser = undefined;
    const other = world.tab();
    await signInFully(world, other);
    release();
    await late;
    expect(((await rows(world))[`tokens:${SUB_A}`] as { reauth?: boolean }).reauth).toBeUndefined();
    expect((await tab.fetch(compareUrl, compareInit())).status).toBe(200);
    expect(tab.status.value).toBe('signed-in');
  });

  it('the answer to the first try got lost: sent again 11 minutes later with the same key, it is taken', async () => {
    const world = await strictWorld();
    const coord = world.coord.handler;
    world.net.route(APP_ORIGIN, async (req) => {
      const answer = await coord(req);
      if (answer.status === 201) throw new TypeError('Failed to fetch');
      return answer;
    });
    const tab = world.tab();
    await signInFully(world, tab);
    expect(world.coord.devices.size).toBe(1);
    world.t += 11 * MIN;
    expect((await tab.fetch(compareUrl, compareInit())).status).toBe(200);
    expect(world.coord.devices.size).toBe(1);
    expect(tab.status.value).toBe('signed-in');
  });
});

describe('a full sign-in brings a new one each time', () => {
  /** Signed out with no connection, `ms` after the sign-in, then signed in again; the number of questions it took. */
  async function again(world: World, tab: AuthSession, ms: number): Promise<number> {
    world.t += ms;
    world.net.offline = true;
    await tab.signOut();
    world.net.offline = false;
    const logins = world.idp.logins;
    const next = world.tab();
    await signInFully(world, next);
    expect(next.status.value).toBe('signed-in');
    expect((await next.fetch(compareUrl, compareInit())).status).toBe(200);
    return world.idp.logins - logins;
  }

  it.each([
    ['20 seconds', 20_000],
    ['12 seconds', 12_000],
    ['an hour', 60 * MIN],
  ])('signed out %s after the sign-in, three times in one session of the sign-in server: one question each', async (_, ms) => {
    const { world, tab } = await signedIn();
    // a slow way back from the sign-in page asks nobody twice
    world.idp.wayBackSeconds = 7;
    for (let i = 0; i < 3; i++) expect(await again(world, i === 0 ? tab : world.tab(), ms)).toBe(1);
  });

  // The press is the "Try again" of /callback, a first try: its second one goes by the age the servers' clock gives, not this device's.
  it.each([0, 3, 10, 3_600, -3, -3_600])('one only 3 seconds old may come back: it says so after two tries, and works at a press once it is older, the device’s clock %d s ahead', async (ahead) => {
    const skewMs = ahead * 1_000;
    const { world, tab } = await signedIn({ skewMs });
    world.t += 3_000;
    world.net.offline = true;
    await tab.signOut();
    world.net.offline = false;
    const next = world.tab({ skewMs });
    const from = world.navigations.length;
    await next.signIn();
    expect(await next.completeSignIn(world.idp.authorize(world.navigations[from]!))).toMatchObject({ leaving: true });
    const failed = await next.completeSignIn(world.idp.authorize(world.navigations[from + 1]!)).catch((e: unknown) => e);
    expect(failed).toMatchObject({ code: 'signin_ended' });
    expect(world.navigations).toHaveLength(from + 2);
    world.t += 10_000;
    await next.signIn('/');
    for (let at = from + 2; at < world.navigations.length; at++) await next.completeSignIn(world.idp.authorize(world.navigations[at]!));
    expect(next.status.value).toBe('signed-in');
    expect(world.idp.logins).toBe(2);
  });

  it('signed out, the coordinator’s answer lost, the server’s session gone: one question, and no prompt=login', async () => {
    const { world, tab } = await signedIn();
    world.t += 5 * MIN;
    world.net.hanging.add(APP_ORIGIN);
    await tab.signOut();
    world.net.hanging.clear();
    expect(world.idp.browser).toBeUndefined();
    const asked = await signInFully(world, world.tab());
    expect(asked.map((u) => [forced(u), u.searchParams.get('prompt')])).toEqual([[true, null]]);
    expect(world.idp.logins).toBe(2);
  });

  it.each([
    ['20 seconds', 20_000],
    ['5 minutes', 5 * MIN],
  ])('signed out online %s after the sign-in, the tab closed before the server’s session ended: one question, a new sign-in', async (_, ms) => {
    const { world, tab, authTime } = await signedIn();
    const session = { ...world.idp.browser! };
    world.t += ms;
    await tab.signOut();
    await vi.waitFor(() => expect(world.coord.ended).toEqual(new Set([`${SUB_A} ${authTime}`])));
    world.idp.browser = session;
    const next = world.tab();
    expect((await signInFully(world, next)).map(forced)).toEqual([true]);
    expect(world.idp.logins).toBe(2);
    expect(world.idp.browser.authTime).toBeGreaterThan(authTime);
    expect((await next.fetch(compareUrl, compareInit())).status).toBe(200);
    expect(next.status.value).toBe('signed-in');
  });

  it('an end one person still owes costs the next person nothing: one question per sign-in, silent while signed in', async () => {
    const { world, authTime } = await signedOutOffline();
    world.idp.browser = undefined;
    for (let i = 0; i < 3; i++) {
      const b = world.tab();
      const logins = world.idp.logins;
      await signInFully(world, b, SUB_B);
      expect(world.idp.logins - logins).toBe(1);
      world.t += 5 * MIN;
      // an account row of Profile: a sign-in over the one that is there
      expect((await signInFully(world, b, SUB_B)).map(forced)).toEqual([false]);
      expect(world.idp.logins - logins).toBe(1);
      await b.signOut();
      world.t += 5 * MIN;
    }
    expect(await owed(world)).toEqual([authTime]);
  });

  it.each([
    ['an hour behind', -60 * MIN],
    ['an hour ahead', 60 * MIN],
  ])('with the device’s clock %s: signed in with one question, also over a session 20 seconds old', async (_, skewMs) => {
    const { world, tab } = await signedIn({ skewMs });
    world.t += 20_000;
    world.net.offline = true;
    await tab.signOut();
    world.net.offline = false;
    world.idp.wayBackSeconds = 7;
    const logins = world.idp.logins;
    const next = world.tab({ skewMs });
    await signInFully(world, next);
    expect(world.idp.logins - logins).toBe(1);
    expect((await next.fetch(compareUrl, compareInit())).status).toBe(200);
  });

  it('in a window that knows the servers’ time, a device clock an hour ahead costs no second way to the sign-in server', async () => {
    const skewMs = 60 * MIN;
    const { world, tab } = await signedIn({ skewMs });
    const other = world.tab({ skewMs });
    await other.boot();
    expect((await other.fetch(compareUrl, compareInit())).status).toBe(200);
    world.t += 20_000;
    world.net.offline = true;
    await tab.signOut();
    world.net.offline = false;
    const asked = await signInFully(world, other);
    expect(asked.map((u) => u.searchParams.get('max_age'))).toEqual(['18']);
    expect(world.idp.logins).toBe(2);
  });

  it('a silent sign-in 20 seconds old that its token calls ended, unknown here: the full one is a new one', async () => {
    const world = await strictWorld();
    world.idp.browser = { sub: SUB_A, authTime: seconds(world), uid: 50 };
    world.t += 20_000;
    world.idp.notBefore.set(SUB_A, seconds(world));
    const tab = world.tab();
    await signInFully(world, tab);
    expect(world.idp.logins).toBe(1);
    expect((await tab.fetch(compareUrl, compareInit())).status).toBe(200);
    expect(tab.status.value).toBe('signed-in');
  });
});

describe('the coordinator cannot check the sign-in', () => {
  it('for an hour: signed in all along, few calls, and it goes on by itself', async () => {
    const { world, tab } = await signedIn();
    world.coord.unconfirmed = true;
    const from = world.coord.log.length;
    for (let s = 0; s < 3600; s += 5) {
      await expect(tab.fetch(compareUrl, compareInit())).rejects.toBeInstanceOf(SignInUnconfirmedError);
      expect(tab.status.value).toBe('unconfirmed');
      world.t += 5_000;
    }
    const calls = world.coord.log.length - from;
    // 720 calls wanted; asked at 0 s, 5 s, 35 s, then after 1, 2 and 4 minutes, then every 5
    expect(calls).toBe(16);
    expect(world.idp.refreshCount()).toBeLessThanOrEqual(6);
    expect(world.navigations).toEqual([]);
    expect(((await rows(world))[`tokens:${SUB_A}`] as { refreshToken?: string }).refreshToken).toBeDefined();
    world.coord.unconfirmed = false;
    world.t += 5 * MIN;
    expect((await tab.fetch(compareUrl, compareInit())).status).toBe(200);
    expect(tab.status.value).toBe('signed-in');
    expect((await tab.fetch(compareUrl, compareInit())).status).toBe(200);
  }, 60_000);

  it('many calls that meet one short fault together count as one: the next call goes out at once', async () => {
    const { world, tab } = await signedIn();
    const coord = world.coord.handler;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let waiting = 0;
    world.net.route(APP_ORIGIN, async (req) => {
      waiting += 1;
      await gate;
      return coord(req);
    });
    world.coord.unconfirmed = true;
    const calls = Array.from({ length: 6 }, () => tab.fetch(compareUrl, compareInit()).catch(() => undefined));
    await vi.waitFor(() => expect(waiting).toBe(6));
    release();
    await Promise.all(calls);
    expect(tab.status.value).toBe('unconfirmed');
    world.coord.unconfirmed = false;
    expect((await tab.fetch(compareUrl, compareInit())).status).toBe(200);
    expect(tab.status.value).toBe('signed-in');
  });

  it('many calls at once after the pause send one', async () => {
    const { world, tab } = await signedIn();
    world.coord.unconfirmed = true;
    for (let i = 0; i < 2; i++) await tab.fetch(compareUrl, compareInit()).catch(() => undefined);
    world.t += 31_000;
    const from = world.coord.log.length;
    await Promise.all(Array.from({ length: 10 }, () => tab.fetch(compareUrl, compareInit()).catch(() => undefined)));
    expect(world.coord.log.length - from).toBe(1);
  });

  it('says signed in again with the first call that goes through, no renewal needed', async () => {
    const { world, tab } = await signedIn();
    world.coord.unconfirmed = true;
    await tab.fetch(compareUrl, compareInit()).catch(() => undefined);
    expect(tab.status.value).toBe('unconfirmed');
    world.coord.unconfirmed = false;
    const renewals = world.idp.refreshCount();
    expect((await tab.fetch(compareUrl, compareInit())).status).toBe(200);
    expect(tab.status.value).toBe('signed-in');
    expect(world.idp.refreshCount()).toBe(renewals);
  });

  it('a call that found no network meanwhile does not count: the next one asks at once', async () => {
    const { world, tab } = await signedIn();
    world.coord.unconfirmed = true;
    for (let i = 0; i < 2; i++) await tab.fetch(compareUrl, compareInit()).catch(() => undefined);
    world.t += 31_000;
    world.coord.unconfirmed = false;
    world.net.offline = true;
    await expect(tab.fetch(compareUrl, compareInit())).rejects.toBeInstanceOf(NetworkError);
    world.net.offline = false;
    expect((await tab.fetch(compareUrl, compareInit())).status).toBe(200);
  });

  it('a device not enrolled yet is enrolled within the call that asks again', async () => {
    const world = await strictWorld();
    world.coord.unconfirmed = true;
    const tab = world.tab();
    await signInFully(world, tab);
    expect(world.coord.devices.size).toBe(0);
    await tab.fetch(compareUrl, compareInit()).catch(() => undefined);
    world.t += 31_000;
    world.coord.unconfirmed = false;
    expect((await tab.fetch(compareUrl, compareInit())).status).toBe(200);
    expect(world.coord.devices.size).toBe(1);
  });

  it('a device clock set back an hour meanwhile does not make the wait longer: the next call asks', async () => {
    const options = { skewMs: 0 };
    const { world, tab } = await signedIn(options);
    world.coord.unconfirmed = true;
    for (let i = 0; i < 2; i++) await tab.fetch(compareUrl, compareInit()).catch(() => undefined);
    world.coord.unconfirmed = false;
    options.skewMs = -60 * MIN;
    expect((await tab.fetch(compareUrl, compareInit())).status).toBe(200);
    expect(tab.status.value).toBe('signed-in');
  });

  it('once it can again, nothing is held any more, and a later fault starts from the beginning', async () => {
    const { world, tab } = await signedIn();
    world.coord.unconfirmed = true;
    for (let i = 0; i < 2; i++) await tab.fetch(compareUrl, compareInit()).catch(() => undefined);
    world.t += 31_000;
    world.coord.unconfirmed = false;
    expect((await tab.fetch(compareUrl, compareInit())).status).toBe(200);
    const together = await Promise.all(Array.from({ length: 5 }, () => tab.fetch(compareUrl, compareInit()).then((r) => r.status, (e: Error) => e.name)));
    expect(together).toEqual([200, 200, 200, 200, 200]);
    world.coord.unconfirmed = true;
    await tab.fetch(compareUrl, compareInit()).catch(() => undefined);
    world.coord.unconfirmed = false;
    // the first fault holds nothing back
    expect((await tab.fetch(compareUrl, compareInit())).status).toBe(200);
  });

  it('a fault of the service behind it says nothing of the sign-in: still not checked, until an answer that is one', async () => {
    const { world, tab } = await signedIn();
    world.coord.unconfirmed = true;
    await tab.fetch(compareUrl, compareInit()).catch(() => undefined);
    world.coord.unconfirmed = false;
    world.coord.service = async () => ({ status: 502, body: { code: 'unavailable' } });
    expect((await tab.fetch(`${APP_ORIGIN}/api/x.v1.S/M`, compareInit())).status).toBe(502);
    expect(tab.status.value).toBe('unconfirmed');
    expect((await tab.fetch(compareUrl, compareInit())).status).toBe(200);
    expect(tab.status.value).toBe('signed-in');
  });

  it('a 503 of the service behind it is no such answer', async () => {
    const { world, tab } = await signedIn();
    world.coord.service = async () => ({ status: 503, body: { code: 'unavailable' } });
    const res = await tab.fetch(`${APP_ORIGIN}/api/x.v1.S/M`, compareInit());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ code: 'unavailable' });
    expect(tab.status.value).toBe('signed-in');
  });

  it('Sign Out still ends the sign-in at once', async () => {
    const { world, tab, authTime } = await signedIn();
    world.coord.unconfirmed = true;
    for (let i = 0; i < 2; i++) await tab.fetch(compareUrl, compareInit()).catch(() => undefined);
    await tab.signOut();
    await vi.waitFor(async () => expect(await owed(world)).toEqual([]));
    expect(world.coord.ended).toEqual(new Set([`${SUB_A} ${authTime}`]));
  });

  it('the sign-in server answering with errors for an hour pauses the same way', async () => {
    const { world, tab } = await signedIn();
    world.t += 11 * MIN;
    world.net.route(IDP_ORIGIN, async () => new Response('bad gateway', { status: 502 }));
    const from = world.net.calls.length;
    for (let s = 0; s < 3600; s += 5) {
      await tab.fetch(compareUrl, compareInit()).catch(() => undefined);
      expect(tab.status.value).toBe('unconfirmed');
      world.t += 5_000;
    }
    expect(world.net.calls.length - from).toBeLessThanOrEqual(17);
    world.net.route(IDP_ORIGIN, world.idp.handler);
    world.t += 5 * MIN;
    expect((await tab.fetch(compareUrl, compareInit())).status).toBe(200);
    expect(tab.status.value).toBe('signed-in');
  }, 60_000);
});

describe('back from "Sign out everywhere"', () => {
  /** The person went there from Profile; the page is left for the sign-in server's, and `/` is loaded on the return. */
  async function gone(): Promise<{ world: World; back: () => AuthSession; sessionStorage: Storage }> {
    const sessionStorage = memoryStorage();
    const { world, tab } = await signedIn({ sessionStorage });
    world.t += 5 * MIN;
    await signInFully(world, tab, SUB_A, SIGN_OUT_EVERYWHERE_RETURN);
    world.net.calls.length = 0;
    return { world, back: () => world.tab({ sessionStorage }), sessionStorage };
  }

  it('after Yes: one renewal, one call that tells the coordinator, and the page asks for a sign-in', async () => {
    const { world, back } = await gone();
    world.idp.notBefore.set(SUB_A, seconds(world) + 1);
    world.idp.browser = undefined;
    const from = world.coord.log.length;
    const page = back();
    await page.boot();
    await vi.waitFor(() => expect(page.status.value).toBe('reauth-required'));
    expect(world.idp.refreshCount()).toBe(1);
    expect(world.coord.log.slice(from).map((e) => [e.path, e.error ?? e.status])).toContainEqual(['/api/auth/session', 'signin_ended']);
    // the next load asks no more
    const renewals = world.idp.refreshCount();
    expect(await back().boot()).toBe('reauth-required');
    expect(world.idp.refreshCount()).toBe(renewals);
  });

  it('after Yes with a coordinator that only stores ends: asked to sign in all the same', async () => {
    const { world, back } = await gone();
    world.coord.signInCheck = 'off';
    world.idp.notBefore.set(SUB_A, seconds(world) + 1);
    const page = back();
    await page.boot();
    await vi.waitFor(() => expect(page.status.value).toBe('reauth-required'));
    expect(world.navigations).toHaveLength(1);
  });

  it('after No: still signed in', async () => {
    const { back, sessionStorage } = await gone();
    const page = back();
    expect(await page.boot()).toBe('signed-in');
    await vi.waitFor(() => expect(sessionStorage.length).toBe(0));
    await wait(20);
    expect(page.status.value).toBe('signed-in');
    expect((await page.fetch(compareUrl, compareInit())).status).toBe(200);
  });

  it('with no connection on the return: asked again at the next load', async () => {
    const { world, back } = await gone();
    world.idp.notBefore.set(SUB_A, seconds(world) + 1);
    world.net.offline = true;
    const first = back();
    await first.boot();
    await wait(30);
    expect(first.status.value).not.toBe('reauth-required');
    world.net.offline = false;
    const next = back();
    await next.boot();
    await vi.waitFor(() => expect(next.status.value).toBe('reauth-required'));
  });
});

describe('in a build with diagnostic ids and error reports', () => {
  inDiagIdsBuild();

  it('the trace id of the call that tells the end goes into no later report', async () => {
    vi.stubEnv('VITE_ERROR_REPORTS', 'true');
    const { world, tab } = await signedIn();
    await tab.signOut();
    const sent = world.net.sent.find((r) => r.url.endsWith('/session/end'))!;
    expect(sent.headers.get('traceparent')).toMatch(/^00-[0-9a-f]{32}-/);
    expect(recentTraces()).toEqual([]);
    vi.unstubAllEnvs();
  });
});

it('no token stands in an address or in the console through all of it', async () => {
  const said: string[] = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void said.push(args.map(String).join(' ')));
  }
  const { world } = await signedOutOffline();
  const tab = world.tab();
  await signInFully(world, tab);
  await vi.waitFor(() => expect(reports(world)).toBe(1));
  world.coord.unconfirmed = true;
  await tab.fetch(compareUrl, compareInit()).catch(() => undefined);
  world.coord.unconfirmed = false;
  await tab.fetch(compareUrl, compareInit());
  await tab.signOut();
  // the sign-in server's own sign-out takes the ID token as its hint, as before; nothing else does
  const addresses = [...world.net.calls, ...world.navigations.filter((n) => !n.includes('end-session'))];
  expect(addresses.join('\n')).not.toMatch(/at-\d|rt-\d|eyJ/);
  expect(said.join('\n')).not.toMatch(/at-\d|rt-\d|eyJ|auth_?time/i);
});
