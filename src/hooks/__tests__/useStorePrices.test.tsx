// PRC-1: a figure's store prices. One Compare for its head, one for each of its barcodes (at most four, each once): the
// heads a barcode names other than this figure's go to "same barcode, not yet linked", never into its own stores. Online
// only, held in memory only: nothing a Compare answers is written to IndexedDB, localStorage or the Cache Storage.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/preact';
import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { CompareResponseSchema } from '@figurecollecting/fc-api-contract';
import { BARCODES_MAX, STORES_TIMEOUT_MS, StorePricesError, gatherStorePrices, useStorePrices, type CompareAsk } from '../useStorePrices';
import { useOnlineStatus } from '../useOnlineStatus';
import { localRig, queryWrapper } from '../../local/__tests__/localHarness';
import { localSession } from '../../local/session';
import { setFixtureMode } from '../../dev-fixtures/fixtures';
import { FX_EDITION, FX_GTIN, FX_HEAD, FX_LOSER, FX_OTHER_HEAD, STORE_FIXTURES, head, result, store } from '../../dev-fixtures/storeFixtures';
import { fakeCaches, type FakeCaches } from '../../test/fakeCaches';
import type { ComponentChildren } from 'preact';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appQueryClient } from '../../queryClient';
import { App, AppQueryProvider } from '../../app';

const answer = (json: string, redacted: string[] = []) => ({ json, redacted });
const askFrom = (byHead: string, byGtin: Record<string, string> = {}): CompareAsk & ReturnType<typeof vi.fn> =>
  vi.fn(async (seed: { case: 'headId' | 'gtin14'; value: string }) => {
    if (seed.case === 'headId') return answer(byHead);
    const j = byGtin[seed.value];
    if (j === undefined) return answer(JSON.stringify(result([])));
    return answer(j);
  }) as never;
const otherHead = (id: string) => head(id, [store('surugaya', 'JPY', [])]);
const setOnline = (on: boolean) =>
  act(() => {
    window.dispatchEvent(new Event(on ? 'online' : 'offline'));
  });

