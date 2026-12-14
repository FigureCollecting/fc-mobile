// The "Diagnostic ids" switch: whether this device adds random diagnostic ids (trace.ts) to its
// requests to our servers. The choice is kept per device in localStorage, never synced to the
// account, and survives sign-out like the theme. Every choice is stored, on as well as off, so it
// outlives a change of default; no key means no choice, and the default lives in diagIdsDefault() alone.
//
// The default depends on the time zone the phone reports (Ross 11-14, "EU a"): off in the EU and the
// EEA, and wherever the zone cannot be told; on elsewhere. The zone is read on the phone for this and
// never sent for it. Where the default is off and no choice is stored, the app asks once, in one line
// (diagIdsAskDue): yes stores on, no stores off, exactly as the switch does.
//
// diagIdsOn() reads storage on every call, with no cache, so a choice saved in any tab applies to
// the next request in every tab. The one exception: while this page's last write was refused
// (diagIdsSaved() false), this page uses that choice from memory and does not read storage, until
// a later write here is saved.
//
// A browser that will not keep the choice (storage blocked, quota full) never throws here: a read
// that fails gives this page's last choice, or the default if it made none, and a write that fails
// keeps the choice in memory for this page, with diagIdsSaved() false so Settings can say so.
//
// An off also owes a device-wide clear of the ids kept on queued edits (storage/originTraces.ts).
// The same call that stores 'off' writes a marker saying so, which only a clear that has committed
// removes (diagIdsClearDone). It survives a reload and a later on: the sync engine completes the
// clear at its next start or sync whatever the switch says by then, and sends no id while it is owed.
//
// A build without VITE_DIAG_IDS=true (src/config/features.ts) has no switch: diagIdsOn() is false
// whatever storage says, and setDiagIds writes nothing. What an earlier build stored stays as it was.
import { diagIdsEnabled } from '../config/features';

export const DIAG_IDS_KEY = 'fc-diag-ids';
export const DIAG_IDS_CLEAR_KEY = 'fc-diag-ids-clear-pending';

const OFF = 'off';
const ON = 'on';

/**
 * Where ids are off by default: the time zones of the EU27, Norway, Iceland and Liechtenstein, their
 * outlying parts (Canaries, Madeira, Azores, Ceuta, northern Cyprus zone, Büsingen, Åland, Svalbard and
 * Jan Mayen) and the EU's outermost regions in the Caribbean, South America and the Indian Ocean, with the
 * old one-word names some browsers still report for them. Not Switzerland, the UK, Gibraltar, the Faroes,
 * Monaco, Andorra, San Marino, the Vatican or Saint-Barthélemy, which are outside both.
 */
const EU_EEA_ZONES: ReadonlySet<string> = new Set([
  'Europe/Vienna', 'Europe/Brussels', 'Europe/Sofia', 'Europe/Zagreb', 'Asia/Nicosia', 'Asia/Famagusta', 'Europe/Nicosia',
  'Europe/Prague', 'Europe/Copenhagen', 'Europe/Tallinn', 'Europe/Helsinki', 'Europe/Mariehamn', 'Europe/Paris',
  'Europe/Berlin', 'Europe/Busingen', 'Europe/Athens', 'Europe/Budapest', 'Europe/Dublin', 'Eire', 'Europe/Rome',
  'Europe/Riga', 'Europe/Vilnius', 'Europe/Luxembourg', 'Europe/Malta', 'Europe/Amsterdam', 'Europe/Warsaw', 'Poland',
  'Europe/Lisbon', 'Portugal', 'Atlantic/Azores', 'Atlantic/Madeira', 'Europe/Bucharest', 'Europe/Bratislava',
  'Europe/Ljubljana', 'Europe/Madrid', 'Africa/Ceuta', 'Atlantic/Canary', 'Europe/Stockholm',
  'Europe/Oslo', 'Arctic/Longyearbyen', 'Atlantic/Jan_Mayen', 'Atlantic/Reykjavik', 'Iceland', 'Europe/Vaduz',
  'America/Guadeloupe', 'America/Martinique', 'America/Cayenne', 'Indian/Reunion', 'Indian/Mayotte', 'America/Marigot',
]);

/** A zone that names no place: UTC, GMT, Etc/*, and the one-word or abbreviated ones (CET, EET, Zulu…). */
const NO_PLACE = /^Etc\/|^[^/]*$/;

/** The time zone this phone reports, or undefined when it reports none or Intl fails. Read here, never sent. */
function deviceTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

