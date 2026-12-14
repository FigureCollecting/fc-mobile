// LG-M1 A1/A3 on the local full stack: which requests carry a traceparent, by the time zone the phone reports.
// A build with ids (VITE_DIAG_IDS=true) is needed; .env.stack leaves the flag unset, so this spec skips unless the
// run's environment set it for the build too: `VITE_DIAG_IDS=true npm run build:stack`, then
// `VITE_DIAG_IDS=true npx playwright test -c playwright.stack.config.ts e2e/sync/diag-ids-region.spec.ts`.
// CI runs exactly that in stack.yml's "Diagnostic ids on the stack" step, after the off-path suite.
// Every request any page or worker of the context makes is recorded with its headers.
import { expect, type Browser, type BrowserContext, type Page, type Request } from '@playwright/test';
import { guardedTest as test } from '../fixtures';
import { blockHandsOff } from '../handsOff';
import type { E2eHooks } from '../../src/auth/e2eHooks';
import type { SyncHooks } from '../../src/sync/e2eHooks';
import { readStackState, stackClient, type StackClient } from '../stack/src/client.js';
import type { StackState } from '../stack/src/stack.js';

declare global {
  interface Window {
    __fcAuth?: E2eHooks;
    __fcSync?: SyncHooks;
  }
}

const WITH_IDS = process.env['VITE_DIAG_IDS'] === 'true';
const TRACEPARENT = /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/;

let state: StackState;
let stack: StackClient;

interface Seen {
  url: URL;
  traceparent: string | undefined;
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(() => {
  test.skip(!WITH_IDS, 'needs a build with diagnostic ids: VITE_DIAG_IDS=true for the build and this run');
  const found = readStackState();
  if (found === undefined) throw new Error('no stack state file: run through playwright.stack.config.ts');
  state = found;
  stack = stackClient(state.controlUrl);
});

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'sync-chromium-fold8-cover', 'one Chromium project is enough for headers');
});

type Stored = Awaited<ReturnType<BrowserContext['storageState']>>;

async function device(browser: Browser, timezoneId: string, storageState?: Stored): Promise<{ context: BrowserContext; seen: Seen[] }> {
  const context = await browser.newContext({ baseURL: state.origin, timezoneId, ...(storageState ? { storageState } : {}) });
  await blockHandsOff(context);
  await context.addInitScript(() => localStorage.setItem('onboarding_complete', '1'));
  // In the order the requests start: the entry is placed at once, its headers filled in when Playwright has them.
  const seen: Seen[] = [];
  const record = (request: Request) => {
    const entry: Seen = { url: new URL(request.url()), traceparent: request.headers()['traceparent'] };
    seen.push(entry);
    void request.allHeaders().then((h) => (entry.traceparent = h['traceparent']), () => undefined);
  };
  context.on('request', record);
  return { context, seen };
}

const authStatus = (page: Page) => page.evaluate(() => window.__fcAuth?.status() ?? 'loading').catch(() => 'navigating');
const syncNow = (page: Page) => page.evaluate(() => window.__fcSync!.syncNow());
const idle = (page: Page) => page.evaluate(() => window.__fcSync?.state().phase === 'idle').catch(() => false);

async function signedIn(context: BrowserContext): Promise<Page> {
  await stack.issuer.loginAs(state.users[1]!.sub);
  const page = await context.newPage();
  await page.goto('/');
  await page.waitForFunction(() => window.__fcAuth !== undefined && window.__fcSync !== undefined, undefined, { timeout: 30_000 });
  await expect.poll(() => authStatus(page), { timeout: 30_000 }).toMatch(/^(signed-in|signed-out|reauth-required)$/);
  if ((await authStatus(page)) !== 'signed-in') {
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect.poll(() => page.url(), { timeout: 30_000 }).toBe(`${state.origin}/`);
    await page.waitForFunction(() => window.__fcAuth !== undefined && window.__fcSync !== undefined, undefined, { timeout: 30_000 });
    await expect.poll(() => authStatus(page), { timeout: 30_000 }).toBe('signed-in');
  }
  return page;
}

const api = (seen: Seen[]) => seen.filter((s) => s.url.origin === state.origin && s.url.pathname.startsWith('/api/'));
const elsewhere = (seen: Seen[]) => seen.filter((s) => !(s.url.origin === state.origin && s.url.pathname.startsWith('/api/')));

