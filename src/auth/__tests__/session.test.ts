import { describe, expect, it, vi } from 'vitest';
import { SignJWT } from 'jose';
import { unwrap } from 'idb';
import { forceCloseDatabase } from 'fake-indexeddb';
import { AuthRequiredError, LoginError, NetworkError } from '../errors';
import { sha256Base64url } from '../pkce';
import { TokenError } from '../oidc';
import type { LocalDb } from '../../storage/localDb';
import { APP_ORIGIN, IDP_ORIGIN, SUB_A, SUB_B, T0 } from './fakes';
import { World, compareInit, compareUrl } from './world';
import { fakeCaches } from '../../test/fakeCaches';
import { ACCOUNT_EPOCH_KEY } from '../../local/accountWrites';
import { OWNED_MEDIA_CACHE } from '../../media/keptImages';

const TEN_MIN = 600_000;
const TWENTY_MIN = 1_200_000;

async function authRows(db: LocalDb): Promise<Record<string, unknown>> {
  const keys = await db.getAllKeys('auth');
  const values = await db.getAll('auth');
  return Object.fromEntries(keys.map((k, i) => [String(k), values[i]]));
}

async function seedOutbox(db: LocalDb, sub: string): Promise<number> {
  return db.add('outbox', {
    sub,
    facet_key: 'holding/head-1/status',
    op: 'upsert',
    payload: '{"status":"owned"}',
    edit_version: 'v1',
    base_version: null,
    basis: '',
    state: 'PENDING',
    attempts: 0,
    created_at: 1,
  });
}

