// LGMOB-2: the heavy half of a capture, loaded only when a failure is first drafted (a lazy chunk: the stack parser,
// the report codec and the contract's validator never weigh on the app's start). capture.ts takes the page's state at
// the moment of the failure; here the report is built from it, checked by the contract and kept as a draft.
import { fromJson, toJson } from '@bufbuild/protobuf';
import { ClientReportSchema, MAX_REPORT_REPEATS, ReportKind, validateClientReport, type ClientReport } from '@figurecollecting/fc-api-contract';
import type { LocalDb } from '../storage/localDb';
import { runTx } from '../storage/tx';
import { buildReport, type BuildContext } from './build';
import { REPORT_DRAFT_CAP, REPORT_REPEAT_WINDOW_MS, REPORT_STORE_BYTES, type ReportDraft } from './drafts';

/** capture.ts's kinds, as the contract names them. */
export const KINDS = {
  window: ReportKind.WINDOW_ERROR,
  rejection: ReportKind.UNHANDLED_REJECTION,
  render: ReportKind.RENDER,
  sync: ReportKind.SYNC_PASS,
  rpc: ReportKind.RPC,
} as const;

/** The page at the failure, taken by capture.ts before anything is awaited. */
export type PageState = Omit<BuildContext, 'kind'> & { kind: keyof typeof KINDS; owner: string | null };

/** The report a draft holds, as Submit will send it. */
export function draftReport(draft: ReportDraft): ClientReport {
  return fromJson(ClientReportSchema, draft.message);
}

function toDraft(report: ClientReport, owner: string | null, now: number, consent: ReportDraft['consent'] = null): ReportDraft {
  const message = toJson(ClientReportSchema, report);
  return { id: report.reportId, owner, created_ms: now, bytes: JSON.stringify(message).length, consent, message };
}

const sameFailure = (a: ClientReport, b: ClientReport) => a.kind === b.kind && a.errorClass === b.errorClass && a.route === b.route;

/**
 * Keep `report` as a draft of `owner`: a repeat of a draft of the same owner, kind, class and route made within the
 * last 10 min bumps that draft's repeats (at most 999) and adds nothing; else it is added (unless `mayAdd` is false:
 * the day's cap of new drafts is spent, 'capped') and the oldest drafts go until the store is within its caps. One
 * transaction.
 */
export async function saveDraft(db: LocalDb, report: ClientReport, owner: string | null, now: number, mayAdd = true): Promise<'added' | 'repeat' | 'capped'> {
  return runTx(db, ['report_drafts'], async (tx) => {
    const store = tx.objectStore('report_drafts');
    const all = await store.getAll();
    for (const d of all) {
      if (d.owner !== owner || now - d.created_ms >= REPORT_REPEAT_WINDOW_MS || now < d.created_ms) continue;
      const kept = draftReport(d);
      if (!sameFailure(kept, report)) continue;
      kept.repeats = Math.min(kept.repeats + 1, MAX_REPORT_REPEATS);
      await store.put(toDraft(kept, d.owner, d.created_ms, d.consent));
      return 'repeat';
    }
    if (!mayAdd) return 'capped';
    const added = toDraft(report, owner, now);
    await store.put(added);
    const rows = [...all, added].sort((a, b) => a.created_ms - b.created_ms);
    let bytes = rows.reduce((n, d) => n + d.bytes, 0);
    while (rows.length > REPORT_DRAFT_CAP || bytes > REPORT_STORE_BYTES) {
      const oldest = rows.shift()!;
      bytes -= oldest.bytes;
      await store.delete(oldest.id);
    }
    return 'added';
  });
}

/**
 * Build the report of `err` from the page as it was, and keep it. A report the contract refuses (a local build id is
 * not a build constant it knows) is never kept: it could never be sent.
 */
export async function keepFailure(err: unknown, page: PageState, db: () => Promise<LocalDb>, mayAdd: boolean): Promise<'added' | 'repeat' | 'capped' | 'invalid'> {
  const { owner, ...ctx } = page;
  const report = buildReport(err, { ...ctx, kind: KINDS[page.kind] });
  if (validateClientReport(report, page.now) !== null) return 'invalid';
  return saveDraft(await db(), report, owner, page.now, mayAdd);
}
