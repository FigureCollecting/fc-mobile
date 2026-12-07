// GALLERY-1 (Ross 10-18): the photo a user chose to display for a figure (Info and the case), kept per user on this device.
// Keyed by product (head id), the value the chosen image's public address. "Use for me" for every copy; a choice for one copy
// has no home until the case can show each copy (COPY1), so this is product level only.
//
// SC-MOBILE-PREFS PR-3: a choice follows the user to every device as the synced facet photo/{head}/pick
// (src/local/accountPicks.ts). Readers ask this module (readPhotoChoices, usePhotoChoices) and never storage: they get
// the account's pick for a figure any head of which holds an event, else this device's own choice (the legacy record
// below, kept until PR-4's one-time push), and nothing while signed out. A choice made while signed in goes to the
// account, whether its picks are read yet or not; only a page not signed in (the dev fixtures) keeps one on this device.
// A tab another page made stale keeps none anywhere.
// The mask for a chosen photo is asked of media-manager once its API exists; that is not built.
//
// Only an address on the public image address is kept (src/media/address.ts): whatever a record holds, nothing else is
// ever fetched for a choice. A damaged record reads as what is sound in it; a device that refuses the write keeps the
// choice for the session in memory.
import { useEffect, useState } from 'preact/hooks';
import { compareVersion } from '@figurecollecting/fc-api-contract';
import { accountPicks, writeAccountPick, type AccountPicks } from '../local/accountPicks';
import { beforeAccountWrite } from '../local/accountWrites';
import { pickAddress } from '../local/pickMap';
import { authPhase, localSession } from '../local/session';
import { isMediaUrl } from './address';

export type PhotoChoices = ReadonlyMap<string, string>;

/** The most choices kept for a user; the oldest go first. */
export const MAX_PHOTO_CHOICES = 2000;
export const PHOTO_CHOICES_KEY = (sub: string): string => `fc-photo-choices-v1:${sub}`;

const EMPTY: PhotoChoices = new Map();
/** Each user's choices as this document holds them, oldest first (a Map keeps insertion order); replaced, never edited, when they change. */
const held = new Map<string, PhotoChoices>();
const listeners = new Set<() => void>();

function parse(raw: string | null): Map<string, string> {
  const out = new Map<string, string>();
  if (raw === null) return out;
  let record: unknown;
  try {
    record = JSON.parse(raw);
  } catch {
    return out;
  }
  if (typeof record !== 'object' || record === null || Array.isArray(record)) return out;
  for (const [head, address] of Object.entries(record)) {
    if (head !== '' && typeof address === 'string' && isMediaUrl(address)) out.set(head, address);
  }
  return out;
}

function load(sub: string): PhotoChoices {
  let choices = held.get(sub);
  if (choices === undefined) {
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(PHOTO_CHOICES_KEY(sub));
    } catch {
      /* storage unavailable: no choices from it */
    }
    choices = parse(raw);
    held.set(sub, choices);
  }
  return choices;
}

// The last answer laid over the account's picks, kept while neither side changes: the screens rerun their image work on a new map.
let laid: { device: PhotoChoices; account: AccountPicks; out: PhotoChoices } | undefined;

/** The newest last: a version not read back yet ('', a pick just made here) after every other. */
const byVersion = (a: string, b: string): number => (a === b ? 0 : a === '' ? 1 : b === '' ? -1 : compareVersion(a, b));

/** The device's choices under the account's: a figure the account holds any event for shows the account's pick, or none. */
function layOver(device: PhotoChoices, account: AccountPicks): PhotoChoices {
  if (laid?.device === device && laid.account === account) return laid.out;
  const out = new Map<string, string>();
  for (const [head, address] of device) if (!account.covered.has(head)) out.set(head, address);
  const live = [...account.picks].filter(([, d]) => d.pick !== null).sort(([, a], [, b]) => byVersion(a.version, b.version));
  for (const [head, d] of live) out.set(head, pickAddress(d.pick!));
  // the same choices in the same order keep the same map (a pick made here, then read back from the store)
  const was = laid?.out;
  const now = [...out];
  const same = was !== undefined && was.size === out.size && [...was].every(([h, a], i) => now[i]![0] === h && now[i]![1] === a);
  laid = { device, account, out: same ? was : out };
  return laid.out;
}

/** What `sub` chose, head id to image address: the account's picks over this device's own; nothing for nobody. */
export function readPhotoChoices(sub: string | undefined): PhotoChoices {
  if (sub === undefined) return EMPTY;
  const device = load(sub);
  const account = accountPicks.value;
  return account === undefined || account.sub !== sub ? device : layOver(device, account);
}

/** Choose `address` for `headId`, or (null) go back to the default photo. A choice made again is the newest. */
export function setPhotoChoice(sub: string, headId: string, address: string | null): void {
  if (writeAccountPick(sub, headId, address)) {
    for (const heard of listeners) heard();
    return;
  }
  // SHOWC-U6a F1: a tab another page made stale keeps nothing on the device either
  if (!beforeAccountWrite()) return;
  const next = new Map(load(sub));
  next.delete(headId);
  if (address !== null && isMediaUrl(address)) next.set(headId, address);
  while (next.size > MAX_PHOTO_CHOICES) next.delete(next.keys().next().value!);
  held.set(sub, next);
  try {
    localStorage.setItem(PHOTO_CHOICES_KEY(sub), JSON.stringify(Object.fromEntries(next)));
  } catch {
    /* the device refused the write (full, or storage off): the choice stands for this session */
  }
  for (const heard of listeners) heard();
}

/** Test-only: forget what this document holds, so the next read comes from storage. */
export function __resetPhotoChoices(): void {
  held.clear();
  laid = undefined;
  accountPicks.value = undefined;
  listeners.clear();
}

/** D3: the user whose choices show, nobody unless signed in (a session settled signed-out may still know its sub). */
export function signedInSub(): string | undefined {
  return authPhase() === 'signed-in' ? localSession.value?.sub() : undefined;
}

/** The signed-in user's choices (or `forSub`'s, for the dev fixtures, which have no session): the same map until one changes here or in another tab of the app. */
export function usePhotoChoices(forSub?: string): PhotoChoices {
  const sub = forSub ?? signedInSub();
  const [, redraw] = useState(0);
  useEffect(() => {
    const heard = () => redraw((n) => n + 1);
    listeners.add(heard);
    // another document of the app wrote the record: drop what this one holds and read it again
    const storage = (e: StorageEvent) => {
      if (sub !== undefined && e.key === PHOTO_CHOICES_KEY(sub)) {
        held.delete(sub);
        heard();
      }
    };
    window.addEventListener('storage', storage);
    return () => {
      listeners.delete(heard);
      window.removeEventListener('storage', storage);
    };
  }, [sub]);
  return readPhotoChoices(sub);
}
