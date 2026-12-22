// The sign-in server answers on two hosts while it moves: login.figurecollecting.com and, for apps from before the move,
// auth.mindsignals1.com. The shipped build, under the shipped CSP, with both hosts answered here as the real server does
// (Authentik 2026.8.7): each token names the host it was asked on, a refresh token is good on either, and end-session
// refuses a hint of the other host and a return address without a hint.
import type { BrowserContext, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { E2E_SUB, seedSignedIn, stubOffMachine } from './signedIn';

test.use({ serviceWorkers: 'block', viewport: { width: 412, height: 915 } });

const NEW = 'https://login.figurecollecting.com';
const OLD = 'https://auth.mindsignals1.com';
const ACCOUNT = `Account ${E2E_SUB.slice(0, 8)}`;
const issuerOf = (origin: string): string => `${origin}/application/o/fc-coordinator/`;
const b64url = (v: unknown): string => Buffer.from(JSON.stringify(v)).toString('base64url');

function idToken(origin: string, nonce?: string): string {
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: issuerOf(origin), aud: 'fc-coordinator', sub: E2E_SUB, nonce, iat: now, exp: now + 3600 };
  return `${b64url({ alg: 'RS256', typ: 'JWT' })}.${b64url(claims)}.c2ln`;
}

interface SignInServer {
  /** Every request, as "METHOD origin path". */
  asked: string[];
  /** Whether the browser has a session on the new host; it starts with none. */
  session: boolean;
  /** Whether a refresh token is still good. */
  renews: boolean;
  /** A renewal is answered once this settles. */
  renewalHeld?: Promise<void>;
}

async function routeSignInServer(context: BrowserContext): Promise<SignInServer> {
  const server: SignInServer = { asked: [], session: false, renews: true };
  let nonce = '';
  const html = (status: number, body: string) => ({ status, contentType: 'text/html', body: `<!doctype html><title>sign-in server</title>${body}` });
  for (const origin of [NEW, OLD]) {
    await context.route(`${origin}/**`, async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      server.asked.push(`${request.method()} ${url.origin} ${url.pathname}`);
      switch (url.pathname) {
        case '/application/o/authorize/': {
          nonce = url.searchParams.get('nonce') ?? '';
          const back = new URL(url.searchParams.get('redirect_uri')!);
          back.searchParams.set('code', 'code-1');
          back.searchParams.set('state', url.searchParams.get('state')!);
          if (server.session) return route.fulfill({ status: 302, headers: { location: back.href } });
          server.session = true;
          return route.fulfill(html(200, `<h1>Welcome back</h1><a href="${back.href.replace(/&/g, '&amp;')}">Log in</a>`));
        }
        case '/application/o/token/': {
          const form = new URLSearchParams(request.postData() ?? '');
          const renewal = form.get('grant_type') === 'refresh_token';
          const cors = { 'access-control-allow-origin': '*', 'content-type': 'application/json' };
          if (renewal) await server.renewalHeld;
          if (renewal && !server.renews) return route.fulfill({ status: 400, headers: cors, body: JSON.stringify({ error: 'invalid_grant' }) });
          return route.fulfill({
            status: 200,
            headers: cors,
            body: JSON.stringify({
              access_token: 'at-new',
              token_type: 'Bearer',
              expires_in: 3600,
              refresh_token: 'rt-new',
              id_token: idToken(url.origin, renewal ? undefined : nonce),
              scope: 'openid profile email offline_access',
            }),
          });
        }
        case '/flows/-/cancel/':
          return route.fulfill(html(200, `<script>location.replace(${JSON.stringify(url.searchParams.get('next'))})</script>`));
        case '/application/o/fc-coordinator/end-session/': {
          const hint = url.searchParams.get('id_token_hint');
          const back = url.searchParams.get('post_logout_redirect_uri');
          const iss = hint === null ? undefined : (JSON.parse(Buffer.from(hint.split('.')[1]!, 'base64url').toString()) as { iss: string }).iss;
          if (hint !== null && iss !== issuerOf(url.origin)) return route.fulfill(html(400, '<h1>id_token_hint_decode_failed</h1>'));
          if (back !== null && hint === null) return route.fulfill(html(400, '<h1>id_token_hint_missing</h1>'));
          server.session = false;
          if (back !== null) return route.fulfill({ status: 302, headers: { location: back } });
          return route.fulfill(html(200, '<h1>You are signed out</h1>'));
        }
        case '/if/flow/fc-password-change/':
          return route.fulfill(html(200, server.session ? '<h1>Change your password</h1>' : '<h1>Request has been denied</h1>'));
        case '/if/user/':
          // without a session the real one asks for a sign-in, which drops the hash naming the page
          return route.fulfill(html(200, server.session ? '<h1>User settings</h1>' : '<h1>Welcome back</h1>'));
        default:
          return route.fulfill(html(404, '<h1>Not found</h1>'));
      }
    });
  }
  return server;
}

