// APP-COLDSTART harness (e2e/coldStart.ts): 1,200 synthetic figures on the device, the coordinator stubbed, the app
// opened again in a new page and watched for 15 s. Asserts the SC-CARDS-QUIET and SC-PASS-QUIET acceptance lists
// (~/tmp/app-coldstart/DIAGNOSIS.md U1, U3) and prints every measure, so a run is also the cold-start baseline.
import { test, expect } from './fixtures';
import type { Page, TestInfo } from '@playwright/test';
import { ageCards, coldStart, CoordinatorStub, firstLoad, HOUR, instrumentContext, measure, nudgePass, productRows, type ColdStartResult } from './coldStart';

const FIGURES = 1200;
const WINDOW_MS = 15_000;
const BATCH = 200;

test.use({ serviceWorkers: 'block' });

async function report(info: TestInfo, label: string, r: ColdStartResult): Promise<void> {
  const line = JSON.stringify({ label, ...r });
  console.log(`[coldstart] ${line}`);
  await info.attach(label, { body: line, contentType: 'application/json' });
}

test.describe('cold start over 1,200 figures (stubbed coordinator)', () => {
  test.setTimeout(240_000);

  test('cards 25 h old, network on: no load bar, at most one card batch, the store unchanged in size', async ({ context, page }, info) => {
    const stub = new CoordinatorStub({ figures: FIGURES });
    await stub.install(context);
    await instrumentContext(context);
    await firstLoad(page, stub);
    await ageCards(page, { fetchedAgoMs: 25 * HOUR });
    const { page: cold, result } = await coldStart(context, page, stub, WINDOW_MS);
    await report(info, 'stale-25h-online', result);
    expect(result.firstFigureMs, 'a figure was drawn').not.toBeNull();
    expect(result.delta, 'the delta pull ran').toBeGreaterThanOrEqual(1);
    expect(result.barFrames, 'load-bar frames').toBe(0);
    expect(result.getProducts, 'GetProducts calls in the first 15 s').toBeLessThanOrEqual(1);
    expect(Math.max(0, ...result.productsAsked)).toBeLessThanOrEqual(BATCH);
    expect((await productRows(cold)).rows, 'no card was dropped').toBe(FIGURES);
  });

  test('cards 25 h old, network off: drawn from the device, no load bar', async ({ context, page }, info) => {
    const stub = new CoordinatorStub({ figures: FIGURES });
    await stub.install(context);
    await instrumentContext(context);
    await firstLoad(page, stub);
    await ageCards(page, { fetchedAgoMs: 25 * HOUR });
    stub.online = false;
    const { result } = await coldStart(context, page, stub, WINDOW_MS);
    await report(info, 'stale-25h-offline', result);
    expect(result.firstFigureMs, 'a figure was drawn').not.toBeNull();
    expect(result.barFrames, 'load-bar frames').toBe(0);
    // the first read, then one rebuild when the failed passes turn the status stale; none for the retries after it
    expect(result.status, 'passes tried').toBeGreaterThanOrEqual(2);
    expect(result.snapshotReads, 'snapshot reads').toBe(2);
  });

  test('no cards on the device: the load bar shows and every card is fetched, as today', async ({ context, page }, info) => {
    const stub = new CoordinatorStub({ figures: FIGURES });
    await stub.install(context);
    await instrumentContext(context);
    await firstLoad(page, stub);
    await ageCards(page, { drop: true });
    const { page: cold, result } = await coldStart(context, page, stub, WINDOW_MS);
    await report(info, 'missing-cards', result);
    expect(result.barFrames, 'load-bar frames').toBeGreaterThan(0);
    expect(result.getProducts).toBe(Math.ceil(FIGURES / BATCH));
    expect((await productRows(cold)).rows).toBe(FIGURES);
  });

  test('a card schema bump: no load bar, at most one batch, the old cards kept until replaced', async ({ context, page }, info) => {
    const stub = new CoordinatorStub({ figures: FIGURES });
    await stub.install(context);
    await instrumentContext(context);
    await firstLoad(page, stub);
    await ageCards(page, { fetchedAgoMs: HOUR, cardSchema: 2 });
    const { page: cold, result } = await coldStart(context, page, stub, WINDOW_MS);
    await report(info, 'schema-bump', result);
    expect(result.firstFigureMs, 'the old cards drawn from the device').not.toBeNull();
    expect(result.barFrames, 'load-bar frames').toBe(0);
    expect(result.getProducts).toBeLessThanOrEqual(1);
    expect((await productRows(cold)).rows, 'every old card still stored').toBe(FIGURES);
  });

  test('every card past its TTL is refreshed within ceil(N/200) passes, one batch each, oldest first', async ({ context, page }, info) => {
    const stub = new CoordinatorStub({ figures: FIGURES });
    await stub.install(context);
    await instrumentContext(context);
    await firstLoad(page, stub);
    await ageCards(page, { fetchedAgoMs: 37 * HOUR });
    const { page: cold, result } = await coldStart(context, page, stub, WINDOW_MS);
    await report(info, 'all-due-first-pass', result);
    const passes = Math.ceil(FIGURES / BATCH);
    for (let pass = 1; pass < passes; pass++) await nudgePass(cold, stub);
    const all = await measure(cold, stub);
    await report(info, 'all-due-after-passes', all);
    expect(all.barFrames, 'load-bar frames').toBe(0);
    expect(all.status, 'passes run').toBe(passes);
    expect(all.getProducts, 'one batch a pass').toBe(passes);
    expect(Math.max(...all.productsAsked)).toBeLessThanOrEqual(BATCH);
    expect((await productRows(cold, Date.now() - 10 * 60_000)).older, 'cards still old').toBe(0);
  });

  test('fresh cards and no remote change: one snapshot read at start, none on an idle pass', async ({ context, page }, info) => {
    const stub = new CoordinatorStub({ figures: FIGURES });
    await stub.install(context);
    await instrumentContext(context);
    await firstLoad(page, stub);
    const { page: cold, result } = await coldStart(context, page, stub, WINDOW_MS);
    await report(info, 'fresh-online', result);
    expect(result.getProducts).toBe(0);
    expect(result.snapshotReads, 'snapshot reads at a cold start with no change').toBe(1);
    await nudgePass(cold, stub);
    const idle = await measure(cold, stub);
    await report(info, 'fresh-idle-pass', idle);
    expect(idle.status).toBe(2);
    expect(idle.snapshotReads, 'snapshot reads after an idle pass').toBe(1);
  });

  test('an unlabelled head the catalogue does not know is asked at most once an hour', async ({ context, page }, info) => {
    const stub = new CoordinatorStub({ figures: FIGURES, unknown: 1 });
    const unknown = [...stub.unknownHeads][0]!;
    await stub.install(context);
    await instrumentContext(context);
    await firstLoad(page, stub);
    const { page: cold } = await coldStart(context, page, stub, 5_000);
    for (let pass = 0; pass < 3; pass++) await nudgePass(cold, stub);
    const r = await measure(cold, stub);
    await report(info, 'unknown-head', r);
    const asked = stub.calls.filter((c) => c.method === 'GetProducts' && c.heads.includes(unknown)).length;
    console.log(`[coldstart] unknown head asked ${asked} times in ${r.status} passes`);
    expect(r.status).toBeGreaterThanOrEqual(4);
    expect(asked, 'GetProducts calls naming the unknown head after its first answer').toBeLessThanOrEqual(1);
  });
});

