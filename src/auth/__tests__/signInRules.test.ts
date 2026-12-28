// What a server's word about the sign-in makes the app do: one test per row of the table, each seen in the session.
import { describe, expect, it } from 'vitest';
import type { AuthSession } from '../session';
import { ruleFor, SIGN_IN_RULES, type SignInAction } from '../signInRules';
import { APP_ORIGIN, IDP_ORIGIN, SUB_A } from './fakes';
import { World, compareInit, compareUrl } from './world';

const LATER = 11 * 60_000;

interface Seen {
  status: string;
  renewals: number;
  /** What the next press of "Sign in" asks for. */
  next: 'silent' | 'forced' | 'nothing';
  refreshTokenKept: boolean;
}

async function see(world: World, tab: AuthSession, call: () => Promise<unknown>): Promise<Seen> {
  const before = world.idp.refreshCount();
  await call().catch(() => undefined);
  const status = tab.status.value;
  const db = await world.inspect();
  const row = (await db.get('auth', `tokens:${SUB_A}`)) as { refreshToken?: string } | undefined;
  db.close();
  let next: Seen['next'] = 'nothing';
  if (status === 'reauth-required') {
    await tab.signIn();
    next = Number(new URL(world.navigations.at(-1)!).searchParams.get('max_age') ?? 300) <= 60 ? 'forced' : 'silent';
  }
  return { status, renewals: world.idp.refreshCount() - before, next, refreshTokenKept: row?.refreshToken !== undefined };
}

async function signedIn(enrolled = true): Promise<{ world: World; tab: AuthSession }> {
  const world = await World.create();
  if (!enrolled) world.net.route(APP_ORIGIN, async () => new Response('{}', { status: 502 }));
  const tab = world.tab();
  await world.signIn(tab);
  world.net.route(APP_ORIGIN, world.coord.handler);
  world.coord.signInCheck = 'enforce';
  return { world, tab };
}

/** Per row of the table, in its order: how the server comes to say it, and what is seen. */
const CASES: [string, SignInAction, () => Promise<Seen>, Seen][] = [
  ['the coordinator: the token is no good', 'renew', async () => {
    const { world, tab } = await signedIn();
    world.t += LATER;
    tab.clock.observe(new Date(world.t).toUTCString(), world.t, world.t);
    return see(world, tab, () => tab.fetch(compareUrl, compareInit()));
  }, { status: 'signed-in', renewals: 1, next: 'nothing', refreshTokenKept: true }],
  ['the coordinator: the sign-in has ended', 'two-tries', async () => {
    const { world, tab } = await signedIn();
    const { sub, authTime } = world.idp.accessClaims(await tab.accessToken())!;
    world.coord.ended.add(`${sub} ${authTime}`);
    return see(world, tab, () => tab.fetch(compareUrl, compareInit()));
  }, { status: 'reauth-required', renewals: 0, next: 'silent', refreshTokenKept: false }],
  ['the coordinator, at a new device key: the sign-in is too long ago', 'full-sign-in', async () => {
    const { world, tab } = await signedIn(false);
    world.t += LATER;
    return see(world, tab, () => tab.fetch(compareUrl, compareInit()));
  }, { status: 'reauth-required', renewals: 1, next: 'forced', refreshTokenKept: true }],
  ['the coordinator: it cannot tell', 'wait', async () => {
    const { world, tab } = await signedIn();
    world.coord.unconfirmed = true;
    return see(world, tab, () => tab.fetch(compareUrl, compareInit()));
  }, { status: 'unconfirmed', renewals: 0, next: 'nothing', refreshTokenKept: true }],
  ['the sign-in server, at a renewal: the refresh token is dead', 'two-tries', async () => {
    const { world, tab } = await signedIn();
    world.t += LATER;
    world.idp.revokeAll(SUB_A);
    return see(world, tab, () => tab.fetch(compareUrl, compareInit()));
  }, { status: 'reauth-required', renewals: 0, next: 'silent', refreshTokenKept: false }],
  ['the sign-in server, at a renewal: it has a fault', 'wait', async () => {
    const { world, tab } = await signedIn();
    world.t += LATER;
    world.net.route(IDP_ORIGIN, async () => new Response('bad gateway', { status: 502 }));
    return see(world, tab, () => tab.fetch(compareUrl, compareInit()));
  }, { status: 'unconfirmed', renewals: 0, next: 'nothing', refreshTokenKept: true }],
];

describe('the table of the sign-in rules', () => {
  it('has a case below for every row', () => {
    expect(SIGN_IN_RULES.map((r) => r.does)).toEqual(CASES.map(([, does]) => does));
  });

  it.each(CASES)('%s: %s', async (_, __, run, seen) => {
    expect(await run()).toEqual(seen);
  });

  it('says nothing about any other answer', () => {
    expect(ruleFor('coordinator', 503, 'unavailable')).toBeUndefined();
    expect(ruleFor('coordinator', 502, undefined)).toBeUndefined();
    expect(ruleFor('coordinator', 403, 'signin_ended')).toBeUndefined();
    expect(ruleFor('sign-in server', 400, 'invalid_client')).toBeUndefined();
    expect(ruleFor('sign-in server', 429, 'server_error')).toBeUndefined();
  });

  it('takes a token that is no good and a pause the same at a new device key', () => {
    expect(ruleFor('new device key', 401, 'invalid_token')).toBe('renew');
    expect(ruleFor('new device key', 503, 'signin_unconfirmed')).toBe('wait');
  });
});
