// SC-MOBILE-PREFS PR-2 fix round 1 (challenger B1, B2). Synthetic search terms only.
// B1: an answered pref/recents row keeps no list (the server keeps only the latest; the device must not keep a history),
//     and the sign-out erase removes every row of the account's recents but a sent, unanswered batch.
// B2: the erase owes the account a full replay, so the same account signing in again gets its real list back.
import { describe, expect, it } from 'vitest';
import { forgetAccountRecents } from '../accountRecents';
import type { LocalDb } from '../localDb';
import type { UserStore } from '../userStore';
import { FakeCoordinator } from '../../sync/__tests__/fakeCoordinator';
import { FakeClock, PushOutcome, T0, freshDb, openStore, result, status } from '../../sync/__tests__/harness';

async function wholeDb(db: LocalDb): Promise<string> {
  const out: unknown[] = [];
  for (const name of Array.from(db.objectStoreNames)) out.push(name, await db.getAll(name as never));
  return JSON.stringify(out);
}

async function pushApplied(store: UserStore): Promise<void> {
  await store.onStatus(status(T0), 0);
  const b = await store.nextBatch(100, { flush: true });
  if (b.kind !== 'send') throw new Error(b.kind);
  await store.recordPush(b.batch.clientId, { results: b.batch.request.events.map((e) => result(e.facetKey, PushOutcome.APPLIED, e)) });
}

describe('B1 an answered recents row keeps no list', () => {
  it('APPLIED: the row stays answered, its payload is gone', async () => {
    const { db } = await freshDb();
    const store = await openStore(db);
    await store.writeFacet('pref/recents', { searches: ['synthetic applied'] });
    await pushApplied(store);
    const [row] = await store.listOutbox();
    expect(row).toMatchObject({ state: 'APPLIED', facet_key: 'pref/recents', payload: '' });
    // the replica holds the account's latest, as it must
    expect((await store.getFacet('pref/recents'))!.value!.payload).toContain('synthetic applied');
  });

  it('three pushed windows, then a clear: no earlier list anywhere in the store', async () => {
    const { db } = await freshDb();
    const store = await openStore(db);
    const sent: string[] = [];
    for (const w of ['synthetic w1', 'synthetic w2', 'synthetic w3']) {
      sent.unshift(w);
      await store.writeFacet('pref/recents', { searches: [...sent] });
      await pushApplied(store);
    }
    await store.writeFacet('pref/recents', null);
    await pushApplied(store);
    expect(await wholeDb(db)).not.toContain('synthetic w');
  });

  it('a clear not yet sent already leaves no list in the store (the replica\'s goes with it, its version kept)', async () => {
    const { db } = await freshDb();
    const store = await openStore(db);
    await store.writeFacet('pref/recents', { searches: ['synthetic w1'] });
    await pushApplied(store);
    const known = (await store.getFacet('pref/recents'))!.known!.version;
    await store.writeFacet('pref/recents', null);
    expect(await wholeDb(db)).not.toContain('synthetic w1');
    expect((await store.getFacet('pref/recents'))!.known).toEqual({ version: known, op: 'delete', payload: '' });
  });

  it('other keys keep their answered payloads (only the private list is blanked)', async () => {
    const { db } = await freshDb();
    const store = await openStore(db);
    await store.writeFacet('pref/theme', { theme: 'light' });
    await pushApplied(store);
    expect((await store.listOutbox())[0].payload).toContain('light');
  });

  it('a REJECTED version_future recents edit keeps its list until it is re-minted, then the old row has none', async () => {
    const { db } = await freshDb();
    const store = await openStore(db, { clock: new FakeClock(T0 + 10 * 60_000) });
    await store.writeFacet('pref/recents', { searches: ['synthetic future'] });
    await store.onStatus(status(T0 + 10 * 60_000), 0);
    const b = await store.nextBatch(100, { flush: true });
    if (b.kind !== 'send') throw new Error(b.kind);
    const e = b.batch.request.events[0];
    await store.recordPush(b.batch.clientId, { results: [result(e.facetKey, PushOutcome.REJECTED, undefined, 'version_future: ahead')] });
    expect((await store.listOutbox())[0]).toMatchObject({ state: 'REJECTED', remint: 'awaiting' });
    expect((await store.listOutbox())[0].payload).toContain('synthetic future');
    await store.onStatus(status(T0 + 10 * 60_000), 0);
    const rows = await store.listOutbox();
    expect(rows.map((r) => [r.state, r.remint ?? null, r.payload.includes('synthetic future')])).toEqual([
      ['REJECTED', 'done', false],
      ['PENDING', null, true],
    ]);
  });
});

describe('B1 the sign-out erase leaves no term but a sent batch\'s', () => {
  it('after a pushed, answered search the erase leaves no term anywhere in the store', async () => {
    const { db } = await freshDb();
    const store = await openStore(db);
    await store.writeFacet('pref/recents', { searches: ['synthetic applied'] });
    await pushApplied(store);
    await store.writeFacet('pref/recents', { searches: ['synthetic pending', 'synthetic applied'] });
    await forgetAccountRecents(db, 'user-a');
    expect(await wholeDb(db)).not.toContain('synthetic');
    expect(await store.listOutbox()).toEqual([]);
  });
});

describe('B2 the erase owes the account a replay, and the replay brings the list back', () => {
  it('the erase removes the replica row and marks the replay; the next pull replays and clears the mark', async () => {
    const clock = new FakeClock();
    const server = new FakeCoordinator(clock.wall);
    const { db } = await freshDb();
    const store = await openStore(db, { clock });
    await store.writeFacet('pref/recents', { searches: ['synthetic kept by the account'] });
    await store.onStatus(await server.sync.status({}), 0);
    const b = await store.nextBatch(100, { flush: true });
    if (b.kind !== 'send') throw new Error(b.kind);
    await store.recordPush(b.batch.clientId, await server.sync.push(b.batch.request));
    const page = await server.sync.delta({ cursor: '', limit: 500 });
    await store.apply(page.events, { cursor: page.nextCursor });

    await forgetAccountRecents(db, 'user-a');
    expect(await store.getFacet('pref/recents')).toBeUndefined();
    expect((await store.getMeta()).replay_owed).toBe(true);
    // a replay of the whole feed (what the engine runs while it is owed) brings the account's list back
    const all = await server.sync.delta({ cursor: '', limit: 500 });
    await store.replaceReplica(all.events, all.nextCursor);
    expect(JSON.parse((await store.getFacet('pref/recents'))!.value!.payload).searches).toEqual(['synthetic kept by the account']);
    expect((await store.getMeta()).replay_owed).toBeUndefined();
  });

  it('a recents row of an account with no sync state is erased, and no mark is made for it', async () => {
    const { db } = await freshDb();
    await db.put('facets', { sub: 'user-orphan', facet_key: 'pref/recents', family: 'pref/recents', value: { version: 'v', op: 'upsert', payload: '{"searches":["synthetic orphan"]}' }, known: null, pending_id: null, overwritten: null });
    await forgetAccountRecents(db, 'user-orphan');
    expect(await db.get('facets', ['user-orphan', 'pref/recents'])).toBeUndefined();
    expect(await db.get('sync_meta', 'user-orphan')).toBeUndefined();
  });

  it('an account this store never opened gets no mark', async () => {
    const { db } = await freshDb();
    await forgetAccountRecents(db, 'user-nobody');
    expect(await db.get('sync_meta', 'user-nobody')).toBeUndefined();
  });
});
