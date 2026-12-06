// F3 (SC-MOBILE-PREFS PR-2, D1, mutant M9): the account's recent searches are in the local store now, not only in
// localStorage. A sign-out (and any account change the cache policy clears for) erases them there too: after it the
// store holds none of A's search terms, B never sees them, and an erase that fails is done by the next change.
// Synthetic search terms only.
import { describe, expect, it } from 'vitest';
import type { LocalDb } from '../../storage/localDb';
import { UserStore } from '../../storage/userStore';
import { SUB_A, SUB_B } from './fakes';
import { World } from './world';

const DEVICE = '0f3a5c7e9b1d2f4a6c8e0b2d4f6a8c0e';

async function searchAs(db: LocalDb, sub: string, ...searches: string[]): Promise<void> {
  const store = await UserStore.open(db, { sub, deviceId: DEVICE });
  await store.writeFacet('pref/recents', { searches });
}

async function storeText(db: LocalDb): Promise<string> {
  return JSON.stringify([await db.getAll('facets'), await db.getAll('outbox')]);
}

describe('F3 a sign-out erases the account’s recent searches from the local store (M9)', () => {
  it('leaves none of A’s search terms in the store, and B signs in to none', async () => {
    const world = await World.create();
    const tab = world.tab();
    await world.signIn(tab, SUB_A);
    const db = await world.inspect();
    await searchAs(db, SUB_A, 'synthetic private a', 'synthetic private b');
    expect(await storeText(db)).toContain('synthetic private a');
    await tab.signOut();
    expect(await storeText(db)).not.toContain('synthetic private');
    await world.signIn(world.tab(), SUB_B);
    const b = await UserStore.open(db, { sub: SUB_B, deviceId: DEVICE });
    expect(await b.getFacet('pref/recents')).toBeUndefined();
    db.close();
  });

  it('keeps the account’s theme and look rows (not private)', async () => {
    const world = await World.create();
    const tab = world.tab();
    await world.signIn(tab, SUB_A);
    const db = await world.inspect();
    const store = await UserStore.open(db, { sub: SUB_A, deviceId: DEVICE });
    await store.writeFacet('pref/theme', { theme: 'light' });
    await tab.signOut();
    expect((await store.getFacet('pref/theme'))?.value?.op).toBe('upsert');
    db.close();
  });

  it('the same account signing in again keeps its recents (no account change, nothing cleared)', async () => {
    const world = await World.create();
    const tab = world.tab();
    await world.signIn(tab, SUB_A);
    const db = await world.inspect();
    await searchAs(db, SUB_A, 'synthetic kept');
    await world.signIn(world.tab(), SUB_A);
    expect(await storeText(db)).toContain('synthetic kept');
    db.close();
  });

  it('an erase that fails leaves A recorded, and the next account change erases', async () => {
    const world = await World.create();
    let failing = false;
    const tab = world.tab({
      db: async (open) => {
        const db = await open();
        if (!failing) return db;
        // the store opens, but its write transactions fail (a quota error at commit)
        return new Proxy(db, {
          get(target, prop, receiver) {
            if (prop === 'transaction') {
              return (stores: never, mode?: IDBTransactionMode) => {
                if (mode === 'readwrite' && (Array.isArray(stores) ? (stores as string[]).includes('outbox') : false)) {
                  throw new DOMException('quota', 'QuotaExceededError');
                }
                return target.transaction(stores, mode);
              };
            }
            const v = Reflect.get(target, prop, receiver) as unknown;
            return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
          },
        });
      },
    });
    await world.signIn(tab, SUB_A);
    const db = await world.inspect();
    await searchAs(db, SUB_A, 'synthetic stuck');
    failing = true;
    await tab.signOut();
    expect(tab.status.value).toBe('signed-out');
    expect(await storeText(db)).toContain('synthetic stuck');
    failing = false;
    await world.signIn(world.tab(), SUB_B);
    expect(await storeText(db)).not.toContain('synthetic stuck');
    db.close();
  });
});
