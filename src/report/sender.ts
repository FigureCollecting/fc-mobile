// LGMOB-2: sends the drafts the user consented to (drafts.ts maySend), one Submit each, oldest first, as the signed-in
// account. Only that account's drafts go, and a signed-out draft only on a tap, with no trace ids. The account's
// choice is read again right before EACH Submit, so an off stored by any page stops the next one, and an off told
// over the channel (drafts.ts onPrefChange) also aborts an auto-send not yet answered. Trace ids are stripped from
// the request while they may not leave (and the DPoP fetch strips them again on every attempt, originTraceGate.ts).
// What each answer does (report.proto ON A CLIENT):
//   OK                                   the draft is deleted;
//   INVALID_ARGUMENT, RESOURCE_EXHAUSTED the draft is deleted, never resent; a limit also pauses ALL sending for 1 h,
//                                        kept in localStorage so a reload keeps it (the server's device limit is hourly);
//   UNIMPLEMENTED                        kept; all sending pauses for 24 h, kept the same way (a route not rolled out);
//   Unauthenticated, FailedPrecondition  kept; the drain stops until its next trigger (a sign-in);
//   anything else (5xx, offline, timeout) kept; the drain stops and runs again on a full-jitter backoff.
// A pause or a backoff holds every trigger, not only its own timer.
// A draft the contract would refuse is deleted unsent. Runs on start, on the browser's online event, after a new
// draft, and when asked; drains never overlap in a page (a drain asked for meanwhile runs once more after it), and
// pages take turns through a Web Lock when the browser has them. Nothing here throws or rejects into the app, and
// every error of the send path is marked so no capture source drafts it.
import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { SubmitRequestSchema, validateSubmitRequest, type SubmitRequest } from '@figurecollecting/fc-api-contract';
import { defaultLocks, type LockManagerLike } from '../auth/locks';
import { originTracesMayLeave } from '../auth/originTraceGate';
import type { LocalDb } from '../storage/localDb';
import { backoffDelay } from '../sync/engine';
import { markReported } from './capture';
import { deleteDraft, listDrafts, maySend, onPrefChange, readPref, sweepDrafts, type ReportDraft } from './drafts';
import { draftReport } from './keep';

/** A Submit that has not answered by then counts as failed and is retried on the backoff. */
export const SUBMIT_TIMEOUT_MS = 30_000;
/** After RESOURCE_EXHAUSTED nothing is sent for this long: the server's per-device limit is hourly. */
export const REPORT_LIMIT_PAUSE_MS = 60 * 60 * 1000;
/** After UNIMPLEMENTED (the route is not rolled out yet) nothing is sent for a day. */
export const REPORT_UNIMPLEMENTED_PAUSE_MS = 24 * 60 * 60 * 1000;
/** Where a limit's pause is kept, so a reload keeps it: the device's (the limit is per device), a time only. */
export const REPORT_PAUSE_KEY = 'fc-report-pause';
const PAUSE_KEY = REPORT_PAUSE_KEY;
const LOCK = 'fc-report-send';

function pageStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
}

export interface ReportSenderDeps {
  db: () => Promise<LocalDb>;
  /**
   * ACCT-SWITCH: `account` is the one this Submit is sent for; it goes only with that account's credentials, read at
   * token time, and is refused (Unauthenticated: kept, as 'paused') once another account is signed in.
   */
  submit: (request: SubmitRequest, options: { signal?: AbortSignal; timeoutMs?: number }, account: string) => Promise<unknown>;
  /** The signed-in account that may send now; undefined sends nothing. */
  sub: () => string | undefined;
  now?: () => number;
  timers?: Timers;
  random?: () => number;
  /** Where "online" fires. */
  window?: EventTarget;
  locks?: LockManagerLike;
  /** Where a pause is kept across reloads: the page's localStorage when absent; null keeps it in memory only. */
  storage?: Storage | null;
  /** Told what each Submit of a draft came to (U3b's sheet shows a tapped one's). */
  onOutcome?: (id: string, outcome: Outcome) => void;
}

export interface ReportSender {
  drain(): Promise<void>;
  start(): void;
  stop(): void;
}

export type Outcome = 'sent' | 'dropped' | 'limited' | 'unimplemented' | 'paused' | 'retry' | 'aborted';

/**
 * The Submit request of `draft` as the sender sends it: without trace ids for a signed-out draft or while ids may not
 * leave (read now). U3b's "See what is sent" serialises this same request.
 */
export function submitRequestOf(draft: ReportDraft): SubmitRequest {
  const report = draftReport(draft);
  if (draft.owner === null || !originTracesMayLeave()) report.traces = [];
  return create(SubmitRequestSchema, { report });
}

function outcomeOf(err: unknown, aborted: boolean): Outcome {
  if (aborted) return 'aborted';
  if (err instanceof ConnectError) {
    if (err.code === Code.InvalidArgument) return 'dropped';
    if (err.code === Code.ResourceExhausted) return 'limited';
    if (err.code === Code.Unimplemented) return 'unimplemented';
    if (err.code === Code.Unauthenticated || err.code === Code.FailedPrecondition) return 'paused';
  }
  return 'retry';
}

