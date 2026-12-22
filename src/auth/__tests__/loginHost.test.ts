// The sign-in server moves to a new host while its old one keeps answering. A person signed in through the old host keeps
// a token set minted there: it must renew on the new host, and their sign-out must never end on the server's error page.
import { decodeJwt } from 'jose';
import { describe, expect, it } from 'vitest';
import { DEFAULT_IDP_ORIGIN, oidcConfig, PREVIOUS_IDP_ORIGIN } from '../config';
import { AuthRequiredError, NetworkError } from '../errors';
import { TokenError } from '../oidc';
import type { AuthSession } from '../session';
import { APP_ORIGIN, SUB_A, SUB_B } from './fakes';
import { World, compareInit, compareUrl } from './world';

const NEW = 'https://login.figurecollecting.com';
const OLD = 'https://auth.mindsignals1.com';
const TEN_MIN = 600_000;
const issuerOf = (origin: string): string => `${origin}/application/o/fc-coordinator/`;

interface Stored {
  accessToken: string;
  refreshToken?: string;
  idToken?: string;
  expiresAt: number;
  reauth?: boolean;
}

async function stored(world: World): Promise<Stored | undefined> {
  return (await (await world.inspect()).get('auth', `tokens:${SUB_A}`)) as Stored | undefined;
}

async function patchStored(world: World, patch: (t: Stored) => Stored): Promise<void> {
  const db = await world.inspect();
  await db.put('auth', patch((await stored(world))!) as never, `tokens:${SUB_A}`);
}

/** A device whose old build signed in on the old host; the updated app then opens on the same local store. */
async function updatedDevice(options: { timeoutMs?: number } = {}): Promise<{ world: World; app: AuthSession; before: Stored }> {
  const world = await World.create([OLD, NEW]);
  await world.signIn(world.tab({ config: oidcConfig(OLD) }));
  const before = (await stored(world))!;
  expect(decodeJwt(before.idToken!).iss).toBe(issuerOf(OLD));
  world.navigations.length = 0;
  world.net.calls.length = 0;
  return { world, app: world.tab({ config: oidcConfig(), ...options }), before };
}

/**
 * What the sign-in server does with a sign-out (Authentik 2026.8.7 end_session.py validate): a hint of another issuer is
 * refused, and so is a return address without a hint.
 */
function serverAnswers(href: string): 'error page' | 'back to the app' | 'its own signed-out page' {
  const via = new URL(href);
  expect(via.pathname).toBe('/flows/-/cancel/');
  const end = new URL(via.searchParams.get('next')!, via.origin);
  expect(end.pathname).toBe('/application/o/fc-coordinator/end-session/');
  const hint = end.searchParams.get('id_token_hint');
  const back = end.searchParams.get('post_logout_redirect_uri');
  if (hint !== null) {
    try {
      if (decodeJwt(hint).iss !== issuerOf(end.origin)) return 'error page';
    } catch {
      return 'error page';
    }
  }
  if (back === null) return 'its own signed-out page';
  return hint !== null && back === `${APP_ORIGIN}/` ? 'back to the app' : 'error page';
}

const tokenPosts = (world: World): string[] => world.net.calls.filter((c) => c.endsWith('/application/o/token/'));

describe('the sign-in host', () => {
  it('is login.figurecollecting.com, with auth.mindsignals1.com the previous one', () => {
    expect(DEFAULT_IDP_ORIGIN).toBe(NEW);
    expect(PREVIOUS_IDP_ORIGIN).toBe(OLD);
    expect(oidcConfig().issuer).toBe(issuerOf(NEW));
    expect(oidcConfig().previousIssuer).toBe(issuerOf(OLD));
    // only the production host has a previous one
    expect(oidcConfig('http://127.0.0.1:8481').previousIssuer).toBeUndefined();
  });

  it('is where a sign-in goes and where its code is exchanged', async () => {
    const world = await World.create([OLD, NEW]);
    await world.signIn(world.tab({ config: oidcConfig() }));
    expect(new URL(world.navigations[0]!).origin).toBe(NEW);
    expect(tokenPosts(world)).toEqual([`POST ${NEW}/application/o/token/`]);
  });
});

