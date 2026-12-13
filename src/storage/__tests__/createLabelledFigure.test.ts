import { afterEach, describe, expect, it, vi } from 'vitest';
import { occFacetKey, ufFacetKey, type SyncEvent } from '@figurecollecting/fc-api-contract';
import { IntentError, type UserStore } from '../userStore';
import { labelHeadId } from '../labelledFigure';
import { buildFigures } from '../../local/figures';
import { NgramIndex } from '../../local/search/ngram';
import { shownCopies } from '../../sync/occurrences';
import { PushOutcome, T0, appliedAll, freshDb, openStore, result, status } from '../../sync/__tests__/harness';

const LABEL = { name: 'Hatsune Miku Coreful', maker: 'Taito', scale: 'Non-scale' };
const LINK = { url: 'https://shop.example/item/1' };

async function fresh() {
  const { db } = await freshDb();
  const store = await openStore(db);
  return { db, store };
}

const payloadOf = async (store: UserStore, key: string) => {
  const rec = await store.getFacet(key);
  return rec?.value?.op === 'upsert' ? (JSON.parse(rec.value.payload) as Record<string, unknown>) : null;
};

const figuresOf = async (store: UserStore) => buildFigures({ sub: store.sub, facets: await store.listFacets(), products: await store.listProducts(), stale: true });

/** One Push round: the batch the store sends, answered by `answer`. */
async function push(store: UserStore, answer: (events: SyncEvent[]) => { results: ReturnType<typeof result>[] }) {
  await store.onStatus(status(T0), 0);
  const next = await store.nextBatch();
  if (next.kind !== 'send') throw new Error(`expected a batch, got ${next.kind}`);
  await store.recordPush(next.batch.clientId, answer(next.batch.request.events));
  return next.batch.request.events;
}

afterEach(() => vi.restoreAllMocks());