export function createReportSender(deps: ReportSenderDeps): ReportSender {
  const now = deps.now ?? Date.now;
  const timers: Timers = deps.timers ?? { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id as number) };
  const random = deps.random ?? Math.random;
  const locks = deps.locks ?? defaultLocks();
  const storage = deps.storage === undefined ? pageStorage() : (deps.storage ?? undefined);
  let running: Promise<void> | undefined;
  let again = false;
  let attempt = 0;
  let retryTimer: unknown;
  /** No Submit before this time (a backoff in this page, or a pause from the store). */
  let holdUntil = 0;
  let stopped = false;
  /** Auto-sends not yet answered, by account: an off aborts them. A tapped draft is never in here. */
  const inFlight = new Map<AbortController, string>();

  const unlisten = onPrefChange((sub) => {
    void (async () => {
      try {
        const pref = await readPref(await deps.db(), sub);
        if (pref?.choice === 'always') return;
      } catch {
        // cannot read it: treat as off
      }
      for (const [controller, owner] of inFlight) if (owner === sub) controller.abort();
    })();
  });

  const onOnline = () => void drain();

  /** The pause a limit or a missing route left, kept across reloads (0: none). */
  function storedPause(): number {
    try {
      // `<until>:<its length>`; F-2: never more than its own length from now (24 h when it names none), so a clock
      // moved back, or a pause written under a wrong clock, never holds longer than it was meant to
      const [rawUntil = '', rawLength] = (storage?.getItem(PAUSE_KEY) ?? '').split(':');
      const until = Number(rawUntil);
      if (!Number.isFinite(until) || until <= 0) return 0;
      const length = Number(rawLength);
      const cap = Number.isFinite(length) && length > 0 && length <= REPORT_UNIMPLEMENTED_PAUSE_MS ? length : REPORT_UNIMPLEMENTED_PAUSE_MS;
      if (until <= now() + cap) return until;
      // stored clamped, so the hold ends at that time rather than rolling forward with every read
      const clamped = now() + cap;
      storage?.setItem(PAUSE_KEY, `${clamped}:${cap}`);
      return clamped;
    } catch {
      return 0;
    }
  }

  /** Arms the one timer for `ms` from now; a hold already armed for longer is kept. Its firing ends the hold. */
  function arm(ms: number, until: number): void {
    if (stopped) return;
    if (retryTimer !== undefined) {
      if (holdUntil >= until) return;
      timers.clearTimeout(retryTimer);
    }
    holdUntil = Math.max(holdUntil, until);
    retryTimer = timers.setTimeout(() => {
      retryTimer = undefined;
      // the time has passed (a timer never fires early): the hold, and the stored pause it was armed for, end
      if (storedPause() <= holdUntil) {
        try {
          storage?.removeItem(PAUSE_KEY);
        } catch {
          // left: it is in the past by now
        }
      }
      holdUntil = 0;
      void drain();
    }, ms);
  }

  /** No Submit for `ms`, on any trigger; `persist` keeps it across reloads (a limit, a missing route). */
  function hold(ms: number, persist: boolean): void {
    const until = now() + ms;
    if (persist) {
      try {
        if (storedPause() < until) storage?.setItem(PAUSE_KEY, `${until}:${ms}`);
      } catch {
        // this page still holds it
      }
    }
    arm(ms, until);
  }

  /** Whether a hold is on now; if so the timer that ends it is armed. */
  function held(): boolean {
    const until = Math.max(holdUntil, storedPause());
    if (now() >= until) return false;
    arm(until - now(), until);
    return true;
  }

  async function sendOne(draft: ReportDraft, sub: string): Promise<Outcome> {
    const request = submitRequestOf(draft);
    if (validateSubmitRequest(request, now()) !== null) return 'dropped';
    const controller = new AbortController();
    const auto = draft.consent !== 'tapped';
    if (auto) inFlight.set(controller, sub);
    try {
      await deps.submit(request, { signal: controller.signal, timeoutMs: SUBMIT_TIMEOUT_MS }, sub);
      return 'sent';
    } catch (err) {
      markReported(err);
      return outcomeOf(err, controller.signal.aborted);
    } finally {
      inFlight.delete(controller);
    }
  }

  async function pass(): Promise<void> {
    // every trigger (start, online, a new draft, a sign-in, a tap) waits out a limit's pause and a backoff
    if (held()) return;
    const sub = deps.sub();
    const db = await deps.db();
    await sweepDrafts(db, now());
    if (sub === undefined) return;
    for (const draft of await listDrafts(db)) {
      if (stopped) return;
      if (draft.owner !== sub && draft.owner !== null) continue;
      // the account's choice, read again right before each Submit
      if (!maySend(draft, await readPref(db, sub), now())) continue;
      // another page may have sent or deleted it meanwhile
      if ((await db.get('report_drafts', draft.id)) === undefined) continue;
      const outcome = await sendOne(draft, sub);
      try {
        deps.onOutcome?.(draft.id, outcome);
      } catch {
        // a listener's failure is not the sender's
      }
      if (outcome === 'sent' || outcome === 'dropped' || outcome === 'limited') await deleteDraft(db, draft.id);
      if (outcome === 'sent' || outcome === 'dropped') attempt = 0;
      if (outcome === 'limited') return hold(REPORT_LIMIT_PAUSE_MS, true);
      if (outcome === 'unimplemented') return hold(REPORT_UNIMPLEMENTED_PAUSE_MS, true);
      if (outcome === 'retry') return hold(backoffDelay(attempt++, random), false);
      if (outcome === 'paused') return;
    }
  }

  function drain(): Promise<void> {
    if (running !== undefined) {
      again = true;
      return running;
    }
    running = (async () => {
      do {
        again = false;
        try {
          await locks.request(LOCK, pass);
        } catch (err) {
          markReported(err);
        }
      } while (again && !stopped);
    })().finally(() => {
      running = undefined;
    });
    return running;
  }

  return {
    drain,
    start() {
      if (stopped) return;
      deps.window?.addEventListener('online', onOnline);
      void drain();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      deps.window?.removeEventListener('online', onOnline);
      if (retryTimer !== undefined) timers.clearTimeout(retryTimer);
      unlisten();
      for (const controller of inFlight.keys()) controller.abort();
    },
  };
}
