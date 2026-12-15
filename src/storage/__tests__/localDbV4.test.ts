// The v3 -> v4 upgrade (SC-MOBILE-PREFS PR-1, contract 0.10.0), F6: a 0.7.0 build stored the account
// preferences and photo picks a Delta brought as keys it did not know (no family, no head, hidden).
// The upgrade re-parses every facet row as upgradeFromV2 does, so the new build sees the account's
// value and never treats the key as empty. Nothing else changes: the outbox, a frozen batch included,
// and every other store stay as they were.
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { LOCAL_DB_NAME, LOCAL_DB_VERSION, openLocalDb } from '../localDb';
import { UserStore } from '../userStore';
import { FakeClock, T0 } from '../../sync/__tests__/harness';

const H0 = '1b4e28ba-2fa1-11d2-883f-0016d3cca427';
const H1 = '6fa459ea-ee8a-3ca4-894e-db77e160355e';
const DEVICE = '0f3a5c7e9b1d2f4a6c8e0b2d4f6a8c0e';
const OTHER = '9c1e3a5b7d9f1b3d5f7a9c1e3b5d7f9a';
const STAMP = { edited_at: '2026-11-21T18:40:00-06:00', tz: 'America/Chicago' };
const v = (n: number, device = OTHER) => `2026-11-22T00:40:0${n}.000000Z#0000000000#${device}`;
const up = (n: number, fields: Record<string, unknown>) => ({ version: v(n), op: 'upsert', payload: JSON.stringify({ ...fields, ...STAMP }) });
const tomb = (n: number) => ({ version: v(n), op: 'delete', payload: '' });
const PICK0 = `photo/${H0}/pick`;
const PICK1 = `photo/${H1}/pick`;

// Rows exactly as a 0.7.0 build's indexFacet stored them: a key it could not parse keeps no derived field.
const OLD_ROWS = [
  { sub: 'user-a', facet_key: 'pref/theme', value: up(1, { theme: 'light' }), known: up(1, { theme: 'light' }), pending_id: null, overwritten: null },
  { sub: 'user-a', facet_key: 'pref/recents', value: tomb(2), known: tomb(2), pending_id: null, overwritten: null },
  { sub: 'user-a', facet_key: PICK0, value: up(3, { derivative_id: 'a'.repeat(64) }), known: up(3, { derivative_id: 'a'.repeat(64) }), pending_id: null, overwritten: null },
  { sub: 'user-b', facet_key: PICK1, value: tomb(4), known: tomb(4), pending_id: null, overwritten: null },
  // a row the 0.7.0 build did know, already indexed
  { sub: 'user-a', facet_key: `uf/${H1}/note`, family: 'uf/note', head_id: H1, value: up(5, { note: 'boxed' }), known: null, pending_id: 1, overwritten: null },
  // a key 0.10.0 does not know either: stored, hidden
  { sub: 'user-a', facet_key: 'pref/wallpaper', value: up(6, { any: 1 }), known: up(6, { any: 1 }), pending_id: null, overwritten: null },
];
const OUTBOX = [
  { id: 1, sub: 'user-a', facet_key: `uf/${H1}/note`, op: 'upsert', payload: OLD_ROWS[4].value.payload, edit_version: v(5, DEVICE), base_version: null, basis: 'c-9', state: 'IN_FLIGHT', attempts: 1, group: 1, client_id: 'b-old', batch_pos: 0, created_at: 1_001 },
];
const META = { sub: 'user-a', device_id: DEVICE, cursor: 'c-9', hlc: { micros: '1', counter: 0 }, offset_ms: 0, rejected_past: null };

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