describe('createLabelledFigure: one write of a figure no store lists', () => {
  it('writes label, refs, head and status as ONE outbox group under a minted v5 head', async () => {
    const { store } = await fresh();
    const { headId, occId } = await store.createLabelledFigure({ label: LABEL, refs: [LINK.url], status: 'owned', draftId: 'd1' });
    expect(headId).toBe(await labelHeadId('user-a', LABEL));
    const entries = await store.listOutbox();
    expect(entries.map((e) => e.facet_key)).toEqual([ufFacetKey(headId, 'label'), ufFacetKey(headId, 'refs'), occFacetKey(occId, 'head'), occFacetKey(occId, 'status')]);
    expect(new Set(entries.map((e) => e.group))).toEqual(new Set([entries[0]!.id]));
    expect(await payloadOf(store, ufFacetKey(headId, 'label'))).toMatchObject({ ...LABEL, tz: 'America/Chicago' });
    expect(await payloadOf(store, ufFacetKey(headId, 'refs'))).toMatchObject({ links: [LINK] });
    expect(await payloadOf(store, occFacetKey(occId, 'head'))).toMatchObject({ head_id: headId });
    expect(await payloadOf(store, occFacetKey(occId, 'status'))).toMatchObject({ status: 'owned' });
  });

  it('writes no refs facet without links, and a note when one is given', async () => {
    const { store } = await fresh();
    const { headId } = await store.createLabelledFigure({ label: { name: 'Gift' }, status: 'wished', note: 'Barcode 4580416940986', draftId: 'd1' });
    expect((await store.listOutbox()).map((e) => e.facet_key)).toEqual([ufFacetKey(headId, 'label'), ufFacetKey(headId, 'note'), expect.stringMatching(/\/head$/), expect.stringMatching(/\/status$/)]);
    expect(await payloadOf(store, ufFacetKey(headId, 'note'))).toMatchObject({ note: 'Barcode 4580416940986' });
  });

  it('adds a new note under the one the figure has, and leaves a note it already holds alone', async () => {
    const { store } = await fresh();
    const { headId } = await store.createLabelledFigure({ label: LABEL, status: 'owned', note: 'Barcode 4580416940986', draftId: 'd1' });
    await store.createLabelledFigure({ label: LABEL, status: 'owned', note: 'Gift from Ken', draftId: 'd2' });
    expect(await payloadOf(store, ufFacetKey(headId, 'note'))).toMatchObject({ note: 'Barcode 4580416940986\nGift from Ken' });
    const before = (await store.listOutbox()).length;
    await store.createLabelledFigure({ label: LABEL, status: 'owned', note: 'Gift from Ken', draftId: 'd3' });
    expect((await store.listOutbox()).slice(before).map((e) => e.facet_key.split('/').pop())).toEqual(['label', 'head', 'status']);
    await expect(store.createLabelledFigure({ label: LABEL, status: 'owned', note: 'n'.repeat(10_000), draftId: 'd4' })).rejects.toMatchObject({ code: 'invalid_entry' });
  });

  it('replays idempotently: the same form again writes nothing and names the same head and copy', async () => {
    const { store } = await fresh();
    const first = await store.createLabelledFigure({ label: LABEL, refs: [LINK.url], status: 'owned', draftId: 'd1' });
    const again = await store.createLabelledFigure({ label: { ...LABEL, name: ' hatsune miku coreful ' }, refs: [LINK.url], status: 'owned', draftId: 'd1' });
    expect(again).toEqual({ ...first, created: false });
    expect(first.created).toBe(true);
    expect(await store.listOutbox()).toHaveLength(4);
    expect(shownCopies(await store.getView())).toHaveLength(1);
  });

  it('a second form for the same figure adds a second copy under the same head, keeping the links it had', async () => {
    const { store } = await fresh();
    const first = await store.createLabelledFigure({ label: LABEL, refs: [LINK.url], status: 'owned', draftId: 'd1' });
    const second = await store.createLabelledFigure({ label: LABEL, refs: ['https://other.example/', LINK.url], status: 'wished', draftId: 'd2' });
    expect(second.headId).toBe(first.headId);
    expect(second.occId).not.toBe(first.occId);
    expect(await payloadOf(store, ufFacetKey(first.headId, 'refs'))).toMatchObject({ links: [LINK, { url: 'https://other.example/' }] });
    expect(shownCopies(await store.getView()).map((c) => [c.head_id, c.status])).toEqual(
      expect.arrayContaining([
        [first.headId, 'owned'],
        [first.headId, 'wished'],
      ]),
    );
  });

  it.each([
    ['an empty name', { label: { name: '  ' } }],
    ['a 201-code-point name', { label: { name: '😀'.repeat(201) } }],
    ['11 links', { label: LABEL, refs: Array.from({ length: 11 }, (_, i) => `https://e.example/${i}`) }],
    ['a script link', { label: LABEL, refs: ['javascript:alert(1)'] }],
  ])('refuses %s and writes nothing', async (_, input) => {
    const { store } = await fresh();
    const err = await store.createLabelledFigure({ status: 'owned', draftId: 'd1', ...input }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IntentError);
    expect(err).toMatchObject({ code: 'invalid_entry' });
    expect(await store.listOutbox()).toEqual([]);
    expect(await store.listFacets()).toEqual([]);
  });

  it('refuses links that would take the figure past 10, writing nothing', async () => {
    const { store } = await fresh();
    const nine = Array.from({ length: 9 }, (_, i) => `https://e.example/${i}`);
    await store.createLabelledFigure({ label: LABEL, refs: nine, status: 'owned', draftId: 'd1' });
    const before = await store.listOutbox();
    await expect(store.createLabelledFigure({ label: LABEL, refs: ['https://x.example/', 'https://y.example/'], status: 'owned', draftId: 'd2' })).rejects.toMatchObject({ code: 'invalid_entry' });
    expect(await store.listOutbox()).toEqual(before);
  });

  it('shows in the collection and in local search at once, with no network', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const { store } = await fresh();
    const { headId } = await store.createLabelledFigure({ label: { ...LABEL, series: 'Vocaloid', edition: 'Winter ver' }, refs: [LINK.url], status: 'ordered', draftId: 'd1' });
    const [figure] = await figuresOf(store);
    expect(figure).toMatchObject({ name: 'Hatsune Miku Coreful (Winter ver)', manufacturer: 'Taito', scale: 'Non-scale', origin: 'Vocaloid' });
    expect(figure!.local).toMatchObject({ headId, kind: 'ordered' });
    const index = NgramIndex.build([{ id: figure!._id, fields: [figure!.name, figure!.manufacturer] }]);
    expect(index.search('miku taito')).toEqual([figure!._id]);
    // The link is kept, never fetched.
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('syncs whole and survives a reinstall through the pull path', async () => {
    const { store } = await fresh();
    const { headId } = await store.createLabelledFigure({ label: LABEL, refs: [LINK.url], status: 'owned', draftId: 'd1' });
    const sent = await push(store, appliedAll);
    expect(sent.map((e) => e.facetKey)).toHaveLength(4);
    expect((await store.listOutbox()).every((e) => e.state === 'APPLIED')).toBe(true);

    // A reinstall: an empty replica on a new database, replayed from the server's feed.
    const { db } = await freshDb();
    const reinstalled = await openStore(db);
    await reinstalled.replaceReplica(sent.map((e) => ({ ...e })), 'cursor-1');
    const [figure] = await figuresOf(reinstalled);
    expect(figure).toMatchObject({ name: LABEL.name, manufacturer: 'Taito' });
    expect(figure!.local.headId).toBe(headId);
    expect(await payloadOf(reinstalled, ufFacetKey(headId, 'refs'))).toMatchObject({ links: [LINK] });
  });

  it('a rejected label surfaces as a rejected edit and leaves no half-written copy', async () => {
    const { store } = await fresh();
    const { headId, occId } = await store.createLabelledFigure({ label: LABEL, refs: [LINK.url], status: 'owned', draftId: 'd1' });
    await push(store, (events) => ({
      results: events.map((e) =>
        e.facetKey.startsWith('uf/') ? result(e.facetKey, PushOutcome.REJECTED, undefined, "facet_key_not_user_owned: not one of rule 6's user-owned key forms") : result(e.facetKey, PushOutcome.APPLIED, e),
      ),
    }));
    const outbox = await store.listOutbox();
    expect(outbox.find((e) => e.facet_key === ufFacetKey(headId, 'label'))).toMatchObject({ state: 'REJECTED', reason: expect.stringMatching(/^facet_key_not_user_owned/) });
    // The copy that did land is withdrawn at once (soft: its status tombstoned, queued in a group of its own).
    expect(shownCopies(await store.getView())).toEqual([]);
    expect(await figuresOf(store)).toEqual([]);
    const withdraw = outbox.filter((e) => e.state === 'PENDING');
    expect(withdraw.map((e) => [e.facet_key, e.op])).toEqual([[occFacetKey(occId, 'status'), 'delete']]);
  });

  it('withdraws nothing when the copy was rejected too, or the label is only owed a re-mint', async () => {
    const { store } = await fresh();
    await store.createLabelledFigure({ label: LABEL, status: 'owned', draftId: 'd1' });
    await push(store, (events) => ({ results: events.map((e) => result(e.facetKey, PushOutcome.REJECTED, undefined, 'device_mismatch: x')) }));
    expect((await store.listOutbox()).filter((e) => e.state === 'PENDING')).toEqual([]);

    const other = (await fresh()).store;
    await other.createLabelledFigure({ label: LABEL, status: 'owned', draftId: 'd1' });
    await push(other, (events) => ({
      results: events.map((e) => (e.facetKey.startsWith('uf/') ? result(e.facetKey, PushOutcome.REJECTED, undefined, 'version_future: later') : result(e.facetKey, PushOutcome.APPLIED, e))),
    }));
    expect((await other.listOutbox()).filter((e) => e.state === 'PENDING')).toEqual([]);
    expect(shownCopies(await other.getView())).toHaveLength(1);
  });

  it('withdraws nothing for a rejected label of a figure that has no copy in that group', async () => {
    const { store } = await fresh();
    const { headId } = await labelOnly(store);
    await push(store, (events) => ({ results: events.map((e) => result(e.facetKey, PushOutcome.REJECTED, undefined, 'payload_invalid: x')) }));
    expect((await store.listOutbox()).map((e) => [e.facet_key, e.state])).toEqual([[ufFacetKey(headId, 'label'), 'REJECTED']]);
  });
});

/** A label written on its own (the generic writer), with no copy in its group. */
async function labelOnly(store: UserStore) {
  const headId = await labelHeadId(store.sub, LABEL);
  await store.writeFacet(ufFacetKey(headId, 'label'), LABEL);
  return { headId };
}
