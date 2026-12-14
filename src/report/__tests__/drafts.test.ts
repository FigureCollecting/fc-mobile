// LGMOB-2 U3a: drafts kept on the device (local store v5, report_drafts and report_prefs). M5 caps and expiry, M6 the
// account clears, the owed diagnostic-ids clear (M4), and maySend, the one rule for when a draft may go.
import { create, type MessageInitShape } from '@bufbuild/protobuf';
import { ClientReportSchema, ReportErrorClass, ReportKind, ReportRoute, type ClientReport } from '@figurecollecting/fc-api-contract';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openLocalDb, type LocalDb } from '../../storage/localDb';
import { clearOriginTraces } from '../../storage/originTraces';
import {
  forgetReports,
  listDrafts,
  maySend,
  readPref,
  REPORT_DRAFT_CAP,
  REPORT_EXPIRY_MS,
  REPORT_REPEAT_WINDOW_MS,
  REPORT_STORE_BYTES,
  setConsent,
  sweepDrafts,
  deleteDraft,
  writePref,
  onPrefChange,
  type ReportDraft,
} from '../drafts';
import { draftReport, saveDraft } from '../keep';

const T0 = 1_797_249_600_000;
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
let seq = 0;
const report = (over: MessageInitShape<typeof ClientReportSchema> = {}): ClientReport =>
  create(ClientReportSchema, {
    reportId: `R${String(++seq).padStart(7, '0')}K`,
    kind: ReportKind.WINDOW_ERROR,
    errorClass: ReportErrorClass.TYPE_ERROR,
    route: ReportRoute.COLLECTION,
    traces: [TRACE],
    buildId: 'sha-e774239',
    minute: Math.floor(T0 / 60_000),
    ...over,
  });

const fresh = (): Promise<LocalDb> => openLocalDb({ factory: new IDBFactory() });
const draft = (over: Partial<ReportDraft> = {}): ReportDraft => ({
  id: 'R0000001K',
  owner: 'user-a',
  created_ms: T0,
  bytes: 100,
  consent: null,
  message: {},
  ...over,
});

afterEach(() => vi.restoreAllMocks());

describe('maySend: a tap, or Always for this account, made before the draft, never over a Not now', () => {
  const always = { sub: 'user-a', choice: 'always' as const, always_since_ms: T0 };
  it.each([
    ['a tapped draft, no pref', draft({ consent: 'tapped' }), undefined, true],
    ['a tapped signed-out draft', draft({ consent: 'tapped', owner: null }), undefined, true],
    ['no pref, no tap', draft(), undefined, false],
    ['Ask', draft(), { ...always, choice: 'ask' as const, always_since_ms: null }, false],
    ['Always, draft made after it was turned on', draft({ created_ms: T0 + 1 }), always, true],
    ['Always, draft made the same ms', draft({ created_ms: T0 }), always, true],
    ['Always, draft made before it was turned on', draft({ created_ms: T0 - 1 }), always, false],
    ['Always, but the draft said Not now', draft({ created_ms: T0 + 1, consent: 'declined' }), always, false],
    ['Always, but the draft was made signed out', draft({ created_ms: T0 + 1, owner: null }), always, false],
    ["another account's Always", draft({ created_ms: T0 + 1, owner: 'user-b' }), always, false],
    ['Always with no since', draft({ created_ms: T0 + 1 }), { ...always, always_since_ms: null }, false],
    ['a tapped draft past its 14 days', draft({ consent: 'tapped', created_ms: T0 - REPORT_EXPIRY_MS }), undefined, false],
  ])('%s → %s', (_name, d, pref, expected) => {
    expect(maySend(d, pref, T0 + 10)).toBe(expected);
  });
});