describe('gatherStorePrices', () => {
  it('asks once by head; with no barcodes that is all', async () => {
    const ask = askFrom(STORE_FIXTURES.threeStores.byHead);
    const got = await gatherStorePrices(ask, FX_HEAD, []);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask).toHaveBeenCalledWith({ case: 'headId', value: FX_HEAD });
    expect(got.own.map((h) => h.id)).toEqual([FX_HEAD]);
    expect(got.own[0]!.stores).toHaveLength(4);
    expect(got).toMatchObject({ sameBarcode: [], barcodes: { checked: 0, total: 0, failed: false }, redacted: false, skipped: 0 });
  });

  it('a barcode\'s other heads go to the same-barcode group; this figure\'s own head is not repeated there', async () => {
    const f = STORE_FIXTURES.sameBarcode;
    const ask = askFrom(f.byHead, f.byGtin);
    const got = await gatherStorePrices(ask, FX_HEAD, f.gtins);
    expect(ask).toHaveBeenCalledWith({ case: 'gtin14', value: FX_GTIN });
    expect(got.own.map((h) => h.id)).toEqual([FX_HEAD]);
    expect(got.own[0]!.stores.map((s) => s.source)).toEqual(['hobbysearch']);
    expect(got.sameBarcode.map((h) => [h.id, h.stores.map((s) => s.source)])).toEqual([[FX_OTHER_HEAD, ['surugaya']]]);
    expect(got.barcodes).toEqual({ checked: 1, total: 1, failed: false });
  });

  it('a local head merged into another: the answer names the survivor, and a barcode naming the survivor is not "another figure"', async () => {
    const byHead = JSON.stringify(result([head(FX_HEAD, [store('amiami', 'JPY', [])])], { headId: FX_LOSER }));
    const byGtin = { [FX_GTIN]: JSON.stringify(result([head(FX_HEAD, []), head(FX_LOSER, [])], { gtin14: FX_GTIN })) };
    const got = await gatherStorePrices(askFrom(byHead, byGtin), FX_LOSER, [FX_GTIN]);
    expect(got.own.map((h) => h.id)).toEqual([FX_HEAD]);
    expect(got.sameBarcode).toEqual([]);
  });

  it('a barcode that names one of this figure\'s own editions (edition_of is not a redirect) does not draw it again as "not yet linked"', async () => {
    const edition = { productId: FX_EDITION, editionLabel: 'Limited', productIds: [FX_EDITION], editionAmbiguous: false, perStore: [store('hlj', 'JPY', [])] };
    const byHead = JSON.stringify(result([head(FX_HEAD, [store('amiami', 'JPY', [])], [edition])]));
    const byGtin = { [FX_GTIN]: JSON.stringify(result([head(FX_EDITION, [store('hlj', 'JPY', [])]), otherHead(FX_OTHER_HEAD)], { gtin14: FX_GTIN })) };
    const got = await gatherStorePrices(askFrom(byHead, byGtin), FX_HEAD, [FX_GTIN]);
    expect(got.own[0]!.editions.map((e) => e.id)).toEqual([FX_EDITION]);
    expect(got.sameBarcode.map((h) => h.id)).toEqual([FX_OTHER_HEAD]);
  });

  it('at most four barcodes, each asked once, and a head two barcodes name is shown once', async () => {
    const gtins = ['1', '2', '2', '3', '4', '5'].map((d) => d.padStart(14, '0'));
    const byGtin = Object.fromEntries(gtins.map((g) => [g, JSON.stringify(result([otherHead(FX_OTHER_HEAD), otherHead(`other-${g}`)]))]));
    const ask = askFrom(JSON.stringify(result([head(FX_HEAD, [])])), byGtin);
    const got = await gatherStorePrices(ask, FX_HEAD, gtins);
    expect(BARCODES_MAX).toBe(4);
    expect(ask.mock.calls.filter(([s]) => s.case === 'gtin14').map(([s]) => s.value)).toEqual(gtins.slice(0, 1).concat(gtins.slice(1, 2), gtins.slice(3, 5)));
    expect(got.sameBarcode.map((h) => h.id)).toEqual([FX_OTHER_HEAD, ...[gtins[0], gtins[1], gtins[3], gtins[4]].map((g) => `other-${g}`)]);
    expect(got.barcodes).toEqual({ checked: 4, total: 5, failed: false });
  });

  it('redacted when either the lifted coverage or the blob says so', async () => {
    const plain = JSON.stringify(result([head(FX_HEAD, [])]));
    expect((await gatherStorePrices(vi.fn(async () => answer(plain, ['inventory_levels'])), FX_HEAD, [])).redacted).toBe(true);
    expect((await gatherStorePrices(askFrom(STORE_FIXTURES.redacted.byHead), FX_HEAD, [])).redacted).toBe(true);
    expect((await gatherStorePrices(askFrom(plain), FX_HEAD, [])).redacted).toBe(false);
  });

  it('a barcode ask that fails leaves this figure\'s stores and says the barcode check did not finish', async () => {
    const ask = vi.fn(async (seed: { case: string; value: string }) => {
      if (seed.case === 'gtin14') throw new ConnectError('down', Code.Unavailable);
      return answer(STORE_FIXTURES.threeStores.byHead);
    });
    const got = await gatherStorePrices(ask, FX_HEAD, [FX_GTIN]);
    expect(got.own[0]!.stores).toHaveLength(4);
    expect(got.barcodes).toEqual({ checked: 0, total: 1, failed: true });
  });

  it('an unreadable barcode answer is a failed barcode check too; skipped pieces are summed', async () => {
    const withJunk = JSON.stringify(result([head(FX_HEAD, [store('amiami', 'JPY', ['junk'])])]));
    const got = await gatherStorePrices(askFrom(withJunk, { [FX_GTIN]: '{' }), FX_HEAD, [FX_GTIN]);
    expect(got.barcodes.failed).toBe(true);
    expect(got.skipped).toBe(1);
  });

  it('the head ask failing is the answer: unreachable, too slow, unreadable or failed', async () => {
    const failWith = (e: unknown) => gatherStorePrices(vi.fn(async () => Promise.reject(e)), FX_HEAD, []);
    await expect(failWith(new ConnectError('x', Code.Unavailable))).rejects.toMatchObject({ reason: 'unreachable' });
    await expect(failWith(new ConnectError('x', Code.DeadlineExceeded))).rejects.toMatchObject({ reason: 'timeout' });
    await expect(failWith(new ConnectError('x', Code.Internal))).rejects.toMatchObject({ reason: 'failed' });
    await expect(failWith(new TypeError('Failed to fetch'))).rejects.toMatchObject({ reason: 'failed' });
    await expect(gatherStorePrices(askFrom(STORE_FIXTURES.malformed.byHead), FX_HEAD, [])).rejects.toMatchObject({ reason: 'unreadable' });
    await expect(failWith(new ConnectError('x', Code.Unavailable))).rejects.toBeInstanceOf(StorePricesError);
  });
});

