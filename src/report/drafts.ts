// LGMOB-2: error reports waiting on the device, and each account's choice of when they may go.
//   report_drafts  {id, owner, created_ms, bytes, consent, message}: `message` is the ClientReport as Connect JSON,
//                  exactly what Submit sends (but traces, which the sender strips while ids may not leave). `owner`
//                  (the account signed in at the failure, null when none was) and `consent` stay on the device.
//   report_prefs   {sub, choice, always_since_ms}: no row is Ask.
// A draft may go (maySend) when its user tapped Send, or when its own account has Always send on and the draft was
// made since Always was turned on and was never answered "Not now". A signed-out draft goes only on a tap.
// Caps: a repeat of the same kind, class and route within 10 min bumps its `repeats` instead of adding a draft; the
// store holds at most 20 drafts and 64 KB, the oldest evicted first; a draft is deleted 14 days after it was made.
// An account's drafts leave with it (forgetReports, from media/accountImages.ts), and the Diagnostic ids clear owed
// after an off empties every draft's traces (storage/originTraces.ts). Nothing here decodes a report: this module is
// read by the sync engine and the account clears, so the codec and saveDraft live in the lazy keep.ts.
import type { JsonValue } from '@bufbuild/protobuf';
import type { LocalDb } from '../storage/localDb';
import { runTx } from '../storage/tx';

export const REPORT_DRAFT_CAP = 20;
export const REPORT_STORE_BYTES = 64 * 1024;
export const REPORT_EXPIRY_MS = 14 * 24 * 60 * 60 * 1000;
export const REPORT_REPEAT_WINDOW_MS = 10 * 60 * 1000;
/** The channel an account's change of choice is told to the app's other pages on. */
export const REPORT_PREFS_CHANNEL = 'fc-report-prefs';

export interface ReportDraft {
  /** The report_id. */
  id: string;
  owner: string | null;
  created_ms: number;
  /** The length of `message` as JSON text. */
  bytes: number;
  consent: 'tapped' | 'declined' | null;
  message: JsonValue;
}

export interface ReportPref {
  sub: string;
  choice: 'ask' | 'always';
  always_since_ms: number | null;
}

/** The one rule for whether a draft may be sent now. */
export function maySend(draft: ReportDraft, pref: ReportPref | undefined, now: number): boolean {
  if (now - draft.created_ms >= REPORT_EXPIRY_MS) return false;
  if (draft.consent === 'tapped') return true;
  return (
    draft.consent !== 'declined' &&
    draft.owner !== null &&
    pref !== undefined &&
    pref.sub === draft.owner &&
    pref.choice === 'always' &&
    pref.always_since_ms !== null &&
    draft.created_ms >= pref.always_since_ms
  );
}

/** Every draft on the device, oldest first. */
export async function listDrafts(db: LocalDb): Promise<ReportDraft[]> {
  return (await db.getAll('report_drafts')).sort((a, b) => a.created_ms - b.created_ms || (a.id < b.id ? -1 : 1));
}

export async function deleteDraft(db: LocalDb, id: string): Promise<void> {
  await runTx(db, ['report_drafts'], async (tx) => {
    await tx.objectStore('report_drafts').delete(id);
  });
}

/** The user's answer for one draft (U3b's sheet): stored before any send, so it survives a reload. */
export async function setConsent(db: LocalDb, id: string, consent: 'tapped' | 'declined'): Promise<void> {
  await runTx(db, ['report_drafts'], async (tx) => {
    const store = tx.objectStore('report_drafts');
    const d = await store.get(id);
    if (d !== undefined) await store.put({ ...d, consent });
  });
}

/** Deletes every draft 14 days old or more; returns how many. */
export async function sweepDrafts(db: LocalDb, now: number): Promise<number> {
  return runTx(db, ['report_drafts'], async (tx) => {
    const store = tx.objectStore('report_drafts');
    let n = 0;
    for (const d of await store.getAll()) {
      if (now - d.created_ms < REPORT_EXPIRY_MS) continue;
      await store.delete(d.id);
      n++;
    }
    return n;
  });
}

/**
 * The device now belongs to `keep` (null: nobody): every draft another account made goes. Signed-out drafts stay, for
 * whoever signs in next to answer. Rejects if it fails, so the caller keeps its record and clears again.
 */
export async function forgetReports(db: LocalDb, keep: string | null): Promise<void> {
  await runTx(db, ['report_drafts'], async (tx) => {
    const store = tx.objectStore('report_drafts');
    for (const d of await store.getAll()) if (d.owner !== null && d.owner !== keep) await store.delete(d.id);
  });
}

/**
 * Inside the Diagnostic ids clear's transaction: every draft loses its trace ids. Works on the stored Connect JSON
 * itself (no codec: this runs in the sync engine's chunk), where an empty list is no `traces` key at all.
 */
export async function clearDraftTraces(store: { getAll(): Promise<ReportDraft[]>; put(d: ReportDraft): Promise<unknown> }): Promise<void> {
  for (const d of await store.getAll()) {
    const m = d.message as Record<string, JsonValue> | null;
    if (m === null || typeof m !== 'object' || Array.isArray(m) || !('traces' in m)) continue;
    const { traces: _dropped, ...message } = m;
    await store.put({ ...d, message, bytes: JSON.stringify(message).length });
  }
}

export async function readPref(db: LocalDb, sub: string): Promise<ReportPref | undefined> {
  return db.get('report_prefs', sub);
}

/**
 * Stores `sub`'s choice. Always keeps the time it was first turned on, so drafts made since stay covered; Ask
 * forgets it. Every change is told to this page's listeners and to the other pages (an off cancels their sends).
 */
export async function writePref(db: LocalDb, sub: string, choice: 'ask' | 'always', now: number): Promise<void> {
  await runTx(db, ['report_prefs'], async (tx) => {
    const store = tx.objectStore('report_prefs');
    const was = await store.get(sub);
    const since = choice === 'ask' ? null : was?.choice === 'always' && was.always_since_ms !== null ? was.always_since_ms : now;
    await store.put({ sub, choice, always_since_ms: since });
  });
  for (const fn of [...listeners]) fn(sub);
  try {
    channel()?.postMessage({ sub });
  } catch {
    // a page that cannot tell the others: they read the choice again before each send anyway
  }
}

const listeners = new Set<(sub: string) => void>();
let open: BroadcastChannel | undefined;

function channel(): BroadcastChannel | undefined {
  if (open !== undefined || typeof BroadcastChannel === 'undefined') return open;
  open = new BroadcastChannel(REPORT_PREFS_CHANNEL);
  open.addEventListener('message', (e: MessageEvent) => {
    const sub = (e.data as { sub?: unknown } | null)?.sub;
    if (typeof sub === 'string') for (const fn of [...listeners]) fn(sub);
  });
  // Node's channel (tests) holds its process open; a browser's has no unref
  (open as { unref?: () => void }).unref?.();
  return open;
}

/** Hears every change of any account's choice, made here or on another page. Returns the unsubscribe. */
export function onPrefChange(fn: (sub: string) => void): () => void {
  listeners.add(fn);
  channel();
  return () => {
    listeners.delete(fn);
    if (listeners.size === 0 && open !== undefined) {
      open.close();
      open = undefined;
    }
  };
}
