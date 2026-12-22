// SHOWC-U6a through the real app and the browser's real caches: account A's kept photo (fc-owned-media-v1, with its
// kept list) and a photo A browsed (fc-derivatives-v2, with its row in the worker's expiry book) are on the device,
// written as the image sync and workbox write them. Then account B arrives, after A signs out from Profile, or over
// A's expired session from the sign-in banner, through /callback. Nothing on B's device answers either address: the
// caches and the expiry book hold nothing of A's. Every request that would leave the machine is
// answered here (the sign-in server's authorize and token endpoints and the image origin included); the images are
// the committed synthetic fixture art. U6A_CLIP=1 records a video of the run (the clip for the PR).
import { readFileSync } from 'node:fs';
import type { BrowserContext, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { E2E_SUB, seedSignedIn, stubOffMachine } from './signedIn';

test.use({
  serviceWorkers: 'allow',
  video: process.env['U6A_CLIP'] === '1' ? { mode: 'on', size: { width: 412, height: 915 } } : 'off',
  viewport: { width: 412, height: 915 },
});

const IDP = 'https://login.figurecollecting.com';
const ISSUER = `${IDP}/application/o/fc-coordinator/`;
const MEDIA = 'https://images.figurecollecting.com/d';
const KEPT = `${MEDIA}/5eed0000a0a0a0a0kept`;
const BROWSED = `${MEDIA}/5eed0000a0a0a0browsed`;
const SUB_B = '7c4d2e90-1b3a-4f5e-8d6c-9a0b1c2d3e4f';
const PNG = readFileSync(new URL('../src/dev-fixtures/synthetic/rem.png', import.meta.url));
const IMAGE_CACHES = ['fc-owned-media-v1', 'fc-image-lists-v1', 'fc-derivatives-v2', 'fc-withheld-v1'];
const IMAGE_HEADERS = { 'content-type': 'image/png', 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=31536000, immutable' };

const b64url = (v: unknown): string => Buffer.from(JSON.stringify(v)).toString('base64url');

/**
 * The sign-in server, answered here: authorize sends the browser straight back to /callback as `sub`, and the token
 * endpoint answers with an ID token for that login (the app reads its claims; the token endpoint's TLS is its trust).
 */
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

/** The image origin, answered 404 here so nothing leaves the machine; returns what it was asked. */
async function routeImages(context: BrowserContext): Promise<string[]> {
  const asked: string[] = [];
  await context.route(`${MEDIA}/**`, (route) => {
    asked.push(route.request().url());
    return route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' } });
  });
  return asked;
}

async function controlled(page: Page): Promise<void> {
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null, undefined, { timeout: 15_000 });
}

/**
 * A panel over the page drawing, for each address, what a cache on the device answers for it, matched as the worker
 * matches (src/sw.ts: any of the device's caches, Vary ignored), as a data: URL; answers which drew a picture. (In this
 * suite the page's cross-origin <img> goes to the network, not the worker: measured, the response was not
 * fromServiceWorker. The worker's own reads are e2e/pwa's, on the local stack.)
 */
async function showPhotos(page: Page, label: string): Promise<{ kept: boolean; browsed: boolean }> {
  return page.evaluate(
    async ({ label, urls }) => {
      const onDevice = async (url: string): Promise<string> => {
        const hit = await caches.match(url, { ignoreVary: true });
        if (hit === undefined) return 'data:,';
        const blob = await hit.blob();
        return new Promise((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result as string);
          reader.readAsDataURL(blob);
        });
      };
      const sources = await Promise.all(urls.map(onDevice));
      document.getElementById('u6a-probe')?.remove();
      const panel = document.createElement('div');
      panel.id = 'u6a-probe';
      panel.style.cssText = 'position:fixed;inset:auto 12px 96px 12px;z-index:99999;background:#fff;color:#111;border:3px solid #111;padding:10px;font:600 15px system-ui';
      panel.append(label);
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;gap:10px;margin-top:8px';
      panel.append(row);
      document.body.append(panel);
      const drawn = await Promise.all(
        sources.map(
          (url) =>
            new Promise<boolean>((resolve) => {
              const img = new Image();
              img.style.cssText = 'width:150px;height:200px;object-fit:contain;background:#eee;border:1px dashed #999';
              img.alt = 'no photo';
              img.onload = () => resolve(img.naturalWidth > 0);
              img.onerror = () => resolve(false);
              img.src = url;
              row.append(img);
            }),
        ),
      );
      return { kept: drawn[0]!, browsed: drawn[1]! };
    },
    { label, urls: [KEPT, BROWSED] },
  );
}