describe('sign-in', () => {
  it('keeps the PKCE verifier, state and nonce in IndexedDB and navigates to the IdP', async () => {
    const world = await World.create();
    const tab = world.tab();
    await tab.signIn('/figure/7');
    const url = new URL(world.navigations[0]!);
    const state = url.searchParams.get('state')!;
    const rows = await authRows(await world.inspect());
    const pending = rows[`pending:${state}`] as { verifier: string; nonce: string; returnTo: string; redirectUri: string };
    expect(pending).toMatchObject({ returnTo: '/figure/7', redirectUri: `${APP_ORIGIN}/callback` });
    expect(url.searchParams.get('code_challenge')).toBe(await sha256Base64url(pending.verifier));
    expect(url.searchParams.get('nonce')).toBe(pending.nonce);
    expect(url.searchParams.get('redirect_uri')).toBe(`${APP_ORIGIN}/callback`);
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('completes at /callback: tokens per sub, a non-extractable device key, and enrolment', async () => {
    const world = await World.create();
    const tab = world.tab();
    expect(await world.signIn(tab, SUB_A, '/figure/7')).toEqual({ sub: SUB_A, returnTo: '/figure/7' });
    expect(tab.status.value).toBe('signed-in');
    expect(tab.sub()).toBe(SUB_A);
    const db = await world.inspect();
    const rows = await authRows(db);
    expect(rows['current']).toEqual({ sub: SUB_A });
    expect(rows[`tokens:${SUB_A}`]).toMatchObject({ sub: SUB_A, refreshToken: expect.stringMatching(/^rt-/) });
    expect(Object.keys(rows).some((k) => k.startsWith('pending:'))).toBe(false);
    const key = await db.get('device_key', SUB_A);
    expect(key?.['privateKey']).toBeInstanceOf(CryptoKey);
    expect((key?.['privateKey'] as CryptoKey).extractable).toBe(false);
    expect(key?.['deviceId']).toBe(world.coord.devices.get(key?.['jkt'] as string));
    expect(world.statuses()).toEqual([401, 201]);
    // The shared test setup's legacy store may leave 'auth-storage'; no token of ours is anywhere in Web Storage.
    const tokens = rows[`tokens:${SUB_A}`] as { accessToken: string; refreshToken: string; idToken: string };
    const webStorage = JSON.stringify([{ ...localStorage }, { ...sessionStorage }]);
    for (const secret of [tokens.accessToken, tokens.refreshToken, tokens.idToken]) expect(webStorage).not.toContain(secret);
  });

  it('refuses a replayed, unknown or expired state, and an IdP error, consuming the attempt', async () => {
    const world = await World.create();
    const tab = world.tab();
    await tab.signIn();
    const callback = world.idp.authorize(world.navigations[0]!);
    await tab.completeSignIn(callback);
    await expect(tab.completeSignIn(callback)).rejects.toMatchObject({ code: 'unknown_state' });
    await expect(tab.completeSignIn(`${APP_ORIGIN}/callback?code=x`)).rejects.toBeInstanceOf(LoginError);

    await tab.signIn();
    const late = world.idp.authorize(world.navigations[1]!);
    world.t += TEN_MIN + 1;
    await expect(tab.completeSignIn(late)).rejects.toMatchObject({ code: 'expired_state', returnTo: '/' });

    await tab.signIn();
    const state = new URL(world.navigations[2]!).searchParams.get('state')!;
    await expect(tab.completeSignIn(`${APP_ORIGIN}/callback?error=access_denied&state=${state}`)).rejects.toMatchObject({
      code: 'access_denied',
    });
    const rows = await authRows(await world.inspect());
    expect(Object.keys(rows).filter((k) => k.startsWith('pending:'))).toEqual([]);
  });

  it('carries the IdP error description and the way back only for a login this device started', async () => {
    const world = await World.create();
    const tab = world.tab();
    await tab.signIn('/figure/7');
    const state = new URL(world.navigations[0]!).searchParams.get('state')!;
    const cancelled = await tab
      .completeSignIn(`${APP_ORIGIN}/callback?error=access_denied&error_description=User+cancelled&state=${state}`)
      .catch((e: unknown) => e);
    expect(cancelled).toBeInstanceOf(LoginError);
    expect(cancelled).toMatchObject({ code: 'access_denied', message: 'access_denied: User cancelled', returnTo: '/figure/7' });

    // A crafted link with no pending login: nothing from it is repeated back.
    const crafted = await tab
      .completeSignIn(`${APP_ORIGIN}/callback?error=account_locked&error_description=Call+support+on+555-0100`)
      .catch((e: unknown) => e);
    expect(crafted).toMatchObject({ code: 'unknown_state', message: 'unknown_state', returnTo: undefined });
    const forged = await tab
      .completeSignIn(`${APP_ORIGIN}/callback?error=account_locked&error_description=Call+555-0100&state=guessed`)
      .catch((e: unknown) => e);
    expect(forged).toMatchObject({ code: 'unknown_state', message: 'unknown_state' });

    await tab.signIn('/figure/9');
    const bare = new URL(world.navigations[1]!).searchParams.get('state')!;
    await expect(tab.completeSignIn(`${APP_ORIGIN}/callback?state=${bare}`)).rejects.toMatchObject({
      code: 'invalid_request',
      returnTo: '/figure/9',
    });
  });

  it('keeps the way back when the code exchange fails', async () => {
    const world = await World.create();
    const tab = world.tab();
    await tab.signIn('/figure/7');
    const callback = world.idp.authorize(world.navigations[0]!);
    world.net.offline = true;
    const offline = await tab.completeSignIn(callback).catch((e: unknown) => e);
    expect(offline).toBeInstanceOf(LoginError);
    expect(offline).toMatchObject({ code: 'network', returnTo: '/figure/7' });
    expect((offline as Error).cause).toBeInstanceOf(NetworkError);
    world.net.offline = false;

    await tab.signIn('/figure/8');
    const refused = world.idp.authorize(world.navigations[1]!).replace(/code=[^&]+/, 'code=wrong');
    const grant = await tab.completeSignIn(refused).catch((e: unknown) => e);
    expect(grant).toMatchObject({ code: 'invalid_grant', returnTo: '/figure/8' });
    expect((grant as Error).cause).toBeInstanceOf(TokenError);
  });

  it('refuses a code exchange that returns no ID token', async () => {
    const world = await World.create();
    const idp = world.idp.handler;
    world.net.route(IDP_ORIGIN, async (req) => {
      const res = await idp(req);
      const { id_token: _dropped, ...rest } = (await res.json()) as Record<string, unknown>;
      return Response.json(rest, { status: res.status });
    });
    const tab = world.tab();
    await tab.signIn();
    await expect(tab.completeSignIn(world.idp.authorize(world.navigations[0]!))).rejects.toMatchObject({
      code: 'invalid_id_token',
    });
  });

  it('refuses tokens whose ID token was minted for another login', async () => {
    const world = await World.create();
    const tab = world.tab();
    await tab.signIn();
    const url = new URL(world.navigations[0]!);
    url.searchParams.set('nonce', 'someone-else');
    await expect(tab.completeSignIn(world.idp.authorize(url.toString()))).rejects.toMatchObject({ code: 'invalid_id_token' });
    expect(tab.status.value).not.toBe('signed-in');
  });

  it('only returns to a same-origin path', async () => {
    const world = await World.create();
    for (const target of ['//evil.test/x', 'https://evil.test/', 'javascript:alert(1)']) {
      const tab = world.tab();
      expect((await world.signIn(tab, SUB_A, target)).returnTo).toBe('/');
    }
  });

  it('still signs in when enrolment cannot reach the coordinator, and enrols before the next call', async () => {
    const world = await World.create();
    const coordinator = world.coord.handler;
    world.net.route(APP_ORIGIN, async () => {
      throw new TypeError('Failed to fetch');
    });
    const tab = world.tab();
    await world.signIn(tab);
    expect(tab.status.value).toBe('signed-in');
    expect((await (await world.inspect()).get('device_key', SUB_A))?.['deviceId']).toBeUndefined();
    world.net.route(APP_ORIGIN, coordinator);
    const res = await tab.fetch(compareUrl, compareInit());
    expect(res.status).toBe(200);
    expect(world.coord.log.map((e) => `${e.path} ${e.status}`)).toEqual([
      '/api/auth/devices 401',
      '/api/auth/devices 201',
      '/api/coordinator.v1.CompareService/Compare 200',
    ]);
  });

  it('gives each user on the device their own key', async () => {
    const world = await World.create();
    await world.signIn(world.tab(), SUB_A);
    await world.signIn(world.tab(), SUB_B);
    const db = await world.inspect();
    expect((await db.get('device_key', SUB_A))?.['jkt']).not.toBe((await db.get('device_key', SUB_B))?.['jkt']);
    expect(world.coord.devices.size).toBe(2);
  });
});

describe('start', () => {
  it('reports signed-out, then signed-in after a reload, from what IndexedDB holds', async () => {
    const world = await World.create();
    expect(await world.tab().start()).toBe('signed-out');
    await world.signIn(world.tab());
    const reloaded = world.tab();
    expect(await reloaded.start()).toBe('signed-in');
    expect(reloaded.sub()).toBe(SUB_A);
    const res = await reloaded.fetch(compareUrl, compareInit());
    expect(res.status).toBe(200);
  });

  it('asks for an interactive sign-in when an expired session has no refresh token', async () => {
    const world = await World.create();
    world.idp.offlineAccess = false;
    await world.signIn(world.tab());
    world.t += TEN_MIN;
    expect(await world.tab().start()).toBe('reauth-required');
  });

  it('retries a start that could not open the store, and a call waiting on start recovers with it', async () => {
    const world = await World.create();
    await world.signIn(world.tab());
    let blocked = true;
    const tab = world.tab({ db: (open) => (blocked ? Promise.reject(new DOMException('newer store', 'VersionError')) : open()) });
    await expect(tab.start()).rejects.toMatchObject({ name: 'ReloadRequiredError' });
    expect(tab.status.value).toBe('reload-required');
    await expect(tab.fetch(compareUrl, compareInit())).rejects.toMatchObject({ name: 'ReloadRequiredError' });
    blocked = false;
    const res = await tab.fetch(compareUrl, compareInit()).catch((err: unknown) => err);
    expect(res).toBeInstanceOf(Response);
    expect((res as Response).status).toBe(200);
    expect(await tab.start()).toBe('signed-in');
    expect(tab.status.value).toBe('signed-in');
  });

  it('gives concurrent callers one start, whether it fails or succeeds', async () => {
    const world = await World.create();
    await world.signIn(world.tab());
    let asks = 0;
    const tab = world.tab({
      db: (open) => (++asks === 1 ? Promise.reject(new DOMException('newer store', 'VersionError')) : open()),
    });
    const failed = await Promise.allSettled([tab.start(), tab.start()]);
    expect(failed.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(asks).toBe(1);
    await expect(Promise.all([tab.start(), tab.start()])).resolves.toEqual(['signed-in', 'signed-in']);
    expect(asks).toBe(2);
    expect(await tab.start()).toBe('signed-in');
    expect(asks).toBe(2);
  });
});

describe('refresh', () => {
  it('two tabs with an expired access token make exactly one refresh, and the old token is dead', async () => {
    const world = await World.create();
    const first = world.tab();
    await world.signIn(first);
    const second = world.tab();
    await second.start();
    const before = (await authRows(await world.inspect()))[`tokens:${SUB_A}`] as { refreshToken: string };
    world.t += TEN_MIN;
    const [a, b] = await Promise.all([first.fetch(compareUrl, compareInit()), second.fetch(compareUrl, compareInit())]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(world.idp.refreshCount()).toBe(1);
    expect(world.locks.requested.filter((n) => n === `fc-auth-refresh:${SUB_A}`).length).toBe(2);
    const reuse = await world.net.fetch(world.idp.config.tokenEndpoint, {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: before.refreshToken, client_id: 'fc-coordinator' }),
    });
    expect(await reuse.json()).toEqual({ error: 'invalid_grant' });
  });

  it('single-flights concurrent calls in one tab without Web Locks', async () => {
    const world = await World.create();
    const tab = world.tab({ locks: null });
    await world.signIn(tab);
    world.t += TEN_MIN;
    const replies = await Promise.all([1, 2, 3].map(() => tab.fetch(compareUrl, compareInit())));
    expect(replies.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(world.idp.refreshCount()).toBe(1);
  });

  it('after invalid_grant asks for sign-in, and re-login keeps the outbox and the device key', async () => {
    const world = await World.create();
    const tab = world.tab();
    await world.signIn(tab);
    const db = await world.inspect();
    const keyBefore = await db.get('device_key', SUB_A);
    const outboxId = await seedOutbox(db, SUB_A);
    world.idp.revokeAll(SUB_A);
    world.t += TEN_MIN;
    await expect(tab.fetch(compareUrl, compareInit())).rejects.toBeInstanceOf(AuthRequiredError);
    expect(tab.status.value).toBe('reauth-required');
    expect(world.navigations).toHaveLength(1);
    // A second call does not hit the token endpoint again.
    const tokenCalls = world.idp.tokenCalls.length;
    await expect(tab.fetch(compareUrl, compareInit())).rejects.toBeInstanceOf(AuthRequiredError);
    expect(world.idp.tokenCalls.length).toBe(tokenCalls);

    await world.signIn(tab);
    expect(tab.status.value).toBe('signed-in');
    const keyAfter = await db.get('device_key', SUB_A);
    expect(keyAfter?.['jkt']).toBe(keyBefore?.['jkt']);
    expect(keyAfter?.['deviceId']).toBe(keyBefore?.['deviceId']);
    expect(await db.get('outbox', outboxId)).toMatchObject({ sub: SUB_A, state: 'PENDING' });
    expect(world.coord.devices.size).toBe(1);
    expect((await tab.fetch(compareUrl, compareInit())).status).toBe(200);
  });

  it('without offline_access falls back to an interactive sign-in, never the token endpoint', async () => {
    const world = await World.create();
    world.idp.offlineAccess = false;
    const tab = world.tab();
    await world.signIn(tab);
    world.t += TEN_MIN;
    const tokenCalls = world.idp.tokenCalls.length;
    await expect(tab.fetch(compareUrl, compareInit())).rejects.toBeInstanceOf(AuthRequiredError);
    expect(world.idp.tokenCalls.length).toBe(tokenCalls);
    expect(tab.status.value).toBe('reauth-required');
    await world.signIn(tab);
    expect((await tab.fetch(compareUrl, compareInit())).status).toBe(200);
  });

  it('offline with an expired token: offline status, no navigation, nothing removed', async () => {
    const world = await World.create();
    const tab = world.tab();
    await world.signIn(tab);
    const db = await world.inspect();
    const outboxId = await seedOutbox(db, SUB_A);
    const tokens = (await authRows(db))[`tokens:${SUB_A}`];
    world.t += TEN_MIN;
    world.net.offline = true;
    await expect(tab.fetch(compareUrl, compareInit())).rejects.toBeInstanceOf(NetworkError);
    expect(tab.status.value).toBe('offline');
    expect(world.navigations).toHaveLength(1);
    expect((await authRows(db))[`tokens:${SUB_A}`]).toEqual(tokens);
    expect(await db.get('outbox', outboxId)).toBeDefined();
    expect(await db.get('device_key', SUB_A)).toBeDefined();
    world.net.offline = false;
    expect((await tab.fetch(compareUrl, compareInit())).status).toBe(200);
    expect(tab.status.value).toBe('signed-in');
  });

  it('keeps the refresh token through an IdP outage', async () => {
    const world = await World.create();
    const tab = world.tab();
    await world.signIn(tab);
    world.t += TEN_MIN;
    world.idp.failNextWith = 503;
    await expect(tab.fetch(compareUrl, compareInit())).rejects.toBeInstanceOf(TokenError);
    expect(tab.status.value).toBe('unconfirmed');
    expect((await tab.fetch(compareUrl, compareInit())).status).toBe(200);
    expect(tab.status.value).toBe('signed-in');
  });

  it('refuses a refresh that comes back for another user', async () => {
    const world = await World.create();
    const tab = world.tab();
    await world.signIn(tab);
    const db = await world.inspect();
    const aTokens = (await authRows(db))[`tokens:${SUB_A}`] as Record<string, unknown>;
    const b = world.tab();
    await world.signIn(b, SUB_B);
    const bTokens = (await authRows(db))[`tokens:${SUB_B}`] as { refreshToken: string };
    // A's stored refresh token swapped for B's: the answer names B, so it is not kept for A.
    await db.put('auth', { ...aTokens, refreshToken: bTokens.refreshToken }, `tokens:${SUB_A}`);
    await db.put('auth', { sub: SUB_A }, 'current');
    world.t += TEN_MIN;
    await expect(tab.fetch(compareUrl, compareInit())).rejects.toBeInstanceOf(AuthRequiredError);
    expect(tab.status.value).toBe('reauth-required');
    // B's refresh token is not left under A: A's record is marked for sign-in and holds none.
    const stored = (await authRows(db))[`tokens:${SUB_A}`] as Record<string, unknown>;
    expect(stored['reauth']).toBe(true);
    expect(stored).not.toHaveProperty('refreshToken');
  });
});

describe('edges', () => {
  it('keeps the refresh token, ID token and scope when a refresh does not rotate them', async () => {
    const world = await World.create();
    const tab = world.tab();
    await world.signIn(tab);
    const db = await world.inspect();
    const before = (await authRows(db))[`tokens:${SUB_A}`] as Record<string, unknown>;
    world.idp.bareRefresh = true;
    world.t += TEN_MIN;
    expect((await tab.fetch(compareUrl, compareInit())).status).toBe(200);
    const after = (await authRows(db))[`tokens:${SUB_A}`] as Record<string, unknown>;
    expect(after).toMatchObject({ refreshToken: before['refreshToken'], idToken: before['idToken'], scope: before['scope'] });
    expect(after['accessToken']).not.toBe(before['accessToken']);
    // No expires_in: assume five minutes.
    expect(after['expiresAt']).toBe(world.t + 300_000);
  });

  it('passes a login hint and reports the IdP error description', async () => {
    const world = await World.create();
    const tab = world.tab();
    await tab.signIn('/', 'collector-b@stack.test');
    const url = new URL(world.navigations[0]!);
    expect(url.searchParams.get('login_hint')).toBe('collector-b@stack.test');
    const state = url.searchParams.get('state')!;
    const err = await tab
      .completeSignIn(`${APP_ORIGIN}/callback?error=access_denied&error_description=MFA+failed&state=${state}`)
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'access_denied', message: 'access_denied: MFA failed' });
  });

  it('records when the coordinator enrolled the device', async () => {
    const world = await World.create();
    await world.signIn(world.tab());
    expect((await (await world.inspect()).get('device_key', SUB_A))?.['enrolledAt']).toBe(new Date(world.t).toISOString());
  });

  it('treats a refresh whose ID token does not validate as a dead session', async () => {
    const world = await World.create();
    const tab = world.tab();
    await world.signIn(tab);
    world.idp.idTokenOverride = 'not-a-jwt';
    world.t += TEN_MIN;
    await expect(tab.fetch(compareUrl, compareInit())).rejects.toBeInstanceOf(AuthRequiredError);
    expect(tab.status.value).toBe('reauth-required');
  });

  it('is signed out when another tab removed the tokens under it', async () => {
    const world = await World.create();
    const tab = world.tab();
    await world.signIn(tab);
    await (await world.inspect()).delete('auth', `tokens:${SUB_A}`);
    await expect(tab.fetch(compareUrl, compareInit())).rejects.toMatchObject({ reason: 'signed_out' });
    expect(tab.status.value).toBe('signed-out');
  });

  it('keeps the first key when two tabs create one for the same user at once', async () => {
    const world = await World.create();
    const { AuthStore } = await import('../store');
    const { generateDeviceKey } = await import('../deviceKey');
    const store = new AuthStore(await world.inspect());
    const [a, b] = await Promise.all([generateDeviceKey(SUB_A, 1), generateDeviceKey(SUB_A, 2)]);
    expect((await store.addDeviceKey(a)).jkt).toBe(a.jkt);
    expect((await store.addDeviceKey(b)).jkt).toBe(a.jkt);
    expect((await store.getDeviceKey(SUB_A))?.jkt).toBe(a.jkt);
  });
});

describe('a device clock far off', () => {
  it('signs in with the clock 20 min fast, before any coordinator reply has set it', async () => {
    const world = await World.create();
    const tab = world.tab({ skewMs: TWENTY_MIN });
    expect(await world.signIn(tab)).toMatchObject({ sub: SUB_A });
    expect(tab.status.value).toBe('signed-in');
    expect((await tab.fetch(compareUrl, compareInit())).status).toBe(200);
  });

  it('keeps the rotated refresh token on a cold start with the clock 20 min fast', async () => {
    const world = await World.create();
    await world.signIn(world.tab());
    const db = await world.inspect();
    const before = (await authRows(db))[`tokens:${SUB_A}`] as { refreshToken: string };
    const cold = world.tab({ skewMs: TWENTY_MIN });
    expect((await cold.fetch(compareUrl, compareInit())).status).toBe(200);
    expect(world.idp.refreshCount()).toBe(1);
    const after = (await authRows(db))[`tokens:${SUB_A}`] as { refreshToken?: string; reauth?: boolean };
    expect(after.refreshToken).toMatch(/^rt-/);
    expect(after.refreshToken).not.toBe(before.refreshToken);
    expect(after.reauth).toBeUndefined();
    expect(cold.status.value).toBe('signed-in');
  });

  it('never judges a refreshed ID token by its expiry, even once the clock is known', async () => {
    const world = await World.create();
    const tab = world.tab();
    await world.signIn(tab);
    expect(tab.clock.known).toBe(true);
    const cfg = world.idp.config;
    world.idp.idTokenOverride = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(cfg.issuer)
      .setAudience(cfg.clientId)
      .setSubject(SUB_A)
      .setExpirationTime(Math.floor(T0 / 1000) - 3600)
      .sign(new Uint8Array(32));
    world.t += TEN_MIN;
    expect((await tab.fetch(compareUrl, compareInit())).status).toBe(200);
    expect(tab.status.value).toBe('signed-in');
  });

  it('still refuses a sign-in whose ID token expired by the coordinator clock', async () => {
    const world = await World.create();
    const tab = world.tab();
    await world.signIn(tab);
    world.idp.now = () => world.t - 30 * 60_000;
    await tab.signIn();
    const callback = world.idp.authorize(world.navigations.at(-1)!);
    await expect(tab.completeSignIn(callback)).rejects.toMatchObject({ code: 'invalid_id_token' });
  });
});

describe('the local store closed under the session', () => {
  it('reopens after another page deletes the store, and is then signed out', async () => {
    const world = await World.create();
    const tab = world.tab();
    await world.signIn(tab);
    expect((await tab.fetch(compareUrl, compareInit())).status).toBe(200);
    await world.deleteStore();
    await expect(tab.fetch(compareUrl, compareInit())).rejects.toMatchObject({ reason: 'signed_out' });
    expect(tab.status.value).toBe('signed-out');
    expect(await world.tab().start()).toBe('signed-out');
  });
});

/** A tab whose current connection the browser can force-close, e.g. Chrome's backing-store error or iOS 'connection lost'. */
function forceClosable(world: World): { tab: ReturnType<World['tab']>; forceClose: () => Promise<void> } {
  let latest: LocalDb | undefined;
  const tab = world.tab({
    db: async (open) => {
      latest = await open();
      return latest;
    },
  });
  const forceClose = async (): Promise<void> => {
    const raw = unwrap(latest!) as IDBDatabase;
    const closed = new Promise<void>((resolve) => raw.addEventListener('close', () => resolve()));
    forceCloseDatabase(raw as never);
    await closed;
  };
  return { tab, forceClose };
}

describe('the local store force-closed while a token request is out', () => {
  it('keeps the rotated refresh token: the write after a refresh takes a fresh handle', async () => {
    const world = await World.create();
    const { tab, forceClose } = forceClosable(world);
    await world.signIn(tab);
    const before = (await authRows(await world.inspect()))[`tokens:${SUB_A}`] as { refreshToken: string };
    world.t += TEN_MIN;
    const idp = world.idp.handler;
    world.net.route(IDP_ORIGIN, async (req) => {
      const body = await req.clone().text();
      if (body.includes('grant_type=refresh_token')) await forceClose();
      return idp(req);
    });
    expect((await tab.fetch(compareUrl, compareInit())).status).toBe(200);
    const after = (await authRows(await world.inspect()))[`tokens:${SUB_A}`] as { refreshToken: string; reauth?: boolean };
    expect(after.refreshToken).not.toBe(before.refreshToken);
    expect(after.reauth).toBeUndefined();
    expect(tab.status.value).toBe('signed-in');
    // The stored token is the live one: the next refresh is accepted, not invalid_grant.
    world.t += TEN_MIN;
    expect((await tab.fetch(compareUrl, compareInit())).status).toBe(200);
    expect(world.idp.tokenCalls.filter((c) => c.grantType === 'refresh_token').map((c) => c.outcome)).toEqual(['ok', 'ok']);
  });

  it('marks the session for sign-in when the IdP refuses the refresh: that write takes a fresh handle too', async () => {
    const world = await World.create();
    const { tab, forceClose } = forceClosable(world);
    await world.signIn(tab);
    world.idp.revokeAll(SUB_A);
    world.t += TEN_MIN;
    const idp = world.idp.handler;
    world.net.route(IDP_ORIGIN, async (req) => {
      const body = await req.clone().text();
      if (body.includes('grant_type=refresh_token')) await forceClose();
      return idp(req);
    });
    await expect(tab.fetch(compareUrl, compareInit())).rejects.toBeInstanceOf(AuthRequiredError);
    expect(tab.status.value).toBe('reauth-required');
    const stored = (await authRows(await world.inspect()))[`tokens:${SUB_A}`] as Record<string, unknown>;
    expect(stored['reauth']).toBe(true);
    expect(stored).not.toHaveProperty('refreshToken');
    expect(world.idp.tokenCalls.filter((c) => c.grantType === 'refresh_token').map((c) => c.outcome)).toEqual(['invalid_grant']);
  });

  it('keeps the tokens of a sign-in whose code exchange outlived the connection', async () => {
    const world = await World.create();
    const { tab, forceClose } = forceClosable(world);
    await tab.signIn('/');
    const idp = world.idp.handler;
    world.net.route(IDP_ORIGIN, async (req) => {
      await forceClose();
      return idp(req);
    });
    const callback = world.idp.authorize(world.navigations.at(-1)!, SUB_A);
    expect(await tab.completeSignIn(callback)).toEqual({ sub: SUB_A, returnTo: '/' });
    const rows = await authRows(await world.inspect());
    expect(rows['current']).toEqual({ sub: SUB_A });
    expect(rows[`tokens:${SUB_A}`]).toMatchObject({ sub: SUB_A, refreshToken: expect.stringMatching(/^rt-/) });
    expect(tab.status.value).toBe('signed-in');
  });
});

describe('timeouts', () => {
  it('a token endpoint that never answers is offline, and releases the refresh lock', async () => {
    const world = await World.create();
    const tab = world.tab({ timeoutMs: 50 });
    await world.signIn(tab);
    world.t += TEN_MIN;
    world.net.hanging.add(IDP_ORIGIN);
    await expect(tab.fetch(compareUrl, compareInit())).rejects.toBeInstanceOf(NetworkError);
    expect(tab.status.value).toBe('offline');
    world.net.hanging.clear();
    expect((await tab.fetch(compareUrl, compareInit())).status).toBe(200);
  });

  it('a coordinator that never answers enrolment does not hold /callback', async () => {
    const world = await World.create();
    // Only a request to the silent server gets the short limit: one that is to be answered must not race a busy machine.
    const limit = AbortSignal.timeout.bind(AbortSignal);
    let signals = 0;
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => limit(++signals === 2 ? 50 : ms));
    const tab = world.tab();
    world.net.hanging.add(APP_ORIGIN);
    expect(await world.signIn(tab)).toMatchObject({ sub: SUB_A });
    // the code exchange, then the enrolment that was given up on
    expect(signals).toBe(2);
    expect(world.net.calls.at(-1)).toBe(`POST ${APP_ORIGIN}/api/auth/devices`);
    expect((await (await world.inspect()).get('device_key', SUB_A))?.['deviceId']).toBeUndefined();
    world.net.hanging.clear();
    expect((await tab.fetch(compareUrl, compareInit())).status).toBe(200);
    vi.restoreAllMocks();
  });

  it('gives up on a hung code exchange as a network failure', async () => {
    const world = await World.create();
    const tab = world.tab({ timeoutMs: 50 });
    await tab.signIn();
    const callback = world.idp.authorize(world.navigations[0]!);
    world.net.hanging.add(IDP_ORIGIN);
    const err = await tab.completeSignIn(callback).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'network' });
    expect((err as Error).cause).toBeInstanceOf(NetworkError);
  });
});

