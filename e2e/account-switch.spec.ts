// ACCT-SWITCH through the real app. Two leaks of one account's data to the next on a shared phone:
// - A Sign in tapped while a sign-out is clearing (A3): the later navigation wins, so the sign-in's authorize would
//   replace the end-session while the sign-in server still holds A's session. The sign-out must reach the sign-in
//   server first; the next sign-in, as B, after it.
// - The back-forward cache (A4, G1): a page of A's restored by Back after the device's account changed elsewhere would
//   show A again. Only the chromium-bfcache project restores pages (full Chromium, its --disable-back-forward-cache
//   default taken off, e2e/handsOff.ts); its tests first assert that the page really was restored, or that it was not.
// Every request that would leave the machine is answered here.
import type { BrowserContext, CDPSession, Page, TestInfo } from '@playwright/test';
import { expect, test } from './fixtures';
import { CANCEL_PATH, E2E_SUB, seedSignedIn, stubOffMachine } from './signedIn';

test.use({ serviceWorkers: 'allow', viewport: { width: 412, height: 915 } });

const IDP = 'https://login.figurecollecting.com';
const ISSUER = `${IDP}/application/o/fc-coordinator/`;
const SUB_B = '7c4d2e90-1b3a-4f5e-8d6c-9a0b1c2d3e4f';
const ACCOUNT_A = `Account ${E2E_SUB.slice(0, 8)}`;
const ACCOUNT_B = `Account ${SUB_B.slice(0, 8)}`;
/** The label of a figure of A's (synthetic). */
const FIGURE_A = 'ZZFIGUREOFA';

const b64url = (v: unknown): string => Buffer.from(JSON.stringify(v)).toString('base64url');

/** The sign-in server, answered here (as e2e/account-images.spec.ts): authorize sends the browser back as `sub`. */
async function routeSignIn(context: BrowserContext, sub: string): Promise<void> {
  let nonce = '';
  await context.route(`${IDP}/application/o/authorize/**`, (route) => {
    const url = new URL(route.request().url());
    nonce = url.searchParams.get('nonce') ?? '';
    const back = new URL(url.searchParams.get('redirect_uri')!);
    back.searchParams.set('code', `code-${sub}`);
    back.searchParams.set('state', url.searchParams.get('state') ?? '');
    return route.fulfill({ status: 302, headers: { location: back.href } });
  });
  await context.route(`${IDP}/application/o/token/`, (route) => {
    const now = Math.floor(Date.now() / 1000);
    const idToken = `${b64url({ alg: 'RS256', typ: 'JWT' })}.${b64url({ iss: ISSUER, aud: 'fc-coordinator', sub, nonce, iat: now, exp: now + 3600 })}.c2ln`;
    return route.fulfill({
      status: 200,
      headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
      body: JSON.stringify({ access_token: `at-${sub}`, token_type: 'DPoP', expires_in: 3600, id_token: idToken, scope: 'openid profile email' }),
    });
  });
}

interface Show {
  persisted: boolean;
  path: string;
  /**
   * [ms after pageshow, A's account line painted]: first as the pageshow task ends (what its first frame would paint),
   * then at each animation frame.
   */
  frames: [number, boolean][];
}
const SHOWS_KEY = '__acct_switch_shows';

/**
 * Each pageshow: whether A's account line was in the document and painted (not hidden) as the pageshow task ends, then
 * at each animation frame for 3 s. Kept in sessionStorage, so a restored page's record outlives its reload.
 */
async function watchFrames(context: BrowserContext): Promise<void> {
  await context.addInitScript(
    ([account, figure, key]) => {
      const watch = () =>
        addEventListener('pageshow', (event) => {
          const t = performance.now();
          const shows = JSON.parse(sessionStorage.getItem(key!) ?? '[]') as Show[];
          const show: Show = { persisted: event.persisted, path: location.pathname, frames: [] };
          shows.push(show);
          const sample = () => {
            const hidden = getComputedStyle(document.documentElement).visibility === 'hidden';
            const html = document.documentElement.outerHTML;
            show.frames.push([Math.round(performance.now() - t), !hidden && (html.includes(account!) || html.includes(figure!))]);
            sessionStorage.setItem(key!, JSON.stringify(shows));
            if (performance.now() - t < 3000) requestAnimationFrame(sample);
          };
          // The first sample now, not at a frame: a restored page the app reloads may get no frame at all (2 in 10 runs).
          sample();
        });
      // Added once the page's scripts have run (the app's pageshow check is added as main.tsx runs), so it runs after
      // that check; a document's first pageshow comes after its load.
      addEventListener('load', watch, { once: true });
    },
    [ACCOUNT_A, FIGURE_A, SHOWS_KEY],
  );
}

