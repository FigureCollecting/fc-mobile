// ACCT-SWITCH: a request decided for one account (`account` on the DPoP fetch: the error-report Submit) goes only with
// that account's credentials, read at token time, or not at all; the device's account may change under the page at
// any await before.
import { describe, expect, it } from 'vitest';
import { AuthRequiredError } from '../errors';
import type { AuthSession } from '../session';
import { AuthStore } from '../store';
import { APP_ORIGIN, SUB_A, SUB_B } from './fakes';
import { compareInit, compareUrl, World } from './world';

/** Another tab signs the device's account out, and a fresh page signs `sub` in. */
async function switchTo(world: World, sub: string): Promise<AuthSession> {
  const other = world.tab();
  await other.start();
  await other.signOut();
  const next = world.tab();
  await world.signIn(next, sub);
  return next;
}

/** The account of each Compare's access token (the fake IdP's `at-<n>-<first 4 of the sub>`). */
const comparesAs = (world: World) =>
  world.net.sent.filter((r) => r.url === compareUrl).map((r) => r.headers.get('authorization')?.split('-').at(-1));

async function signedInA(): Promise<{ world: World; tab: AuthSession }> {
  const world = await World.create();
  const tab = world.tab();
  await world.signIn(tab, SUB_A);
  // enrolled, so later calls make no enrolment request of their own
  await tab.fetch(compareUrl, compareInit());
  return { world, tab };
}