const openedOn = (server: SignInServer, origin: string): string[] => server.asked.filter((a) => a.includes(` ${origin} `));

function storedTokens(page: Page): Promise<{ refreshToken?: string; idToken?: string; reauth?: boolean } | undefined> {
  return page.evaluate(async (sub) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('fc-mobile');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      return await new Promise<never>((resolve, reject) => {
        const req = db.transaction('auth').objectStore('auth').get(`tokens:${sub}`);
        req.onsuccess = () => resolve(req.result as never);
        req.onerror = () => reject(req.error);
      });
    } finally {
      db.close();
    }
  }, E2E_SUB);
}

const issuerIn = (token: string | undefined): unknown =>
  token === undefined ? undefined : (JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()) as { iss?: unknown }).iss;

async function signOut(page: Page): Promise<void> {
  await page.locator('.profile__item--danger').click();
  await page.locator('.sign-out-confirm__btn--danger').click();
}

test('signed in through the old host before the update: stays signed in, renewed on the new host', async ({ page, context }) => {
  await stubOffMachine(context);
  const server = await routeSignInServer(context);
  await seedSignedIn(page, { expiresAt: Date.now() - 60_000, refreshToken: 'rt-old', idToken: idToken(OLD) });
  await page.goto('/profile');
  await expect(page.getByText(ACCOUNT)).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => (await storedTokens(page))?.refreshToken, { timeout: 15_000 }).toBe('rt-new');
  expect(issuerIn((await storedTokens(page))?.idToken)).toBe(issuerOf(NEW));
  expect((await storedTokens(page))?.reauth).toBeUndefined();
  await expect(page.getByText(ACCOUNT)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in' })).toHaveCount(0);
  expect(new Set(server.asked)).toEqual(new Set([`POST ${NEW} /application/o/token/`]));
});

test('sign-out with an old host’s token renews first, then lands back on the app signed out', async ({ page, context }) => {
  await stubOffMachine(context);
  const server = await routeSignInServer(context);
  await seedSignedIn(page, { refreshToken: 'rt-old', idToken: idToken(OLD) });
  await page.goto('/profile');
  await expect(page.getByText(ACCOUNT)).toBeVisible({ timeout: 15_000 });
  const app = new URL(page.url()).origin;
  await signOut(page);
  await expect.poll(() => openedOn(server, NEW), { timeout: 15_000 }).toEqual([
    `POST ${NEW} /application/o/token/`,
    `GET ${NEW} /flows/-/cancel/`,
    `GET ${NEW} /application/o/fc-coordinator/end-session/`,
  ]);
  await page.waitForURL(`${app}/`, { timeout: 15_000 });
  await page.goto('/profile');
  await expect(page.getByRole('button', { name: 'Sign in' }).first()).toBeVisible({ timeout: 15_000 });
  expect(openedOn(server, OLD)).toEqual([]);
});