const shows = (page: Page): Promise<Show[]> => page.evaluate((key) => JSON.parse(sessionStorage.getItem(key) ?? '[]') as Show[], SHOWS_KEY);
const framesWithA = (show: Show | undefined): number[] => (show?.frames ?? []).filter((f) => f[1]).map((f) => f[0]);

/** Chromium's own reasons for not restoring a page from the cache (a Chromium change that restores one shows here). */
async function notRestoredReasons(page: Page): Promise<{ cdp: CDPSession; reasons: string[] }> {
  const cdp = await page.context().newCDPSession(page);
  const reasons: string[] = [];
  cdp.on('Page.backForwardCacheNotUsed', (e) => reasons.push(e.notRestoredExplanations.map((x) => `${x.type}:${x.reason}`).join(',')));
  await cdp.send('Page.enable');
  return { cdp, reasons };
}

async function controlled(page: Page): Promise<void> {
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null, undefined, { timeout: 15_000 });
}

async function signOutFromProfile(page: Page): Promise<void> {
  await page.locator('.profile__item--danger').click();
  await page.locator('.sign-out-confirm__btn--danger').click();
}

/**
 * The coordinator (same origin, /api), answered here as e2e/add-search-create.spec.ts does: the device is enrolled, so the
 * local store opens and the collection reads; every other call gets an empty answer.
 */
async function routeCoordinator(context: BrowserContext): Promise<void> {
  await context.route('**/api/**', (route) => {
    const json = (status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (new URL(route.request().url()).pathname === '/api/auth/devices') return json(201, { deviceId: '0f3a5c7e-9b1d-4f4a-8c8e-0b2d4f6a8c0e', enrolledAt: '2026-10-01T00:00:00.000000Z' });
    return json(200, {});
  });
}

/** A page of this origin with no app in it: the worker never answers /api, so it is answered here (after the coordinator route, so it wins). */
const AWAY = '/api/__acct-switch-away';
async function routeAway(context: BrowserContext): Promise<void> {
  await context.route(`**${AWAY}`, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>away</title><p>away' }));
}

const onlyBfcache = (info: TestInfo) => test.skip(info.project.name !== 'chromium-bfcache', 'needs the back-forward cache: chromium-bfcache only');

test('A3: a Sign in tapped while the sign-out clears never replaces it: end-session first, then B signs in', async ({ page, context }) => {
  await stubOffMachine(context);
  await routeSignIn(context, SUB_B);
  // The sign-in server slow to answer the end-session (1.5 s): the page stays while it is on the wire, so a sign-out that
  // navigated before its clear, or let a Sign in through after it navigated, would be replaced by the later authorize.
  await context.route(`${IDP}/application/o/fc-coordinator/end-session/**`, async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>signed out</title><p>signed out' }).catch(() => undefined);
  });
  // ... and its cancel address, the sign-out's first leg, as slow: the app page waits on it now (then stubOffMachine's)
  await context.route(`${IDP}${CANCEL_PATH}**`, async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.fallback().catch(() => undefined);
  });
  // The sign-out's clear held for 2 s: the window a slow phone opens, made certain.
  await context.addInitScript(() => {
    const del = CacheStorage.prototype.delete;
    CacheStorage.prototype.delete = async function (this: CacheStorage, name: string) {
      await new Promise((r) => setTimeout(r, 2000));
      return del.call(this, name);
    };
  });
  await seedSignedIn(page);
  await controlled(page);
  await page.goto('/profile');
  await expect(page.getByText(ACCOUNT_A)).toBeVisible({ timeout: 15_000 });
  const sent: string[] = [];
  const aborted: string[] = [];
  page.on('request', (r) => {
    if (r.isNavigationRequest() && new URL(r.url()).origin === IDP) sent.push(new URL(r.url()).pathname);
  });
  page.on('requestfailed', (r) => {
    if (new URL(r.url()).origin === IDP) aborted.push(new URL(r.url()).pathname);
  });

  // Tap Sign in the moment one is offered, until the page leaves for the sign-in server. Tapped from inside the page (a
  // MutationObserver and a 10 ms poll): Playwright's own actions wait while a navigation is pending, which is the window.
  await page.evaluate(() => {
    const w = window as unknown as { __a3Taps: number };
    w.__a3Taps = 0;
    const tap = () => {
      for (const b of document.querySelectorAll('button')) {
        if (b.textContent?.trim() === 'Sign in' && b.offsetParent !== null) {
          b.click();
          w.__a3Taps += 1;
          localStorage.setItem('__a3_taps', String(w.__a3Taps));
        }
      }
    };
    new MutationObserver(tap).observe(document, { subtree: true, childList: true, characterData: true });
    setInterval(tap, 10);
  });
  await signOutFromProfile(page);
  await page.waitForURL(`${IDP}/application/o/fc-coordinator/end-session/**`, { timeout: 15_000 });
  expect({ sent, aborted }).toEqual({ sent: [CANCEL_PATH, '/application/o/fc-coordinator/end-session/'], aborted: [] });

  // Back from the sign-in server's sign-out: the next sign-in is B's.
  await page.goto('/profile');
  const taps = await page.evaluate(() => localStorage.getItem('__a3_taps') ?? '0');
  await page.getByRole('button', { name: 'Sign in' }).first().click();
  await page.waitForURL((url) => url.pathname === '/profile' && url.hostname === 'localhost', { timeout: 15_000 });
  await expect(page.getByText(ACCOUNT_B)).toBeVisible({ timeout: 15_000 });
  expect(sent).toEqual([CANCEL_PATH, '/application/o/fc-coordinator/end-session/', '/application/o/authorize/']);
  test.info().annotations.push({ type: 'taps during the sign-out', description: taps });
  console.log('A3 taps during the sign-out:', taps);
});

