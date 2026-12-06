// F3 (SC-MOBILE-PREFS, D1): an account's recent searches leave the device when the account does (SHOWC-U6a).
// - Every row of the account's pref/recents goes: the replica row, the unsent edit (privacy over durability) and every
//   answered row (an answered row keeps no list anyway: userStore answer()). The one exception is a sent, unanswered
//   batch: it left the device already and must replay byte for byte; its answer comes back to this account only, and
//   blanks its list.
// - The cursor stays past the account's own event, so the next pull would never send the list again: the erase owes the
//   account a full replay (sync_meta.replay_owed), which brings the list back at its next sign-in here. Until then the
//   list is unknown: nothing shows it and no search is written over it (src/local/accountPrefs.ts).
import type { LocalDb } from './localDb';
import { runTx, type WriteTx } from './tx';

export const RECENTS_KEY = 'pref/recents';

/**
 * Erase `sub`'s recents inside a write transaction over (at least) facets, outbox and sync_meta; returns the ids of the
 * outbox rows it deleted.
 */
export async function eraseRecents<S extends ('facets' | 'outbox' | 'products' | 'sync_meta' | 'device_key')[]>(within: WriteTx<S>, sub: string): Promise<number[]> {
  const tx = within as unknown as WriteTx<('facets' | 'outbox' | 'sync_meta')[]>;
  const outbox = tx.objectStore('outbox');
  const rows = await outbox.index('by_sub').getAll(IDBKeyRange.bound([sub], [sub, []]));
  const dropped = rows.filter((e) => e.facet_key === RECENTS_KEY && e.state !== 'IN_FLIGHT').map((e) => e.id!);
  for (const id of dropped) await outbox.delete(id);
  const facets = tx.objectStore('facets');
  if ((await facets.get([sub, RECENTS_KEY])) === undefined) return dropped;
  await facets.delete([sub, RECENTS_KEY]);
  const meta = await tx.objectStore('sync_meta').get(sub);
  if (meta !== undefined) await tx.objectStore('sync_meta').put({ ...meta, replay_owed: true });
  return dropped;
}

/** F3: erase `sub`'s recent searches from the local store (one transaction; rejects if it fails, so the caller retries). */
export async function forgetAccountRecents(db: LocalDb, sub: string): Promise<void> {
  await runTx(db, ['facets', 'outbox', 'sync_meta'], async (tx) => {
    await eraseRecents(tx, sub);
  });
}