describe('signed in through the old host before the update', () => {
  it('stays signed in: the stored refresh token renews on the new host, with no sign-in asked', async () => {
    const { world, app, before } = await updatedDevice();
    expect(await app.start()).toBe('signed-in');
    // opening the app touches nothing of the stored set
    expect(await stored(world)).toEqual(before);
    world.t += TEN_MIN;
    expect((await app.fetch(compareUrl, compareInit())).status).toBe(200);
    expect(app.status.value).toBe('signed-in');
    expect(tokenPosts(world)).toEqual([`POST ${NEW}/application/o/token/`]);
    expect(world.navigations).toEqual([]);
    const after = (await stored(world))!;
    expect(decodeJwt(after.idToken!).iss).toBe(issuerOf(NEW));
    expect(after.refreshToken).toMatch(/^rt-/);
    expect(after.refreshToken).not.toBe(before.refreshToken);
    expect(after.reauth).toBeUndefined();
    // and again from a cold start, an hour later
    world.t += 6 * TEN_MIN;
    const cold = world.tab({ config: oidcConfig() });
    expect((await cold.fetch(compareUrl, compareInit())).status).toBe(200);
    expect(cold.status.value).toBe('signed-in');
  });

  it('renews an unexpired old-host token the coordinator refuses', async () => {
    const { world, app, before } = await updatedDevice();
    const renewed = await app.refreshAfterReject(before.accessToken);
    expect(renewed).not.toBe(before.accessToken);
    expect(app.status.value).toBe('signed-in');
    expect((await stored(world))!.refreshToken).toBeDefined();
  });

  it('keeps the refresh token when the renewal still names the old issuer', async () => {
    const { world, app, before } = await updatedDevice();
    world.idp.idTokenOverride = before.idToken;
    world.t += TEN_MIN;
    expect((await app.fetch(compareUrl, compareInit())).status).toBe(200);
    expect(app.status.value).toBe('signed-in');
    expect((await stored(world))!.refreshToken).toBeDefined();
  });

  it('still refuses a renewal that names any other issuer', async () => {
    const { world, app } = await updatedDevice();
    world.idp.idTokenOverride = await world.idp.idToken(SUB_A, 'https://evil.example/application/o/fc-coordinator/');
    world.t += TEN_MIN;
    await expect(app.fetch(compareUrl, compareInit())).rejects.toBeInstanceOf(AuthRequiredError);
    expect(app.status.value).toBe('reauth-required');
  });

  it('a sign-in answered in the old issuer’s name is refused: the previous issuer is for renewals only', async () => {
    const world = await World.create([OLD, NEW]);
    const app = world.tab({ config: oidcConfig() });
    await app.signIn();
    const asked = world.navigations.at(-1)!;
    // the nonce this sign-in asked for, so the issuer is the only thing wrong with the token
    world.idp.idTokenOverride = await world.idp.idToken(SUB_A, issuerOf(OLD), new URL(asked).searchParams.get('nonce'));
    await expect(app.completeSignIn(world.idp.authorize(asked))).rejects.toMatchObject({
      code: 'invalid_id_token',
      message: expect.stringMatching(/issuer/) as string,
    });
    expect(await stored(world)).toBeUndefined();
  });

  it('refuses a renewal that names the old issuer for another account', async () => {
    const { world, app } = await updatedDevice();
    world.idp.idTokenOverride = await world.idp.idToken(SUB_B, issuerOf(OLD));
    world.t += TEN_MIN;
    await expect(app.fetch(compareUrl, compareInit())).rejects.toBeInstanceOf(AuthRequiredError);
    expect(app.status.value).toBe('reauth-required');
    expect((await stored(world))!.refreshToken).toBeUndefined();
  });

  it.each([
    ['answers with an error', (world: World) => void (world.idp.failNextWith = 503), TokenError],
    ['has no route yet', (world: World) => void world.idp.origins.delete(NEW), TokenError],
    ['cannot be reached', (world: World) => void (world.net.offline = true), NetworkError],
  ])('keeps the whole token set when the new host %s', async (_, breakIt, error) => {
    const { world, app, before } = await updatedDevice();
    world.t += TEN_MIN;
    breakIt(world);
    await expect(app.accessToken()).rejects.toBeInstanceOf(error);
    expect(await stored(world)).toEqual(before);
    expect(app.status.value).not.toBe('reauth-required');
    world.idp.origins.add(NEW);
    world.net.offline = false;
    expect((await app.fetch(compareUrl, compareInit())).status).toBe(200);
  });
});