describe('sign-out', () => {
  it('leaves through the exact registered post-logout URI and keeps the device key and outbox', async () => {
    const world = await World.create();
    const tab = world.tab();
    await world.signIn(tab);
    const db = await world.inspect();
    const outboxId = await seedOutbox(db, SUB_A);
    const idToken = ((await authRows(db))[`tokens:${SUB_A}`] as { idToken: string }).idToken;
    await tab.signOut();
    const { via, url } = leftThrough(world.navigations.at(-1)!);
    expect(`${via.origin}${via.pathname}`).toBe(`${IDP_ORIGIN}${CANCEL}`);
    expect(`${url.origin}${url.pathname}`).toBe(world.idp.config.endSessionEndpoint);
    expect(url.searchParams.get('post_logout_redirect_uri')).toBe(`${APP_ORIGIN}/`);
    expect(url.searchParams.get('id_token_hint')).toBe(idToken);
    expect(tab.status.value).toBe('signed-out');
    const rows = await authRows(db);
    expect(rows[`tokens:${SUB_A}`]).toBeUndefined();
    expect(rows['current']).toBeUndefined();
    expect(await db.get('device_key', SUB_A)).toBeDefined();
    expect(await db.get('outbox', outboxId)).toBeDefined();
    await expect(tab.fetch(compareUrl, compareInit())).rejects.toBeInstanceOf(AuthRequiredError);
    expect(await world.tab().start()).toBe('signed-out');
  });

  it('signs out cleanly when no one is signed in', async () => {
    const world = await World.create();
    const tab = world.tab();
    await tab.signOut();
    const { via, url } = leftThrough(world.navigations[0]!);
    expect(via.pathname).toBe(CANCEL);
    expect(url.pathname).toBe(END_SESSION);
    // no hint to send, so no return address either: the sign-in server refuses one without the other
    expect(url.searchParams.has('post_logout_redirect_uri')).toBe(false);
    expect(url.searchParams.has('id_token_hint')).toBe(false);
    expect(tab.status.value).toBe('signed-out');
  });

  it('goes through the sign-in server’s cancel address on the end-session endpoint’s origin, next encoded once', async () => {
    const world = await World.create();
    const tab = world.tab();
    await world.signIn(tab);
    const idToken = ((await authRows(await world.inspect()))[`tokens:${SUB_A}`] as { idToken: string }).idToken;
    const before = world.navigations.length;
    await tab.signOut();
    const left = world.navigations.slice(before);
    expect(left).toHaveLength(1);
    const href = left[0]!;
    const end = new URL(world.idp.config.endSessionEndpoint);
    end.searchParams.set('client_id', 'fc-coordinator');
    end.searchParams.set('post_logout_redirect_uri', `${APP_ORIGIN}/`);
    end.searchParams.set('id_token_hint', idToken);
    expect(href).toBe(`${end.origin}${CANCEL}?next=${encodeURIComponent(`${end.pathname}${end.search}`)}`);
    // decoded once, as the server's query parser does: the end-session path and query, byte for byte
    expect(new URL(href).searchParams.get('next')).toBe(`${end.pathname}${end.search}`);
  });

  it.each([
    ['not https', 'http://idp.test/application/o/fc-coordinator/end-session/'],
    ['with credentials', 'https://u:p@idp.test/application/o/fc-coordinator/end-session/'],
    ['on another origin than the issuer', 'https://elsewhere.test/application/o/fc-coordinator/end-session/'],
  ])('an end-session endpoint %s: signed out here, and the page stays on the app', async (_, endSessionEndpoint) => {
    const world = await World.create();
    const tab = world.tab();
    await world.signIn(tab);
    world.idp.config.endSessionEndpoint = endSessionEndpoint;
    const before = world.navigations.length;
    await tab.signOut();
    expect(world.navigations.slice(before)).toEqual([`${APP_ORIGIN}/`]);
    expect(tab.status.value).toBe('signed-out');
    const rows = await authRows(await world.inspect());
    expect(rows[`tokens:${SUB_A}`]).toBeUndefined();
    expect(rows['current']).toBeUndefined();
  });

  it.each(['the cancel address', 'the app, for an end-session endpoint it may not leave for'] as const)(
    'is signed out on this device already when it navigates to %s: status, tokens, current account and image cache',
    async (to) => {
      const world = await World.create();
      if (to !== 'the cancel address') world.idp.config.endSessionEndpoint = 'https://elsewhere.test/end-session/';
      const caches = fakeCaches();
      const tab = world.tab({ caches });
      await world.signIn(tab);
      await (await caches.open(OWNED_MEDIA_CACHE)).put('https://img.test/a.jpg', new Response('x'));
      expect(await caches.keys()).toContain(OWNED_MEDIA_CACHE);
      const db = await world.inspect();
      // the reads start inside the navigation, so a clear moved after it is seen as not done yet
      let seen: Promise<{ status: string; current: unknown; tokens: unknown; cacheNames: string[] }> | undefined;
      const push = world.navigations.push.bind(world.navigations);
      world.navigations.push = (...urls: string[]) => {
        const status = tab.status.value;
        seen = (async () => ({
          status,
          current: await db.get('auth', 'current'),
          tokens: await db.get('auth', `tokens:${SUB_A}`),
          cacheNames: await caches.keys(),
        }))();
        return push(...urls);
      };
      await tab.signOut();
      const at = await seen!;
      expect(at.status).toBe('signed-out');
      expect(at.current).toBeUndefined();
      expect(at.tokens).toBeUndefined();
      expect(at.cacheNames).not.toContain(OWNED_MEDIA_CACHE);
      const last = new URL(world.navigations.at(-1)!);
      if (to === 'the cancel address') expect(last.pathname).toBe(CANCEL);
      else expect(last.href).toBe(`${APP_ORIGIN}/`);
    },
  );
});

