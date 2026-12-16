// SHOWC-U6a F1: a tab still showing an account after another tab signed it out must write nothing more for it.
// - The epoch: every clear of the account's images (src/media/accountImages.ts) moves it on first. A page notes it when
//   its session starts or clears; a page whose note is older than the device's is stale, and every write it would make
//   for its account (a kept picture or list, a recent search) is refused right before it lands.
// - The mark: each write a page makes for an account sets it right before it lands. A signed-out start on a phone
//   recorded as nobody's clears what the mark says an account left; a signed-out page never sets it.
// Other tabs are also told to reload at a sign-out or sign-in (src/auth/index.ts), which ends what they show and run.
import { localSession } from './session';
import { checkKeptWrites } from '../media/keptImages';

export const ACCOUNT_WRITES_KEY = 'fc-account-writes';
export const ACCOUNT_EPOCH_KEY = 'fc-account-epoch';

/** The device's epoch, null where none was set or localStorage cannot be read. */
export function readAccountEpoch(storage: Storage | undefined): string | null {
  try {
    return storage?.getItem(ACCOUNT_EPOCH_KEY) ?? null;
  } catch {
    return null;
  }
}

/** What moved the epoch: src/auth/restore.ts decides by it whether a page's own move spares its restore a reload. */
export type AccountMove = 'sign-in' | 'sign-out' | 'clear';

/** A move this page made itself: the epoch it moved to, and what moved it. */
export interface OwnMove {
  readonly epoch: string;
  readonly kind: AccountMove;
}

/** ACCT-SWITCH: the last move this page made of each of its storages (each page has its own localStorage object). */
const movedHere = new WeakMap<Storage, OwnMove>();

/**
 * Move the device's epoch on (every account clear first, and every sign-in and sign-out: ACCT-SWITCH); returns the new
 * one, or null where localStorage cannot be written.
 */
export function moveAccountEpoch(storage: Storage | undefined, kind: AccountMove): string | null {
  try {
    const next = String((Number.parseInt(readAccountEpoch(storage) ?? '', 10) || 0) + 1);
    if (storage === undefined) return null;
    storage.setItem(ACCOUNT_EPOCH_KEY, next);
    movedHere.set(storage, { epoch: next, kind });
    return next;
  } catch {
    return null;
  }
}

/** The last move this page itself made of `storage`, undefined if it never moved it (src/auth/restore.ts). */
export function epochMovedHere(storage: Storage): OwnMove | undefined {
  return movedHere.get(storage);
}

/** Mark the device as holding what `sub` wrote; nothing for a signed-out page (undefined). */
export function markAccountWrites(sub: string | undefined): void {
  if (sub === undefined) return;
  try {
    if (localStorage.getItem(ACCOUNT_WRITES_KEY) !== sub) localStorage.setItem(ACCOUNT_WRITES_KEY, sub);
  } catch {
    // localStorage unavailable
  }
}

/**
 * Right before a write: whether this page may make it. A page that noted the epoch signed in writes nothing once another
 * page moved it on, even after its session turned signed out; else a signed-out page (or one with no session) writes
 * unmarked, and a signed-in one marked.
 */
export function beforeAccountWrite(): boolean {
  const session = localSession.peek();
  if (session === undefined) return true;
  // refused first, whatever the session says now: a token request turns a stale page's sub undefined
  if (!session.current()) return false;
  const sub = session.sub();
  if (sub === undefined) return true;
  markAccountWrites(sub);
  return true;
}

// The kept-image caches ask it too (src/media/keptImages.ts), from the moment this module loads.
checkKeptWrites(beforeAccountWrite);
