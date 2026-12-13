import type { BrowserContext, Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { seedSignedIn, stubOffMachine } from './signedIn';

/**
 * ADD-SEARCH U2: "Create an entry" in the built app, signed in, the coordinator (same origin, /api) answered by a route.
 * The form is filled from the field, the duplicate guard lists the catalog's likely match, and Save makes the figure:
 * it shows at once in the field's local hits. The link typed into the form is stored and never fetched: no request
 * goes to its host, nor to any origin but the app's own (acceptance 8). ADD_SEARCH_SHOTS=<dir> saves each step.
 */

test.use({ viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'runs in the chromium project');
});

const SHOTS = process.env.ADD_SEARCH_SHOTS;
const FIELD = 'Name, character, maker, barcode or MFC link';
const LINK = 'https://gift-shop.example/prize/42';
const AS_OF = '2026-10-01T00:00:00.000000Z';
const text = (value: string) => ({ value, asOf: AS_OF });
const CARD = { headId: '5eed0000-0000-4000-8000-00000000a001', title: text('Hatsune Miku Coreful Figure'), manufacturer: text('Taito'), scale: text('Non-scale') };

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  await expect(page.locator('#pre-splash')).toHaveCount(0, { timeout: 15_000 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

async function coordinator(context: BrowserContext): Promise<string[]> {
  const paths: string[] = [];
  await context.route('**/api/**', async (route: Route) => {
    const url = new URL(route.request().url());
    paths.push(url.pathname);
    const json = (status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    // The store's HLC suffix is the device id: a uuid, as the coordinator enrols one.
    if (url.pathname === '/api/auth/devices') return json(201, { deviceId: '0f3a5c7e-9b1d-4f4a-8c8e-0b2d4f6a8c0e', enrolledAt: AS_OF });
    if (url.pathname === '/api/coordinator.v1.CatalogService/SearchProducts') return json(200, { products: [CARD], nextPageToken: '' });
    return json(200, {});
  });
  return paths;
}

test('creates an entry no store lists: form filled from the field, duplicate guard, shown at once, its link never fetched', async ({ page, context, baseURL }) => {
  test.setTimeout(120_000);
  const offMachine = await stubOffMachine(context);
  await coordinator(context);
  const origins = new Set<string>();
  context.on('request', (req) => {
    if (!req.url().startsWith('data:') && !req.url().startsWith('blob:')) origins.add(new URL(req.url()).origin);
  });
  await seedSignedIn(page);
  await shot(page, 'before-collection');
  await page.goto('/discover');
  const field = page.getByPlaceholder(FIELD);
  await expect(field).toBeVisible({ timeout: 15_000 });

  await field.fill('Gifted Coreful Miku');
  await expect(page.getByRole('list', { name: 'Catalog results' })).toBeVisible({ timeout: 15_000 });
  const createEntry = page.getByRole('button', { name: 'Not in the list? Create an entry' });
  await expect(createEntry).toBeVisible();
  await shot(page, 'before-search-not-in-list');

  await createEntry.click();
  const form = page.getByRole('form', { name: 'Create an entry' });
  await expect(form.getByLabel('Name')).toHaveValue('Gifted Coreful Miku');
  await form.getByLabel('Maker').fill('Taito');
  await form.getByLabel('Link 1', { exact: true }).fill(LINK);
  await expect(form.getByRole('button', { name: 'Owned' })).toHaveAttribute('aria-pressed', 'true');
  await shot(page, 'form-filled');

  await form.getByRole('button', { name: 'Next' }).click();
  const guard = page.getByRole('group', { name: 'Is it one of these?' });
  await expect(guard.getByRole('button', { name: 'Hatsune Miku Coreful Figure' })).toBeVisible({ timeout: 15_000 });
  await expect(guard.getByRole('button', { name: 'Save as a new figure' })).toBeInViewport();
  await shot(page, 'duplicate-guard');

  await guard.getByRole('button', { name: 'Save as a new figure' }).click();
  await expect(guard).toHaveCount(0);
  const local = page.getByRole('list', { name: 'Search results' });
  await expect(local.getByText('Gifted Coreful Miku')).toBeVisible({ timeout: 15_000 });
  await shot(page, 'after-created-in-search');

  await page.goto('/');
  await expect(page.getByText('Collection (1)')).toBeVisible({ timeout: 20_000 });
  await shot(page, 'after-created-in-collection-case');
  await page.getByRole('button', { name: 'Tiles, Compact' }).click();
  await expect(page.getByText('Gifted Coreful Miku').first()).toBeVisible({ timeout: 15_000 });
  await shot(page, 'after-created-in-collection-tiles');

  expect(offMachine).toEqual([]);
  expect([...origins]).toEqual([new URL(baseURL!).origin]);
});
