// The end of a sign-in in the built app, under the shipped CSP, at phone width: Sign Out tells the coordinator, at once or
// after the next sign-in; an ended sign-in leads to one silent try and one full sign-in; one that cannot be checked says
// so and changes nothing; and Sign Out Everywhere goes to the sign-in server's page and comes back. Both servers are
// stand-ins answered here. Each token names the time of its sign-in, as the real ones do.
import { AxeBuilder } from '@axe-core/playwright';
import type { BrowserContext, Page, TestInfo } from '@playwright/test';
import { expect, test } from './fixtures';
import { E2E_SUB, seedSignedIn, stubOffMachine } from './signedIn';

test.use({ serviceWorkers: 'block', viewport: { width: 360, height: 780 } });
test.setTimeout(60_000);

const IDP = 'https://login.figurecollecting.com';
const atIdp = (address: string): boolean => new URL(address).origin === IDP;
const ACCOUNT = `Account ${E2E_SUB.slice(0, 8)}`;
const FIRST = Math.floor(Date.now() / 1000) - 3_600;
const b64url = (v: unknown): string => Buffer.from(JSON.stringify(v)).toString('base64url');

interface Servers {
  /** The sign-in server's session in this browser: when it was made. */
  session?: number;
  /** Sign-ins before this second have ended. */
  notBefore: number;
  /** The sign-ins the coordinator was told have ended. */
  ended: Set<number>;
  unconfirmed: boolean;
  /** Neither server can be reached. */
  offline: boolean;
  /** Each authorize: whether it asked for a full sign-in. */
  authorizes: boolean[];
  /** How often the person was shown the sign-in page. */
  asked: number;
  /** The coordinator's calls about ends, with the sign-in of the token they came with. */
  ends: { path: string; as: number; body: string | null }[];
  /** Every address asked of either server. */
  addresses: string[];
}

function jwt(authTime: number, ok: boolean, nonce?: string): string {
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: `${IDP}/application/o/fc-coordinator/`, aud: 'fc-coordinator', sub: E2E_SUB, nonce, iat: now, exp: now + 600, auth_time: authTime, signin_ok: ok };
  return `${b64url({ alg: 'RS256', typ: 'JWT' })}.${b64url(claims)}.c2ln`;
}
const authTimeOf = (token: string): number => (JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()) as { auth_time: number }).auth_time;

