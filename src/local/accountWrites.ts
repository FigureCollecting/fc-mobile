// SHOWC-U6a F1: a tab still showing an account after another tab signed it out keeps writing as that account (a search,
// a kept picture from a sync under way) onto a phone now recorded as nobody's. Each such writer marks the device here
// first, with the account its page shows; a signed-out page never does. A signed-out start that finds the mark forgets
// what the account left (src/media/accountImages.ts), and the mark goes with it.
export const ACCOUNT_WRITES_KEY = 'fc-account-writes';

/** Mark the device as holding what `sub` wrote; nothing for a signed-out page (undefined). */
export function markAccountWrites(sub: string | undefined): void {
  if (sub === undefined) return;
  try {
    localStorage.setItem(ACCOUNT_WRITES_KEY, sub);
  } catch {
    // localStorage unavailable
  }
}
