import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';

/**
 * LGMOB-2 U3a: error reports are drafted on the device only in a build made with VITE_ERROR_REPORTS=true
 * (src/config/features.ts). .env.test does not set it, so the --mode test build has none: a failure drafts nothing.
 * `VITE_ERROR_REPORTS=true npx playwright test e2e/error-reports.spec.ts` builds with it, and then a failure raised
 * from the app's own code is drafted with frames of the chunks this page loaded (P5: real Chromium and WebKit stacks),
 * and nothing of its message. Signed out here: the draft has no owner and no trace ids, and nothing is sent.
 */
const BUILD_WITH_REPORTS = process.env['VITE_ERROR_REPORTS'] === 'true';
const ASSET = /^assets\/[A-Za-z0-9_]{1,30}-[A-Za-z0-9_-]{8}\.js$/;
const CANARY = 'rem wedding 4549660123456';

interface Draft {
  id: string;
  owner: string | null;
  consent: string | null;
  message: { reportId: string; kind: string; errorClass: string; frames?: { asset: string; line: number; col: number }[]; traces?: string[]; buildId: string };
}

/** Raise a TypeError whose stack runs through the app's own code: made inside an addEventListener the app calls. */
async function failInAppCode(page: Page): Promise<void> {
  await page.addInitScript((canary) => {
    localStorage.setItem('onboarding_complete', '1');
    const orig = EventTarget.prototype.addEventListener;
    const w = window as unknown as { __fcProbe?: Error };
    EventTarget.prototype.addEventListener = function (this: EventTarget, ...args: Parameters<typeof orig>) {
      if (w.__fcProbe === undefined && document.readyState !== 'loading') w.__fcProbe = new TypeError(`Cannot read ${canary}`);
      return orig.apply(this, args);
    };
  }, CANARY);
}

async function drafts(page: Page): Promise<Draft[]> {
  return page.evaluate(
    () =>
      new Promise<Draft[]>((resolve, reject) => {
        const open = indexedDB.open('fc-mobile');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains('report_drafts')) return resolve([]);
          const req = db.transaction('report_drafts').objectStore('report_drafts').getAll();
          req.onsuccess = () => resolve(req.result as Draft[]);
          req.onerror = () => reject(req.error);
        };
      }),
  );
}

test('a failure in the app code: drafted on the device only in a build with error reports, frames of its own chunks only', async ({ page }) => {
  const submits: string[] = [];
  const lazy: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('ReportService')) submits.push(r.url());
    // the report code's lazy chunks (src/report/start.ts and keep.ts)
    if (/\/assets\/(start|keep)-[A-Za-z0-9_-]{8}\.js$/.test(r.url())) lazy.push(new URL(r.url()).pathname.split('/')[2]!.split('-')[0]!);
  });
  await failInAppCode(page);
  await page.goto('/settings');
  await expect(page.getByRole('heading', { level: 3, name: 'About' })).toBeVisible({ timeout: 15_000 });
  await page.waitForFunction(() => (window as unknown as { __fcProbe?: Error }).__fcProbe !== undefined);
  await page.evaluate(() => {
    const err = (window as unknown as { __fcProbe: Error }).__fcProbe;
    window.dispatchEvent(new ErrorEvent('error', { error: err, message: err.message }));
  });
  if (!BUILD_WITH_REPORTS) {
    await page.waitForTimeout(500);
    expect(await drafts(page)).toEqual([]);
    expect(submits).toEqual([]);
    // M11: a build without the flag never even loads the report code
    expect(lazy).toEqual([]);
    return;
  }
  await expect.poll(async () => (await drafts(page)).length, { timeout: 10_000 }).toBe(1);
  const [d] = await drafts(page);
  expect(d!.owner).toBeNull();
  expect(d!.consent).toBeNull();
  expect(d!.message).toMatchObject({ kind: 'REPORT_KIND_WINDOW_ERROR', errorClass: 'REPORT_ERROR_CLASS_TYPE_ERROR', buildId: 'dev' });
  expect(d!.message.traces ?? []).toEqual([]);
  expect(JSON.stringify(d)).not.toContain('rem wedding');
  expect(JSON.stringify(d)).not.toContain('4549660123456');
  const loaded = await page.evaluate(() => [
    ...Array.from(document.scripts, (s) => s.src),
    ...Array.from(document.querySelectorAll('link[rel="modulepreload"]'), (l) => (l as HTMLLinkElement).href),
  ]);
  const frames = d!.message.frames ?? [];
  expect(frames.length).toBeGreaterThan(0);
  for (const f of frames) {
    expect(f.asset).toMatch(ASSET);
    expect(loaded.some((u) => new URL(u).pathname === `/${f.asset}`)).toBe(true);
    expect(f.line).toBeGreaterThanOrEqual(1);
    expect(f.col).toBeGreaterThanOrEqual(1);
  }
  // signed out: nothing may be sent
  expect(submits).toEqual([]);
  expect([...new Set(lazy)].sort()).toEqual(['keep', 'start']);
});