test('Europe/Berlin, nothing stored: no traceparent on any request until "Turn on", then one on each /api/ call', async ({ browser }) => {
  const { context, seen } = await device(browser, 'Europe/Berlin');
  const page = await signedIn(context);
  await syncNow(page);
  await expect.poll(() => api(seen).length, { timeout: 30_000 }).toBeGreaterThan(0);

  await page.goto('/settings');
  const ask = page.getByRole('group', { name: 'Random ids help us fix sync problems. Turn them on for this device?' });
  await expect(ask).toBeVisible();
  await expect(page.getByRole('switch', { name: 'Diagnostic ids' })).toHaveAttribute('aria-checked', 'false');
  // The sync this page load began has finished, so every request so far started before the yes.
  await expect.poll(() => idle(page), { timeout: 30_000 }).toBe(true);
  const before = seen.length;
  expect(seen.filter((s) => s.traceparent !== undefined).map((s) => s.url.pathname)).toEqual([]);
  await ask.getByRole('button', { name: 'Turn on' }).click();
  await expect(page.getByRole('switch', { name: 'Diagnostic ids' })).toHaveAttribute('aria-checked', 'true');
  await expect(ask).toHaveCount(0);

  await page.goto('/');
  await page.waitForFunction(() => window.__fcSync !== undefined, undefined, { timeout: 30_000 });
  await syncNow(page);
  await expect.poll(() => api(seen.slice(before)).length, { timeout: 30_000 }).toBeGreaterThan(0);
  const after = seen.slice(before);
  expect(api(after).filter((s) => !TRACEPARENT.test(s.traceparent ?? '')).map((s) => s.url.pathname)).toEqual([]);
  expect(elsewhere(seen).filter((s) => s.traceparent !== undefined)).toEqual([]);
  console.log(`Berlin: ${api(seen.slice(0, before)).length} /api/ calls before yes, 0 with traceparent; ${api(after).length} after, all with one`);
  await context.close();
});

// CHAL1 B1 (their probe P3): "No thanks" is a refusal that travels. The same device's storage, now in New York (an
// on-zone), sends no id: the switch shows off and the ask does not come back.
test('Europe/Berlin "No thanks", then the same device in America/New_York: no traceparent anywhere, switch off, no ask', async ({ browser }) => {
  const berlin = await device(browser, 'Europe/Berlin');
  const page = await signedIn(berlin.context);
  await page.goto('/settings');
  const ask = page.getByRole('group', { name: 'Random ids help us fix sync problems. Turn them on for this device?' });
  await ask.getByRole('button', { name: 'No thanks' }).click();
  await expect(ask).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('fc-diag-ids'))).toBe('off');
  const kept = await berlin.context.storageState();
  await berlin.context.close();

  const ny = await device(browser, 'America/New_York', kept);
  const nyPage = await signedIn(ny.context);
  await syncNow(nyPage);
  await expect.poll(() => api(ny.seen).length, { timeout: 30_000 }).toBeGreaterThan(0);
  await nyPage.goto('/settings');
  await expect(nyPage.getByRole('switch', { name: 'Diagnostic ids' })).toHaveAttribute('aria-checked', 'false');
  await expect(nyPage.getByRole('group', { name: 'Random ids help us fix sync problems. Turn them on for this device?' })).toHaveCount(0);
  await expect.poll(() => idle(nyPage), { timeout: 30_000 }).toBe(true);
  expect(ny.seen.filter((s) => s.traceparent !== undefined).map((s) => s.url.pathname)).toEqual([]);
  console.log(`Berlin no-thanks then New York: ${api(ny.seen).length} /api/ calls, 0 with traceparent; switch off, no ask`);
  await ny.context.close();
});

for (const [zone, on] of [['America/Chicago', true], ['Europe/London', true], ['UTC', false]] as const) {
  test(`${zone}, nothing stored: ${on ? 'one traceparent on each /api/ call, none elsewhere' : 'no traceparent anywhere'}`, async ({ browser }) => {
    const { context, seen } = await device(browser, zone);
    const page = await signedIn(context);
    await syncNow(page);
    await expect.poll(() => api(seen).length, { timeout: 30_000 }).toBeGreaterThan(0);
    if (on) expect(api(seen).filter((s) => !TRACEPARENT.test(s.traceparent ?? '')).map((s) => s.url.pathname)).toEqual([]);
    else expect(api(seen).filter((s) => s.traceparent !== undefined).map((s) => s.url.pathname)).toEqual([]);
    expect(elsewhere(seen).filter((s) => s.traceparent !== undefined)).toEqual([]);
    expect(elsewhere(seen).length).toBeGreaterThan(0);
    console.log(`${zone}: ${api(seen).length} /api/ calls, ${api(seen).filter((s) => s.traceparent).length} with traceparent; ${elsewhere(seen).length} other requests, none with one`);
    await context.close();
  });
}
