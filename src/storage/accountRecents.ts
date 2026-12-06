// F3 (SC-MOBILE-PREFS, D1): an account's recent searches leave the device when the account does (SHOWC-U6a). The
// replica of pref/recents becomes a DELETE at the version it held, in place: the search terms go, the key keeps its
// event (so the device's legacy list is never shown or pushed in its place) and the next Delta still replaces it by
// LWW. An unsent edit (PENDING) goes with it: privacy over durability. A sent, unanswered batch is left as it is: it
// left the device already, and it must replay byte for byte; its answer comes back to this account only.
import type { LocalDb } from './localDb';
import type { FacetValue } from './records';
import { runTx, type WriteTx } from './tx';

export const RECENTS_KEY = 'pref/recents';

/** Erase `sub`'s recents inside a write transaction over (at least) facets and outbox; returns the dropped unsent edits' ids. */
export async function eraseRecents<S extends ('facets' | 'outbox' | 'products' | 'sync_meta' | 'device_key')[]>(within: WriteTx<S>, sub: string): Promise<number[]> {
  const tx = within as unknown as WriteTx<('facets' | 'outbox')[]>;
  const outbox = tx.objectStore('outbox');
  const pending = await outbox.index('by_sub_state').getAll(IDBKeyRange.bound([sub, 'PENDING'], [sub, 'PENDING', []]));
  const dropped = pending.filter((e) => e.facet_key === RECENTS_KEY).map((e) => e.id!);
  for (const id of dropped) await outbox.delete(id);
  const facets = tx.objectStore('facets');
  const rec = await facets.get([sub, RECENTS_KEY]);
  if (rec === undefined) return dropped;
  if (rec.known === null) {
    await facets.delete([sub, RECENTS_KEY]);
    return dropped;
  }
  const erased: FacetValue = { version: rec.known.version, op: 'delete', payload: '' };
  await facets.put({ ...rec, value: erased, known: erased, pending_id: null, overwritten: null });
  return dropped;
}

/** F3: erase `sub`'s recent searches from the local store (one transaction; rejects if it fails, so the caller retries). */
export async function forgetAccountRecents(db: LocalDb, sub: string): Promise<void> {
  await runTx(db, ['facets', 'outbox'], async (tx) => {
    await eraseRecents(tx, sub);
  });
}