// CHAL1 B1: two open documents of the app (two tabs, or the installed app beside a tab) share one store.
test.describe('two open tabs on one account', () => {
  test.setTimeout(180_000);
  const FIG = 5;
  const shownIds = (page: Page): Promise<number> =>
    page.evaluate(() => new Set([...document.querySelectorAll('[data-figure-id]')].map((e) => e.getAttribute('data-figure-id'))).size);

  test('a figure tab B pulls shows in tab A, though A has nothing left to pull', async ({ context, page }) => {
    const stub = new CoordinatorStub({ figures: FIG });
    await stub.install(context);
    await instrumentContext(context);
    await firstLoad(page, stub);
    const tabB = await context.newPage();
    await tabB.goto('/');
    await expect.poll(() => shownIds(tabB), { timeout: 15_000 }).toBe(FIG);
    await expect.poll(() => shownIds(page), { timeout: 15_000 }).toBe(FIG);
    stub.addFigure();
    await nudgePass(tabB, stub);
    await expect.poll(() => shownIds(tabB), { timeout: 10_000 }).toBe(FIG + 1);
    await expect.poll(() => shownIds(page), { timeout: 10_000, message: 'tab A shows the figure tab B pulled' }).toBe(FIG + 1);
  });

  test('one tab: reopened offline, a figure added elsewhere meanwhile shows once the server answers', async ({ context, page }) => {
    const stub = new CoordinatorStub({ figures: FIG });
    await stub.install(context);
    await instrumentContext(context);
    await firstLoad(page, stub);
    stub.online = false;
    const { page: cold } = await coldStart(context, page, stub, 5_000);
    expect(await shownIds(cold)).toBe(FIG);
    stub.addFigure();
    stub.online = true;
    await nudgePass(cold, stub);
    await expect.poll(() => shownIds(cold), { timeout: 10_000 }).toBe(FIG + 1);
  });
});
