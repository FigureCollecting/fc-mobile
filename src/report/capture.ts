// LGMOB-2: where failures are caught for an error report, and the one gate they all pass. Five sources:
// the window's "error" and "unhandledrejection", the ErrorBoundary's componentDidCatch, the sync engine's catch, and
// reportInterceptor on the coordinator transport. A draft is made only for a failure classify() calls an error, the
// gate the engine's own warning uses, so offline, paused and sign-in states never draft. The one exception: a plain
// TypeError thrown on the window or in a render is drafted, because there it is a code bug ("Cannot read properties of
// undefined"), never a failed fetch, which classify() reads every TypeError as. One failure seen by two sources (an RPC
// error the engine catches too) is drafted once (a WeakSet of what was drafted). A ReportService call, and anything the
// sender marks, is never drafted, so a report cannot cause another. Nothing here ever throws into the app: a failure
// to build or keep a draft is swallowed and counted in memory (captureStats).
// None of it runs in a build without VITE_ERROR_REPORTS: no listener, no interceptor, no draft.
import type { Interceptor } from '@connectrpc/connect';
import { ReportKind, ReportService, validateClientReport } from '@figurecollecting/fc-api-contract';
import { errorReportsEnabled } from '../config/features';
import type { LocalDb } from '../storage/localDb';
import { classify } from '../sync/classify';
import { buildReport, loadedScripts } from './build';
import { saveDraft } from './drafts';
import { recentTraces } from './traces';

/** At most this many new drafts a day (UTC), whatever their kind; a repeat is not a new draft. */
export const REPORT_DAILY_CAP = 20;
const DAY_KEY = 'fc-report-day';
const DAY_MS = 86_400_000;

export interface CaptureDeps {
  db: () => Promise<LocalDb>;
  /** The signed-in account, undefined when none is. */
  sub: () => string | undefined;
  now?: () => number;
  /** A new draft was kept (the sender may send it, U3b may ask about it). */
  onDraft?: () => void;
  /** Where the day's count is kept: the page's localStorage. */
  storage?: Storage;
}

interface Stats {
  drafts: number;
  repeats: number;
  capped: number;
  invalid: number;
  failed: number;
}

let deps: CaptureDeps | undefined;
const seen = new WeakSet<object>();
let stats: Stats = { drafts: 0, repeats: 0, capped: 0, invalid: 0, failed: 0 };
/** The day's count when storage refuses it. */
let memoryDay: { day: number; count: number } | undefined;

export function configureReportCapture(next: CaptureDeps): void {
  deps = next;
}

/** Tests: no sink, counts zeroed. */
export function resetReportCapture(): void {
  deps = undefined;
  stats = { drafts: 0, repeats: 0, capped: 0, invalid: 0, failed: 0 };
  memoryDay = undefined;
}

export function captureStats(): Readonly<Stats> {
  return { ...stats };
}

/** The sender's own failures (and a Submit's): never drafted, by any source. */
export function markReported(err: unknown): void {
  if (typeof err === 'object' && err !== null) seen.add(err);
}

function drafts(err: unknown, kind: ReportKind): boolean {
  if (classify(err) === 'error') return true;
  return (kind === ReportKind.WINDOW_ERROR || kind === ReportKind.RENDER) && err instanceof TypeError && err.name === 'TypeError';
}

/** Today's count of new drafts, from storage (or this page's memory when storage refuses). */
function dayCount(storage: Storage | undefined, day: number): number {
  try {
    const [d, n] = (storage?.getItem(DAY_KEY) ?? '').split(':');
    if (storage !== undefined) return Number(d) === day ? Number(n) || 0 : 0;
  } catch {
    // refused: this page's memory
  }
  return memoryDay?.day === day ? memoryDay.count : 0;
}

function countDraft(storage: Storage | undefined, day: number): void {
  const count = dayCount(storage, day) + 1;
  memoryDay = { day, count };
  try {
    storage?.setItem(DAY_KEY, `${day}:${count}`);
  } catch {
    // kept in memory
  }
}

/**
 * Draft `err` as a report of `kind`, if the gate lets it. Never rejects and never throws. The report is built at once,
 * from the page as it is at the failure (its route, its loaded chunks, its trace ids); keeping it is asynchronous.
 */
export function captureFailure(err: unknown, kind: ReportKind): Promise<void> {
  try {
    const sink = deps;
    if (sink === undefined || !errorReportsEnabled()) return Promise.resolve();
    const object = typeof err === 'object' && err !== null;
    if ((object && seen.has(err)) || !drafts(err, kind)) return Promise.resolve();
    if (object) seen.add(err);
    const now = (sink.now ?? Date.now)();
    const owner = sink.sub() ?? null;
    const report = buildReport(err, {
      kind,
      now,
      pathname: location.pathname,
      origin: location.origin,
      loaded: loadedScripts(document, typeof performance === 'undefined' ? undefined : performance, location.origin),
      // A signed-out draft never carries ids: none of them was minted for an account that will answer it.
      traces: owner === null ? [] : recentTraces(),
      buildId: String(import.meta.env.VITE_BUILD_ID ?? ''),
      online: navigator.onLine,
      userAgent: navigator.userAgent,
      maxTouchPoints: navigator.maxTouchPoints ?? 0,
    });
    // Never a draft the contract refuses (a local build id is not a build constant it knows): it could never be sent.
    if (validateClientReport(report, now) !== null) {
      stats.invalid++;
      return Promise.resolve();
    }
    const day = Math.floor(now / DAY_MS);
    return keep(sink, report, owner, now, day).catch(() => {
      stats.failed++;
    });
  } catch {
    stats.failed++;
    return Promise.resolve();
  }
}

async function keep(sink: CaptureDeps, report: Parameters<typeof saveDraft>[1], owner: string | null, now: number, day: number): Promise<void> {
  const db = await sink.db();
  // the daily cap counts new drafts; a repeat is let through to bump its draft
  const outcome = await saveDraft(db, report, owner, now, dayCount(sink.storage, day) < REPORT_DAILY_CAP);
  if (outcome === 'capped') {
    stats.capped++;
    return;
  }
  if (outcome === 'repeat') {
    stats.repeats++;
    return;
  }
  stats.drafts++;
  countDraft(sink.storage, day);
  try {
    sink.onDraft?.();
  } catch {
    // a listener's failure is not the capture's
  }
}

/** The window's uncaught errors and unhandled rejections. Returns the uninstall; installs nothing without the flag. */
export function installWindowCapture(win: Window): () => void {
  if (!errorReportsEnabled()) return () => {};
  const onError = (e: ErrorEvent) => {
    // A cross-origin "Script error." has no error object: nothing to draft.
    if (e.error !== undefined && e.error !== null) void captureFailure(e.error, ReportKind.WINDOW_ERROR);
  };
  const onRejection = (e: PromiseRejectionEvent) => {
    void captureFailure(e.reason, ReportKind.UNHANDLED_REJECTION);
  };
  win.addEventListener('error', onError);
  win.addEventListener('unhandledrejection', onRejection);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    win.removeEventListener('error', onError);
    win.removeEventListener('unhandledrejection', onRejection);
  };
}

/** Every failed coordinator call but a ReportService one, drafted as RPC, then rethrown unchanged. */
export function reportInterceptor(): Interceptor {
  return (next) => async (req) => {
    try {
      return await next(req);
    } catch (err) {
      if (req.service.typeName === ReportService.typeName) markReported(err);
      else void captureFailure(err, ReportKind.RPC);
      throw err;
    }
  };
}