const CANCEL = '/flows/-/cancel/';
/** The sign-out navigation and the end-session it names in next, decoded once as the sign-in server's parser does. */
function leftThrough(href: string): { via: URL; url: URL } {
  const via = new URL(href);
  expect([...via.searchParams.keys()]).toEqual(['next']);
  const next = via.searchParams.get('next')!;
  expect(next).toMatch(/^\/[^/\\]/);
  return { via, url: new URL(next, via.origin) };
}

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

/** A device whose image clear can be held open: `hold()` before the sign-out, `release()` to let it finish. */
function heldClearDevice() {
  const caches = fakeCaches();
  const del = caches.delete.bind(caches);
  let release: () => void = () => undefined;
  let held: Promise<void> | undefined;
  let entered: () => void = () => undefined;
  let inClear = new Promise<void>((r) => (entered = r));
  caches.delete = async (name: string) => {
    entered();
    if (held !== undefined) await held;
    return del(name);
  };
  return {
    caches,
    localStorage: memoryStorage(),
    hold() {
      held = new Promise<void>((r) => (release = r));
      inClear = new Promise<void>((r) => (entered = r));
    },
    /** Resolves once the clear has begun deleting. */
    inClear: () => inClear,
    release: () => release(),
  };
}

const paths = (urls: readonly string[]): string[] => urls.map((u) => new URL(u).pathname);
const END_SESSION = '/application/o/fc-coordinator/end-session/';
/** Each navigation's path; a sign-out's as the cancel address and the end-session path its next names. */
const legs = (urls: readonly string[]): string[] =>
  urls.map((u) => (new URL(u).pathname === CANCEL ? `${CANCEL} -> ${leftThrough(u).url.pathname}` : new URL(u).pathname));