test('a sign-out that waits for a slow renewal shows the loading page, never a collection that cannot be read', async ({ page, context }) => {
  await stubOffMachine(context);
  const server = await routeSignInServer(context);
  let answer!: () => void;
  server.renewalHeld = new Promise((resolve) => (answer = resolve));
  await seedSignedIn(page, { refreshToken: 'rt-old', idToken: idToken(OLD) });
  await page.goto('/profile');
  await expect(page.getByText(ACCOUNT)).toBeVisible({ timeout: 15_000 });
  await signOut(page);
  await expect.poll(() => server.asked, { timeout: 15_000 }).toEqual([`POST ${NEW} /application/o/token/`]);
  // the false error came about 1 s and again about 4 s into the wait; the app itself gives up at 5 s
  for (const until = Date.now() + 4_000; Date.now() < until; await page.waitForTimeout(100)) {
    await expect(page.locator('.skeleton-shelves')).toBeVisible({ timeout: 1_000 });
    expect(await page.getByText("Couldn't load your collection").count()).toBe(0);
  }
  answer();
  await expect.poll(() => server.asked.at(-1), { timeout: 15_000 }).toBe(`GET ${NEW} /application/o/fc-coordinator/end-session/`);
});

test('sign-out when the renewal is refused ends on the server’s signed-out page, not an error', async ({ page, context }) => {
  await stubOffMachine(context);
  const server = await routeSignInServer(context);
  server.renews = false;
  await seedSignedIn(page, { refreshToken: 'rt-old', idToken: idToken(OLD) });
  await page.goto('/profile');
  await expect(page.getByText(ACCOUNT)).toBeVisible({ timeout: 15_000 });
  await signOut(page);
  await expect(page.getByRole('heading', { name: 'You are signed out' })).toBeVisible({ timeout: 15_000 });
  await page.goto('/profile');
  await expect(page.getByRole('button', { name: 'Sign in' }).first()).toBeVisible({ timeout: 15_000 });
});

test('Two-Factor with no session on the new host: the sign-in page, then the Credentials tab', async ({ page, context }) => {
  await stubOffMachine(context);
  const server = await routeSignInServer(context);
  await seedSignedIn(page, { refreshToken: 'rt-old', idToken: idToken(OLD) });
  await page.goto('/profile');
  await expect(page.getByText(ACCOUNT)).toBeVisible({ timeout: 15_000 });

  await page.getByRole('button', { name: 'Two-Factor Authentication', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible({ timeout: 15_000 });
  await page.getByRole('link', { name: 'Log in' }).click();
  await expect(page.getByRole('heading', { name: 'User settings' })).toBeVisible({ timeout: 15_000 });
  expect(page.url()).toBe(`${NEW}/if/user/#/settings;%7B%22page%22%3A%22page-credentials%22%7D`);
  expect(openedOn(server, OLD)).toEqual([]);
});

test('Change Password with no session on the new host: the sign-in page, then the change page', async ({ page, context }) => {
  await stubOffMachine(context);
  const server = await routeSignInServer(context);
  await seedSignedIn(page, { refreshToken: 'rt-old', idToken: idToken(OLD) });
  await page.goto('/profile');
  await expect(page.getByText(ACCOUNT)).toBeVisible({ timeout: 15_000 });

  await page.getByRole('button', { name: 'Change Password', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible({ timeout: 15_000 });
  await page.getByRole('link', { name: 'Log in' }).click();
  await expect(page.getByRole('heading', { name: 'Change your password' })).toBeVisible({ timeout: 15_000 });
  expect(page.url()).toBe(`${NEW}/if/flow/fc-password-change/`);

  // with a session it goes straight through, and the app stayed signed in as the same account
  await page.goto('/profile');
  await expect(page.getByText(ACCOUNT)).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Change Password', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Change your password' })).toBeVisible({ timeout: 15_000 });
  expect(openedOn(server, OLD)).toEqual([]);
});
