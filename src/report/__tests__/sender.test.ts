// LGMOB-2 U3a sender: M10 (consent with a fake consent: Always per account, made-after only, Not now never, an off
// mid-drain stops it), what each answer does to the draft, M4 at send time (no trace id leaves while ids may not, on
// every attempt, a nonce retry included) and M4b (a signed-out draft goes with no traces). Through the real
// transport, DPoP fetch and a coordinator edge (auth/__tests__/fakes.ts).
import { create, fromJsonString, toJson, type MessageInitShape } from '@bufbuild/protobuf';
import { Code, ConnectError, createClient } from '@connectrpc/connect';
import { ClientReportSchema, ReportKind, ReportService, SubmitRequestSchema, type SubmitRequest } from '@figurecollecting/fc-api-contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCoordinatorTransport } from '../../api/transport';
import { setDiagIds, diagIdsDefault } from '../../auth/diagIds';
import { APP_ORIGIN, SUB_A, SUB_B } from '../../auth/__tests__/fakes';
import { World } from '../../auth/__tests__/world';
import type { AuthSession } from '../../auth/session';
import type { LocalDb } from '../../storage/localDb';
import { ManualTimers } from '../../sync/__tests__/engineSupport';
import { inDiagIdsBuild } from '../../test/diagIdsBuild';
import { listDrafts, REPORT_EXPIRY_MS, writePref, type ReportDraft } from '../drafts';
import { createReportSender, REPORT_LIMIT_PAUSE_MS, REPORT_PAUSE_KEY, REPORT_UNIMPLEMENTED_PAUSE_MS, SUBMIT_TIMEOUT_MS, type ReportSenderDeps } from '../sender';

inDiagIdsBuild();

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const SUBMIT = `${APP_ORIGIN}/api/coordinator.v1.ReportService/Submit`;
let seq = 0;

let world: World;
let tab: AuthSession;
let db: LocalDb;
let timers: ManualTimers;

beforeEach(async () => {
  vi.stubEnv('VITE_ERROR_REPORTS', 'true');
  localStorage.clear();
  world = await World.create();
  tab = world.tab();
  await world.signIn(tab, SUB_A);
  db = await tab.localDb();
  timers = new ManualTimers();
});

afterEach(() => {
  setDiagIds(diagIdsDefault());
  localStorage.clear();
  vi.restoreAllMocks();
});

type ReportInit = MessageInitShape<typeof ClientReportSchema>;
const message = (over: ReportInit = {}) =>
  toJson(
    ClientReportSchema,
    create(ClientReportSchema, {
      reportId: `R${String(++seq).padStart(7, '0')}K`,
      kind: ReportKind.WINDOW_ERROR,
      errorClass: 1,
      connectCode: 17,
      route: 1,
      traces: [TRACE],
      buildId: 'sha-e774239',
      device: 1,
      minute: Math.floor(world.t / 60_000),
      ...over,
    }),
  ) as ReportDraft['message'];

async function put(over: Partial<ReportDraft> = {}, report: ReportInit = {}): Promise<ReportDraft> {
  const m = message(report);
  const d: ReportDraft = { id: (m as { reportId: string }).reportId, owner: SUB_A, created_ms: world.t, bytes: JSON.stringify(m).length, consent: null, message: m, ...over };
  await db.put('report_drafts', d);
  return d;
}

function sender(over: Partial<ReportSenderDeps> = {}) {
  const client = createClient(ReportService, createCoordinatorTransport(tab.fetch));
  return createReportSender({
    db: () => tab.localDb(),
    submit: (req, opts) => client.submit(req, opts),
    sub: () => tab.sub(),
    now: () => world.t,
    timers,
    random: () => 0.5,
    ...over,
  });
}

const submitted = () => world.coord.reports.map((b) => fromJsonString(SubmitRequestSchema, b).report!);
const sentIds = () => submitted().map((r) => r.reportId);
const remaining = async () => (await listDrafts(db)).map((d) => d.id).sort();