describe('useStorePrices', () => {
  let storage: FakeCaches;
  beforeEach(() => {
    storage = fakeCaches();
    vi.stubGlobal('caches', storage);
    renderHook(() => useOnlineStatus());
  });
  afterEach(() => {
    setOnline(true);
    vi.unstubAllGlobals();
    localSession.value = undefined;
    setFixtureMode(false);
    window.history.pushState({}, '', '/');
  });

  it('asks the coordinator\'s Compare with the clock and a 15 s limit, and answers the figure\'s stores', async () => {
    const r = await localRig();
    r.clients.compare.mockImplementation(async () => create(CompareResponseSchema, { resultJson: STORE_FIXTURES.threeStores.byHead }));
    const { result: h } = renderHook(() => useStorePrices(FX_HEAD, []), { wrapper: queryWrapper() });
    await waitFor(() => expect(h.current.data).toBeDefined());
    expect(h.current.data!.own[0]!.stores).toHaveLength(4);
    expect(STORES_TIMEOUT_MS).toBe(15_000);
    expect(r.clients.compare).toHaveBeenCalledWith({ seed: { case: 'headId', value: FX_HEAD }, nowIso: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/) }, { signal: expect.any(AbortSignal), timeoutMs: STORES_TIMEOUT_MS });
  });

  it('reads the lifted coverage when the response carries it', async () => {
    const r = await localRig();
    r.clients.compare.mockImplementation(async () => create(CompareResponseSchema, { resultJson: JSON.stringify(result([head(FX_HEAD, [])])), coverage: { redacted: ['inventory_levels'], semanticsRev: 'x' } }));
    const { result: h } = renderHook(() => useStorePrices(FX_HEAD, []), { wrapper: queryWrapper() });
    await waitFor(() => expect(h.current.data).toBeDefined());
    expect(h.current.data!.redacted).toBe(true);
  });

  it('offline: asks nothing and says so', async () => {
    const r = await localRig();
    setOnline(false);
    const { result: h } = renderHook(() => useStorePrices(FX_HEAD, []), { wrapper: queryWrapper() });
    expect(h.current.offline).toBe(true);
    expect(h.current.fetchStatus).toBe('idle');
    expect(r.clients.compare).not.toHaveBeenCalled();
  });

  it('no head (a figure with no local item) or no session: asks nothing', async () => {
    const { result: h } = renderHook(() => useStorePrices(undefined, []), { wrapper: queryWrapper() });
    expect(h.current.fetchStatus).toBe('idle');
    expect(h.current.offline).toBe(false);
    const { result: h2 } = renderHook(() => useStorePrices(FX_HEAD, []), { wrapper: queryWrapper() });
    expect(h2.current.fetchStatus).toBe('idle');
  });

  it('an answer that cannot be read is an error the section can name', async () => {
    const r = await localRig();
    r.clients.compare.mockImplementation(async () => create(CompareResponseSchema, { resultJson: 'not json' }));
    const { result: h } = renderHook(() => useStorePrices(FX_HEAD, []), { wrapper: queryWrapper() });
    await waitFor(() => expect(h.current.error).toBeInstanceOf(StorePricesError));
    expect((h.current.error as StorePricesError).reason).toBe('unreadable');
  });

  it('the fixtures (?fxstores=<case>) answer without a session, through the same gathering', async () => {
    setFixtureMode(true);
    window.history.pushState({}, '', '/?fxstores=sameBarcode');
    const { result: h } = renderHook(() => useStorePrices('fx-anything', []), { wrapper: queryWrapper() });
    await waitFor(() => expect(h.current.data).toBeDefined());
    expect(h.current.data!.own.map((x) => x.id)).toEqual([FX_HEAD]);
    expect(h.current.data!.sameBarcode.map((x) => x.id)).toEqual([FX_OTHER_HEAD]);
  });

  it('fixture mode with no ?fxstores case asks nothing', async () => {
    setFixtureMode(true);
    const { result: h } = renderHook(() => useStorePrices('fx-anything', []), { wrapper: queryWrapper() });
    expect(h.current.fetchStatus).toBe('idle');
  });

  it('keeps nothing it was answered on the device: no IndexedDB database, no storage key, no cache', async () => {
    const r = await localRig();
    r.clients.compare.mockImplementation(async () => create(CompareResponseSchema, { resultJson: STORE_FIXTURES.entitled.byHead, coverage: { semanticsRev: 'x' } }));
    const dbsBefore = (await indexedDB.databases()).map((d) => d.name).sort();
    const local = { ...localStorage };
    const session = { ...sessionStorage };
    // the app's own query wiring (app.tsx renders this provider), so a persister wired there or on the client turns this red
    const wrapper = ({ children }: { children: ComponentChildren }) => <AppQueryProvider>{children}</AppQueryProvider>;
    const { result: h } = renderHook(() => useStorePrices(FX_HEAD, []), { wrapper });
    await waitFor(() => expect(h.current.data).toBeDefined());
    expect(appQueryClient.getQueryCache().findAll({ queryKey: ['online', 'stores', FX_HEAD] })).toHaveLength(1);
    await new Promise((ok) => setTimeout(ok, 50));
    expect((await indexedDB.databases()).map((d) => d.name).sort()).toEqual(dbsBefore);
    expect({ ...localStorage }).toEqual(local);
    expect({ ...sessionStorage }).toEqual(session);
    expect(await storage.keys()).toEqual([]);
    // and the local store's own databases hold no trace of the answer
    for (const { name } of await indexedDB.databases()) {
      const dump = await dumpDb(name!);
      expect(dump, name).not.toContain('stockOnHand');
      expect(dump, name).not.toContain('12800');
    }
    appQueryClient.clear();
  });
});

