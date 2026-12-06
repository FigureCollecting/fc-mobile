// F3 (SC-MOBILE-PREFS PR-2, D1): an account's recent searches leave the device at sign-out. forgetAccountRecents erases
// the account's pref/recents replica in place (a DELETE at the version it held, so the key still has an event and shows
// nothing) and drops its unsent edit; a batch already sent replays byte for byte. removeLocalData drops an unsent recents
// edit the same way instead of refusing for it; every other unsent edit keeps today's refusal. Synthetic terms only.
import { describe, expect, it } from 'vitest';
import { toBinary } from '@bufbuild/protobuf';
import { PushRequestSchema } from '@figurecollecting/fc-api-contract';
import { UnsyncedEditsError } from '../userStore';
import { forgetAccountRecents } from '../accountRecents';
import { OTHER_DEVICE, PushOutcome, T0, ev, freshDb, openStore, result, status, token } from '../../sync/__tests__/harness';

const STAMP = { edited_at: '2026-12-06T06:00:00-06:00', tz: 'UTC' };
const list = (...searches: string[]) => JSON.stringify({ searches, ...STAMP });
const LOOK = { pattern: 'ikea-klingsbo', ceiling_tenths_mm: 24384, clearance_tenths_mm: 254, wall: 'cream', wall_custom: '#d8d2c4', arrange: 'series-scale-name', show_estimated: false };

/** Every string in the user's rows of the local store, for a leak check. */
async function dumpText(db: Awaited<ReturnType<typeof freshDb>>['db'], sub: string): Promise<string> {
  const range = IDBKeyRange.bound([sub], [sub, []]);
  return JSON.stringify([await db.getAll('facets', range), await db.getAllFromIndex('outbox', 'by_sub', range)]);
}

describe('F3 forgetAccountRecents', () => {
  it('erases the replica in place and drops the unsent edit: no search term stays, and the key still has an event', async () => {
    const { db } = await freshDb();
    const store = await openStore(db);
    const v = token(T0 - 60_000, 0, OTHER_DEVICE);
    await store.apply([ev('pref/recents', v, 'upsert', list('synthetic remote'))]);
    await store.writeFacet('pref/recents', { searches: ['synthetic local', 'synthetic remote'] });
    expect(await dumpText(db, 'user-a')).toContain('synthetic local');

    await forgetAccountRecents(db, 'user-a');
    const text = await dumpText(db, 'user-a');
    expect(text).not.toContain('synthetic');
    const rec = (await store.getFacet('pref/recents'))!;
    expect(rec).toMatchObject({ value: { version: v, op: 'delete', payload: '' }, known: { version: v, op: 'delete', payload: '' }, pending_id: null, overwritten: null, family: 'pref/recents' });
    expect(await store.listOutbox()).toEqual([]);
  });

  it('removes a recents row the account never held (an unsent first search)', async () => {
    const { db } = await freshDb();
    const store = await openStore(db);
    await store.writeFacet('pref/recents', { searches: ['synthetic only'] });
    await forgetAccountRecents(db, 'user-a');
    expect(await store.getFacet('pref/recents')).toBeUndefined();
    expect(await store.listOutbox()).toEqual([]);
  });

  it('touches nothing of another account, and no other key', async () => {
    const { db } = await freshDb();
    const a = await openStore(db);
    const b = await openStore(db, { sub: 'user-b', deviceId: OTHER_DEVICE });
    await a.writeFacet('pref/recents', { searches: ['synthetic a'] });
    await a.writeFacet('pref/case', LOOK);
    await b.writeFacet('pref/recents', { searches: ['synthetic b'] });
    await forgetAccountRecents(db, 'user-a');
    expect(await dumpText(db, 'user-b')).toContain('synthetic b');
    expect((await a.listOutbox()).map((e) => e.facet_key)).toEqual(['pref/case']);
  });

  it('leaves a sent batch as it is, so it replays byte for byte', async () => {
    const { db } = await freshDb();
    const store = await openStore(db);
    await store.writeFacet('pref/recents', { searches: ['synthetic sent'] });
    await store.onStatus(status(T0), 0);
    const first = await store.nextBatch(100, { flush: true });
    if (first.kind !== 'send') throw new Error(first.kind);
    await store.writeFacet('pref/recents', { searches: ['synthetic queued', 'synthetic sent'] });
    await forgetAccountRecents(db, 'user-a');
    const outbox = await store.listOutbox();
    expect(outbox.map((e) => e.state)).toEqual(['IN_FLIGHT']);
    const again = await store.nextBatch();
    if (again.kind !== 'send') throw new Error(again.kind);
    expect(toBinary(PushRequestSchema, again.batch.request)).toEqual(toBinary(PushRequestSchema, first.batch.request));
    // its answer leaves the store consistent
    await store.recordPush(again.batch.clientId, { results: [result('pref/recents', PushOutcome.APPLIED, again.batch.request.events[0])] });
    expect((await store.listOutbox()).map((e) => e.state)).toEqual(['APPLIED']);
  });

  it('is a no-op on a store with no recents', async () => {
    const { db } = await freshDb();
    await openStore(db);
    await expect(forgetAccountRecents(db, 'user-a')).resolves.toBeUndefined();
  });
});

describe('removeLocalData and a held search (NOTES b)', () => {
  it('drops an unsent recents edit with the rest of the account instead of refusing', async () => {
    const { db } = await freshDb();
    const store = await openStore(db);
    await store.writeFacet('pref/recents', { searches: ['synthetic held'] });
    await expect(store.removeLocalData()).resolves.toBeUndefined();
    expect(await dumpText(db, 'user-a')).toBe('[[],[]]');
  });

  it('still refuses for any other unsent edit, a held case look included, and keeps everything', async () => {
    const { db } = await freshDb();
    const store = await openStore(db);
    await store.writeFacet('pref/recents', { searches: ['synthetic held'] });
    await store.writeFacet('pref/case', LOOK);
    await expect(store.removeLocalData()).rejects.toBeInstanceOf(UnsyncedEditsError);
    expect(await dumpText(db, 'user-a')).toContain('synthetic held');
  });
});
