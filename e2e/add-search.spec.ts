import type { BrowserContext, Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { seedSignedIn, stubOffMachine } from './signedIn';

/**
 * ADD-SEARCH U1 (acceptance 4): a link pasted into the one search field is PARSED, never fetched. The built app, signed
 * in, with the coordinator (same origin, /api) answered by a route: an MFC item link is looked up through GetProducts
 * {source_item mfc}, an unknown link is looked up nowhere, and no request goes to any origin but the app's own. Every
 * request that would leave the machine is answered by a stub and recorded (e2e/signedIn.ts), and must be none.
 * ADD_SEARCH_SHOTS=<dir> saves a screenshot of each step.
 */

test.use({ viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'runs in the chromium project');
});

const SHOTS = process.env.ADD_SEARCH_SHOTS;
const FIELD = 'Name, character, maker, barcode or MFC link';
const HEAD = '5eed0000-0000-4000-8000-00000000a001';
const AS_OF = '2026-10-01T00:00:00.000000Z';
const text = (value: string) => ({ value, asOf: AS_OF });
const CARD = { headId: HEAD, title: text('Hatsune Miku Coreful Figure'), manufacturer: text('Taito'), scale: text('Non-scale'), releaseYm: text('2023-08') };

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  await expect(page.locator('#pre-splash')).toHaveCount(0, { timeout: 15_000 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

/** The coordinator as a route: enrolment, the catalog's GetProducts and SearchProducts; every call recorded. */
async function coordinator(context: BrowserContext, searchFails = false): Promise<Array<{ path: string; body: unknown }>> {
  const calls: Array<{ path: string; body: unknown }> = [];
  await context.route('**/api/**', async (route: Route) => {
    const url = new URL(route.request().url());
    const raw = route.request().postData();
    calls.push({ path: url.pathname, body: raw === null ? null : JSON.parse(raw) });
    const json = (status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === '/api/auth/devices') return json(201, { deviceId: 'e2e-device', enrolledAt: AS_OF });
    if (url.pathname === '/api/coordinator.v1.CatalogService/GetProducts') return json(200, { products: [CARD] });
    if (url.pathname === '/api/coordinator.v1.CatalogService/SearchProducts') {
      return searchFails ? json(503, { code: 'unavailable', message: 'down' }) : json(200, { products: [CARD], nextPageToken: '' });
    }
    return json(200, {});
  });
  return calls;
}

test('a pasted link is never fetched: an MFC item link goes to GetProducts, an unknown one nowhere, nothing leaves the app origin', async ({ page, context, baseURL }) => {
  test.setTimeout(90_000);
  const offMachine = await stubOffMachine(context);
  const calls = await coordinator(context);
  const origins = new Set<string>();
  context.on('request', (req) => {
    if (!req.url().startsWith('data:') && !req.url().startsWith('blob:')) origins.add(new URL(req.url()).origin);
  });
  await seedSignedIn(page);
  await page.goto('/discover');
  const field = page.getByPlaceholder(FIELD);
  await expect(field).toBeVisible({ timeout: 15_000 });
  await shot(page, 'after-search-empty');

  await field.fill('https://myfigurecollection.net/item/1144');
  const exact = page.getByRole('region', { name: 'Exact match' });
  await expect(exact.getByText('Hatsune Miku Coreful Figure')).toBeVisible({ timeout: 15_000 });
  await shot(page, 'after-mfc-link-exact-match');
  await exact.getByRole('button', { name: 'Hatsune Miku Coreful Figure' }).click();
  const sheet = page.getByRole('group', { name: 'Add Hatsune Miku Coreful Figure' });
  // The sheet stands in the window, its title and every add button in view (not below a long page's fold).
  for (const name of ['Add to Owned', 'Add to Ordered', 'Add to Wished']) await expect(sheet.getByRole('button', { name })).toBeInViewport({ ratio: 1 });
  await expect(sheet.getByRole('heading', { name: 'Add Hatsune Miku Coreful Figure' })).toBeInViewport({ ratio: 1 });
  await shot(page, 'after-preview-sheet');
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(sheet).toHaveCount(0);

  await field.fill('https://example.com/products/abc?ref=1');
  await expect(page.getByText('Only an MFC item link can be looked up. Search by name instead.')).toBeVisible();
  await page.waitForTimeout(1_000);
  await shot(page, 'after-unknown-link');

  await field.fill('miku taito');
  await expect(page.getByRole('list', { name: 'Catalog results' }).getByText('Hatsune Miku Coreful Figure')).toBeVisible({ timeout: 15_000 });
  await shot(page, 'after-name-catalog-hits');

  const lookups = calls.filter((c) => c.path.endsWith('/GetProducts') && JSON.stringify(c.body).includes('sourceItem'));
  expect(lookups.map((c) => c.body)).toEqual([{ refs: [{ sourceItem: { site: 'mfc', nativeId: '1144' } }] }]);
  expect(calls.filter((c) => c.path.endsWith('/SearchProducts')).map((c) => (c.body as { query: string }).query)).toEqual(['miku taito']);
  expect(JSON.stringify(calls)).not.toContain('example.com');
  expect(offMachine).toEqual([]);
  expect([...origins]).toEqual([new URL(baseURL!).origin]);
});

test('a catalog that cannot answer says so; the Add sheet offers "Find or add a figure", which opens the field in focus', async ({ page, context }) => {
  test.setTimeout(90_000);
  await stubOffMachine(context);
  await coordinator(context, true);
  await seedSignedIn(page);
  await page.goto('/discover');
  const field = page.getByPlaceholder(FIELD);
  await field.fill('miku taito');
  await expect(page.getByText('Catalog search is offline right now. Your collection still works.')).toBeVisible({ timeout: 15_000 });
  await shot(page, 'after-catalog-unavailable');

  await page.goto('/');
  await page.getByRole('button', { name: /add figures/i }).first().click();
  const find = page.getByRole('button', { name: 'Find or add a figure' });
  await expect(find).toBeVisible();
  await shot(page, 'after-add-sheet');
  await find.click();
  await expect(page.getByPlaceholder(FIELD)).toBeFocused();
});