async function routeServers(context: BrowserContext): Promise<Servers> {
  await stubOffMachine(context);
  const s: Servers = { session: FIRST, notBefore: 0, ended: new Set(), unconfirmed: false, offline: false, authorizes: [], asked: 0, ends: [], addresses: [] };
  const html = (body: string) => ({ status: 200, contentType: 'text/html', body: `<!doctype html><title>sign-in server</title>${body}` });
  // a page that moves on, for the real server's redirect: Playwright cannot answer with a 302 in WebKit
  const onTo = (to: string) => html(`<script>location.replace(${JSON.stringify(to)})</script>`);
  let app = '';
  let nonce = '';
  let noted: number | undefined;
  await context.route(`${IDP}/**`, async (route) => {
    if (s.offline) return route.abort('internetdisconnected');
    const url = new URL(route.request().url());
    s.addresses.push(url.href);
    switch (url.pathname) {
      case '/application/o/authorize/': {
        const maxAge = Number(url.searchParams.get('max_age') ?? 0);
        const visit = url.searchParams.get('e2e_visit');
        if (visit === null) s.authorizes.push(maxAge > 0 && maxAge <= 60);
        nonce = url.searchParams.get('nonce')!;
        const back = new URL(url.searchParams.get('redirect_uri')!);
        app = back.origin;
        const now = Math.floor(Date.now() / 1000);
        // As the real server: each visit is judged anew, the one after a login too. prompt=login asks until a login it noted
        // has been replaced, and with no session there is none to note.
        const exceeded = maxAge > 0 && s.session !== undefined && now - s.session > maxAge;
        const prompted = url.searchParams.get('prompt') === 'login' && (noted === undefined || noted === s.session);
        if (s.session !== undefined && !exceeded && !prompted) {
          back.searchParams.set('code', String(s.session));
          back.searchParams.set('state', url.searchParams.get('state')!);
          return route.fulfill(onTo(back.href));
        }
        noted = s.session;
        s.asked += 1;
        url.searchParams.set('e2e_visit', String(s.asked));
        return route.fulfill(html(`<h1>Welcome back</h1><a href="${IDP}/e2e-login?next=${encodeURIComponent(url.href)}">Log in</a>`));
      }
      case '/e2e-login':
        s.session = Math.floor(Date.now() / 1000);
        return route.fulfill(onTo(url.searchParams.get('next')!));
      case '/application/o/token/': {
        const form = new URLSearchParams(route.request().postData() ?? '');
        const renewal = form.get('grant_type') === 'refresh_token';
        const authTime = Number(renewal ? form.get('refresh_token')!.slice(3) : form.get('code'));
        const ok = authTime >= s.notBefore;
        const body = { access_token: jwt(authTime, ok), token_type: 'Bearer', expires_in: 600, refresh_token: `rt-${authTime}`, id_token: jwt(authTime, ok, renewal ? undefined : nonce) };
        return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: JSON.stringify(body) });
      }
      case '/flows/-/cancel/':
        return route.fulfill(onTo(url.searchParams.get('next')!));
      case '/application/o/fc-coordinator/end-session/':
        s.session = undefined;
        return route.fulfill(onTo(`${app === '' ? new URL(url.searchParams.get('post_logout_redirect_uri')!).origin : app}/`));
      case '/if/flow/fc-sign-out-everywhere/':
        return route.fulfill(html(`<h1>Sign out everywhere</h1><a href="${IDP}/e2e-yes">Yes</a> <a href="${url.searchParams.get('next')}">No</a>`));
      case '/e2e-yes':
        s.notBefore = Math.floor(Date.now() / 1000) + 1;
        s.session = undefined;
        return route.fulfill(onTo(`${app}/`));
      case '/application/launch/fc-coordinator/':
        return route.fulfill(onTo(`${app}/`));
      default:
        return route.fulfill(html('<p>stub</p>'));
    }
  });
  await context.route(/^http:\/\/localhost:\d+\/api\//, async (route) => {
    if (s.offline) return route.abort('internetdisconnected');
    const request = route.request();
    const path = new URL(request.url()).pathname;
    s.addresses.push(request.url());
    const token = (await request.headerValue('authorization'))!.slice('DPoP '.length);
    const as = authTimeOf(token);
    const answer = (status: number, body: unknown, more: Record<string, string> = {}) =>
      route.fulfill({ status, headers: { 'content-type': 'application/json', ...more }, body: JSON.stringify(body) });
    if (path === '/api/auth/session/end') {
      s.ends.push({ path, as, body: request.postData() });
      s.ended.add(as);
      return answer(200, { ended: true, current: true });
    }
    if (s.unconfirmed) return answer(503, { error: 'signin_unconfirmed' });
    if (s.ended.has(as) || as < s.notBefore) return answer(401, { error: 'signin_ended' }, { 'www-authenticate': 'DPoP error="invalid_token", algs="ES256"' });
    if (path === '/api/auth/session/end-earlier') {
      s.ends.push({ path, as, body: request.postData() });
      const { authTime } = request.postDataJSON() as { authTime: number };
      s.ended.add(authTime);
      return answer(200, { ended: true, current: authTime === as });
    }
    if (path === '/api/auth/devices') return answer(201, { deviceId: '00000000-0000-4000-8000-000000000001', enrolledAt: new Date().toISOString() });
    return answer(503, { code: 'unavailable', message: 'stand-in' });
  });
  return s;
}

