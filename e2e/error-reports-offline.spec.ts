import { test, expect } from './fixtures';

/**
 * LGMOB-2 U3a (B1): offline, a lazy route whose chunk the browser cannot fetch (no service worker holding it: a first
 * visit before it installs, an evicted cache, an older page after an update cleaned its precache) makes preact's lazy()
 * rethrow the failed import in render as a plain TypeError ("Failed to fetch dynamically imported module" in Chromium,
 * "Importing a module script failed." in WebKit). The ErrorBoundary shows its screen; no error report is drafted, in
 * a build with reports (`VITE_ERROR_REPORTS=true npx playwright test e2e/error-reports-offline.spec.ts`) or without.
 */
test.use({ serviceWorkers: 'block' });

test('offline, a lazy route chunk that cannot load shows the error screen and drafts no report', async ({ page, context }) => {
  await page.addInitScript(() => {
    localStorage.setItem('onboarding_complete', '1');
    localStorage.setItem('fc-fixture-mode', 'on');
  });
  await page.goto('/?layout=rows');
  await page.waitForSelector('button.jrows__item', { timeout: 20_000 });
  // let the report code (a lazy chunk in a build with reports) settle before the network goes
  await page.waitForTimeout(1500);
  const detailChunk: string[] = [];
  page.on('request', (r) => {
    if (/FigureDetail-/.test(r.url())) detailChunk.push(r.url());
  });
  await context.setOffline(true);
  await page.evaluate(() => {
    history.pushState({}, '', '/figure/offline-probe');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(page.getByText('Something went wrong')).toBeVisible({ timeout: 10_000 });
  await page.waitForTimeout(1500);
  // not vacuous: the page did try to load the route's chunk, offline
  expect(detailChunk.length).toBeGreaterThan(0);
  expect(await page.evaluate(() => navigator.onLine)).toBe(false);
  const drafts = await page.evaluate(
    () =>
      new Promise<unknown[]>((resolve, reject) => {
        const open = indexedDB.open('fc-mobile');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains('report_drafts')) return resolve([]);
          const req = db.transaction('report_drafts').objectStore('report_drafts').getAll();
          req.onsuccess = () => resolve(req.result as unknown[]);
          req.onerror = () => reject(req.error);
        };
      }),
  );
  expect(drafts).toEqual([]);
});
