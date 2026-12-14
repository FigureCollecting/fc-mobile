import { afterEach, describe, expect, it, vi } from 'vitest';
import { occFacetKey, ufFacetKey, type SyncEvent } from '@figurecollecting/fc-api-contract';
import { IntentError, type UserStore } from '../userStore';
import { entryHeadId } from '../labelledFigure';
import { buildFigures } from '../../local/figures';
import { NgramIndex } from '../../local/search/ngram';
import { shownCopies } from '../../sync/occurrences';
import { OTHER_DEVICE, PushOutcome, T0, appliedAll, freshDb, openStore, result, status } from '../../sync/__tests__/harness';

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
    expect(headId).toBe(await entryHeadId('user-a', 'd1'));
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

  it("two forms each write their own note: one figure's note never reaches the other", async () => {
    const { store } = await fresh();
    const a = await store.createLabelledFigure({ label: LABEL, status: 'owned', note: 'Barcode 4580416940986', draftId: 'd1' });
    const b = await store.createLabelledFigure({ label: LABEL, status: 'owned', note: 'Gift from Ken', draftId: 'd2' });
    expect(await payloadOf(store, ufFacetKey(a.headId, 'note'))).toMatchObject({ note: 'Barcode 4580416940986' });
    expect(await payloadOf(store, ufFacetKey(b.headId, 'note'))).toMatchObject({ note: 'Gift from Ken' });
    // A full-length note on a new form is fine: nothing is added to another figure's.
    await expect(store.createLabelledFigure({ label: LABEL, status: 'owned', note: 'n'.repeat(10_000), draftId: 'd3' })).resolves.toMatchObject({ created: true });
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

  // CHAL1 B1 P2.1: "Save as a new figure" makes a new figure, whatever the name.
  it('P2.1: two forms with names that fold equal make two figures, nothing shared', async () => {
    const { store } = await fresh();
    const a = await store.createLabelledFigure({ label: { name: 'Hatsune Miku' }, refs: ['https://shop.example/a'], note: 'blue base', status: 'owned', draftId: 'd1' });
    await store.writeFacet(ufFacetKey(a.headId, 'score'), { score: 9 });
    const b = await store.createLabelledFigure({ label: { name: 'HATSUNE MIKU' }, refs: ['https://shop.example/b'], note: 'red base', status: 'owned', draftId: 'd2' });
    expect(b.headId).not.toBe(a.headId);
    const figures = await figuresOf(store);
    expect(figures.map((f) => [f.name, f.local.copies.length]).sort()).toEqual([
      ['HATSUNE MIKU', 1],
      ['Hatsune Miku', 1],
    ]);
    expect(await payloadOf(store, ufFacetKey(a.headId, 'label'))).toMatchObject({ name: 'Hatsune Miku' });
    expect(await payloadOf(store, ufFacetKey(a.headId, 'refs'))).toMatchObject({ links: [{ url: 'https://shop.example/a' }] });
    expect(await payloadOf(store, ufFacetKey(b.headId, 'refs'))).toMatchObject({ links: [{ url: 'https://shop.example/b' }] });
    expect(await payloadOf(store, ufFacetKey(b.headId, 'note'))).toMatchObject({ note: 'red base' });
    expect(await payloadOf(store, ufFacetKey(b.headId, 'score'))).toBeNull();
    // No "Keep 1 of 2": a dedupe of either figure removes nothing.
    expect(await store.dedupe([a.headId], 'owned')).toEqual([]);
  });

  it("P2.2: another figure's links never count against a new form's 10", async () => {
    const { store } = await fresh();
    await store.createLabelledFigure({ label: { name: 'Rem' }, refs: Array.from({ length: 6 }, (_, i) => `https://e.example/a${i}`), status: 'owned', draftId: 'd1' });
    const b = await store.createLabelledFigure({ label: { name: 'rem' }, refs: Array.from({ length: 5 }, (_, i) => `https://e.example/b${i}`), status: 'wished', draftId: 'd2' });
    expect(((await payloadOf(store, ufFacetKey(b.headId, 'refs')))!.links as unknown[]).length).toBe(5);
  });

  it("P2.3: a removed figure's note, links and rating never come back on a new one of that name", async () => {
    const { store } = await fresh();
    const a = await store.createLabelledFigure({ label: { name: 'Saber' }, refs: ['https://shop.example/old'], note: 'sold to Sam 2025', status: 'owned', draftId: 'd1' });
    await store.writeFacet(ufFacetKey(a.headId, 'score'), { score: 2 });
    await store.removeCopy({ occ_id: a.occId });
    const b = await store.createLabelledFigure({ label: { name: 'Saber' }, status: 'wished', draftId: 'd2' });
    expect(b.headId).not.toBe(a.headId);
    for (const field of ['note', 'refs', 'score'] as const) expect(await payloadOf(store, ufFacetKey(b.headId, field))).toBeNull();
    const [figure] = await figuresOf(store);
    expect(figure).toMatchObject({ name: 'Saber' });
    expect(figure!.local.headId).toBe(b.headId);
  });

  it('P2.4: two devices, same name, each with its own link: both figures and both links survive the sync', async () => {
    const server = new Map<string, SyncEvent>();
    const pushAll = async (s: UserStore) =>
      push(s, (events) => ({
        results: events.map((e) => {
          const cur = server.get(e.facetKey);
          if (cur !== undefined && cur.version >= e.version) return result(e.facetKey, PushOutcome.STALE, cur);
          server.set(e.facetKey, e);
          return result(e.facetKey, PushOutcome.APPLIED, e);
        }),
      }));
    const phone = (await fresh()).store;
    const tablet = await openStore((await freshDb()).db, { deviceId: OTHER_DEVICE });
    const p = await phone.createLabelledFigure({ label: { name: 'Gift Miku' }, refs: ['https://phone.example/1'], status: 'owned', draftId: 'p1' });
    await pushAll(phone);
    const t = await tablet.createLabelledFigure({ label: { name: 'gift miku' }, refs: ['https://tablet.example/2'], status: 'wished', draftId: 't1' });
    await pushAll(tablet);
    expect(t.headId).not.toBe(p.headId);
    await phone.apply([...server.values()].map((e) => ({ ...e })));
    expect(await payloadOf(phone, ufFacetKey(p.headId, 'refs'))).toMatchObject({ links: [{ url: 'https://phone.example/1' }] });
    expect(await payloadOf(phone, ufFacetKey(t.headId, 'refs'))).toMatchObject({ links: [{ url: 'https://tablet.example/2' }] });
    expect((await figuresOf(phone)).map((f) => f.name).sort()).toEqual(['Gift Miku', 'gift miku']);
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

  it.each([
    ['ZWSP', '​'],
    ['Hangul filler', 'ㅤ'],
    ['braille blank', '⠀'],
    ['NUL', '\u0000'],
  ])('S1: refuses a name of only %s, writing nothing', async (_, name) => {
    const { store } = await fresh();
    await expect(store.createLabelledFigure({ label: { name }, status: 'owned', draftId: 'd1' })).rejects.toMatchObject({ code: 'invalid_entry' });
    expect(await store.listOutbox()).toEqual([]);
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

  it('S3: withdraws only the copy written in the rejected label group, not a copy of that figure added in another action', async () => {
    const { store } = await fresh();
    const made = await store.createLabelledFigure({ label: LABEL, status: 'owned', draftId: 'd1' });
    // A second copy of the same figure, added on its own (the guard's "in your collection" path), in the same batch.
    const other = await store.createCopy(made.headId, 'wished');
    await push(store, (events) => ({
      results: events.map((e) => (e.facetKey.endsWith('/label') ? result(e.facetKey, PushOutcome.REJECTED, undefined, 'payload_invalid: x') : result(e.facetKey, PushOutcome.APPLIED, e))),
    }));
    expect(shownCopies(await store.getView()).map((c) => c.occ_id)).toEqual([other]);
    expect((await store.listOutbox()).filter((e) => e.state === 'PENDING').map((e) => [e.facet_key, e.op])).toEqual([[occFacetKey(made.occId, 'status'), 'delete']]);
  });
});

/** A label written on its own (the generic writer), with no copy in its group. */
async function labelOnly(store: UserStore) {
  const headId = await entryHeadId(store.sub, 'label-only');
  await store.writeFacet(ufFacetKey(headId, 'label'), LABEL);
  return { headId };
}