describe('saveDraft and the store caps (M5)', () => {
  it('stores a draft with its owner, time, size and no consent, and gives the report back as sent', async () => {
    const db = await fresh();
    const r = report();
    expect(await saveDraft(db, r, 'user-a', T0)).toBe('added');
    const [d] = await listDrafts(db);
    expect(d).toMatchObject({ id: r.reportId, owner: 'user-a', created_ms: T0, consent: null });
    expect(d!.bytes).toBe(JSON.stringify(d!.message).length);
    expect(draftReport(d!)).toEqual(r);
  });

  it('the same class, kind and route within 10 min bumps repeats instead of adding (cap 999); after 10 min it adds', async () => {
    const db = await fresh();
    await saveDraft(db, report(), 'user-a', T0);
    expect(await saveDraft(db, report(), 'user-a', T0 + REPORT_REPEAT_WINDOW_MS - 1)).toBe('repeat');
    expect((await listDrafts(db)).map((d) => draftReport(d).repeats)).toEqual([1]);
    // another account, kind, class or route is its own draft
    expect(await saveDraft(db, report(), 'user-b', T0 + 1)).toBe('added');
    expect(await saveDraft(db, report({ kind: ReportKind.RENDER }), 'user-a', T0 + 1)).toBe('added');
    expect(await saveDraft(db, report({ errorClass: ReportErrorClass.ERROR }), 'user-a', T0 + 1)).toBe('added');
    expect(await saveDraft(db, report({ route: ReportRoute.STATS }), 'user-a', T0 + 1)).toBe('added');
    expect(await saveDraft(db, report(), 'user-a', T0 + REPORT_REPEAT_WINDOW_MS)).toBe('added');
    const rows = await listDrafts(db);
    rows[0]!.message = { ...(rows[0]!.message as object), repeats: 999 };
    await db.put('report_drafts', rows[0]!);
    expect(await saveDraft(db, report(), 'user-a', T0 + 5)).toBe('repeat');
    expect(draftReport((await listDrafts(db))[0]!).repeats).toBe(999);
  });

  it('a signed-out draft repeats only another signed-out draft', async () => {
    const db = await fresh();
    await saveDraft(db, report(), null, T0);
    expect(await saveDraft(db, report(), 'user-a', T0 + 1)).toBe('added');
    expect(await saveDraft(db, report(), null, T0 + 2)).toBe('repeat');
  });

  it('the 21st draft evicts the oldest', async () => {
    const db = await fresh();
    // 10 min apart: each is a draft of its own, never a repeat
    for (let i = 0; i <= REPORT_DRAFT_CAP; i++) await saveDraft(db, report(), 'user-a', T0 + i * REPORT_REPEAT_WINDOW_MS);
    const rows = await listDrafts(db);
    expect(rows).toHaveLength(REPORT_DRAFT_CAP);
    expect(rows.map((d) => d.created_ms)).not.toContain(T0);
    expect(Math.min(...rows.map((d) => d.created_ms))).toBe(T0 + REPORT_REPEAT_WINDOW_MS);
  });

  it('more than 64 KB in all evicts the oldest until it fits', async () => {
    const db = await fresh();
    const big = 30 * 1024;
    for (let i = 0; i < 3; i++) await db.put('report_drafts', draft({ id: `R000000${i}K`, created_ms: T0 + i, bytes: big }));
    await saveDraft(db, report(), 'user-a', T0 + 10);
    const rows = await listDrafts(db);
    expect(rows.map((d) => d.id).sort()).toEqual(['R0000001K', 'R0000002K', rows.find((d) => d.created_ms === T0 + 10)!.id].sort());
    expect(rows.reduce((n, d) => n + d.bytes, 0)).toBeLessThanOrEqual(REPORT_STORE_BYTES);
  });

  it('sweepDrafts deletes drafts 14 days old or more and keeps the rest', async () => {
    const db = await fresh();
    await db.put('report_drafts', draft({ id: 'R0000001K', created_ms: T0 - REPORT_EXPIRY_MS }));
    await db.put('report_drafts', draft({ id: 'R0000002K', created_ms: T0 - REPORT_EXPIRY_MS + 1 }));
    expect(await sweepDrafts(db, T0)).toBe(1);
    expect((await listDrafts(db)).map((d) => d.id)).toEqual(['R0000002K']);
  });

  it('setConsent and deleteDraft change only that draft; a consent on a gone draft is a no-op', async () => {
    const db = await fresh();
    await db.put('report_drafts', draft({ id: 'R0000001K' }));
    await db.put('report_drafts', draft({ id: 'R0000002K' }));
    await setConsent(db, 'R0000001K', 'tapped');
    await setConsent(db, 'R0000009K', 'declined');
    await deleteDraft(db, 'R0000002K');
    expect(await listDrafts(db)).toEqual([draft({ id: 'R0000001K', consent: 'tapped' })]);
  });
});

