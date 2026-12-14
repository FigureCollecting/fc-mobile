// The v4 -> v5 upgrade (LGMOB-2 U3a, M8): two new stores for error reports, report_drafts (key id) and report_prefs
// (key sub). Nothing else changes: every v4 store keeps every row and key byte for byte, and its indexes.
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { LOCAL_DB_NAME, LOCAL_DB_VERSION, openLocalDb } from '../localDb';

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

const V4_STORES = ['auth', 'device_key', 'facets', 'legacy_pending', 'outbox', 'products', 'sync_meta'];
const ROWS: Record<string, { key?: IDBValidKey; value: unknown }[]> = {
  facets: [{ value: { sub: 'user-a', facet_key: 'pref/theme', family: 'pref/theme', value: { version: 'v1', op: 'upsert', payload: '{"theme":"light"}' }, known: null, pending_id: null, overwritten: null } }],
  outbox: [{ value: { id: 7, sub: 'user-a', facet_key: 'pref/theme', op: 'upsert', payload: '{}', edit_version: 'v2', basis: 'c-1', state: 'IN_FLIGHT', client_id: 'b-1', batch_pos: 0, origin_trace: '4bf92f3577b34da6a3ce929d0e0e4736', created_at: 1 } }],
  products: [{ value: { sub: 'user-a', head_id: 'h1', card: { name: 'x' } } }],
  sync_meta: [{ value: { sub: 'user-a', cursor: 'c-1', device_id: 'd' } }],
  device_key: [{ value: { sub: 'user-a', deviceId: 'd', jkt: 'j' } }],
  auth: [{ key: 'current-sub', value: 'user-a' }],
  legacy_pending: [{ value: { op: 'old' } }],
};

// The v4 layout exactly as openLocalDb v4 made it (createV2 + createV3).
async function seedV4(factory: IDBFactory): Promise<void> {
  const open = factory.open(LOCAL_DB_NAME, 4);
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
  const tx = db.transaction(V4_STORES, 'readwrite');
  for (const [store, rows] of Object.entries(ROWS)) for (const r of rows) tx.objectStore(store).put(r.value, r.key);
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

/** Every store's keys, rows and index names, as structured-clone-equal data. */
async function snapshot(db: IDBDatabase, stores: string[]) {
  const out: Record<string, unknown> = {};
  const tx = db.transaction(stores, 'readonly');
  for (const name of stores) {
    const s = tx.objectStore(name);
    out[name] = {
      keyPath: s.keyPath,
      autoIncrement: s.autoIncrement,
      indexes: Array.from(s.indexNames).map((i) => ({ i, keyPath: s.index(i).keyPath })),
      keys: await req(s.getAllKeys()),
      values: JSON.stringify(await req(s.getAll())),
    };
  }
  return out;
}

describe('M8 a v4 store upgrades to v5 with the two report stores and nothing else changed', () => {
  it('is version 5', () => {
    expect(LOCAL_DB_VERSION).toBe(5);
  });

  it('keeps every v4 store byte-equal and adds report_drafts (key id) and report_prefs (key sub)', async () => {
    const factory = new IDBFactory();
    await seedV4(factory);
    const raw = await req(factory.open(LOCAL_DB_NAME, 4));
    const before = await snapshot(raw, V4_STORES);
    raw.close();

    const db = await openLocalDb({ factory });
    expect(db.version).toBe(5);
    expect([...db.objectStoreNames].sort()).toEqual([...V4_STORES, 'report_drafts', 'report_prefs'].sort());
    db.close();
    const after = await req(factory.open(LOCAL_DB_NAME, 5));
    expect(await snapshot(after, V4_STORES)).toEqual(before);
    const reports = after.transaction(['report_drafts', 'report_prefs'], 'readonly');
    expect(reports.objectStore('report_drafts').keyPath).toBe('id');
    expect(reports.objectStore('report_prefs').keyPath).toBe('sub');
    expect(await req(reports.objectStore('report_drafts').count())).toBe(0);
    after.close();
  });

  it('a fresh install has the report stores too', async () => {
    const db = await openLocalDb({ factory: new IDBFactory() });
    expect(db.objectStoreNames.contains('report_drafts')).toBe(true);
    expect(db.objectStoreNames.contains('report_prefs')).toBe(true);
    db.close();
  });

  it('an old v4 tab still holding the store open goes through onBlocked, then the upgrade completes', async () => {
    const factory = new IDBFactory();
    await seedV4(factory);
    const old = await req(factory.open(LOCAL_DB_NAME, 4));
    const onBlocked = vi.fn(() => old.close());
    const db = await openLocalDb({ factory, onBlocked });
    expect(onBlocked).toHaveBeenCalledTimes(1);
    expect(db.version).toBe(5);
    db.close();
  });
});