/** Signed in since FIRST, on Profile, the device enrolled. */
async function openProfile(page: Page): Promise<void> {
  // an hour-long token, as seedSignedIn writes it, that names its sign-in
  await seedSignedIn(page, { accessToken: jwt(FIRST, true), refreshToken: `rt-${FIRST}`, idToken: jwt(FIRST, true) });
  // Enrolled once the key is stored, not when the answer is seen: a page that leaves in between has no key, another case.
  await expect.poll(async () => (await stored<{ deviceId?: string }>(page, 'device_key', E2E_SUB))?.deviceId, { timeout: 20_000 }).toBeDefined();
  await page.goto('/profile');
  await expect(page.getByText(ACCOUNT)).toBeVisible({ timeout: 15_000 });
}

/** The noted ends of the account's sign-ins on the device. */
const notedEnds = async (page: Page): Promise<{ authTime: number; owed: boolean }[]> =>
  (await stored<{ ends?: { authTime: number; owed: boolean }[] }>(page, 'auth', `ends:${E2E_SUB}`))?.ends ?? [];

/** A row of the app's store on the device. */
function stored<T>(page: Page, table: string, key: string): Promise<T | undefined> {
  return page.evaluate(async ({ table, key }) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('fc-mobile');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      return await new Promise<never>((resolve, reject) => {
        const req = db.transaction(table).objectStore(table).get(key);
        req.onsuccess = () => resolve(req.result as never);
        req.onerror = () => reject(req.error);
      });
    } finally {
      db.close();
    }
  }, { table, key });
}

async function signOut(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Sign Out', exact: true }).click();
  await page.locator('.sign-out-confirm').getByRole('button', { name: 'Sign Out', exact: true }).click();
}

const banner = (page: Page) => page.locator('.sync-auth-banner');
/** The start-up screen lies over everything and counts as nothing in the way for toBeVisible: what is judged by eye waits. */
const seen = (page: Page): Promise<void> => expect(page.locator('#pre-splash')).toHaveCount(0, { timeout: 15_000 });
async function shot(page: Page, info: TestInfo, name: string): Promise<void> {
  await seen(page);
  await page.screenshot({ path: info.outputPath(`${name}.png`) });
}

