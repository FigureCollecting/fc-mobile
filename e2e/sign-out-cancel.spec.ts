// A sign-out could land on a blank page when the sign-in server still held an unfinished step; sign-out now goes
// through its cancel address first. Through the real app: sign in, sign out, and the browser passes the cancel address,
// then the end-session, and lands back on the app signed out. The sign-in server is answered here; its cancel address
// (cancelTarget in e2e/signedIn.ts) follows only one plain same-host next and refuses any other, so a sign-out whose
// next is not one fails here. It checks the app's address; it is not a copy of the real server.
import type { BrowserContext, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { CANCEL_PATH, cancelTarget, stubOffMachine } from './signedIn';

test.use({ serviceWorkers: 'block' });

const IDP = 'https://login.figurecollecting.com';
const ISSUER = `${IDP}/application/o/fc-coordinator/`;
const END_SESSION = '/application/o/fc-coordinator/end-session/';
const SUB = '5a1e7c3b-2d4f-4e6a-9b8c-0d1e2f3a4b5c';
const ACCOUNT = `Account ${SUB.slice(0, 8)}`;

const b64url = (v: unknown): string => Buffer.from(JSON.stringify(v)).toString('base64url');

/** Authorize sends the browser straight back to /callback; the token endpoint answers with an ID token, which it keeps. */
async function routeSignIn(context: BrowserContext): Promise<{ idToken: () => string }> {
  let nonce = '';
  let idToken = '';
  await context.route(`${IDP}/application/o/authorize/**`, (route) => {
    const url = new URL(route.request().url());
    nonce = url.searchParams.get('nonce') ?? '';
    const back = new URL(url.searchParams.get('redirect_uri')!);
    back.searchParams.set('code', 'code-signout');
    back.searchParams.set('state', url.searchParams.get('state') ?? '');
    return route.fulfill({ status: 302, headers: { location: back.href } });
  });
  await context.route(`${IDP}/application/o/token/`, (route) => {
    const now = Math.floor(Date.now() / 1000);
    idToken = `${b64url({ alg: 'RS256', typ: 'JWT' })}.${b64url({ iss: ISSUER, aud: 'fc-coordinator', sub: SUB, nonce, iat: now, exp: now + 3600 })}.c2ln`;
    return route.fulfill({
      status: 200,
      headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
      body: JSON.stringify({ access_token: 'at-signout', token_type: 'DPoP', expires_in: 3600, id_token: idToken, scope: 'openid profile email' }),
    });
  });
  return { idToken: () => idToken };
}

/** The coordinator (same origin, /api): the device enrols; every other call gets an empty answer. */
async function routeCoordinator(context: BrowserContext): Promise<void> {
  await context.route('**/api/**', (route) => {
    const json = (status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (new URL(route.request().url()).pathname === '/api/auth/devices') return json(201, { deviceId: '0f3a5c7e-9b1d-4f4a-8c8e-0b2d4f6a8c0e', enrolledAt: '2026-10-01T00:00:00.000000Z' });
    return json(200, {});
  });
}

/** The end-session, answered as the real one: back to the exactly registered post-logout URI, else its own page. */
async function routeEndSession(context: BrowserContext, home: string): Promise<URLSearchParams[]> {
  const asked: URLSearchParams[] = [];
  await context.route(`${IDP}${END_SESSION}**`, (route) => {
    const query = new URL(route.request().url()).searchParams;
    asked.push(query);
    if (query.get('post_logout_redirect_uri') !== home) return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>signed out</title>' });
    return route.fulfill({ status: 302, headers: { location: home } });
  });
  return asked;
}

/** Every top-level navigation the page sends, redirects included. */
function navigations(page: Page): string[] {
  const sent: string[] = [];
  page.on('request', (r) => {
    if (r.isNavigationRequest() && r.frame() === page.mainFrame()) sent.push(r.url());
  });
  return sent;
}

test('sign-out passes through the sign-in server’s cancel address, then the end-session, and lands signed out', async ({ page, context }) => {
  await stubOffMachine(context);
  await routeCoordinator(context);
  const signIn = await routeSignIn(context);
  await page.addInitScript(() => localStorage.setItem('onboarding_complete', '1'));
  await page.goto('/profile');
  const app = new URL(page.url()).origin;
  const ended = await routeEndSession(context, `${app}/`);

  await page.getByRole('button', { name: 'Sign in' }).first().click();
  await page.waitForURL((url) => url.origin === app && url.pathname === '/profile', { timeout: 15_000 });
  await expect(page.getByText(ACCOUNT)).toBeVisible({ timeout: 15_000 });
  expect(signIn.idToken()).not.toBe('');

  const sent = navigations(page);
  await page.locator('.profile__item--danger').click();
  await page.locator('.sign-out-confirm__btn--danger').click();
  // (the app's own route may show / before the page leaves: the legs, not the address bar, say where the browser went)
  const legs = () => sent.map((u) => `${new URL(u).origin === IDP ? 'idp' : new URL(u).origin === app ? 'app' : u} ${new URL(u).pathname}`);
  await expect.poll(legs, { timeout: 15_000 }).toEqual([`idp ${CANCEL_PATH}`, `idp ${END_SESSION}`, 'app /']);
  await page.waitForURL((url) => url.origin === app && url.pathname === '/', { timeout: 15_000 });
  // the cancel address names the end-session in next, encoded once: decoded once, it is the path and query sent next
  const cancel = new URL(sent[0]!);
  const end = new URL(sent[1]!);
  expect([...cancel.searchParams.keys()]).toEqual(['next']);
  expect(cancel.searchParams.get('next')).toBe(`${end.pathname}${end.search}`);
  expect(cancel.href).toBe(`${IDP}${CANCEL_PATH}?next=${encodeURIComponent(`${end.pathname}${end.search}`)}`);
  expect(ended.map((q) => Object.fromEntries(q))).toEqual([
    { client_id: 'fc-coordinator', post_logout_redirect_uri: `${app}/`, id_token_hint: signIn.idToken() },
  ]);

  // back on the app, signed out
  await page.goto('/profile');
  await expect(page.getByRole('button', { name: 'Sign in' }).first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(ACCOUNT)).toHaveCount(0);
});

test('the cancel stand-in refuses a next that is not one plain same-host path, and strips only login_hint', async ({ page, context }) => {
  await stubOffMachine(context);
  const cancel = (next: string | undefined) => `${IDP}${CANCEL_PATH}${next === undefined ? '' : `?next=${encodeURIComponent(next)}`}`;
  for (const next of [undefined, '', 'https://evil.example/', '//evil.example/x', '/\\evil.example/x', 'relative/x', '/a b', '/a\tb']) {
    expect((await page.goto(cancel(next)))?.status(), String(next)).toBe(400);
  }
  await page.goto(cancel('/x/?login_hint=a%40b.example&y=%2541&z=1+2'));
  await page.waitForURL(`${IDP}/x/?y=%2541&z=1+2`);
});

test('cancelTarget keeps every byte of next but login_hint', () => {
  expect(cancelTarget(`?next=${encodeURIComponent('/e/?a=1&login_hint=x&b=%2F')}`)).toBe('/e/?a=1&b=%2F');
  expect(cancelTarget(`?next=${encodeURIComponent('/e/?login_hint=x')}`)).toBe('/e/');
  expect(cancelTarget(`?next=${encodeURIComponent('/e/')}`)).toBe('/e/');
  expect(cancelTarget(`?next=${encodeURIComponent('/e/?')}`)).toBe('/e/?');
  expect(cancelTarget(`?next=${encodeURIComponent('/\\e/')}`)).toBeUndefined();
});

test('cancelTarget refuses a backslash, a character outside printable ASCII, or an encoded "/" or "\\" right after the first "/"', () => {
  for (const next of ['/a\\b', '/\u00e9', '/a/\u00e9/', '/%2F/evil.example', '/%2f/evil.example', '/%5Cevil.example', '/%5cevil.example']) {
    expect(cancelTarget(`?next=${encodeURIComponent(next)}`), next).toBeUndefined();
  }
  expect(cancelTarget(`?next=${encodeURIComponent('/a/%2F/b')}`)).toBe('/a/%2F/b');
});

test('cancelTarget follows the last next when the query repeats it', () => {
  expect(cancelTarget('?next=%2Fa%2F&next=%2Fb%2F')).toBe('/b/');
});
