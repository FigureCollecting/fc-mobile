// ACCT-SWITCH: a page restored from the browser's back-forward cache shows what it showed as it left, without a start.
// If the device's account changed while it was away (another page signed out or in: the account epoch moved on, see
// src/local/accountWrites.ts), it would show and keep the last account's data: it is hidden in the same task as the
// restore and reloaded, so its new start reads the device's account. A restore with the account unchanged keeps the
// cache's instant Back (web.dev, "update stale or sensitive data after bfcache restore").
// The page's own moves of the epoch (the /callback document completes the sign-in and routes on in the same document)
// are no change: it shows the account it moved to. Only a move by another page counts, even one that came while this
// page was still shown and left before the other pages' notice reloaded it.
import { epochMovedHere, readAccountEpoch } from '../local/accountWrites';

export interface RestoreWindow {
  addEventListener(type: 'pageshow', listener: (event: PageTransitionEvent) => void): void;
  /** Reading it throws where the browser blocks storage. */
  readonly localStorage: Storage | undefined;
  location: { reload(): void };
  document: { documentElement: { style: { visibility: string } } };
}

/** The epoch as this page can read it: null where it cannot (the same at load and at a restore, so never a reload loop). */
function epochOf(win: RestoreWindow): string | null {
  try {
    return readAccountEpoch(win.localStorage);
  } catch {
    return null;
  }
}

/** The epoch this page itself last moved the device to, if it did. */
function ownEpochOf(win: RestoreWindow): string | undefined {
  try {
    const storage = win.localStorage;
    return storage === undefined ? undefined : epochMovedHere(storage);
  } catch {
    return undefined;
  }
}

/**
 * Call once as the page loads: the epoch it starts with is the one its account was read under, until the page itself
 * moves it on.
 */
export function reloadOnAccountChange(win: RestoreWindow): void {
  const noted = epochOf(win);
  win.addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    const now = epochOf(win);
    if (now === (ownEpochOf(win) ?? noted)) return;
    win.document.documentElement.style.visibility = 'hidden';
    win.location.reload();
  });
}
