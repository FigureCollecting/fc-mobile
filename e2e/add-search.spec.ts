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
/** SearchProducts' hit: another figure than the Exact match (which an earlier step adds, so it moves to the local hits). */
const CARD2 = { headId: '5eed0000-0000-4000-8000-00000000a002', title: text('Hatsune Miku Coreful Figure Wonderland'), manufacturer: text('Taito') };
const DEVICE ='0b9e1c52-0000-4000-8000-0000000000de';

/** The copies of a head on the device: its occ/{occ}/head facets in the local store. */
async function copiesOf(page: Page, head: string): Promise<number> {
  return page.evaluate(async (h) => {
    const db = await new Promise<IDBDatabase>((res, rej) => {
      const r = indexedDB.open('fc-mobile');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    try {
      const all = await new Promise<Array<{ facet_key: string }>>((res, rej) => {
        const r = db.transaction('facets').objectStore('facets').getAll();
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      return all.filter((f) => /^occ\/[^/]+\/head$/.test(f.facet_key) && JSON.stringify(f).includes(h)).length;
    } finally {
      db.close();
    }
  }, head);
}

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  await expect(page.locator('#pre-splash')).toHaveCount(0, { timeout: 15_000 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

/** The coordinator as a route: enrolment, the catalog's GetProducts and SearchProducts; every call recorded. */
async function coordinator(context: BrowserContext, searchFails = false, rows: unknown[] = [CARD2]): Promise<Array<{ path: string; body: unknown }>> {
  const calls: Array<{ path: string; body: unknown }> = [];
  await context.route('**/api/**', async (route: Route) => {
    const url = new URL(route.request().url());
    const raw = route.request().postData();
    calls.push({ path: url.pathname, body: raw === null ? null : JSON.parse(raw) });
    const json = (status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    // The device id is a UUID, as the coordinator mints it: the local store refuses to write under any other.
    if (url.pathname === '/api/auth/devices') return json(201, { deviceId: DEVICE, enrolledAt: AS_OF });
    if (url.pathname === '/api/coordinator.v1.CatalogService/GetProducts') return json(200, { products: [CARD] });
    if (url.pathname === '/api/coordinator.v1.CatalogService/SearchProducts') {
      return searchFails ? json(503, { code: 'unavailable', message: 'down' }) : json(200, { products: rows, nextPageToken: '' });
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
  // S4, acceptance 6 in a browser: one touch tap on Add to Wished, once the sheet has opened, makes exactly one copy.
  await expect(sheet).toHaveAttribute('data-armed', 'true');
  const wished = (await sheet.getByRole('button', { name: 'Add to Wished' }).boundingBox())!;
  await page.touchscreen.tap(wished.x + wished.width / 2, wished.y + wished.height / 2);
  await expect(sheet).toHaveCount(0);
  await expect.poll(() => copiesOf(page, HEAD), { timeout: 10_000 }).toBe(1);
  await expect(page.getByText('Added to Wished')).toBeVisible();

  await field.fill('https://example.com/products/abc?ref=1');
  await expect(page.getByText('Only an MFC item link can be looked up. Search by name instead.')).toBeVisible();
  await page.waitForTimeout(1_000);
  await shot(page, 'after-unknown-link');

  await field.fill('miku taito');
  await expect(page.getByRole('list', { name: 'Catalog results' }).getByText(String(CARD2.title.value))).toBeVisible({ timeout: 15_000 });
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

/**
 * B1 (challenge round 1): a double tap on a catalog row. The first tap opens the preview, whose Add to Owned comes to rest
 * under the finger; the second, at an ordinary double-tap gap, must not add a copy nobody chose. The sheet rightly takes a
 * press ARM_MS after it opened (Discover's ADD_ARM_MS), and a busy machine can press that late whatever the wait here: so
 * the page itself times the press, from the click that opens the sheet. A later one, or one that met none of the sheet's
 * Add buttons, proves nothing: it does not count and is tried again.
 */
const ARM_MS = 350;
const TRIES = 5;
const GHOST_ROWS = Array.from({ length: 30 }, (_, i) => ({ headId: `5eed0000-0000-4000-8000-${String(i).padStart(12, '0')}`, title: text(`Row ${i} Coreful`), manufacturer: text('Taito') }));

for (const gap of [120, 180, 240, 320]) {
  test(`B1: a double tap on a catalog row (${gap} ms apart) adds no copy`, async ({ page, context }) => {
    test.setTimeout(180_000);
    await stubOffMachine(context);
    await coordinator(context, false, GHOST_ROWS);
    await seedSignedIn(page);
    await page.addInitScript(() => {
      const w = window as unknown as { __taps: { clicks: number[]; presses: { at: number; under: string | null }[] } };
      w.__taps = { clicks: [], presses: [] };
      // the click before the app hears it, the press after: the time between is never shorter than the app's own
      addEventListener('click', () => w.__taps.clicks.push(performance.now()), true);
      addEventListener('pointerdown', (e) => w.__taps.presses.push({ at: performance.now(), under: (e.target as Element).closest('.add-sheet__kind')?.textContent ?? null }));
    });
    let counted = false;
    for (let n = 1; n <= TRIES && !counted; n++) {
      await page.goto('/discover');
      await page.getByPlaceholder(FIELD).fill('coreful');
      const list = page.getByRole('list', { name: 'Catalog results' });
      await list.getByRole('button', { name: 'Row 29 Coreful' }).waitFor();
      await page.getByPlaceholder(FIELD).blur();
      // Where the preview's Add to Owned rests: measured from a sheet opened and closed.
      await list.getByRole('listitem').nth(10).getByRole('button', { name: 'Add to collection' }).click();
      const sheet = page.getByRole('group', { name: /^Add Row / });
      await expect(sheet).toHaveAttribute('data-armed', 'true');
      const owned = sheet.getByRole('button', { name: 'Add to Owned' });
      await owned.click({ trial: true }); // presses nothing: waits until the button has stopped moving
      const rest = (await owned.boundingBox())!;
      await page.getByRole('button', { name: 'Close' }).click();
      await expect(sheet).toHaveCount(0);
      await page.waitForTimeout(500);
      const [x, y] = [rest.x + 40, rest.y + rest.height / 2];
      const rowUnder = await page.evaluate(([px, py]) => document.elementFromPoint(px!, py!)?.closest('li')?.textContent ?? null, [x, y]);
      expect(rowUnder, 'a catalog row lies under the point').toMatch(/Row \d+ Coreful/);
      // Every copy on the device ('' matches any head); a try that did not count may have made one.
      const before = await copiesOf(page, '');
      await page.evaluate(() => {
        const { clicks, presses } = (window as unknown as { __taps: { clicks: number[]; presses: unknown[] } }).__taps;
        clicks.length = presses.length = 0;
      });

      await page.touchscreen.tap(x, y);
      await page.waitForTimeout(gap);
      await page.touchscreen.tap(x, y);
      await page.waitForTimeout(1_500);
      const { clicks, presses } = await page.evaluate(() => (window as unknown as { __taps: { clicks: number[]; presses: { at: number; under: string | null }[] } }).__taps);
      expect(presses, 'two taps').toHaveLength(2);
      const after = presses[1]!.at - clicks[0]!;
      const made = (await copiesOf(page, '')) - before;
      counted = after < ARM_MS && presses[1]!.under !== null;
      console.log(`B1 gap=${gap} ms, try ${n} ${counted ? 'counts' : 'does not count'}: pressed ${Math.round(after)} ms after the first tap's click, on ${presses[1]!.under ?? 'none of the Add buttons'}; copies made: ${made}`);
      if (counted) expect(made).toBe(0);
    }
    expect(counted, `one of ${TRIES} tries pressed an Add button within ${ARM_MS} ms`).toBe(true);
  });
}
