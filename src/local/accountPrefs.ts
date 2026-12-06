// SC-MOBILE-PREFS PR-2: the theme, the case look and the recent searches on the account (pref/theme, pref/case,
// pref/recents). Read rule: the account's value when the key has any event (a DELETE is the app default), else the
// device's legacy value, so nothing looks lost before the one-time push. Writes go through the engine to
// store.writeFacet, where an edit coalesces per key and recents and the look wait PREF_HOLD_MS (PR-1).
// - The theme and the look stay cached on the device (fc-theme, fc-case-prefs, the same formats): the pre-paint value,
//   an older tab's value, and what a signed-out page keeps showing (D3).
// - The recent searches are the account's alone: shown only while it is signed in here; a sign-out erases them
//   (src/storage/accountRecents.ts). They are private: nothing here logs, whatever fails.
// - A stale tab (SHOWC-U6a F1: another page changed the account) writes nothing for the account (beforeAccountWrite).
import { effect, signal } from '@preact/signals';
import { readPayload } from '../sync/payload';
import type { FacetRecord } from '../storage/records';
import { theme, type Theme } from '../stores/theme';
import { writeCasePrefs, type CasePrefs } from '../components/display/casePrefs';
import { beforeAccountWrite } from './accountWrites';
import { RECENT_SEARCHES_KEY } from './recentSearches';
import { authPhase, localSession, type LocalSession } from './session';
import {
  SYNCED_LOOK_KEYS,
  WIRE,
  addRecent,
  lookFromPayload,
  lookPayload,
  recentsFromPayload,
  sanitizeRecents,
  themeOf,
  type SyncedLook,
} from './prefsMap';

const THEME_KEY = 'pref/theme';
const CASE_KEY = 'pref/case';
const RECENTS_KEY = 'pref/recents';

export interface AccountLook {
  /** The account's stored fields (each carried unchanged on a rewrite that does not change it); none for a DELETE. */
  raw: Record<string, unknown> | undefined;
  /** What the case shows. */
  value: SyncedLook;
}

/** The signed-in account's values; a field is undefined while its key has no event (the device's value stands). */
export interface AccountPrefs {
  theme: Theme | undefined;
  look: AccountLook | undefined;
  recents: string[] | undefined;
  /**
   * B2: the account's list was erased here at a sign-out and its replay is still owed: the list is unknown. Nothing
   * shows, and a search waits (waitingSearches) so it is never written over nothing.
   */
  recentsUnknown: boolean;
}

/** undefined: nobody signed in on this page, or the account's values are not read yet. */
export const accountPrefs = signal<AccountPrefs | undefined>(undefined);

// Every load and every local write takes the next number; a load whose number is no longer the latest is dropped.
let generation = 0;

function lookOf(rec: FacetRecord | undefined): AccountLook | undefined {
  if (rec?.value == null) return undefined;
  if (rec.value.op !== 'upsert') return { raw: undefined, value: lookFromPayload(undefined) };
  const raw = readPayload(CASE_KEY, rec.value.payload);
  return { raw, value: lookFromPayload(raw) };
}

// Searches made while the list was unknown (B2), for the session they were made in; written once the list is known.
let waitingSearches: { session: LocalSession; terms: string[] } | undefined;

async function load(session: LocalSession, mine: number): Promise<void> {
  const sub = session.sub();
  let read: { recs: (FacetRecord | undefined)[]; unknown: boolean } | undefined;
  try {
    // The owner check: only the store of the account this session is signed in as.
    read = await session.engine.read(async (store) =>
      store.sub === sub
        ? { recs: await Promise.all([THEME_KEY, CASE_KEY, RECENTS_KEY].map((k) => store.getFacet(k))), unknown: (await store.getMeta()).replay_owed === true }
        : undefined,
    );
  } catch {
    return; // no store now (closed, not enrolled): the values stay as they were
  }
  if (read === undefined || mine !== generation || localSession.peek() !== session || session.sub() !== sub) return;
  const [t, c, r] = read.recs;
  const look = lookOf(c);
  accountPrefs.value = {
    theme: t?.value == null ? undefined : themeOf(t.value),
    look,
    recents: r?.value == null ? undefined : recentsFromPayload(r.value),
    recentsUnknown: read.unknown,
  };
  // The device cache follows the account, in its own format: pre-paint, older tabs and a signed-out page read it.
  if (look !== undefined) writeCasePrefs(look.value);
  if (!read.unknown) writeWaiting(session);
}

/** The searches that waited for the account's list, on top of it, in one write. */
function writeWaiting(session: LocalSession): void {
  const waiting = waitingSearches;
  waitingSearches = undefined;
  if (waiting === undefined || waiting.session !== session) return;
  // SHOWC-U6a F1: a tab that went stale while the searches waited writes none of them.
  if (!beforeAccountWrite()) return;
  const prefs = accountPrefs.peek()!;
  let list = prefs.recents ?? legacyRecents();
  for (const term of waiting.terms) list = addRecent(list, term) ?? list;
  if (list === (prefs.recents ?? legacyRecents())) return;
  writeThrough(session, { ...prefs, recents: list }, RECENTS_KEY, { searches: list });
}

