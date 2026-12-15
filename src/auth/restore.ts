// ACCT-SWITCH: a page restored from the browser's back-forward cache shows what it showed as it left, without a start.
// If the device's account changed while it was away (another page signed out or in: the account epoch moved on, see
// src/local/accountWrites.ts), it would show and keep the last account's data: it is hidden in the same task as the
// restore and reloaded, so its new start reads the device's account. A restore with the account unchanged keeps the
// cache's instant Back (web.dev, "update stale or sensitive data after bfcache restore").
import { readAccountEpoch } from '../local/accountWrites';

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

/** Call once as the page loads: the epoch it starts with is the one its account was read under. */
export function reloadOnAccountChange(win: RestoreWindow): void {
  const noted = epochOf(win);
  win.addEventListener('pageshow', (event) => {
    if (!event.persisted || epochOf(win) === noted) return;
    win.document.documentElement.style.visibility = 'hidden';
    win.location.reload();
  });
}