/** One of A's figures in the local store, as the sync engine writes its facets (the label is what the collection shows). */
async function seedFigureOfA(page: Page): Promise<void> {
  await page.evaluate(
    async ({ sub, name }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('fc-mobile');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const occ = 'a0000001-0000-4000-8000-000000000001';
      const head = 'b0000001-0000-4000-8000-000000000001';
      const st = { edited_at: '2026-09-26T07:00:00.000-05:00', tz: 'America/Chicago' };
      const rows: [string, string, Record<string, unknown>, Record<string, string>][] = [
        ['occ/head', `occ/${occ}/head`, { head_id: head, ...st }, { occ_id: occ, head_id: head }],
        ['occ/status', `occ/${occ}/status`, { status: 'owned', ...st }, { occ_id: occ }],
        ['uf/label', `uf/${head}/label`, { name, ...st }, { head_id: head }],
      ];
      const tx = db.transaction('facets', 'readwrite');
      rows.forEach(([family, facet_key, payload, ids], i) => {
        const v = { version: `2026-09-26T07:00:00.000000Z#000000000${i}#cccccccccccccccccccccccccccccccc`, op: 'upsert', payload: JSON.stringify(payload) };
        tx.objectStore('facets').put({ sub, facet_key, family, ...ids, value: v, known: v, pending_id: null, overwritten: null });
      });
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    },
    { sub: E2E_SUB, name: FIGURE_A },
  );
}

/** As a sign-out or sign-in elsewhere moves it, first and synchronously (src/local/accountWrites.ts ACCOUNT_EPOCH_KEY). */
async function epochMoved(page: Page): Promise<void> {
  await page.evaluate(() => localStorage.setItem('fc-account-epoch', String((Number(localStorage.getItem('fc-account-epoch')) || 0) + 1)));
}