describe('sign-out after the move', () => {
  it('renews first, then signs out with the new ID token and lands back on the app', async () => {
    const { world, app, before } = await updatedDevice();
    await app.signOut();
    expect(tokenPosts(world)).toEqual([`POST ${NEW}/application/o/token/`]);
    expect(world.navigations).toHaveLength(1);
    const left = world.navigations[0]!;
    expect(new URL(left).origin).toBe(NEW);
    expect(serverAnswers(left)).toBe('back to the app');
    expect(left).not.toContain(before.idToken!);
    expect(app.status.value).toBe('signed-out');
    expect(await stored(world)).toBeUndefined();
  });

  it('is signed out on this device before the renewal is asked', async () => {
    const { world, app } = await updatedDevice();
    const idp = world.idp.handler;
    let atRenewal: Stored | undefined | 'not asked' = 'not asked';
    world.net.route(NEW, async (req) => {
      atRenewal = await stored(world);
      return idp(req);
    });
    await app.signOut();
    expect(atRenewal).toBeUndefined();
  });

  it('is loading while the renewal runs, not signed in with an account that is gone', async () => {
    const { world, app } = await updatedDevice();
    expect(await app.start()).toBe('signed-in');
    const idp = world.idp.handler;
    let atRenewal: string | undefined;
    world.net.route(NEW, async (req) => {
      atRenewal = app.status.value;
      return idp(req);
    });
    await app.signOut();
    expect(atRenewal).toBe('loading');
    expect(app.status.value).toBe('signed-out');
  });

  it('waits 5 s at most for a host that never answers, with the default token timeout', async () => {
    const { world, app } = await updatedDevice();
    world.net.hanging.add(NEW);
    const asked = performance.now();
    await app.signOut();
    const waited = performance.now() - asked;
    expect(waited).toBeGreaterThan(4_500);
    expect(waited).toBeLessThan(9_000);
    expect(world.navigations).toEqual([`${APP_ORIGIN}/`]);
  }, 20_000);

  it('asks for no renewal when the ID token is already the new host’s', async () => {
    const world = await World.create([OLD, NEW]);
    const app = world.tab({ config: oidcConfig() });
    await world.signIn(app);
    world.net.calls.length = 0;
    await app.signOut();
    expect(tokenPosts(world)).toEqual([]);
    expect(serverAnswers(world.navigations.at(-1)!)).toBe('back to the app');
  });

  it.each([
    ['has no ID token', (t: Stored) => { const { idToken: _idToken, ...rest } = t; return rest; }],
    ['has an ID token nothing can read', (t: Stored) => ({ ...t, idToken: 'not-a-jwt' })],
  ])('renews as well when the stored set %s', async (_, patch) => {
    const { world, app } = await updatedDevice();
    await patchStored(world, patch);
    await app.signOut();
    expect(serverAnswers(world.navigations[0]!)).toBe('back to the app');
  });

  it.each<[string, (world: World, before: Stored) => Promise<void> | void]>([
    ['the renewal is refused', (world) => world.idp.revokeAll(SUB_A)],
    ['the renewal fails', (world) => void (world.idp.failNextWith = 503)],
    ['there is no refresh token to renew with', (world) => patchStored(world, ({ refreshToken: _refreshToken, ...rest }) => ({ ...rest, reauth: true }))],
    ['the renewal brings no ID token', (world) => void (world.idp.bareRefresh = true)],
    ['the renewal still names the old issuer', (world, before) => void (world.idp.idTokenOverride = before.idToken)],
    ['the renewal names another account', async (world) => void (world.idp.idTokenOverride = await world.idp.idToken(SUB_B, issuerOf(NEW)))],
  ])('sends neither a hint nor a return address when %s', async (_, breakIt) => {
    const { world, app, before } = await updatedDevice();
    await breakIt(world, before);
    await app.signOut();
    expect(world.navigations).toHaveLength(1);
    expect(serverAnswers(world.navigations[0]!)).toBe('its own signed-out page');
    expect(new URL(world.navigations[0]!).origin).toBe(NEW);
    expect(app.status.value).toBe('signed-out');
    expect(await stored(world)).toBeUndefined();
  });

  it.each<[string, (world: World) => void]>([
    ['cannot be reached', (world) => void (world.net.offline = true)],
    ['never answers', (world) => void world.net.hanging.add(NEW)],
  ])('stays on the app, signed out, when the new host %s', async (_, breakIt) => {
    const { world, app } = await updatedDevice({ timeoutMs: 50 });
    breakIt(world);
    await app.signOut();
    expect(world.navigations).toEqual([`${APP_ORIGIN}/`]);
    expect(app.status.value).toBe('signed-out');
    expect(await stored(world)).toBeUndefined();
  });
});