/** The text fits the phone, is on screen, and passes axe. */
async function fits(page: Page, selector: string): Promise<void> {
  await seen(page);
  await expect(page.locator(selector)).toBeInViewport({ ratio: 0.99 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const { violations } = await new AxeBuilder({ page }).include(selector).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([]);
}

const TOKEN = /eyJ|rt-\d/;

test('Sign Out tells the coordinator once, before the page leaves, and notes the end', async ({ page, context }, info) => {
  const s = await routeServers(context);
  await openProfile(page);
  await signOut(page);
  // back from the sign-in server: before that, the page about to leave shows a "Sign in" as well
  await expect.poll(() => s.session, { timeout: 20_000 }).toBeUndefined();
  await page.waitForURL(/^http:\/\/localhost:\d+\/$/, { timeout: 20_000 });
  await expect(banner(page)).toHaveText(/Sign in to sync your collection\./, { timeout: 15_000 });
  expect(s.ends).toEqual([{ path: '/api/auth/session/end', as: FIRST, body: null }]);
  // The page does not wait for the answer: it may be gone before it could strike the end, which is then told once more.
  const [end, ...more] = await notedEnds(page);
  expect([end?.authTime, more]).toEqual([FIRST, []]);
  info.annotations.push({ type: 'the answer reached the page before it left', description: String(end?.owed === false) });
  // signing in again takes one question, whether or not the end was struck
  await banner(page).getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('link', { name: 'Log in' }).click();
  await expect(banner(page)).toHaveCount(0, { timeout: 15_000 });
  await page.waitForURL(/^http:\/\/localhost:\d+\/$/, { timeout: 15_000 });
  expect(s.asked).toBe(1);
});

test('signed out with no connection: the next sign-in is a full one, and then the coordinator hears of it, once', async ({ page, context }) => {
  const s = await routeServers(context);
  await openProfile(page);
  s.offline = true;
  // the page leaves for the sign-in server and gets nowhere
  const left = page.waitForEvent('requestfailed', { predicate: (r) => r.isNavigationRequest() && atIdp(r.url()), timeout: 20_000 });
  await signOut(page);
  await left;
  s.offline = false;
  // again if the browser's own error page is still on its way
  await expect(() => page.goto('/')).toPass({ timeout: 15_000 });
  await expect(banner(page)).toHaveText(/Sign in to sync your collection\./, { timeout: 15_000 });
  expect(await notedEnds(page)).toEqual([{ authTime: FIRST, owed: true }]);
  await banner(page).getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('link', { name: 'Log in' }).click();
  await expect.poll(() => s.ends.length, { timeout: 15_000 }).toBe(1);
  expect(s.authorizes).toEqual([true]);
  expect(s.ends[0]!.path).toBe('/api/auth/session/end-earlier');
  expect(JSON.parse(s.ends[0]!.body!)).toEqual({ authTime: FIRST });
  await expect.poll(() => notedEnds(page)).toEqual([{ authTime: FIRST, owed: false }]);
  await page.reload();
  await expect(banner(page)).toHaveCount(0);
  await page.waitForTimeout(1_000);
  expect(s.ends).toHaveLength(1);
  // the ID token goes only to the sign-in server's own sign-out, as its hint
  expect(s.addresses.filter((a) => TOKEN.test(a) && !a.includes('id_token_hint'))).toEqual([]);
});

test('an ended sign-in never leaves the page by itself; pressed, it tries once silently and once in full', async ({ page, context }, info) => {
  const s = await routeServers(context);
  await openProfile(page);
  s.ended.add(FIRST);
  await page.reload();
  await expect(banner(page)).toContainText('Your changes are kept on this device until then.', { timeout: 15_000 });
  await expect(page.getByText(ACCOUNT)).toBeVisible();
  await page.waitForTimeout(1_000);
  expect(new URL(page.url()).pathname).toBe('/profile');
  expect(s.authorizes).toEqual([]);
  await expect(page.getByRole('heading', { name: 'Signed out' })).toBeVisible();
  // the button's words on one line and all of the strip on screen, on a narrow phone too
  for (const width of [320, 360]) {
    await page.setViewportSize({ width, height: 780 });
    await fits(page, '.sync-auth-banner');
    const lines = (el: Element): number => {
      const words = document.createRange();
      words.selectNodeContents(el);
      return new Set([...words.getClientRects()].map((r) => Math.round(r.top))).size;
    };
    expect(await page.locator('.sync-auth-banner__button').evaluate(lines), `button at ${width}`).toBe(1);
    expect(await page.locator('.sync-auth-banner > span').evaluate(lines), `text at ${width}`).toBeGreaterThan(1);
    await shot(page, info, `ended-${width}`);
  }
  await banner(page).getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('link', { name: 'Log in' }).click();
  await expect(page.getByText(ACCOUNT)).toBeVisible({ timeout: 15_000 });
  await expect(banner(page)).toHaveCount(0);
  expect(new URL(page.url()).pathname).toBe('/profile');
  expect(s.authorizes).toEqual([false, true]);
});

test('a sign-in that cannot be checked: says so, stays signed in, and goes on by itself', async ({ page, context }, info) => {
  const s = await routeServers(context);
  await openProfile(page);
  s.unconfirmed = true;
  await page.reload();
  await expect(banner(page)).toHaveText("We can't check your sign-in right now. Your changes are kept on this device, and the app keeps trying.", { timeout: 15_000 });
  await expect(page.getByText(ACCOUNT)).toBeVisible();
  await expect(page.locator('.offline-banner')).toHaveCount(0);
  await fits(page, '.sync-auth-banner');
  await shot(page, info, 'unconfirmed');
  s.unconfirmed = false;
  await page.reload();
  await expect(page.getByText(ACCOUNT)).toBeVisible({ timeout: 15_000 });
  await expect(banner(page)).toHaveCount(0);
});

const EVERYWHERE = { name: 'Sign Out Everywhere Opens a page that asks you first', exact: true };

/** What the web server offers now: its /features.json. The preview server has none and answers the app page. */
async function routeFeatures(context: BrowserContext, signOutEverywhere: boolean): Promise<{ signOutEverywhere: boolean }> {
  const said = { signOutEverywhere };
  await context.route(/^http:\/\/localhost:\d+\/features\.json$/, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(said) }));
  return said;
}

