// ACCT-SWITCH: a request decided for one account (`account` on the DPoP fetch: the error-report Submit) goes only with
// that account's credentials, read at token time, or not at all; the device's account may change under the page at
// any await before.
import { describe, expect, it } from 'vitest';
import { AuthRequiredError } from '../errors';
import type { AuthSession } from '../session';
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
});
