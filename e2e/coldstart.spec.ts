// APP-COLDSTART harness (e2e/coldStart.ts): 1,200 synthetic figures on the device, the coordinator stubbed, the app
// opened again in a new page and watched for 15 s. Asserts the SC-CARDS-QUIET and SC-PASS-QUIET acceptance lists
// (~/tmp/app-coldstart/DIAGNOSIS.md U1, U3) and prints every measure, so a run is also the cold-start baseline.
import { test, expect } from './fixtures';
import type { BrowserContext, Page, TestInfo } from '@playwright/test';
import {
  ageCards,
  ageSyncRecord,
  coldStart,
  CoordinatorStub,
  drawnImages,
  firstLoad,
  foreignSyncRecord,
  headOf,
  HOUR,
  imageMeasure,
  imagesSettled,
  instrumentContext,
  measure,
  nudgePass,
  productRows,
  withheldState,
  type ColdStartResult,
} from './coldStart';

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

// IMG-FRESH-PERSIST (~/tmp/img-list-version/PLAN.md U2a): the kept images of a cold start. The stub serves 13 images a figure
// in image-row pages, so the first load keeps each figure's primary and its mask, as the app does in production.
test.describe('kept images at a cold start (IMG-FRESH-PERSIST)', () => {
  test.setTimeout(300_000);
  const IMAGES = 13;
  const MIN = 60_000;
  /** A first load that also completed its image sync, measured from here on. */
  const loaded = async (context: BrowserContext, page: Page, figures: number) => {
    const stub = new CoordinatorStub({ figures, images: IMAGES });
    await stub.install(context);
    await instrumentContext(context);
    await firstLoad(page, stub);
    // the case view syncs again as the cards arrive (its kept figures change): settled once no list call or fetch for 8 s
    await imagesSettled(page, stub, 8_000);
    return stub;
  };
  /** The record aged past the window, once the first load's last sync has written it (none at a base without records). */
  const agedPastWindow = async (page: Page): Promise<boolean> => {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      if (await ageSyncRecord(page, 11 * MIN)) return true;
      await page.waitForTimeout(250);
    }
    return false;
  };
  const imageLine = async (info: TestInfo, label: string, page: Page, stub: CoordinatorStub, r: ColdStartResult) => {
    const line = JSON.stringify({ label, getProductImages: r.getProductImages, imageHeads: r.imageHeads, responseBytes: stub.bytes.GetProductImages ?? 0, imageFetches: stub.fetched.length, firstFigureMs: r.firstFigureMs, drawn: await drawnImages(page), img: await imageMeasure(page) });
    console.log(`[coldstart] ${line}`);
    await info.attach(label, { body: line, contentType: 'application/json' });
  };

  test('S1 inside the window of a completed sync: no GetProductImages in 15 s, pictures drawn from the kept bytes', async ({ context, page }, info) => {
    const stub = await loaded(context, page, FIGURES);
    const { page: cold, result } = await coldStart(context, page, stub, WINDOW_MS);
    await imageLine(info, 'S1-fresh-in-window', cold, stub, result);
    expect(result.firstFigureMs, 'a figure was drawn').not.toBeNull();
    expect(await drawnImages(cold), 'pictures drawn from the kept bytes').toBeGreaterThan(0);
    expect(result.getProductImages, 'GetProductImages in the first 15 s').toBe(0);
  });

  test('S2 past the window, nothing changed: one quiet sync, no list written, told quiet, no other answer re-read', async ({ context, page }, info) => {
    const stub = await loaded(context, page, FIGURES);
    const full = stub.count('GetProductImages');
    const fullBytes = stub.bytes.GetProductImages ?? 0;
    console.log(`[coldstart] S2 first load: GetProductImages ${full}, response bytes ${fullBytes}, record aged ${await agedPastWindow(page)}`);
    const { page: cold, result } = await coldStart(context, page, stub, WINDOW_MS);
    await imagesSettled(cold, stub);
    const after = await measure(cold, stub);
    await imageLine(info, 'S2-past-window', cold, stub, after);
    expect(result.firstFigureMs, 'a figure was drawn').not.toBeNull();
    expect(after.getProductImages, 'one sync: its pages').toBeGreaterThan(0);
    expect(after.getProductImages, 'one sync, not two').toBeLessThanOrEqual(full);
    const img = await imageMeasure(cold);
    expect(img.puts['fc-image-lists-v1'] ?? 0, 'kept lists written by a sync that changed nothing').toBe(0);
    expect(img.posts, 'what the sync told the other documents').toEqual({ quiet: 1 });
    expect(stub.fetched.length, 'image bytes fetched again').toBe(0);
  });

  test('S3 a record dated ahead of the clock (the clock stepped back): due, one sync', async ({ context, page }, info) => {
    const stub = await loaded(context, page, 60);
    await ageSyncRecord(page, -5 * MIN);
    const { page: cold, result } = await coldStart(context, page, stub, 10_000);
    await imageLine(info, 'S3-clock-back', cold, stub, result);
    expect(result.getProductImages).toBeGreaterThan(0);
  });

  test('S4 another account\'s record left behind: ignored, one sync', async ({ context, page }, info) => {
    const stub = await loaded(context, page, 60);
    await foreignSyncRecord(page);
    const { page: cold, result } = await coldStart(context, page, stub, 10_000);
    await imageLine(info, 'S4-foreign-sub', cold, stub, result);
    expect(result.getProductImages).toBeGreaterThan(0);
  });

  test('S6 a sync that withholds an image records and tells it; a cold start inside the window after it never draws it', async ({ context, page }, info) => {
    const stub = await loaded(context, page, 60);
    const gone = stub.withhold(headOf(0), 0);
    await agedPastWindow(page);
    const { page: synced } = await coldStart(context, page, stub, 5_000);
    await imagesSettled(synced, stub);
    const told = await imageMeasure(synced);
    expect(told.posts, 'a sync that withheld something is told as synced').toEqual({ synced: 1 });
    // this page drew the image before its sync withheld it: what counts is that it is not drawn once the withhold landed
    await expect.poll(async () => (await withheldState(synced, gone)).recorded, { timeout: 10_000 }).toBe(true);
    await expect.poll(async () => withheldState(synced, gone), { timeout: 10_000, message: 'after the withhold landed' }).toEqual({ recorded: true, listed: false, drawn: false });
    const { page: cold, result } = await coldStart(context, synced, stub, 10_000);
    await imageLine(info, 'S6-withheld-then-cold', cold, stub, result);
    expect(result.getProductImages, 'inside the window: no sync').toBe(0);
    // a start after the withhold landed never draws it (checked at the end of its window)
    expect(await withheldState(cold, gone)).toEqual({ recorded: true, listed: false, drawn: false });
  });

  test('S7 two tabs: a tab opened after another\'s sync skips its own; a third tab\'s quiet sync makes neither read its answer again', async ({ context, page }, info) => {
    const stub = await loaded(context, page, 60);
    stub.mark();
    const tabB = await context.newPage();
    await tabB.goto('/');
    await expect.poll(() => drawnImages(tabB), { timeout: 15_000 }).toBeGreaterThan(0);
    await tabB.waitForTimeout(5_000);
    expect(stub.count('GetProductImages'), 'tab B, opened inside the window').toBe(0);
    await agedPastWindow(tabB);
    const [aBefore, bBefore] = [await imageMeasure(page), await imageMeasure(tabB)];
    const tabC = await context.newPage();
    await tabC.goto('/');
    await imagesSettled(tabC, stub);
    await tabC.waitForTimeout(2_000);
    const [aAfter, bAfter, c] = [await imageMeasure(page), await imageMeasure(tabB), await imageMeasure(tabC)];
    await info.attach('S7-two-tabs', { body: JSON.stringify({ aBefore, aAfter, bBefore, bAfter, c, calls: stub.count('GetProductImages') }), contentType: 'application/json' });
    console.log(`[coldstart] ${JSON.stringify({ label: 'S7-two-tabs', aBefore, aAfter, bBefore, bAfter, c, calls: stub.count('GetProductImages') })}`);
    expect(c.posts).toEqual({ quiet: 1 });
    expect(aAfter.opens['fc-image-lists-v1'] ?? 0, 'tab A read its kept lists again').toBe(aBefore.opens['fc-image-lists-v1'] ?? 0);
    expect(bAfter.opens['fc-image-lists-v1'] ?? 0, 'tab B read its kept lists again').toBe(bBefore.opens['fc-image-lists-v1'] ?? 0);
  });

  test('S8 offline at the start: drawn from the kept bytes; once the server answers, a fresh record asks nothing and an old one syncs once', async ({ context, page }, info) => {
    const stub = await loaded(context, page, 60);
    stub.online = false;
    const { page: cold, result } = await coldStart(context, page, stub, 5_000);
    expect(result.firstFigureMs).not.toBeNull();
    expect(await drawnImages(cold)).toBeGreaterThan(0);
    stub.online = true;
    await nudgePass(cold, stub, 4_000);
    const fresh = await measure(cold, stub);
    await imageLine(info, 'S8-offline-fresh', cold, stub, fresh);
    expect(fresh.getProductImages, 'a fresh record, the server reached').toBe(0);
    await ageSyncRecord(cold, 3 * HOUR);
    stub.online = false;
    const { page: old } = await coldStart(context, cold, stub, 5_000);
    expect(await drawnImages(old)).toBeGreaterThan(0);
    stub.online = true;
    await nudgePass(old, stub, 2_000);
    await imagesSettled(old, stub);
    const stale = await measure(old, stub);
    await imageLine(info, 'S8-offline-old', old, stub, stale);
    expect(stale.getProductImages, 'an old record, the server reached: one sync').toBeGreaterThan(0);
  });
});