/** Follow the signed-in account's values on every engine change; apply the account's theme. Returns a stop. */
export function startAccountPrefs(): () => void {
  let shownFor: LocalSession | undefined;
  const stopLoads = effect(() => {
    const session = localSession.value;
    const phase = authPhase();
    void session?.engine.changes.value;
    const mine = ++generation;
    if (session === undefined || phase !== 'signed-in') {
      shownFor = undefined;
      waitingSearches = undefined;
      accountPrefs.value = undefined;
      return;
    }
    // Another account (or page session): nothing of the last one shows while this one's values load.
    if (shownFor !== session) {
      waitingSearches = undefined;
      accountPrefs.value = undefined;
    }
    shownFor = session;
    void load(session, mine);
  });
  const stopTheme = effect(() => {
    const t = accountPrefs.value?.theme;
    if (t !== undefined) theme.value = t;
  });
  return () => {
    stopLoads();
    stopTheme();
    generation += 1;
  };
}

/** The session the account's values are loaded for, if any: writes go to the account then. */
function signedIn(): LocalSession | undefined {
  const session = localSession.peek();
  return session !== undefined && accountPrefs.peek() !== undefined ? session : undefined;
}

/** Show `next` at once (a load started before this write is dropped) and write it to the account. */
function writeThrough(session: LocalSession, next: AccountPrefs, key: string, fields: Record<string, unknown> | null): void {
  generation += 1;
  accountPrefs.value = next;
  // A failed write (out of space, the store closed) leaves the next load to show what the store holds.
  void session.engine.write((store) => store.writeFacet(key, fields)).catch(() => undefined);
}

// ---------------------------------------------------------------- theme

/** The user picked a theme (Settings). */
export function setThemePref(t: Theme): void {
  const session = signedIn();
  if (session !== undefined && !beforeAccountWrite()) return;
  theme.value = t;
  if (session === undefined) return;
  writeThrough(session, { ...accountPrefs.peek()!, theme: t }, THEME_KEY, { theme: t });
}

// ---------------------------------------------------------------- case look

/** The look the case shows: the account's synced fields over the device's record (tabOrder, misfits stay the device's). */
export function shownLook(device: CasePrefs): CasePrefs {
  const look = accountPrefs.value?.look;
  return look === undefined ? device : { ...device, ...look.value };
}

/**
 * The user changed the look to `next`, changing the fields `changed` names. The device cache always takes it; the account
 * takes the synced fields, each unchanged one carried as the account holds it, and only when something changes there.
 */
export function writeLook(next: CasePrefs, changed: readonly (keyof CasePrefs)[]): void {
  writeCasePrefs(next);
  const synced = changed.filter((k): k is keyof SyncedLook => (SYNCED_LOOK_KEYS as readonly string[]).includes(k));
  const session = signedIn();
  if (synced.length === 0 || session === undefined || !beforeAccountWrite()) return;
  const prefs = accountPrefs.peek()!;
  const base = prefs.look?.raw;
  const fields = lookPayload(next, base === undefined ? undefined : { base, changed: synced });
  if (base !== undefined && SYNCED_LOOK_KEYS.every((k) => fields[WIRE[k]] === base[WIRE[k]])) return;
  writeThrough(session, { ...prefs, look: { raw: fields, value: lookFromPayload(fields) } }, CASE_KEY, fields);
}

// ---------------------------------------------------------------- recents

function legacyRecents(): string[] {
  try {
    return sanitizeRecents(JSON.parse(localStorage.getItem(RECENT_SEARCHES_KEY) ?? '[]'));
  } catch {
    return [];
  }
}

/** The searches to offer: the account's (none after a clear), else the device's legacy list. */
export function recentSearches(): string[] {
  const prefs = accountPrefs.value;
  if (prefs?.recentsUnknown === true) return [];
  return prefs?.recents ?? legacyRecents();
}

/** The user searched for `term`. Nothing is written when the list would not change (F8). */
export function saveRecent(term: string): void {
  const session = signedIn();
  if (!beforeAccountWrite()) return;
  if (session === undefined) {
    const next = addRecent(legacyRecents(), term);
    if (next === null) return;
    try {
      localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next));
    } catch {
      // localStorage unavailable
    }
    return;
  }
  const prefs = accountPrefs.peek()!;
  if (prefs.recentsUnknown) {
    waitingSearches = { session, terms: [...(waitingSearches?.session === session ? waitingSearches.terms : []), term] };
    return;
  }
  const next = addRecent(prefs.recents ?? legacyRecents(), term);
  if (next === null) return;
  writeThrough(session, { ...prefs, recents: next }, RECENTS_KEY, { searches: next });
}

/** The user cleared the list: a DELETE on the account (never an empty list), and the device's legacy list goes too. */
export function clearRecents(): void {
  const session = signedIn();
  if (session !== undefined && !beforeAccountWrite()) return;
  try {
    localStorage.removeItem(RECENT_SEARCHES_KEY);
  } catch {
    // localStorage unavailable
  }
  if (session === undefined) return;
  waitingSearches = undefined;
  writeThrough(session, { ...accountPrefs.peek()!, recents: [], recentsUnknown: false }, RECENTS_KEY, null);
}