test('A4: a page of A restored by Back after the account epoch moved elsewhere paints no frame of A and reloads', async ({ page, context }, info) => {
  onlyBfcache(info);
  await stubOffMachine(context);
  await routeCoordinator(context);
  await routeAway(context);
  await watchFrames(context);
  await seedSignedIn(page);
  await controlled(page);
  await seedFigureOfA(page);
  await page.goto('/');
  await expect(page.getByText(FIGURE_A).first()).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(500);
  // An ordinary navigation to a page of this origin that runs no app: A's collection goes into the cache. Meanwhile a
  // sign-out elsewhere moves the epoch, its first and synchronous step. Only the epoch is moved here: a store write while
  // the page sits in the cache made Chromium evict it in 8 of 9 runs (Circumstantial:IgnoreEventAndEvict), and the page
  // it did restore showed no A even at develop, so the store's rows stay A's and the reload brings A back (correctly).
  await page.goto(AWAY);
  await page.waitForTimeout(300);
  await epochMoved(page);
  const before = (await shows(page)).length;
  const { reasons } = await notRestoredReasons(page);
  await page.goBack({ waitUntil: 'commit' });
  // Shown again (restored or not), then 1.5 s for the reload to come.
  // (a read that meets the reload's navigation counts as not yet)
  await expect.poll(async () => (await shows(page).catch(() => [])).length - before, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  await page.waitForTimeout(1500);
  const after = (await shows(page)).slice(before);
  // The precondition: the browser did restore A's page from the cache (else this run proves nothing) ...
  expect(after[0]?.persisted, `not restored: ${JSON.stringify(reasons)}`).toBe(true);
  // ... and sampled it at least as its pageshow ended (no samples would hold no A).
  expect(after[0]!.frames.length).toBeGreaterThanOrEqual(1);
  // No sample of the restored page painted A's figure: it was hidden at once, then reloaded (a fresh document).
  expect(framesWithA(after[0]), JSON.stringify(after[0])).toEqual([]);
  expect(after.slice(1).map((s) => s.persisted)).toEqual([false]);
});

test('A4 (b): an ordinary Back with the account unchanged keeps the cache: restored, not reloaded, A shown', async ({ page, context }, info) => {
  onlyBfcache(info);
  await stubOffMachine(context);
  await routeAway(context);
  await watchFrames(context);
  await seedSignedIn(page);
  await controlled(page);
  await page.goto('/profile');
  await expect(page.getByText(ACCOUNT_A)).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(500);
  await page.goto(AWAY);
  await page.waitForTimeout(300);
  const before = (await shows(page)).length;
  await page.goBack({ waitUntil: 'commit' });
  await expect(page.getByText(ACCOUNT_A)).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(1000);
  const after = (await shows(page)).slice(before);
  expect(after.map((s) => s.persisted)).toEqual([true]);
});

/** B signs in through the app: /callback completes it in its own document and routes on to /profile in that document. */
async function signInAsBInPage(page: Page, context: BrowserContext): Promise<void> {
  await stubOffMachine(context);
  await routeCoordinator(context);
  await routeAway(context);
  await routeSignIn(context, SUB_B);
  await watchFrames(context);
  await page.addInitScript(() => localStorage.setItem('onboarding_complete', '1'));
  await page.goto('/profile');
  await controlled(page);
  await page.getByRole('button', { name: 'Sign in' }).first().click();
  await page.waitForURL((url) => url.hostname === 'localhost' && !url.pathname.startsWith('/callback') && !url.search.includes('code='), { timeout: 15_000 });
  await expect(page.getByText(ACCOUNT_B)).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(500);
}

/** Away to a page with no app, then Back: each pageshow from the Back on. */
async function awayAndBack(page: Page): Promise<Show[]> {
  await page.goto(AWAY);
  await page.waitForTimeout(300);
  const before = (await shows(page)).length;
  await page.goBack({ waitUntil: 'commit' });
  await expect.poll(async () => (await shows(page).catch(() => [])).length - before, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  await page.waitForTimeout(1500);
  return (await shows(page)).slice(before);
}

test('X1: Back to the document that completed the sign-in, nothing changed since: restored, not reloaded', async ({ page, context }, info) => {
  onlyBfcache(info);
  await signInAsBInPage(page, context);
  const after = await awayAndBack(page);
  expect(after.map((s) => [s.persisted, s.path])).toEqual([[true, '/profile']]);
  await expect(page.getByText(ACCOUNT_B)).toBeVisible();
});

test('X1 control: the same document restored after the epoch moved elsewhere is reloaded', async ({ page, context }, info) => {
  onlyBfcache(info);
  await signInAsBInPage(page, context);
  await page.goto(AWAY);
  await page.waitForTimeout(300);
  await epochMoved(page);
  const before = (await shows(page)).length;
  await page.goBack({ waitUntil: 'commit' });
  await expect.poll(async () => (await shows(page).catch(() => [])).length - before, { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
  const after = (await shows(page)).slice(before);
  expect(after.map((s) => s.persisted)).toEqual([true, false]);
});

test('X11: sign out to the sign-in server’s own page, Back, tap Sign in: the restored sign-out page reloads and signs in', async ({ page, context }, info) => {
  onlyBfcache(info);
  await stubOffMachine(context);
  // the sign-in server answers with its own page instead of the redirect (an error or logged-out page), so Chromium
  // keeps the sign-out page in the cache
  await context.route(`${IDP}/application/o/fc-coordinator/end-session/**`, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>signed out</title><p>signed out' }),
  );
  const authorize: string[] = [];
  await context.route(`${IDP}/application/o/authorize/**`, (route) => {
    authorize.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>authorize</title><p>authorize' });
  });
  await watchFrames(context);
  await seedSignedIn(page);
  await controlled(page);
  await page.goto('/profile');
  await expect(page.getByText(ACCOUNT_A)).toBeVisible({ timeout: 15_000 });
  const before = (await shows(page)).length;
  await signOutFromProfile(page);
  await page.waitForURL(`${IDP}/application/o/fc-coordinator/end-session/**`, { timeout: 15_000 });
  await page.waitForTimeout(500);
  await page.goBack({ waitUntil: 'commit' });
  await expect.poll(async () => (await shows(page).catch(() => [])).length - before, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  await page.waitForTimeout(1500);
  const after = (await shows(page)).slice(before);
  info.annotations.push({ type: 'pageshow from the Back on', description: JSON.stringify(after.map((s) => [s.path, s.persisted])) });
  // the premise: the browser restored the sign-out page (else this test proves nothing about the restore)
  expect(after[0]?.persisted).toBe(true);
  expect(after.map(framesWithA)).toEqual(after.map(() => []));
  await page.getByRole('button', { name: 'Sign in' }).first().click();
  await expect.poll(() => authorize, { timeout: 15_000 }).toEqual(['/application/o/authorize/']);
});

/** G1: Chromium does not restore these legs today; whatever it does, no frame shows A. Its reasons are logged. */
test.describe('G1: the switch legs, then Back', () => {
  test('sign-out, then Back twice: no frame of A', async ({ page, context }, info) => {
    onlyBfcache(info);
    await stubOffMachine(context);
    await watchFrames(context);
    await seedSignedIn(page);
    await controlled(page);
    await page.goto('/profile');
    await expect(page.getByText(ACCOUNT_A)).toBeVisible({ timeout: 15_000 });
    const { reasons } = await notRestoredReasons(page);
    const before = (await shows(page)).length;
    await signOutFromProfile(page);
    await page.waitForURL(`${IDP}/application/o/fc-coordinator/end-session/**`, { timeout: 15_000 });
    for (const _ of [1, 2]) {
      await page.goBack({ waitUntil: 'commit' }).catch(() => undefined);
      await page.waitForTimeout(1500);
    }
    await expect(page.getByText(ACCOUNT_A)).toHaveCount(0);
    const after = (await shows(page).catch(() => [] as Show[])).slice(before);
    expect(after.map(framesWithA)).toEqual(after.map(() => []));
    info.annotations.push({ type: 'restored', description: JSON.stringify(after.map((s) => [s.path, s.persisted])) });
    info.annotations.push({ type: 'Chromium not-restored reasons', description: JSON.stringify(reasons) });
  });

  test('B over A’s expired session, then Back: no frame of A', async ({ page, context }, info) => {
    onlyBfcache(info);
    await stubOffMachine(context);
    await routeSignIn(context, SUB_B);
    await watchFrames(context);
    await seedSignedIn(page);
    await controlled(page);
    await page.evaluate(async (sub) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('fc-mobile');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('auth', 'readwrite');
        tx.objectStore('auth').put({ sub, accessToken: 'expired', expiresAt: 0, scope: 'openid', reauth: true }, `tokens:${sub}`);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    }, E2E_SUB);
    await page.goto('/profile');
    await expect(page.getByText('Sign in to sync. Your changes are kept on this device until then.')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(ACCOUNT_A)).toBeVisible();
    const { reasons } = await notRestoredReasons(page);
    const before = (await shows(page)).length;
    await page.getByRole('button', { name: 'Sign in' }).first().click();
    await page.waitForURL((url) => url.pathname === '/profile' && url.hostname === 'localhost' && !url.search.includes('code='), { timeout: 15_000 });
    await expect(page.getByText(ACCOUNT_B)).toBeVisible({ timeout: 15_000 });
    await page.goBack({ waitUntil: 'commit' }).catch(() => undefined);
    await page.waitForTimeout(1500);
    await expect(page.getByText(ACCOUNT_A)).toHaveCount(0);
    const after = (await shows(page).catch(() => [] as Show[])).slice(before);
    expect(after.map(framesWithA)).toEqual(after.map(() => []));
    info.annotations.push({ type: 'restored', description: JSON.stringify(after.map((s) => [s.path, s.persisted])) });
    info.annotations.push({ type: 'Chromium not-restored reasons', description: JSON.stringify(reasons) });
  });
});
