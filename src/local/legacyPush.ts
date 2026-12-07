// SC-MOBILE-PREFS PR-4 (A6): the one-time push of what this device kept before the account kept it: the theme and the
// case look (fc-theme, fc-case-prefs), the recent searches (fc-recent-searches) and the photo picks
// (fc-photo-choices-v1:<sub>). The sync engine runs it after every complete pull (SyncEngineDeps.afterPull).
// - The account wins (sync.proto rule 6, FIRST SIGN-IN): a key the account holds any event for, live or tombstoned, is
//   never pushed; and every value goes at the floor version (P3, LEGACY_FLOOR), so the server answers STALE where an
//   account event arrived after this device's Delta. Nothing goes while a replay is owed (F7).
// - The check, the queueing and the record that it was queued are one transaction (UserStore.enqueueLegacy): a second
//   tab, or a run after a crash, does nothing again.
// - Owner rule: the theme and look to the first account only (D2), the recents only to the account the device's images
//   belong to (searches typed signed out are never adopted), the picks to their own account.
// - Each value is mapped to the contract here (F7): an unknown theme, an invalid search, an address that names no image
//   are dropped, a look field clamped. The device's pick record and recents list go once every row is answered; the
//   theme and look caches stay (pre-paint, older tabs).
// - A device that refuses localStorage (F9) pushes nothing and records nothing: the next start tries again.
// Picks and searches are member data: nothing here logs, whatever fails.
import { DEFAULT_CASE_PREFS, CASE_PREFS_KEY, readCasePrefs } from '../components/display/casePrefs';
import { PHOTO_CHOICES_KEY } from '../media/photoChoice';
import type { LegacyValues, UserStore } from '../storage/userStore';
import { beforeAccountWrite } from './accountWrites';
import { pickIdOf } from './pickMap';
import { DEFAULT_THEME, SYNCED_LOOK_KEYS, lookPayload, readTheme, sanitizeRecents, type SyncedLook } from './prefsMap';
import { RECENT_SEARCHES_KEY } from './recentSearches';

export { LEGACY_FLOOR } from '../storage/userStore';

const THEME_KEY = 'fc-theme';

const parsed = (raw: string | null): unknown => {
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
};

/** What the device kept for `sub`, mapped to the contract; undefined when localStorage cannot be read. */
export function readLegacy(sub: string): LegacyValues | undefined {
  let raw: { theme: string | null; look: string | null; recents: string | null; picks: string | null };
  try {
    raw = {
      theme: localStorage.getItem(THEME_KEY),
      look: localStorage.getItem(CASE_PREFS_KEY),
      recents: localStorage.getItem(RECENT_SEARCHES_KEY),
      picks: localStorage.getItem(PHOTO_CHOICES_KEY(sub)),
    };
  } catch {
    return undefined;
  }
  const picks = new Map<string, string>();
  const out: LegacyValues = { picks };
  const theme = readTheme(raw.theme);
  if (theme !== undefined && theme !== DEFAULT_THEME) out.theme = { theme };
  if (raw.look !== null) {
    const prefs = readCasePrefs();
    if (SYNCED_LOOK_KEYS.some((k) => prefs[k] !== DEFAULT_CASE_PREFS[k])) {
      out.look = lookPayload(Object.fromEntries(SYNCED_LOOK_KEYS.map((k) => [k, prefs[k]])) as unknown as SyncedLook);
    }
  }
  const searches = sanitizeRecents(parsed(raw.recents));
  if (searches.length > 0) out.recents = { searches };
  const record = parsed(raw.picks);
  if (typeof record === 'object' && record !== null && !Array.isArray(record)) {
    for (const [head, address] of Object.entries(record)) {
      const id = pickIdOf(address);
      if (head !== '' && id !== undefined) picks.set(head, id);
    }
  }
  return out;
}

/** Once the push is answered: the device's records it carried go, then it is done (a crash between them repeats the removal). */
async function finish(store: UserStore): Promise<void> {
  const answered = await store.legacyAnswered();
  if (answered === undefined) return;
  try {
    localStorage.removeItem(PHOTO_CHOICES_KEY(store.sub));
    if (answered.recents) localStorage.removeItem(RECENT_SEARCHES_KEY);
  } catch {
    return; // not removed: the next run removes them
  }
  await store.markLegacyDone();
}

/**
 * The one-time push for `store`'s account, after a complete pull: queue it once, and once it is answered remove the
 * device's records it carried. Answers whether this run queued anything (the engine then pushes in the same pass).
 */
export async function runLegacyPush(store: UserStore): Promise<boolean> {
  // SHOWC-U6a F1: a tab another page made stale pushes nothing for its account
  if (!beforeAccountWrite()) return false;
  try {
    const meta = await store.getMeta();
    let queued = false;
    if (meta.legacy_push === undefined && meta.replay_owed !== true) {
      const legacy = readLegacy(store.sub);
      if (legacy === undefined) return false;
      queued = ((await store.enqueueLegacy(legacy))?.queued ?? 0) > 0;
    }
    await finish(store);
    return queued;
  } catch {
    // the store refused (out of space, closed): nothing was kept, the next pass tries again
    return false;
  }
}
