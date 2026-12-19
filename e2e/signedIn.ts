import type { BrowserContext, Page } from '@playwright/test';

/** A made-up account subject: the app shows its first eight characters on Profile. */
export const E2E_SUB = '0b9e1c52-6a43-4d6e-9c1f-3c2b8f1d7a10';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The sign-in server's flow cancel, which a sign-out goes through before the end-session. */
export const CANCEL_PATH = '/flows/-/cancel/';

/**
 * Where the sign-in server's cancel sends the browser for this query, or undefined where the real one would not follow
 * next: next must be one same-host path (a single leading "/", never "//" or "/\", no spaces or control characters).
 * Only login_hint is taken out of its query; every other byte is kept.
 */
export function cancelTarget(search: string): string | undefined {
  const next = new URLSearchParams(search).get('next');
  if (next === null || !/^\/(?![/\\])/.test(next) || /[\s\x00-\x1f\x7f]/.test(next)) return undefined;
  const at = next.indexOf('?');
  if (at < 0) return next;
  const kept = next
    .slice(at + 1)
    .split('&')
    .filter((pair) => pair.split('=')[0] !== 'login_hint');
  return kept.length === 0 ? next.slice(0, at) : `${next.slice(0, at)}?${kept.join('&')}`;
}

/**
 * Answers every request that would leave this machine with a stub page, so nothing reaches the sign-in server or any
 * other host; returns the addresses it answered, in order. The sign-in server's cancel address is answered as strictly
 * as the real one (cancelTarget; a next it would not follow is refused, 400) with a page that replaces itself with
 * next on the same host: Playwright never routes the target of a redirect it fulfilled, and the real one's 302 leaves
 * the same history.
 */
export async function stubOffMachine(context: BrowserContext): Promise<string[]> {
  const answered: string[] = [];
  await context.route(
    (url) => !LOCAL_HOSTS.has(url.hostname),
    (route) => {
      answered.push(route.request().url());
      const url = new URL(route.request().url());
      if (url.pathname === CANCEL_PATH) {
        const target = cancelTarget(url.search);
        if (target === undefined) return route.fulfill({ status: 400, contentType: 'text/plain', body: 'refused' });
        const script = `location.replace(${JSON.stringify(target).replace(/</g, '\\u003c')})`;
        return route.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><title>cancel</title><script>${script}</script>` });
      }
      return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>stub</title><p>stub</p>' });
    },
  );
  return answered;
}

/**
 * Leaves the page signed in as E2E_SUB with no server: the onboarding marked done, then, once the app has made its local
 * store, a current subject and an hour-long access token with no refresh token (so no refresh is ever tried) written
 * into it, and the page reloaded so the session starts from them.
 */
export async function seedSignedIn(page: Page): Promise<void> {
  await page.addInitScript(() => localStorage.setItem('onboarding_complete', '1'));
  await page.goto('/');
  // Write only once the app has made the store with its auth table: opening a missing store would make an empty
  // version 1 under the app, and Chromium can list the store while its upgrade is still running. Retried until then;
  // each try is one page.evaluate, which settles only once the write has committed or been skipped.
  const deadline = Date.now() + 15_000;
  for (;;) {
    const written = await page.evaluate(async (sub) => {
      if (!(await indexedDB.databases()).some((d) => d.name === 'fc-mobile' && (d.version ?? 0) >= 3)) return false;
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('fc-mobile');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      try {
        if (!db.objectStoreNames.contains('auth')) return false;
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction('auth', 'readwrite');
          const auth = tx.objectStore('auth');
          auth.put({ sub, accessToken: 'e2e-access-token', expiresAt: Date.now() + 3_600_000, scope: 'openid profile email offline_access' }, `tokens:${sub}`);
          auth.put({ sub }, 'current');
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
        return true;
      } finally {
        db.close();
      }
    }, E2E_SUB);
    if (written) break;
    if (Date.now() > deadline) throw new Error('seedSignedIn: the app made no local store with an auth table in 15 s');
    await page.waitForTimeout(100);
  }
  await page.reload();
}