/** What the device's image caches and the worker's expiry book hold. */
async function deviceImages(page: Page): Promise<{ caches: Record<string, string[]>; expiry: string[] }> {
  return page.evaluate(async (names) => {
    const caches: Record<string, string[]> = {};
    for (const name of names) caches[name] = (await window.caches.has(name)) ? (await (await window.caches.open(name)).keys()).map((r) => r.url) : [];
    const expiry = (await indexedDB.databases()).some((d) => d.name === 'workbox-expiration')
      ? await new Promise<string[]>((resolve, reject) => {
          const req = indexedDB.open('workbox-expiration');
          req.onsuccess = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains('cache-entries')) return resolve([]);
            const all = db.transaction('cache-entries').objectStore('cache-entries').getAll();
            all.onsuccess = () => {
              resolve((all.result as { url: string }[]).map((e) => e.url));
              db.close();
            };
            all.onerror = () => reject(all.error);
          };
          req.onerror = () => reject(req.error);
        })
      : [];
    return { caches, expiry };
  }, IMAGE_CACHES);
}

/** Account A signed in, with a kept photo and a browsed one on the device; answers the image addresses asked of the origin. */
async function accountAWithPhotos(page: Page, context: BrowserContext): Promise<string[]> {
  await stubOffMachine(context);
  const asked = await routeImages(context);
  await seedSignedIn(page);
  await controlled(page);
  // What A's use leaves: the kept bytes and list (as the image sync writes them), and a browsed copy with its row in
  // the worker's expiry book (as workbox-expiration 7 writes them).
  await page.evaluate(
    async ({ kept, browsed, png, headers }) => {
      const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
      await (await caches.open('fc-owned-media-v1')).put(kept, new Response(bytes, { headers }));
      await (await caches.open('fc-derivatives-v2')).put(browsed, new Response(bytes, { headers }));
      const list = [{ url: kept, width: 600, height: 800, role: 'derivative', primary: true, thumbhash: 'AAAA', dominantColor: '#aabbcc' }];
      await (await caches.open('fc-image-lists-v1')).put(new URL('/__fc/image-list/head-a', location.href).href, Response.json(list));
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('workbox-expiration', 1);
        req.onupgradeneeded = () => {
          const store = req.result.createObjectStore('cache-entries', { keyPath: 'id' });
          store.createIndex('cacheName', 'cacheName', { unique: false });
          store.createIndex('timestamp', 'timestamp', { unique: false });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('cache-entries', 'readwrite');
        tx.objectStore('cache-entries').put({ id: `fc-derivatives-v2|${browsed}`, url: browsed, timestamp: Date.now(), cacheName: 'fc-derivatives-v2' });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    },
    { kept: KEPT, browsed: BROWSED, png: PNG.toString('base64'), headers: IMAGE_HEADERS },
  );
  // A's recent searches (private) and the device's theme (not private, stays).
  await page.evaluate(() => {
    localStorage.setItem('fc-recent-searches', JSON.stringify(['a private search']));
    localStorage.setItem('fc-theme', 'light');
  });
  await page.goto('/profile');
  await expect(page.getByText(`Account ${E2E_SUB.slice(0, 8)}`)).toBeVisible({ timeout: 15_000 });
  expect(await showPhotos(page, 'Account A: its kept photo and a browsed one')).toEqual({ kept: true, browsed: true });
  const before = await deviceImages(page);
  expect(before.caches['fc-owned-media-v1']).toContain(KEPT);
  expect(before.caches['fc-derivatives-v2']).toContain(BROWSED);
  expect(before.expiry).toContain(BROWSED);
  await page.waitForTimeout(800);
  return asked;
}

async function nothingOfA(page: Page, asked: string[]): Promise<void> {
  expect(await showPhotos(page, 'Account B: the same two addresses')).toEqual({ kept: false, browsed: false });
  // The image origin was never asked for either: what A saw came from the device, and B's device has none of it.
  expect(asked).toEqual([]);
  const after = await deviceImages(page);
  for (const name of IMAGE_CACHES) expect(after.caches[name], name).toEqual([]);
  expect(after.expiry).toEqual([]);
  expect(await page.evaluate(() => [localStorage.getItem('fc-recent-searches'), localStorage.getItem('fc-theme')])).toEqual([null, 'light']);
  await page.waitForTimeout(800);
}

test('account B signing in after A signs out from Profile finds none of A’s photos', async ({ page, context }) => {
  const images = await accountAWithPhotos(page, context);
  await routeSignIn(context, SUB_B);

  await page.locator('.profile__item--danger').click();
  await page.locator('.sign-out-confirm__btn--danger').click();
  // The page leaves for the sign-in server's sign-out (answered here by a stub page).
  await page.waitForURL(`${IDP}/application/o/fc-coordinator/end-session/**`);

  await page.goto('/profile');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => url.pathname === '/profile' && url.hostname === 'localhost', { timeout: 15_000 });
  await expect(page.getByText(`Account ${SUB_B.slice(0, 8)}`)).toBeVisible({ timeout: 15_000 });
  await controlled(page);
  await nothingOfA(page, images);
});