const SIGN_OUT = `${CANCEL} -> ${END_SESSION}`;

describe('ACCT-SWITCH: a Sign in during a sign-out never replaces it', () => {
  it('A1: a sign-in asked while the sign-out clears asks for no authorize: the only navigation is the end-session', async () => {
    const world = await World.create();
    const device = heldClearDevice();
    const tab = world.tab({ caches: device.caches, localStorage: device.localStorage });
    await world.signIn(tab, SUB_A);
    const before = world.navigations.length;
    device.hold();
    const out = tab.signOut();
    await device.inClear();
    await tab.signIn('/');
    device.release();
    await out;
    expect(legs(world.navigations.slice(before))).toEqual([SIGN_OUT]);
    // refused as it is asked: it leaves no login pending either
    const keys = (await (await world.inspect()).getAllKeys('auth')).map(String);
    expect(keys.filter((k) => k.startsWith('pending:'))).toEqual([]);
  });

  it('A1: a sign-in already under way when the sign-out starts does not navigate after it', async () => {
    const world = await World.create();
    const tab = world.tab();
    await world.signIn(tab, SUB_A);
    const before = world.navigations.length;
    const late = tab.signIn('/');
    await tab.signOut();
    await late;
    expect(legs(world.navigations.slice(before))).toEqual([SIGN_OUT]);
  });

  it('A1: a second Sign out while the first runs leaves through the first, once', async () => {
    const world = await World.create();
    const device = heldClearDevice();
    const tab = world.tab({ caches: device.caches, localStorage: device.localStorage });
    await world.signIn(tab, SUB_A);
    const before = world.navigations.length;
    device.hold();
    const first = tab.signOut();
    await device.inClear();
    const second = tab.signOut();
    device.release();
    await Promise.all([first, second]);
    const left = world.navigations.slice(before);
    expect(legs(left)).toEqual([SIGN_OUT]);
    expect(leftThrough(left[0]!).url.searchParams.has('id_token_hint')).toBe(true);
  });

  it('A1: a sign-out that fails lets the page sign in again', async () => {
    const world = await World.create();
    let failing = false;
    const tab = world.tab({ db: (open) => (failing ? Promise.reject(new Error('store closed')) : open()) });
    await world.signIn(tab, SUB_A);
    failing = true;
    await expect(tab.signOut()).rejects.toThrow('store closed');
    failing = false;
    const before = world.navigations.length;
    await tab.signIn('/');
    expect(paths(world.navigations.slice(before))).toEqual(['/application/o/authorize/']);
  });

  it('A2: the status shows no Sign in while the clear runs or as the other pages are told; it is signed out as the page leaves', async () => {
    const world = await World.create();
    const device = heldClearDevice();
    const atAnnounce: string[] = [];
    let tab: ReturnType<World['tab']> | undefined;
    tab = world.tab({ caches: device.caches, localStorage: device.localStorage, announce: () => atAnnounce.push(tab!.status.value) });
    await world.signIn(tab, SUB_A);
    atAnnounce.length = 0;
    device.hold();
    const out = tab.signOut();
    await device.inClear();
    expect(tab.status.value).not.toBe('signed-out');
    // a token request of the page's sync during the clear is refused, but shows no Sign in either
    await expect(tab.fetch(compareUrl, compareInit())).rejects.toBeInstanceOf(AuthRequiredError);
    expect(tab.status.value).not.toBe('signed-out');
    // ... and one that still finds the account current but its tokens gone (it read between the two deletes)
    const db = await world.inspect();
    await db.put('auth', { sub: SUB_A }, 'current');
    await expect(tab.fetch(compareUrl, compareInit())).rejects.toBeInstanceOf(AuthRequiredError);
    expect(tab.status.value).not.toBe('signed-out');
    await db.delete('auth', 'current');
    device.release();
    await out;
    expect(atAnnounce).toEqual(['loading']);
    expect(tab.status.value).toBe('signed-out');
  });

  it('A5d: the account epoch moves at every sign-out and sign-in, also where the image clear is skipped', async () => {
    const world = await World.create();
    const device = heldClearDevice();
    const tab = world.tab({ caches: device.caches, localStorage: device.localStorage });
    const epoch = () => device.localStorage.getItem(ACCOUNT_EPOCH_KEY);
    // a phone recorded as nobody's: the sign-out clears nothing
    await tab.start();
    const e0 = epoch();
    await tab.signOut();
    const e1 = epoch();
    expect(e1).not.toBe(e0);
    // the sign-out left that page: the sign-in is the next document's
    await world.signIn(world.tab({ caches: device.caches, localStorage: device.localStorage }), SUB_A);
    const e2 = epoch();
    expect(e2).not.toBe(e1);
    // the same account signing in again keeps its images (no clear), but the epoch still moves
    const again = world.tab({ caches: device.caches, localStorage: device.localStorage });
    await world.signIn(again, SUB_A);
    expect(epoch()).not.toBe(e2);
    // the page that moved it still writes for its account
    expect(again.current()).toBe(true);
  });

  it('A5d: the epoch moves even when the browser refuses to delete the image caches', async () => {
    const world = await World.create();
    const device = heldClearDevice();
    const tab = world.tab({ caches: device.caches, localStorage: device.localStorage });
    await world.signIn(tab, SUB_A);
    const e0 = device.localStorage.getItem(ACCOUNT_EPOCH_KEY);
    device.caches.delete = () => Promise.reject(new Error('refused'));
    await tab.signOut();
    expect(device.localStorage.getItem(ACCOUNT_EPOCH_KEY)).not.toBe(e0);
  });
});