describe('the account clears (M6)', () => {
  it("forgetReports deletes every other account's drafts, keeps the signed-out ones and the kept account's", async () => {
    const db = await fresh();
    await db.put('report_drafts', draft({ id: 'R0000001K', owner: 'user-a' }));
    await db.put('report_drafts', draft({ id: 'R0000002K', owner: 'user-b' }));
    await db.put('report_drafts', draft({ id: 'R0000003K', owner: null }));
    await forgetReports(db, 'user-b');
    expect((await listDrafts(db)).map((d) => d.id)).toEqual(['R0000002K', 'R0000003K']);
    await forgetReports(db, null);
    expect((await listDrafts(db)).map((d) => d.id)).toEqual(['R0000003K']);
  });
});

describe('report_prefs: per account', () => {
  it('a missing row reads undefined (Ask); writing Always records since when; Ask clears it', async () => {
    const db = await fresh();
    expect(await readPref(db, 'user-a')).toBeUndefined();
    await writePref(db, 'user-a', 'always', T0);
    expect(await readPref(db, 'user-a')).toEqual({ sub: 'user-a', choice: 'always', always_since_ms: T0 });
    expect(await readPref(db, 'user-b')).toBeUndefined();
    // turning Always on again keeps the first since: drafts made since then stay covered
    await writePref(db, 'user-a', 'always', T0 + 5);
    expect((await readPref(db, 'user-a'))!.always_since_ms).toBe(T0);
    await writePref(db, 'user-a', 'ask', T0 + 9);
    expect(await readPref(db, 'user-a')).toEqual({ sub: 'user-a', choice: 'ask', always_since_ms: null });
  });

  it('an off is told to this page at once and to the others over the channel', async () => {
    const db = await fresh();
    const heard = vi.fn();
    const stop = onPrefChange(heard);
    const other = new BroadcastChannel('fc-report-prefs');
    const across = new Promise<unknown>((resolve) => other.addEventListener('message', (e) => resolve(e.data)));
    await writePref(db, 'user-a', 'ask', T0);
    expect(heard).toHaveBeenCalledWith('user-a');
    expect(await across).toEqual({ sub: 'user-a' });
    stop();
    other.close();
  });

  it('a change heard from another page reaches the listeners', async () => {
    const heard = vi.fn();
    const stop = onPrefChange(heard);
    const other = new BroadcastChannel('fc-report-prefs');
    other.postMessage({ sub: 'user-b' });
    await vi.waitFor(() => expect(heard).toHaveBeenCalledWith('user-b'));
    other.postMessage({ nonsense: 1 });
    await new Promise((r) => setTimeout(r, 20));
    expect(heard).toHaveBeenCalledTimes(1);
    stop();
    other.close();
  });
});

describe("the owed Diagnostic ids clear empties every draft's traces (M4)", () => {
  it('clearOriginTraces takes traces off every draft of every owner and fixes its size', async () => {
    const db = await fresh();
    await saveDraft(db, report(), 'user-a', T0);
    await saveDraft(db, report({ kind: ReportKind.RENDER }), null, T0);
    await saveDraft(db, report({ kind: ReportKind.RPC, traces: [] }), 'user-b', T0);
    await clearOriginTraces(db);
    const rows = await listDrafts(db);
    expect(rows.map((d) => draftReport(d).traces)).toEqual([[], [], []]);
    for (const d of rows) expect(d.bytes).toBe(JSON.stringify(d.message).length);
    expect(JSON.stringify(rows)).not.toContain(TRACE);
  });
});