test('another page still showing A reloads when A signs out in this one, and then shows and keeps nothing of A', async ({ page, context }) => {
  const images = await accountAWithPhotos(page, context);
  const stale = await context.newPage();
  await stale.goto('/profile');
  await expect(stale.getByText(`Account ${E2E_SUB.slice(0, 8)}`)).toBeVisible({ timeout: 15_000 });
  const reloaded = stale.waitForEvent('load');

  await page.locator('.profile__item--danger').click();
  await page.locator('.sign-out-confirm__btn--danger').click();
  await page.waitForURL(`${IDP}/application/o/fc-coordinator/end-session/**`);

  // Told on the app's channel, the other page reloads into the signed-out view: it runs and shows nothing of A any more.
  await reloaded;
  await expect(stale.getByRole('button', { name: 'Sign in' })).toBeVisible({ timeout: 15_000 });
  await expect(stale.getByText(`Account ${E2E_SUB.slice(0, 8)}`)).toHaveCount(0);
  await controlled(stale);
  await nothingOfA(stale, images);
});

test('account B signing in over A’s expired session finds none of A’s photos', async ({ page, context }) => {
  const images = await accountAWithPhotos(page, context);
  await routeSignIn(context, SUB_B);
  // A's refresh token was refused: the session waits for an interactive sign-in, and A's photos stay until then.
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
  await page.reload();
  await controlled(page);
  await expect(page.getByText('Sign in to sync. Your changes are kept on this device until then.')).toBeVisible({ timeout: 15_000 });
  expect((await deviceImages(page)).caches['fc-owned-media-v1']).toContain(KEPT);

  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => url.pathname === '/profile' && url.hostname === 'localhost', { timeout: 15_000 });
  await expect(page.getByText(`Account ${SUB_B.slice(0, 8)}`)).toBeVisible({ timeout: 15_000 });
  await controlled(page);
  await nothingOfA(page, images);
});