describe('the app\'s query wiring holds answers in memory only', () => {
  it('App renders everything inside AppQueryProvider (the provider the storage test above runs under)', () => {
    expect((App() as { type: unknown }).type).toBe(AppQueryProvider);
  });

  it('no app source wires a query persister or dehydrates the cache', () => {
    const PERSIST = /query-persist|persistQueryClient|PersistQueryClientProvider|StoragePersister|\bdehydrate\s*\(/;
    const src = join(import.meta.dirname, '../..');
    const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => /\.(ts|tsx)$/.test(f) && !/(__tests__|\.test\.|\.spec\.)/.test(f));
    expect(files.length).toBeGreaterThan(50);
    expect(files.filter((f) => PERSIST.test(readFileSync(join(src, f), 'utf8')))).toEqual([]);
  });
});

/** Every value in every object store of one IndexedDB database, as one JSON text. */
async function dumpDb(name: string): Promise<string> {
  const db = await new Promise<IDBDatabase>((ok, fail) => {
    const req = indexedDB.open(name);
    req.onsuccess = () => ok(req.result);
    req.onerror = () => fail(req.error);
  });
  const out: unknown[] = [];
  for (const store of Array.from(db.objectStoreNames)) {
    out.push(
      await new Promise((ok, fail) => {
        const req = db.transaction(store, 'readonly').objectStore(store).getAll();
        req.onsuccess = () => ok(req.result);
        req.onerror = () => fail(req.error);
      }),
    );
  }
  db.close();
  return JSON.stringify(out);
}
