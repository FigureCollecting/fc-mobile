import type { IDBPTransaction, StoreNames } from 'idb';
import type { LocalDb, LocalDbSchema } from './localDb';

/** An IndexedDB write failed and nothing of it was kept. `quota` = the device is out of space. */
export class LocalWriteError extends Error {
  readonly quota: boolean;

  constructor(message: string, quota: boolean, cause: unknown) {
    super(message, { cause });
    this.name = 'LocalWriteError';
    this.quota = quota;
  }
}

export type WriteTx<S extends StoreNames<LocalDbSchema>[]> = IDBPTransaction<LocalDbSchema, S, 'readwrite'>;

// One readwrite transaction that resolves only once committed. Any failure aborts
// all of it; an IndexedDB failure (a DOMException, e.g. QuotaExceededError at a
// request or at commit) surfaces as LocalWriteError.
export async function runTx<S extends StoreNames<LocalDbSchema>[], T>(
  db: LocalDb,
  stores: S,
  fn: (tx: WriteTx<S>) => Promise<T>,
): Promise<T> {
  const tx = db.transaction(stores, 'readwrite');
  tx.done.catch(() => {});
  try {
    const out = await fn(tx);
    await tx.done;
    return out;
  } catch (err) {
    try {
      tx.abort();
    } catch {
      // Already committed or aborting.
    }
    if (err instanceof DOMException) {
      throw new LocalWriteError(`local write failed: ${err.name}`, err.name === 'QuotaExceededError', err);
    }
    throw err;
  }
}

export const isTimeout = (err: unknown): boolean => (err as { name?: unknown } | null)?.name === 'TimeoutError';

/** `work`, or a TimeoutError once `ms` have passed. What `work` does later is its own business. */
export async function withLimit<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DOMException(`not done in ${ms} ms`, 'TimeoutError')), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * runTx with a limit. Out of time (another window holds the store) the transaction is aborted, so none of it lands after
 * the caller was told it failed. The abort's own event is not waited for: WebKit sends none while another window holds on.
 * One that can no longer be aborted is being committed: its real end counts, waited for once more as long.
 */
export async function runTxWithin<S extends StoreNames<LocalDbSchema>[], T>(
  db: LocalDb,
  stores: S,
  ms: number,
  fn: (tx: WriteTx<S>) => Promise<T>,
): Promise<T> {
  let open: WriteTx<S> | undefined;
  const work = runTx(db, stores, (tx) => {
    open = tx;
    return fn(tx);
  });
  try {
    return await withLimit(work, ms);
  } catch (err) {
    if (!isTimeout(err)) throw err;
    try {
      open?.abort();
    } catch {
      return withLimit(work, ms);
    }
    throw err;
  }
}

export type ReadTx<S extends StoreNames<LocalDbSchema>[]> = IDBPTransaction<LocalDbSchema, S, 'readonly'>;

// One readonly transaction whose done promise is always watched: idb's shortcut reads leave it
// unwatched, so a transaction the browser aborts (site data cleared, a forced close) became an
// unhandled rejection. The read's own request reports the failure to the caller.
export function readTx<S extends StoreNames<LocalDbSchema>[], T>(db: LocalDb, stores: S, fn: (tx: ReadTx<S>) => Promise<T>): Promise<T> {
  const tx = db.transaction(stores, 'readonly');
  tx.done.catch(() => {});
  return fn(tx);
}