// The v3 layout as WK-06b created it.
async function seedV3(factory: IDBFactory, rows: unknown[] = OLD_ROWS): Promise<void> {
  const open = factory.open(LOCAL_DB_NAME, 3);
  open.onupgradeneeded = () => {
    const db = open.result;
    const facets = db.createObjectStore('facets', { keyPath: ['sub', 'facet_key'] });
    facets.createIndex('by_head', ['sub', 'head_id']);
    facets.createIndex('by_occ', ['sub', 'occ_id']);
    facets.createIndex('by_tag', ['sub', 'tag_id']);
    const outbox = db.createObjectStore('outbox', { keyPath: 'id', autoIncrement: true });
    outbox.createIndex('by_sub', ['sub', 'id']);
    outbox.createIndex('by_sub_state', ['sub', 'state', 'id']);
    outbox.createIndex('by_sub_client', ['sub', 'client_id', 'batch_pos']);
    db.createObjectStore('products', { keyPath: ['sub', 'head_id'] });
    db.createObjectStore('sync_meta', { keyPath: 'sub' });
    db.createObjectStore('device_key', { keyPath: 'sub' });
    db.createObjectStore('auth');
    db.createObjectStore('legacy_pending', { autoIncrement: true });
  };
  const db = await req(open);
  const tx = db.transaction(['facets', 'outbox', 'sync_meta'], 'readwrite');
  for (const f of rows) tx.objectStore('facets').put(f);
  for (const e of OUTBOX) tx.objectStore('outbox').put(e);
  tx.objectStore('sync_meta').put(META);
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

describe('F6 a v3 store from a 0.7.0 build upgrades to v4 and reindexes', () => {
  it('is version 4 or later (v5 added the report stores: localDbV5.test.ts)', () => {
    expect(LOCAL_DB_VERSION).toBeGreaterThanOrEqual(4);
  });

  it('gives every preference and pick row its family, and a pick its head, tombstones included', async () => {
    const factory = new IDBFactory();
    await seedV3(factory);
    const db = await openLocalDb({ factory });
    expect(db.version).toBe(LOCAL_DB_VERSION);
    const byKey = new Map((await db.getAll('facets')).map((r) => [`${r.sub} ${r.facet_key}`, r]));
    expect(byKey.get('user-a pref/theme')).toMatchObject({ family: 'pref/theme', value: OLD_ROWS[0].value });
    expect(byKey.get('user-a pref/recents')).toMatchObject({ family: 'pref/recents', value: OLD_ROWS[1].value });
    expect(byKey.get(`user-a ${PICK0}`)).toMatchObject({ family: 'photo/pick', head_id: H0, value: OLD_ROWS[2].value });
    expect(byKey.get(`user-b ${PICK1}`)).toMatchObject({ family: 'photo/pick', head_id: H1 });
    // still unknown: kept, hidden
    const unknown = byKey.get('user-a pref/wallpaper')!;
    expect(unknown.family).toBeUndefined();
    expect(unknown.value).toEqual(OLD_ROWS[5].value);
    // the pick is found under its figure
    expect((await db.getAllFromIndex('facets', 'by_head', ['user-a', H0])).map((r) => r.facet_key)).toEqual([PICK0]);
    db.close();
  });

  it('the store then sees the account value as an event on the key, so nothing reads the key as empty', async () => {
    const factory = new IDBFactory();
    await seedV3(factory);
    const db = await openLocalDb({ factory });
    const store = await UserStore.open(db, { sub: 'user-a', deviceId: DEVICE, clock: new FakeClock(T0) });
    const prefs = (await store.listFacets()).filter((r) => r.family?.startsWith('pref/') === true || r.family === 'photo/pick');
    expect(prefs.map((r) => [r.facet_key, r.value?.op]).sort()).toEqual([
      [PICK0, 'upsert'],
      ['pref/recents', 'delete'],
      ['pref/theme', 'upsert'],
    ]);
    db.close();
  });

  it('leaves the outbox, a frozen batch included, and the sync meta exactly as they were', async () => {
    const factory = new IDBFactory();
    await seedV3(factory);
    const db = await openLocalDb({ factory });
    expect(await db.getAll('outbox')).toEqual(OUTBOX);
    expect(await db.get('sync_meta', 'user-a')).toEqual(META);
    const note = (await db.get('facets', ['user-a', `uf/${H1}/note`]))!;
    expect(note).toEqual(OLD_ROWS[4]);
    db.close();
  });

  it('leaves the v3 store intact when the reindex fails', async () => {
    const factory = new IDBFactory();
    await seedV3(factory);
    const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore) {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    await expect(openLocalDb({ factory })).rejects.toBeDefined();
    put.mockRestore();
    const open = factory.open(LOCAL_DB_NAME);
    const raw = await req(open);
    expect(raw.version).toBe(3);
    const rows = await req(raw.transaction('facets').objectStore('facets').getAll());
    expect(rows.find((r: { facet_key: string }) => r.facet_key === 'pref/theme').family).toBeUndefined();
    raw.close();
  });

  it('upgrades an empty v3 store', async () => {
    const factory = new IDBFactory();
    await seedV3(factory, []);
    const db = await openLocalDb({ factory });
    expect(db.version).toBe(LOCAL_DB_VERSION);
    expect(await db.getAll('facets')).toEqual([]);
    db.close();
  });
});