for (const [server, offers] of [['without the file', undefined], ['that says no', false]] as const) {
  test(`Sign Out Everywhere is not there on a server ${server}, and its address leads nowhere`, async ({ page, context }, info) => {
    const s = await routeServers(context);
    if (offers !== undefined) await routeFeatures(context, offers);
    const asked = page.waitForResponse((r) => new URL(r.url()).pathname === '/features.json');
    await openProfile(page);
    await (await asked).finished();
    const signOutRow = page.getByRole('button', { name: 'Sign Out', exact: true });
    await signOutRow.scrollIntoViewIfNeeded();
    await page.waitForTimeout(500);
    await expect(page.getByText('Sign Out Everywhere')).toHaveCount(0);
    await shot(page, info, 'no-row');
    await page.goto('/profile?then=sign-out-everywhere');
    await expect(page.getByText(ACCOUNT)).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(1_000);
    expect(new URL(page.url()).pathname).toBe('/profile');
    expect(s.addresses.filter(atIdp)).toEqual([]);
  });
}

test('Sign Out Everywhere turned off after the press: the sign-in it began ends on Profile, without the row', async ({ page, context }) => {
  const s = await routeServers(context);
  const said = await routeFeatures(context, true);
  await openProfile(page);
  // no session at the sign-in server, so its page waits for the person: time enough to turn it off
  s.session = undefined;
  await page.getByRole('button', EVERYWHERE).click();
  const logIn = page.getByRole('link', { name: 'Log in' });
  await expect(logIn).toBeVisible({ timeout: 15_000 });
  said.signOutEverywhere = false;
  await logIn.click();
  await expect(page.getByText(ACCOUNT)).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(500);
  expect(new URL(page.url()).pathname).toBe('/profile');
  await expect(page.getByText('Sign Out Everywhere')).toHaveCount(0);
  expect(s.addresses.filter((a) => a.includes('fc-sign-out-everywhere'))).toEqual([]);
});

for (const [choice, signedIn] of [['Yes', false], ['No', true]] as const) {
  test(`Sign Out Everywhere, ${choice}: back in the app ${signedIn ? 'still signed in' : 'asked to sign in'}`, async ({ page, context }, info) => {
    const s = await routeServers(context);
    await routeFeatures(context, true);
    await openProfile(page);
    const row = page.getByRole('button', EVERYWHERE);
    await row.scrollIntoViewIfNeeded();
    await fits(page, '.profile__item:has(.profile__item-sub)');
    await shot(page, info, 'row');
    await row.click();
    await expect(page.getByRole('heading', { name: 'Sign out everywhere' })).toBeVisible({ timeout: 15_000 });
    await page.getByRole('link', { name: choice, exact: true }).click();
    await page.waitForURL(/^http:\/\/localhost:\d+\/$/, { timeout: 15_000 });
    if (signedIn) {
      await page.waitForTimeout(1_500);
      await expect(banner(page)).toHaveCount(0);
      expect(s.ended.size).toBe(0);
    } else {
      await expect(banner(page)).toContainText('Your changes are kept on this device until then.', { timeout: 15_000 });
      // this device holds no figure
      await expect(page.getByText('Sign in to see your collection.')).toBeVisible();
      await shot(page, info, 'back');
    }
    expect(s.authorizes).toEqual([false]);
    expect(s.addresses.filter((a) => TOKEN.test(a))).toEqual([]);
  });
}