describe('ACCT-SWITCH: a request pinned to an account', () => {
  it('goes with that account’s token and key while it is the device’s account', async () => {
    const { world, tab } = await signedInA();
    const res = await tab.fetch(compareUrl, { ...compareInit(), account: SUB_A });
    expect(res.status).toBe(200);
    expect(comparesAs(world)).toEqual(['1111', '1111']);
  });

  it('is refused, with nothing sent, once another page made B the device’s account (whatever this page still holds)', async () => {
    const { world, tab } = await signedInA();
    await switchTo(world, SUB_B);
    expect(tab.sub()).toBe(SUB_A);
    const before = world.net.sent.length;
    await expect(tab.fetch(compareUrl, { ...compareInit(), account: SUB_A })).rejects.toBeInstanceOf(AuthRequiredError);
    expect(world.net.sent.slice(before).map((r) => r.url)).toEqual([]);
  });

  it('is refused when its token needs a refresh and the device’s account changed (no refresh of B’s)', async () => {
    const { world, tab } = await signedInA();
    await switchTo(world, SUB_B);
    world.t += world.idp.accessTtlSeconds * 1000;
    const refreshes = world.idp.refreshCount();
    await expect(tab.fetch(compareUrl, { ...compareInit(), account: SUB_A })).rejects.toBeInstanceOf(AuthRequiredError);
    expect(world.idp.refreshCount()).toBe(refreshes);
    expect(comparesAs(world)).toEqual(['1111']);
  });

  it('a 401 for its token while the account changed meanwhile: the retry is refused rather than sent with B’s', async () => {
    const { world, tab } = await signedInA();
    let rejected = false;
    world.net.route(APP_ORIGIN, async (req) => {
      if (!rejected && req.url === compareUrl) {
        rejected = true;
        await switchTo(world, SUB_B);
        return new Response('{"error":"invalid_token"}', { status: 401, headers: { 'www-authenticate': 'DPoP error="invalid_token", algs="ES256"' } });
      }
      return world.coord.handler(req);
    });
    await expect(tab.fetch(compareUrl, { ...compareInit(), account: SUB_A })).rejects.toBeInstanceOf(AuthRequiredError);
    // the enrolment's Compare, then the rejected one: no retry with B's token
    expect(comparesAs(world)).toEqual(['1111', '1111']);
  });

  it('its key is the account’s own: a key read after the switch is refused, not B’s', async () => {
    const { world, tab } = await signedInA();
    await switchTo(world, SUB_B);
    await expect(tab.deviceKey(false, SUB_A)).rejects.toBeInstanceOf(AuthRequiredError);
    await expect(tab.accessToken(SUB_A)).rejects.toBeInstanceOf(AuthRequiredError);
    await expect(tab.refreshAfterReject('at-0-1111', SUB_A)).rejects.toBeInstanceOf(AuthRequiredError);
  });

  it('an unpinned request is as before: it goes as the device’s account (the sync reads it at each call)', async () => {
    const { world, tab } = await signedInA();
    await switchTo(world, SUB_B);
    const res = await tab.fetch(compareUrl, compareInit());
    expect(res.status).toBe(200);
    expect(comparesAs(world).at(-1)).toBe('2222');
  });

  // R2 (recheck probes P1, P5, P7)
  it('P1: the account changes between its token read and its key read: refused, nothing sent', async () => {
    const { world, tab } = await signedInA();
    const read = tab.accessToken.bind(tab);
    tab.accessToken = async (account?: string) => {
      const token = await read(account);
      await switchTo(world, SUB_B);
      return token;
    };
    const before = comparesAs(world).length;
    await expect(tab.fetch(compareUrl, { ...compareInit(), account: SUB_A })).rejects.toMatchObject({ reason: 'account_changed' });
    expect(comparesAs(world).slice(before)).toEqual([]);
  });

  it('P5: `account` never reaches the browser’s fetch init, nor the wire (first token and a refresh)', async () => {
    const world = await World.create();
    const inits: Array<Record<string, unknown>> = [];
    const net = world.net.fetch;
    (world.net as unknown as { fetch: typeof fetch }).fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      inits.push({ ...(init ?? {}) } as Record<string, unknown>);
      return net(input, init);
    }) as typeof fetch;
    const tab = world.tab();
    await world.signIn(tab, SUB_A);
    await tab.fetch(compareUrl, { ...compareInit(), account: SUB_A });
    world.t += world.idp.accessTtlSeconds * 1000;
    await tab.fetch(compareUrl, { ...compareInit(), account: SUB_A });
    expect(inits.length).toBeGreaterThan(3);
    expect(inits.some((i) => 'account' in i)).toBe(false);
    expect(world.net.sent.some((r) => [...r.headers.keys()].some((h) => h.includes('account')))).toBe(false);
  });

  it('P7: 401, refresh, 401 again, and B signs in before the reauth: refused, and B’s session is left alone', async () => {
    const { world, tab } = await signedInA();
    let rejected = 0;
    world.net.route(APP_ORIGIN, async (req) => {
      if (req.url === compareUrl && rejected < 2) {
        rejected += 1;
        if (rejected === 2) await switchTo(world, SUB_B);
        return new Response('{"error":"invalid_token"}', { status: 401, headers: { 'www-authenticate': 'DPoP error="invalid_token", algs="ES256"' } });
      }
      return world.coord.handler(req);
    });
    await expect(tab.fetch(compareUrl, { ...compareInit(), account: SUB_A })).rejects.toMatchObject({ reason: 'account_changed' });
    const bTokens = await new AuthStore(await world.inspect()).getTokens(SUB_B);
    expect(bTokens?.reauth ?? false).toBe(false);
    expect(bTokens?.refreshToken).toBeDefined();
  });

  // R3 (recheck probe P4b): the enrolment a request needs goes as the key's own account, so B's deviceId never lands on
  // A's key record
  it('P4b: A’s key is not enrolled yet and B signs in as the enrolment reads its token: no enrolment as B, A’s key stays unenrolled', async () => {
    const world = await World.create();
    let refuseEnrol = true;
    world.net.route(APP_ORIGIN, async (req) => {
      if (refuseEnrol && new URL(req.url).pathname === '/api/auth/devices') return new Response('', { status: 503 });
      return world.coord.handler(req);
    });
    const tab = world.tab();
    await world.signIn(tab, SUB_A);
    refuseEnrol = false;
    const read = tab.accessToken.bind(tab);
    let reads = 0;
    tab.accessToken = async (account?: string) => {
      reads += 1;
      if (reads === 2) await switchTo(world, SUB_B);
      return read(account);
    };
    await expect(tab.fetch(compareUrl, { ...compareInit(), account: SUB_A })).rejects.toBeInstanceOf(AuthRequiredError);
    // only B's own sign-in enrolled, onto B's key; nothing enrolled A's key as B
    const store = new AuthStore(await world.inspect());
    expect((await store.getDeviceKey(SUB_A))?.deviceId).toBeUndefined();
    expect((await store.getDeviceKey(SUB_B))?.deviceId).toBeDefined();
  });
});