/** The Settings wording, in one place because it may still change. */
export const DIAG_IDS_TEXT = {
  label: 'Diagnostic ids',
  description:
    "Adds a random id to this device's requests to our servers and to each change you make, so we can find out why something failed. Our normal server logs are kept either way.",
  hint: 'Set for this device only.',
  unsaved: "This browser can't save the choice",
  privacyLink: 'How we use your data',
  /** Get Started, where ids are on (approved 11-14). */
  getStarted: 'No ads or analytics. Random ids help us fix sync problems; you can turn them off in Settings.',
  /** Get Started, where ids are off: the approved line's first sentence alone, so it never says they are on. */
  getStartedOff: 'No ads or analytics.',
  /** The one-line ask where the region default is off (LG-M1). */
  ask: 'Random ids help us fix sync problems. Turn them on for this device?',
  askYes: 'Turn on',
  askNo: 'No thanks',
} as const;

/**
 * The default when this device has made no choice. The only place it is decided: off where the phone's time zone
 * is in the EU or the EEA, names no place, or cannot be read; on elsewhere. Read at each call.
 */
export function diagIdsDefault(): boolean {
  const zone = deviceTimeZone();
  return zone !== undefined && !EU_EEA_ZONES.has(zone) && !NO_PLACE.test(zone);
}

/** The last choice made on this page, and whether storage took it. */
let chosen: boolean | undefined;
let saved = true;
/** This page's owed clear, held here only while storage refused its marker. */
let clearHere: string | undefined;

export function diagIdsOn(): boolean {
  if (!diagIdsEnabled()) return false;
  if (!saved) return chosen!;
  try {
    const stored = localStorage.getItem(DIAG_IDS_KEY);
    if (stored === OFF) return false;
    if (stored === ON) return true;
    return diagIdsDefault();
  } catch {
    return chosen ?? diagIdsDefault();
  }
}

/** Told of every off this page makes (LGMOB-2: the error reports' trace ring forgets its ids). */
const offListeners = new Set<() => void>();

export function onDiagIdsOff(fn: () => void): () => void {
  offListeners.add(fn);
  return () => offListeners.delete(fn);
}

export function setDiagIds(on: boolean): void {
  if (!diagIdsEnabled()) return;
  chosen = on;
  if (!on) {
    markClearOwed();
    for (const fn of [...offListeners]) fn();
  }
  try {
    localStorage.setItem(DIAG_IDS_KEY, on ? ON : OFF);
    saved = true;
  } catch {
    saved = false;
  }
}

/**
 * Whether to show the one-line ask: a build with ids, a phone whose region default is off, no choice stored (or
 * held on this page because storage refused it). Answering stores a choice, so the ask does not come back. A storage
 * that cannot be read says nothing against it, so the ask is due there until it is answered on this page.
 */
export function diagIdsAskDue(): boolean {
  if (!diagIdsEnabled() || !saved || diagIdsDefault()) return false;
  try {
    const stored = localStorage.getItem(DIAG_IDS_KEY);
    return stored !== ON && stored !== OFF;
  } catch {
    return true;
  }
}

/**
 * The ask's answer is a choice like the switch's: yes stores on, no stores off (and owes the clear an off owes), so a
 * refusal stays a refusal wherever the phone goes next.
 */
export function answerDiagIdsAsk(yes: boolean): void {
  setDiagIds(yes);
}

/** False while the last choice is held in memory only, because this browser would not store it. */
export function diagIdsSaved(): boolean {
  return saved;
}

// Each off gets its own mark, so a clear that began before a newer off cannot complete that one.
// A local value only, never sent anywhere.
function markClearOwed(): void {
  const mark = `${Date.now().toString(36)}.${Math.random().toString(36).slice(2)}`;
  try {
    localStorage.setItem(DIAG_IDS_CLEAR_KEY, mark);
    clearHere = undefined;
  } catch {
    clearHere = mark;
  }
}

/**
 * Ids may leave only while the switch is on and no off's device-wide clear is still owed (originTraceGate.ts
 * re-exports it; it lives here so the error reports' trace ring can read it without that module's codecs).
 */
export function originTracesMayLeave(): boolean {
  return diagIdsOn() && diagIdsClearPending() === undefined;
}

/** The mark of an off whose device-wide clear has not committed, or undefined when none is owed. */
export function diagIdsClearPending(): string | undefined {
  if (clearHere !== undefined) return clearHere;
  try {
    return localStorage.getItem(DIAG_IDS_CLEAR_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * Call only once a device-wide clear has committed, with the mark read before that clear began.
 * Removes that mark alone; one a newer off wrote stays. A removal storage refuses leaves the marker,
 * so the next start or sync clears again.
 */
export function diagIdsClearDone(mark: string): void {
  if (clearHere === mark) clearHere = undefined;
  try {
    if (localStorage.getItem(DIAG_IDS_CLEAR_KEY) === mark) localStorage.removeItem(DIAG_IDS_CLEAR_KEY);
  } catch {
    // Left set: clearing again is harmless.
  }
}