describe('M10 consent: what may go', () => {
  it('Always on for A covers only drafts A made after it was turned on, never a Not now, a signed-out or another account draft', async () => {
    const before = await put({ created_ms: world.t - 1 });
    await writePref(db, SUB_A, 'always', world.t);
    const after = await put({ created_ms: world.t + 1 });
    const declined = await put({ created_ms: world.t + 1, consent: 'declined' });
    const signedOut = await put({ created_ms: world.t + 1, owner: null });
    const theirs = await put({ created_ms: world.t + 1, owner: SUB_B });
    world.t += 2;
    await sender().drain();
    expect(sentIds()).toEqual([after.id]);
    expect(await remaining()).toEqual([before.id, declined.id, signedOut.id, theirs.id].sort());
  });

  it('B with no pref row sends nothing, A Always included', async () => {
    await writePref(db, SUB_A, 'always', world.t);
    const tabB = world.tab();
    await world.signIn(tabB, SUB_B);
    tab = tabB;
    await put({ owner: SUB_B, created_ms: world.t + 1 });
    world.t += 2;
    await sender().drain();
    expect(world.coord.reports).toEqual([]);
  });

  it('a tapped draft goes with no pref row; a tapped signed-out draft goes with traces empty (M4b)', async () => {
    const mine = await put({ consent: 'tapped' });
    const signedOut = await put({ consent: 'tapped', owner: null });
    await sender().drain();
    expect(sentIds().sort()).toEqual([mine.id, signedOut.id].sort());
    expect(submitted().find((r) => r.reportId === mine.id)!.traces).toEqual([TRACE]);
    expect(submitted().find((r) => r.reportId === signedOut.id)!.traces).toEqual([]);
    expect(await remaining()).toEqual([]);
  });

  it('signed out: nothing is sent, the drafts wait', async () => {
    await put({ consent: 'tapped' });
    await sender({ sub: () => undefined }).drain();
    expect(world.coord.reports).toEqual([]);
    expect(await remaining()).toHaveLength(1);
  });

  it('the pref is read again right before each Submit: an off stored by another tab (no announce) stops the next one', async () => {
    await writePref(db, SUB_A, 'always', world.t - 10);
    await put();
    await put();
    const client = createClient(ReportService, createCoordinatorTransport(tab.fetch));
    let calls = 0;
    await sender({
      submit: async (req, opts) => {
        calls++;
        const out = await client.submit(req, opts);
        await db.put('report_prefs', { sub: SUB_A, choice: 'ask', always_since_ms: null });
        return out;
      },
    }).drain();
    expect(calls).toBe(1);
    expect(await remaining()).toHaveLength(1);
  });

  it('an off announced mid-drain aborts the unanswered auto Submit and sends 0 more; the drafts stay', async () => {
    await writePref(db, SUB_A, 'always', world.t - 10);
    await put();
    await put();
    let seen: AbortSignal | undefined;
    let calls = 0;
    const s = sender({
      submit: (_req, opts) => {
        calls++;
        seen = opts.signal;
        return new Promise((_resolve, reject) => opts.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
      },
    });
    const drained = s.drain();
    await vi.waitFor(() => expect(calls).toBe(1));
    await writePref(db, SUB_A, 'ask', world.t);
    await drained;
    expect(seen!.aborted).toBe(true);
    expect(calls).toBe(1);
    expect(await remaining()).toHaveLength(2);
    s.stop();
  });

  it('an off does not abort a draft the user tapped', async () => {
    await writePref(db, SUB_A, 'always', world.t - 10);
    await put({ consent: 'tapped' });
    let release!: () => void;
    let seen: AbortSignal | undefined;
    const s = sender({
      submit: (_req, opts) => {
        seen = opts.signal;
        return new Promise((resolve) => {
          release = () => resolve({});
        });
      },
    });
    const drained = s.drain();
    await vi.waitFor(() => expect(seen).toBeDefined());
    await writePref(db, SUB_A, 'ask', world.t);
    // S3b: the off's handler reads the pref asynchronously: give it time to run before judging
    await new Promise((r) => setTimeout(r, 50));
    expect(seen!.aborted).toBe(false);
    release();
    await drained;
    expect(await remaining()).toEqual([]);
    s.stop();
  });

  /** An auto-send of A held unanswered; `act` runs while it is in flight. Returns whether it was aborted. */
  async function autoSendDuring(act: () => Promise<void>): Promise<boolean> {
    await writePref(db, SUB_A, 'always', world.t - 10);
    await put();
    let release!: () => void;
    let seen: AbortSignal | undefined;
    const s = sender({
      submit: (_req, opts) => {
        seen = opts.signal;
        return new Promise((resolve, reject) => {
          release = () => resolve({});
          opts.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        });
      },
    });
    const drained = s.drain();
    await vi.waitFor(() => expect(seen).toBeDefined());
    await act();
    await new Promise((r) => setTimeout(r, 50));
    const aborted = seen!.aborted;
    release();
    await drained;
    s.stop();
    return aborted;
  }

  it('C20: turning Always on (not an off) aborts nothing', async () => {
    expect(await autoSendDuring(() => writePref(db, SUB_A, 'always', world.t))).toBe(false);
  });

  it("C35: another account's off aborts nothing of this account's", async () => {
    expect(await autoSendDuring(() => writePref(db, SUB_B, 'ask', world.t))).toBe(false);
  });

  it("C01: another account's TAPPED draft is never sent as this account", async () => {
    await put({ consent: 'tapped', owner: SUB_B });
    const mine = await put({ consent: 'tapped' });
    await sender().drain();
    expect(sentIds()).toEqual([mine.id]);
    expect(await remaining()).toHaveLength(1);
  });

  it('C22: stop() mid-drain sends nothing more', async () => {
    await put({ consent: 'tapped' });
    await put({ consent: 'tapped' });
    let calls = 0;
    let release!: () => void;
    const s = sender({
      submit: () => {
        calls++;
        return new Promise((resolve) => (release = () => resolve({})));
      },
    });
    const drained = s.drain();
    await vi.waitFor(() => expect(calls).toBe(1));
    s.stop();
    release();
    await drained;
    expect(calls).toBe(1);
  });

  it('C24: Unauthenticated ends the drain: no second Submit, both drafts kept', async () => {
    await put({ consent: 'tapped' });
    await put({ consent: 'tapped' });
    let calls = 0;
    await sender({
      submit: async () => {
        calls++;
        throw new ConnectError('sign in', Code.Unauthenticated);
      },
    }).drain();
    expect(calls).toBe(1);
    expect(await remaining()).toHaveLength(2);
  });

  it('C37: a draft another page sent or deleted meanwhile is not sent again', async () => {
    await put({ consent: 'tapped' });
    const second = await put({ consent: 'tapped' });
    let calls = 0;
    await sender({
      submit: async () => {
        calls++;
        await db.delete('report_drafts', second.id);
        return {};
      },
    }).drain();
    expect(calls).toBe(1);
  });
});

describe('M10 the answers', () => {
  it('OK deletes the draft', async () => {
    await put({ consent: 'tapped' });
    await sender().drain();
    expect(await remaining()).toEqual([]);
    expect(timers.delays()).toEqual([]);
  });

  it('U3b: tells onOutcome what each Submit came to; a listener that throws stops nothing', async () => {
    const bad = await put({ consent: 'tapped' });
    const good = await put({ consent: 'tapped' });
    world.coord.reportAnswers.push({ status: 400, body: { code: 'invalid_argument', message: 'no' } });
    const told: Array<[string, string]> = [];
    await sender({
      onOutcome: (id, outcome) => {
        told.push([id, outcome]);
        throw new Error('listener');
      },
    }).drain();
    expect(told).toEqual([
      [bad.id, 'dropped'],
      [good.id, 'sent'],
    ]);
    expect(await remaining()).toEqual([]);
  });

  it('INVALID_ARGUMENT deletes it and the drain goes on', async () => {
    const bad = await put({ consent: 'tapped' });
    const good = await put({ consent: 'tapped' });
    world.coord.reportAnswers.push({ status: 400, body: { code: 'invalid_argument', message: 'report refused' } });
    await sender().drain();
    expect(sentIds()).toEqual([bad.id, good.id]);
    expect(await remaining()).toEqual([]);
  });

  it('RESOURCE_EXHAUSTED: that report is not resent (report.proto ON A CLIENT); the rest wait for the backoff', async () => {
    const limited = await put({ consent: 'tapped' });
    const next = await put({ consent: 'tapped' });
    world.coord.reportAnswers.push({ status: 429, body: { code: 'resource_exhausted', message: 'limit' } });
    await sender().drain();
    expect(sentIds()).toEqual([limited.id]);
    expect(await remaining()).toEqual([next.id]);
    expect(timers.delays()).toEqual([REPORT_LIMIT_PAUSE_MS]);
  });

  it('S2: after a limit, 0 Submits for 1 h on any trigger (drain, online, a reload): of 20 consented drafts at most 1 goes', async () => {
    for (let i = 0; i < 20; i++) await put({ consent: 'tapped' });
    const win = new EventTarget();
    world.coord.reportAnswers.push({ status: 429, body: { code: 'resource_exhausted', message: 'limit' } });
    const s = sender({ window: win });
    s.start();
    await vi.waitFor(() => expect(world.coord.reports).toHaveLength(1));
    await vi.waitFor(async () => expect(await remaining()).toHaveLength(19));
    const limitedAt = world.t;
    for (const step of [1, 10, 30, 59]) {
      world.t = limitedAt + step * 60_000;
      await s.drain();
      win.dispatchEvent(new Event('online'));
      // a reloaded page: a new sender on the same storage
      await sender().drain();
    }
    world.t = limitedAt + REPORT_LIMIT_PAUSE_MS - 1;
    await s.drain();
    await new Promise((r) => setTimeout(r, 20));
    expect(world.coord.reports).toHaveLength(1);
    expect(await remaining()).toHaveLength(19);
    // the hour is over: any trigger sends again
    world.t = limitedAt + REPORT_LIMIT_PAUSE_MS;
    await s.drain();
    expect(world.coord.reports.length).toBeGreaterThan(1);
    s.stop();
  });

  // OFFLINE-O7 fix round 2 (R2): the sync engine's 1-min retry cap is its own; a report retry still waits up to 5 min,
  // as on develop (its timer runs in hidden tabs too)
  it('after many 5xx answers the longest wait before a report is retried is 5 min, as before OFFLINE-O7', async () => {
    await put({ consent: 'tapped' });
    for (let i = 0; i < 12; i++) world.coord.reportAnswers.push({ status: 500, body: { code: 'internal', message: 'x' } });
    const s = sender({ random: () => 0.999999 });
    await s.drain();
    const waits: number[] = [];
    for (let i = 0; i < 11; i++) {
      await vi.waitFor(() => expect(timers.delays()).toHaveLength(1));
      waits.push(...timers.delays());
      const before = world.coord.reports.length;
      timers.fireAll();
      await vi.waitFor(() => expect(world.coord.reports.length).toBe(before + 1));
    }
    expect(Math.max(...waits)).toBe(299_999);
    s.stop();
  });

  it('S2: a fired pause timer ends the pause, and a 5xx backoff holds onDraft/online triggers until its timer', async () => {
    await put({ consent: 'tapped' });
    world.coord.reportAnswers.push({ status: 500, body: { code: 'internal', message: 'x' } });
    const s = sender();
    await s.drain();
    expect(world.coord.reports).toHaveLength(1);
    await s.drain();
    await s.drain();
    expect(world.coord.reports).toHaveLength(1);
    timers.fireAll();
    await vi.waitFor(async () => expect(await remaining()).toEqual([]));
    expect(world.coord.reports).toHaveLength(2);
    s.stop();
  });

  it('a limit after a backoff replaces the shorter backoff timer with the hour; a stored pause that is not a time is ignored', async () => {
    await put({ consent: 'tapped' });
    await put({ consent: 'tapped' });
    world.coord.reportAnswers.push({ status: 500, body: { code: 'internal', message: 'x' } }, { status: 429, body: { code: 'resource_exhausted', message: 'l' } });
    const s = sender();
    await s.drain();
    expect(timers.delays()).toEqual([1_000]);
    timers.fireAll();
    await vi.waitFor(() => expect(timers.delays()).toEqual([REPORT_LIMIT_PAUSE_MS]));
    s.stop();
    localStorage.setItem(REPORT_PAUSE_KEY, 'not a time');
    world.coord.reportAnswers.length = 0;
    await sender().drain();
    // the 500, the 429 (that draft deleted), then the other draft: the unreadable pause held nothing
    expect(world.coord.reports).toHaveLength(3);
    expect(await remaining()).toEqual([]);
    // the stopped sender's timer is gone, and an OK arms nothing
    expect(timers.delays()).toEqual([]);
  });

  it('a storage that refuses every call keeps the pause in this page only; with no localStorage at all, the same', async () => {
    const refusing = {
      getItem: () => {
        throw new Error('no');
      },
      setItem: () => {
        throw new Error('no');
      },
      removeItem: () => {
        throw new Error('no');
      },
    } as unknown as Storage;
    await put({ consent: 'tapped' });
    await put({ consent: 'tapped' });
    world.coord.reportAnswers.push({ status: 429, body: { code: 'resource_exhausted', message: 'l' } });
    const s = sender({ storage: refusing });
    await s.drain();
    await s.drain();
    expect(world.coord.reports).toHaveLength(1);
    timers.fireAll();
    await vi.waitFor(async () => expect(await remaining()).toEqual([]));
    s.stop();
    await put({ consent: 'tapped' });
    const blocked = vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    try {
      await sender().drain();
    } finally {
      blocked.mockRestore();
    }
    expect(await remaining()).toEqual([]);
  });

  it('F-2: a stored pause never holds longer than its own length from now (a clock moved back, a wrong clock)', async () => {
    await put({ consent: 'tapped' });
    world.coord.reportAnswers.push({ status: 429, body: { code: 'resource_exhausted', message: 'l' } });
    await put({ consent: 'tapped' });
    await sender().drain();
    expect(world.coord.reports).toHaveLength(1);
    // the clock goes back 12 h: the hour's pause must not become 13 h (12 h, not days: the draft's minute must stay
    // inside the contract's window for the send after the hour)
    world.t -= 12 * 60 * 60 * 1000;
    const timers2 = new ManualTimers();
    await sender({ timers: timers2 }).drain();
    expect(world.coord.reports).toHaveLength(1);
    expect(timers2.delays()).toEqual([REPORT_LIMIT_PAUSE_MS]);
    world.t += REPORT_LIMIT_PAUSE_MS;
    await sender({ timers: new ManualTimers() }).drain();
    expect(world.coord.reports).toHaveLength(2);
  });

  it('F-2: a pause written far ahead with no length (a wrong clock, an older form) holds at most 24 h', async () => {
    await put({ consent: 'tapped' });
    localStorage.setItem(REPORT_PAUSE_KEY, String(world.t + 30 * 24 * 60 * 60 * 1000));
    const t = new ManualTimers();
    await sender({ timers: t }).drain();
    expect(world.coord.reports).toHaveLength(0);
    expect(t.delays()).toEqual([REPORT_UNIMPLEMENTED_PAUSE_MS]);
    world.t += REPORT_UNIMPLEMENTED_PAUSE_MS;
    await sender({ timers: new ManualTimers() }).drain();
    expect(world.coord.reports).toHaveLength(1);
  });

  it('UNIMPLEMENTED (the route is not there yet): kept, and nothing is sent for 24 h, across a reload', async () => {
    await put({ consent: 'tapped' });
    world.coord.reportAnswers.push({ status: 501, body: { code: 'unimplemented', message: 'x' } });
    await sender().drain();
    expect(await remaining()).toHaveLength(1);
    expect(timers.delays()).toEqual([REPORT_UNIMPLEMENTED_PAUSE_MS]);
    world.t += REPORT_UNIMPLEMENTED_PAUSE_MS - 1;
    await sender().drain();
    expect(world.coord.reports).toHaveLength(1);
    world.t += 1;
    await sender().drain();
    expect(world.coord.reports).toHaveLength(2);
    expect(await remaining()).toEqual([]);
  });

  it.each([
    ['internal (500)', 500, 'internal'],
    ['unavailable (503)', 503, 'unavailable'],
    ['unknown (502)', 502, 'unknown'],
  ])('%s keeps the draft and retries on the backoff, which grows and resets after an OK', async (_n, status, code) => {
    const d = await put({ consent: 'tapped' });
    world.coord.reportAnswers.push({ status, body: { code, message: 'x' } }, { status, body: { code, message: 'x' } });
    const s = sender();
    await s.drain();
    expect(await remaining()).toEqual([d.id]);
    const first = timers.delays();
    expect(first).toHaveLength(1);
    timers.fireAll();
    await vi.waitFor(() => expect(world.coord.reports).toHaveLength(2));
    await vi.waitFor(() => expect(timers.delays()).toHaveLength(1));
    expect(timers.delays()[0]!).toBeGreaterThan(first[0]!);
    timers.fireAll();
    await vi.waitFor(async () => expect(await remaining()).toEqual([]));
    s.stop();
  });

  it('a network failure keeps the draft with a backoff', async () => {
    await put({ consent: 'tapped' });
    world.net.offline = true;
    await sender().drain();
    expect(await remaining()).toHaveLength(1);
    expect(timers.delays()).toHaveLength(1);
  });

  it('a Submit that never answers times out after SUBMIT_TIMEOUT_MS and is kept', async () => {
    await put({ consent: 'tapped' });
    let opts: { signal?: AbortSignal; timeoutMs?: number } | undefined;
    await sender({
      submit: async (_req, o) => {
        opts = o;
        throw Object.assign(new Error('deadline'), { name: 'ConnectError', code: 4 });
      },
    }).drain();
    expect(opts!.timeoutMs).toBe(SUBMIT_TIMEOUT_MS);
    expect(await remaining()).toHaveLength(1);
  });

  it('unauthenticated keeps the draft and waits for the next trigger, no backoff timer', async () => {
    await put({ consent: 'tapped' });
    world.idp.revokeAll(SUB_A);
    world.t += 10 * 60_000;
    await sender().drain();
    expect(await remaining()).toHaveLength(1);
    expect(timers.delays()).toEqual([]);
  });

  it('a draft the contract would refuse (made more than 15 days ago or broken) is deleted with no Submit', async () => {
    await put({ consent: 'tapped' }, { buildId: 'local' });
    await sender().drain();
    expect(world.coord.reports).toEqual([]);
    expect(await remaining()).toEqual([]);
  });

  it('a draft 14 days old is swept before any send', async () => {
    await put({ consent: 'tapped', created_ms: world.t - REPORT_EXPIRY_MS });
    await sender().drain();
    expect(world.coord.reports).toEqual([]);
    expect(await remaining()).toEqual([]);
  });

  it('drains at start and when the browser says it is online; stop ends both', async () => {
    const win = new EventTarget();
    await put({ consent: 'tapped' });
    world.net.offline = true;
    const s = sender({ window: win });
    s.start();
    await vi.waitFor(() => expect(timers.delays()).toHaveLength(1));
    world.net.offline = false;
    // online inside the backoff waits for it (S2); once the backoff is over, online drains
    win.dispatchEvent(new Event('online'));
    await new Promise((r) => setTimeout(r, 20));
    expect(await remaining()).toHaveLength(1);
    world.t += timers.delays()[0]!;
    win.dispatchEvent(new Event('online'));
    await vi.waitFor(async () => expect(await remaining()).toEqual([]));
    s.stop();
    await put({ consent: 'tapped' });
    win.dispatchEvent(new Event('online'));
    await new Promise((r) => setTimeout(r, 20));
    expect(await remaining()).toHaveLength(1);
  });

  it('a drain asked for while one runs runs once more after it', async () => {
    await put({ consent: 'tapped' });
    const s = sender();
    const a = s.drain();
    const b = s.drain();
    await put({ consent: 'tapped' });
    await Promise.all([a, b]);
    await vi.waitFor(async () => expect(await remaining()).toEqual([]));
  });

  it('a failure inside the sender never escapes it (M7): a store that will not open', async () => {
    await expect(sender({ db: () => Promise.reject(new Error('blocked')) }).drain()).resolves.toBeUndefined();
  });
});

describe('M4 send time: no trace id leaves while ids may not', () => {
  it('a draft made with ids on, then ids off, goes with no traces on every attempt, a nonce retry included', async () => {
    await put({ consent: 'tapped' });
    setDiagIds(false);
    world.coord.restart();
    const from = world.net.sent.length;
    await sender().drain();
    const attempts = world.net.sent.slice(from).filter((r) => r.url === SUBMIT);
    expect(attempts.length).toBe(2);
    for (const a of attempts) expect(await a.text()).not.toContain(TRACE);
    expect(world.statuses().slice(-2)).toEqual([401, 200]);
  });

  it('the sender strips traces itself before the transport (the request it hands to Submit)', async () => {
    await put({ consent: 'tapped' });
    setDiagIds(false);
    const seen: SubmitRequest[] = [];
    await sender({ submit: async (req) => (seen.push(req), {}) }).drain();
    expect(seen[0]!.report!.traces).toEqual([]);
  });

  it('ids on but an off clear still owed: no traces either', async () => {
    await put({ consent: 'tapped' });
    setDiagIds(false);
    setDiagIds(true);
    const seen: SubmitRequest[] = [];
    await sender({ submit: async (req) => (seen.push(req), {}) }).drain();
    expect(seen[0]!.report!.traces).toEqual([]);
  });

  it('ids on, nothing owed: the draft traces go', async () => {
    await put({ consent: 'tapped' });
    const seen: SubmitRequest[] = [];
    await sender({ submit: async (req) => (seen.push(req), {}) }).drain();
    expect(seen[0]!.report!.traces).toEqual([TRACE]);
  });
});

describe('M4 the DPoP attempt gate strips report traces like Push origin_trace (originTraceGate.ts)', () => {
  const body = () => JSON.stringify({ report: { ...(message() as object) } });

  it('while ids may not leave, every attempt of a Submit sent with traces goes without them', async () => {
    setDiagIds(false);
    world.coord.restart();
    const from = world.net.sent.length;
    await tab.fetch(SUBMIT, { method: 'POST', headers: { 'content-type': 'application/json' }, body: body() });
    const attempts = world.net.sent.slice(from).filter((r) => r.url === SUBMIT);
    expect(attempts).toHaveLength(2);
    for (const a of attempts) {
      const text = await a.text();
      expect(text).not.toContain(TRACE);
      expect(JSON.parse(text).report.reportId).toMatch(/^R/);
    }
  });

  it('while ids may leave the body goes as given', async () => {
    const from = world.net.sent.length;
    const given = body();
    await tab.fetch(SUBMIT, { method: 'POST', headers: { 'content-type': 'application/json' }, body: given });
    expect(await world.net.sent.slice(from).find((r) => r.url === SUBMIT)!.text()).toBe(given);
  });

  it('a Submit body it cannot read while ids are off is refused, not sent', async () => {
    setDiagIds(false);
    const from = world.net.sent.length;
    await expect(tab.fetch(SUBMIT, { method: 'POST', body: new Blob(['x']) })).rejects.toThrow(/not sent/);
    expect(world.net.sent.slice(from).filter((r) => r.url === SUBMIT)).toEqual([]);
  });
});
