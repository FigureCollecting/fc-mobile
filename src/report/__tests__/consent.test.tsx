// LGMOB-2 U3b: the consent the user gives, through the sheet (ReportPrompt) and the controller behind it and the
// Settings switch (consent.ts), over the real sender, transport, DPoP fetch and a coordinator edge
// (auth/__tests__/fakes.ts). U1t no tap, no send; U2t what the sheet shows is the request body byte for byte; U3t
// Always send per account, made-after only, an off stops queued and other-tab sends; U4t offline, 5xx, invalid and a
// pause (F-5); U5t signed out; U6t the switch's controller half (Settings.reports.test.tsx has its screen); U7t the
// checkbox.
import { create, toJson, type MessageInitShape } from '@bufbuild/protobuf';
import { signal } from '@preact/signals';
import { createClient } from '@connectrpc/connect';
import { ClientReportSchema, ReportKind, ReportService } from '@figurecollecting/fc-api-contract';
import { act, cleanup, render, screen, waitFor } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCoordinatorTransport } from '../../api/transport';
import { diagIdsDefault, setDiagIds } from '../../auth/diagIds';
import { APP_ORIGIN, SUB_A, SUB_B } from '../../auth/__tests__/fakes';
import { compareInit, compareUrl, World } from '../../auth/__tests__/world';
import type { AuthSession, AuthStatus } from '../../auth/session';
import type { LocalDb } from '../../storage/localDb';
import { ManualTimers } from '../../sync/__tests__/engineSupport';
import { inDiagIdsBuild } from '../../test/diagIdsBuild';
import { createReportConsent, sessionAccounts, type ReportConsentController } from '../consent';
import { REPORT_TEXT, reportConsent } from '../consentState';
import { listDrafts, readPref, REPORT_EXPIRY_MS, type ReportDraft } from '../drafts';
import ReportPrompt from '../ReportPrompt';
import { createReportSender, REPORT_LIMIT_PAUSE_MS, REPORT_PAUSE_KEY, type ReportSender } from '../sender';

vi.mock('framer-motion', () => import('../../test/framerMotionMock'));

inDiagIdsBuild();

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
let seq = 0;

let world: World;
let tab: AuthSession;
let db: LocalDb;
let timers: ManualTimers;
let pages: Array<{ sender: ReportSender; consent: ReportConsentController }>;

/** A page of the device: its session on the device's localStorage, where the account epoch is (session.current()). */
const devicePage = () => world.tab({ localStorage });

beforeEach(async () => {
  vi.stubEnv('VITE_ERROR_REPORTS', 'true');
  localStorage.clear();
  world = await World.create();
  tab = devicePage();
  await world.signIn(tab, SUB_A);
  db = await tab.localDb();
  timers = new ManualTimers();
  pages = [];
});

afterEach(() => {
  cleanup();
  for (const p of pages) {
    p.sender.stop();
    p.consent.stop();
  }
  reportConsent.value = undefined;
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

/** The bodies the transport handed to the DPoP fetch for a Submit, decoded as UTF-8 (U2t's fetch spy). */
let spied: string[] = [];

/** ACCT-SWITCH: run as a Submit is about to read its token (the race test changes the account here). */
let beforeSubmit: (() => Promise<void>) | undefined;

/** One page of the app: its sender and its consent controller on `session`, wired as start.ts wires them. */
function page(session: AuthSession = tab, win: EventTarget = new EventTarget()) {
  // ACCT-SWITCH: a Submit goes only with the credentials of the account that sends it (`as`)
  const clientAs = (as: string) =>
    createClient(
      ReportService,
      createCoordinatorTransport(async (input, init) => {
        if (input.includes('ReportService')) {
          spied.push(new TextDecoder().decode(init!.body as Uint8Array));
          await beforeSubmit?.();
        }
        return session.fetch(input, { ...init, account: as });
      }),
    );
  const { sub, account } = sessionAccounts(session);
  let consent: ReportConsentController | undefined;
  const sender = createReportSender({
    db: () => session.localDb(),
    submit: (req, opts, as) => clientAs(as).submit(req, opts),
    sub,
    now: () => world.t,
    timers,
    random: () => 0.5,
    window: win,
    onOutcome: (id, outcome) => consent?.outcome(id, outcome),
  });
  consent = createReportConsent({ db: () => session.localDb(), sub, account, drain: () => sender.drain(), now: () => world.t });
  pages.push({ sender, consent });
  return { sender, consent, win };
}

const sentIds = () => world.coord.reports.map((b) => (JSON.parse(b) as { report: { reportId: string } }).report.reportId);
const consentOf = async (id: string) => (await db.get('report_drafts', id))?.consent;

/**
 * ACCT-SWITCH: a page that signed out has left for the end-session, and its sign-out latch refuses a sign-in for its
 * life (src/auth/session.ts), so the next account on the device signs in in a fresh page (signed out if no `sub`).
 */
async function nextPage(sub?: string): Promise<AuthSession> {
  const next = devicePage();
  if (sub === undefined) await next.start();
  else await world.signIn(next, sub);
  return next;
}

/** While this page still shows A, another tab signs A out and a fresh page signs `sub` in (returned). */
async function otherTabSwitchesTo(sub: string): Promise<AuthSession> {
  const other = devicePage();
  await other.start();
  await other.signOut();
  return nextPage(sub);
}

/** This page's next token request (its sync, a Submit) reads the device's account again (session.ts requireSub). */
const tokenRequest = (session: AuthSession) => session.fetch(compareUrl, compareInit()).catch(() => undefined);

beforeEach(() => {
  spied = [];
  beforeSubmit = undefined;
});

/**
 * The accounts whose access tokens went with any Submit, each once (a fresh page's first Submit is sent again for the
 * DPoP nonce), from the fake IdP's `at-<n>-<first 4 of the sub>` tokens.
 */
const submittedAs = () => [
  ...new Set(world.net.sent.filter((r) => r.url.includes('ReportService/Submit')).map((r) => r.headers.get('authorization')?.split('-').at(-1))),
];

describe('U1t no pref row: a draft is never sent without a tap', () => {
  it('0 Submits across capture, start, online and a reload; the draft is asked about', async () => {
    const d = await put();
    const one = page();
    one.sender.start();
    await one.sender.drain();
    await one.consent.refresh();
    expect(one.consent.ask.value).toMatchObject({ id: d.id, state: 'ask' });
    one.win.dispatchEvent(new Event('online'));
    await one.sender.drain();
    // a reload: a new page on the same device
    one.sender.stop();
    const two = page();
    two.sender.start();
    await two.sender.drain();
    await two.consent.refresh();
    expect(two.consent.ask.value?.id).toBe(d.id);
    expect(world.coord.reports).toEqual([]);
    expect(await readPref(db, SUB_A)).toBeUndefined();
    expect((await listDrafts(db)).map((x) => x.id)).toEqual([d.id]);
  });
});

describe('U2t the sheet: what it shows is what is sent', () => {
  async function shown(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByRole('button', { name: REPORT_TEXT.see }));
    return screen.getByTestId('report-body');
  }

  it.each([
    ['ids on', true],
    ['ids off', false],
  ])('%s: tap Send makes exactly 1 Submit whose body, decoded as UTF-8, === the shown text; the number shows after OK', async (_label, idsOn) => {
    setDiagIds(idsOn);
    const d = await put();
    const p = page();
    reportConsent.value = p.consent;
    const user = userEvent.setup();
    render(<ReportPrompt />);
    await act(() => p.consent.refresh());
    expect(screen.getByText(REPORT_TEXT.ask)).toBeInTheDocument();
    const body = await shown(user);
    const text = body.textContent!;
    // the compact Connect JSON, not a pretty one: no newline, no indent
    expect(text).not.toMatch(/\n|  /);
    expect(text.includes(TRACE)).toBe(idsOn);
    expect(screen.getByText(REPORT_TEXT.number(d.id))).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: REPORT_TEXT.send }));
    await screen.findByText(REPORT_TEXT.sent);
    expect(screen.getByText(REPORT_TEXT.number(d.id))).toBeInTheDocument();
    expect(spied).toHaveLength(1);
    // never a parsed comparison: the bytes as text, as the sheet has them
    expect(spied[0] === text).toBe(true);
    // and as they left the page, after the DPoP attempt gate
    expect(world.coord.reports).toEqual([text]);
    expect(sentIds()).toEqual([d.id]);
    expect(await listDrafts(db)).toEqual([]);
  });

  it('Not now stores declined, closes, and asks about the next draft; Close after a send asks about the next one too', async () => {
    const first = await put();
    world.t += 1000;
    const second = await put();
    const p = page();
    reportConsent.value = p.consent;
    const user = userEvent.setup();
    render(<ReportPrompt />);
    await act(() => p.consent.refresh());
    await user.click(screen.getByRole('button', { name: REPORT_TEXT.notNow }));
    await waitFor(() => expect(p.consent.ask.value?.id).toBe(second.id));
    expect(await consentOf(first.id)).toBe('declined');
    await user.click(screen.getByRole('button', { name: REPORT_TEXT.send }));
    await screen.findByText(REPORT_TEXT.sent);
    await user.click(screen.getByRole('button', { name: REPORT_TEXT.close }));
    await waitFor(() => expect(p.consent.ask.value).toBeUndefined());
    expect(sentIds()).toEqual([second.id]);
    // the declined one stays on the device, never sent, until it expires
    expect((await listDrafts(db)).map((x) => x.id)).toEqual([first.id]);
  });

  it('closing the sheet without an answer (the backdrop) is a Not now', async () => {
    const d = await put();
    const p = page();
    reportConsent.value = p.consent;
    render(<ReportPrompt />);
    await act(() => p.consent.refresh());
    const user = userEvent.setup();
    await user.click(document.querySelector('.bottom-sheet__backdrop')!);
    await waitFor(() => expect(p.consent.ask.value).toBeUndefined());
    expect(await consentOf(d.id)).toBe('declined');
    expect(world.coord.reports).toEqual([]);
  });

  // CHAL1 S5: a hanging Send no longer holds the sheet over the app for 30 s; the tapped Send is already stored
  it('closing the sheet while a Send runs closes it; the tapped Send stays stored, goes, and no result pops up after', async () => {
    const d = await put();
    let release!: () => void;
    const p = page();
    const gate = createReportConsent({
      db: () => tab.localDb(),
      sub: () => SUB_A,
      drain: () => new Promise<void>((r) => (release = r)).then(() => p.sender.drain()),
      now: () => world.t,
    });
    pages.push({ sender: p.sender, consent: gate });
    reportConsent.value = gate;
    render(<ReportPrompt />);
    await act(() => gate.refresh());
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: REPORT_TEXT.send }));
    await waitFor(() => expect(gate.ask.value?.state).toBe('sending'));
    expect(screen.getByRole('button', { name: REPORT_TEXT.send })).toBeDisabled();
    await user.click(document.querySelector('.bottom-sheet__backdrop')!);
    await waitFor(() => expect(gate.ask.value).toBeUndefined());
    expect(screen.queryByText(REPORT_TEXT.ask)).toBeNull();
    expect(await consentOf(d.id)).toBe('tapped');
    await waitFor(() => expect(release).toBeDefined());
    await act(async () => release());
    await waitFor(() => expect(sentIds()).toEqual([d.id]));
    await act(() => gate.refresh());
    expect(gate.ask.value).toBeUndefined();
    expect(screen.queryByText(REPORT_TEXT.number(d.id))).toBeNull();
  });

  it('closing a running Send asks about the next draft, and the first Send\'s result never replaces that ask', async () => {
    const d = await put();
    world.t += 1;
    const next = await put();
    let release!: () => void;
    const p = page();
    const gate = createReportConsent({
      db: () => tab.localDb(),
      sub: () => SUB_A,
      drain: () => new Promise<void>((r) => (release = r)).then(() => p.sender.drain()),
      now: () => world.t,
    });
    pages.push({ sender: p.sender, consent: gate });
    await gate.refresh();
    const sending = gate.answer(true);
    await vi.waitFor(() => expect(gate.ask.value?.state).toBe('sending'));
    gate.close();
    await vi.waitFor(() => expect(gate.ask.value).toMatchObject({ id: next.id, state: 'ask' }));
    await vi.waitFor(() => expect(release).toBeDefined());
    release();
    await sending;
    expect(gate.ask.value).toMatchObject({ id: next.id, state: 'ask' });
    expect(sentIds()).toEqual([d.id]);
  });

  it('closing at the instant Send starts (with Always checked) never asks about the same draft again', async () => {
    const d = await put();
    const p = page();
    await p.consent.refresh();
    const off = p.consent.ask.subscribe((a) => {
      if (a?.state === 'sending') p.consent.close();
    });
    await p.consent.answer(true, true);
    off();
    await p.consent.refresh();
    expect(p.consent.ask.value).toBeUndefined();
    expect(sentIds()).toEqual([d.id]);
  });

  it('a store failing after the sheet was closed mid-Send leaves the next ask in place', async () => {
    await put();
    world.t += 1;
    const next = await put();
    const p = page();
    let fail = false;
    const gate = createReportConsent({
      db: () => tab.localDb(),
      sub: () => SUB_A,
      drain: async () => {
        await vi.waitFor(() => expect(gate.ask.value?.id).toBe(next.id));
        fail = true;
        throw new Error('drain failed');
      },
      now: () => world.t,
    });
    pages.push({ sender: p.sender, consent: gate });
    await gate.refresh();
    const sending = gate.answer(true);
    await vi.waitFor(() => expect(gate.ask.value?.state).toBe('sending'));
    gate.close();
    await sending;
    expect(fail).toBe(true);
    expect(gate.ask.value).toMatchObject({ id: next.id, state: 'ask' });
  });

  it('closing the result of a Send is Done', async () => {
    const d = await put();
    let release!: () => void;
    const p = page();
    const gate = createReportConsent({
      db: () => tab.localDb(),
      sub: () => SUB_A,
      drain: () => new Promise<void>((r) => (release = r)).then(() => p.sender.drain()),
      now: () => world.t,
    });
    pages.push({ sender: p.sender, consent: gate });
    reportConsent.value = gate;
    render(<ReportPrompt />);
    await act(() => gate.refresh());
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: REPORT_TEXT.send }));
    await waitFor(() => expect(release).toBeDefined());
    await act(async () => release());
    await waitFor(() => expect(gate.ask.value?.state).toBe('waiting'));
    // the sender here has no outcome listener on this controller: the draft went, but the sheet was told nothing
    expect(sentIds()).toEqual([d.id]);
    await user.click(document.querySelector('.bottom-sheet__backdrop')!);
    await waitFor(() => expect(gate.ask.value).toBeUndefined());
  });

  it('nothing is drawn before the reports have started, or with nothing to ask', async () => {
    const view = render(<ReportPrompt />);
    expect(view.container.textContent).toBe('');
    const p = page();
    reportConsent.value = p.consent;
    await act(() => p.consent.refresh());
    expect(screen.queryByText(REPORT_TEXT.ask)).toBeNull();
  });
});

describe('U3t Always send', () => {
  it('on: new drafts auto-send on online, earlier and Not now drafts do not; off: queued drafts are not sent', async () => {
    const before = await put();
    world.t += 1000;
    const p = page();
    await p.consent.setAlways(true);
    world.t += 1000;
    const declined = await put({ consent: 'declined' });
    const fresh = await put();
    p.win.dispatchEvent(new Event('online'));
    await p.sender.drain();
    expect(sentIds()).toEqual([fresh.id]);
    // the one made before Always is asked about; Always never covers it
    await p.consent.refresh();
    expect(p.consent.ask.value?.id).toBe(before.id);
    await p.consent.setAlways(false);
    world.t += 1000;
    const queued = await put();
    p.win.dispatchEvent(new Event('online'));
    await p.sender.drain();
    expect(sentIds()).toEqual([fresh.id]);
    expect((await listDrafts(db)).map((x) => x.id).sort()).toEqual([before.id, declined.id, queued.id].sort());
  });

  it('on: a draft it covers is never asked about, even while it cannot go (offline)', async () => {
    const p = page();
    await p.consent.setAlways(true);
    world.t += 1000;
    world.net.offline = true;
    const d = await put();
    await p.sender.drain();
    await p.consent.refresh();
    expect(p.consent.ask.value).toBeUndefined();
    expect((await listDrafts(db)).map((x) => x.id)).toEqual([d.id]);
  });

  it('a second tab sends nothing after the off is stored (the pref is read before each Submit)', async () => {
    const p = page();
    await p.consent.setAlways(true);
    world.t += 1000;
    await put();
    const other = devicePage();
    await other.start();
    const q = page(other);
    await p.consent.setAlways(false);
    q.sender.start();
    await q.sender.drain();
    expect(world.coord.reports).toEqual([]);
  });

  it('turning it on drains at once: a draft made since goes', async () => {
    const p = page();
    await p.consent.setAlways(true);
    await p.consent.setAlways(false);
    world.t += 1000;
    // made while off, then Always on again: always_since is now, so it is not covered
    const whileOff = await put();
    world.t += 1000;
    await p.consent.setAlways(true);
    world.t += 1000;
    const after = await put();
    await p.consent.setAlways(true);
    await p.sender.drain();
    expect(sentIds()).toEqual([after.id]);
    expect((await listDrafts(db)).map((x) => x.id)).toEqual([whileOff.id]);
  });
});

describe('U4t not sent at once', () => {
  it('offline: "not sent yet" with the number and the pause note; the tapped Send survives a reload and goes once online', async () => {
    const d = await put();
    const p = page();
    reportConsent.value = p.consent;
    render(<ReportPrompt />);
    await act(() => p.consent.refresh());
    world.net.offline = true;
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: REPORT_TEXT.send }));
    await screen.findByText(REPORT_TEXT.waiting);
    expect(screen.getByText(REPORT_TEXT.number(d.id))).toBeInTheDocument();
    expect(screen.getByText(REPORT_TEXT.pause)).toBeInTheDocument();
    expect(await consentOf(d.id)).toBe('tapped');
    expect(world.coord.reports).toEqual([]);
    // a reload, then the browser is online again
    cleanup();
    p.sender.stop();
    world.net.offline = false;
    const q = page();
    q.sender.start();
    q.win.dispatchEvent(new Event('online'));
    await q.sender.drain();
    expect(sentIds()).toEqual([d.id]);
  });

  it('a later send of a waiting draft turns the sheet to Sent', async () => {
    const d = await put();
    const p = page();
    reportConsent.value = p.consent;
    render(<ReportPrompt />);
    await act(() => p.consent.refresh());
    world.coord.reportAnswers.push({ status: 503, body: { code: 'unavailable', message: 'down' } });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: REPORT_TEXT.send }));
    await screen.findByText(REPORT_TEXT.waiting);
    // 5xx: kept, retried on the backoff
    expect(timers.delays()).toHaveLength(1);
    expect(timers.delays()[0]).toBeGreaterThan(0);
    expect((await listDrafts(db)).map((x) => x.id)).toEqual([d.id]);
    await act(async () => {
      timers.fireAll();
      await p.sender.drain();
    });
    await screen.findByText(REPORT_TEXT.sent);
    expect(sentIds()).toEqual([d.id, d.id]);
  });

  it('INVALID_ARGUMENT: deleted, and the sheet says it was not sent', async () => {
    const d = await put();
    const p = page();
    reportConsent.value = p.consent;
    render(<ReportPrompt />);
    await act(() => p.consent.refresh());
    world.coord.reportAnswers.push({ status: 400, body: { code: 'invalid_argument', message: 'no' } });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: REPORT_TEXT.send }));
    await screen.findByText(REPORT_TEXT.notSent);
    expect(screen.getByText(REPORT_TEXT.number(d.id))).toBeInTheDocument();
    expect(sentIds()).toEqual([d.id]);
    expect(await listDrafts(db)).toEqual([]);
    expect(screen.queryByText(REPORT_TEXT.pause)).toBeNull();
  });

  // CHAL1 S2: on a limit the sender deletes the draft, so the sheet must not say it stays on this phone
  it('RESOURCE_EXHAUSTED: deleted, and the sheet says it was not sent', async () => {
    const d = await put();
    const p = page();
    reportConsent.value = p.consent;
    render(<ReportPrompt />);
    await act(() => p.consent.refresh());
    world.coord.reportAnswers.push({ status: 429, body: { code: 'resource_exhausted', message: 'limit' } });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: REPORT_TEXT.send }));
    await screen.findByText(REPORT_TEXT.notSent);
    expect(screen.getByText(REPORT_TEXT.number(d.id))).toBeInTheDocument();
    expect(screen.queryByText(REPORT_TEXT.waiting)).toBeNull();
    expect(sentIds()).toEqual([d.id]);
    expect(await listDrafts(db)).toEqual([]);
  });

  it('F-5: a pause (1 h after a limit) holds a tapped Send too, and the sheet says so', async () => {
    const d = await put();
    localStorage.setItem(REPORT_PAUSE_KEY, `${world.t + REPORT_LIMIT_PAUSE_MS}:${REPORT_LIMIT_PAUSE_MS}`);
    const p = page();
    reportConsent.value = p.consent;
    render(<ReportPrompt />);
    await act(() => p.consent.refresh());
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: REPORT_TEXT.send }));
    await screen.findByText(REPORT_TEXT.waiting);
    expect(screen.getByText(REPORT_TEXT.pause)).toBeInTheDocument();
    expect(REPORT_TEXT.pause).toMatch(/1 hour/);
    expect(REPORT_TEXT.pause).toMatch(/24 hours/);
    expect(world.coord.reports).toEqual([]);
    expect(await consentOf(d.id)).toBe('tapped');
  });

  it('a draft another page has sent meanwhile: the sheet closes instead of waiting on it', async () => {
    const d = await put();
    const p = page();
    await p.consent.refresh();
    await db.delete('report_drafts', d.id);
    await p.consent.answer(true);
    expect(p.consent.ask.value).toBeUndefined();
    expect(world.coord.reports).toEqual([]);
  });
});

describe('U5t signed out', () => {
  it('no Submit and no ask; the draft waits; after sign-in a signed-out draft is asked about and goes with no traces', async () => {
    await tab.signOut();
    // the signed-out page the sign-in server sends the browser back to; it signs in itself below
    const out = await nextPage();
    const d = await put({ owner: null });
    const p = page(out);
    p.sender.start();
    await p.sender.drain();
    await p.consent.refresh();
    expect(p.consent.ask.value).toBeUndefined();
    expect(p.consent.always.value).toBeUndefined();
    expect(world.coord.reports).toEqual([]);
    await world.signIn(out, SUB_A);
    await p.consent.refresh();
    expect(p.consent.ask.value).toMatchObject({ id: d.id, state: 'ask' });
    expect(p.consent.ask.value!.body).not.toContain(TRACE);
    await p.consent.answer(true);
    expect(sentIds()).toEqual([d.id]);
    expect(world.coord.reports[0]).not.toContain(TRACE);
  });

  it('signing out while a draft is asked about takes the sheet away', async () => {
    await put();
    const p = page();
    await p.consent.refresh();
    expect(p.consent.ask.value).toBeDefined();
    await tab.signOut();
    await p.consent.refresh();
    expect(p.consent.ask.value).toBeUndefined();
  });

  // The controller outlives the account change only while its page stays: another tab switches the device to B
  // (this page's own sign-out leaves it). Its session reads B at its next token request.
  it("an ask left over from another account is not answered as this one's (another tab switched; this page's next token request read B)", async () => {
    const a = await put();
    const p = page();
    await p.consent.refresh();
    // A's draft is asked about; the device now belongs to B (the account clear removes A's drafts later)
    await otherTabSwitchesTo(SUB_B);
    await tokenRequest(tab);
    await db.put('report_drafts', { ...a });
    await p.consent.answer(true);
    expect(await consentOf(a.id)).toBeNull();
    expect(world.coord.reports).toEqual([]);
  });

  // ACCT-SWITCH: a report answered as A goes only with A's credentials, or not at all; refused, it stays A's
  it("a Send tapped on A's page after another tab switched to B (no request since): nothing goes, A's draft stays unanswered, and A is asked again", async () => {
    const a = await put();
    const p = page();
    await p.consent.refresh();
    expect(p.consent.ask.value).toMatchObject({ id: a.id, state: 'ask' });
    const b = await otherTabSwitchesTo(SUB_B);
    // A's draft is still on the device: this page drafted it after the switch (its capture names its own account), or
    // the sign-out's clear of A's drafts failed
    await db.put('report_drafts', { ...a });
    await p.consent.answer(true);
    expect(world.coord.reports).toEqual([]);
    expect(submittedAs()).toEqual([]);
    expect(await db.get('report_drafts', a.id)).toMatchObject({ id: a.id, owner: SUB_A, consent: null });
    expect(p.consent.ask.value).toBeUndefined();
    const bPage = page(b);
    await bPage.consent.refresh();
    expect(bPage.consent.ask.value).toBeUndefined();
    // A signs in again: asked about it again, and its Send goes with A's credentials
    const again = page(await nextPage(SUB_A));
    await again.consent.refresh();
    expect(again.consent.ask.value).toMatchObject({ id: a.id, state: 'ask' });
    await again.consent.answer(true);
    expect(sentIds()).toEqual([a.id]);
    expect(submittedAs()).toEqual([SUB_A.slice(0, 4)]);
  });

  it("a Send A tapped, with the account changed after the sender's checks and before its token read: nothing goes, the draft is kept, and it goes as A when A is back", async () => {
    const a = await put();
    const p = page();
    await p.consent.refresh();
    let b: AuthSession | undefined;
    beforeSubmit = async () => {
      beforeSubmit = undefined;
      const tapped = await db.get('report_drafts', a.id);
      b = await otherTabSwitchesTo(SUB_B);
      // still on the device, as above (the sign-out's clear of A's drafts failed)
      await db.put('report_drafts', tapped!);
    };
    await p.consent.answer(true);
    expect(world.coord.reports).toEqual([]);
    expect(submittedAs()).toEqual([]);
    // A's own tap is kept with the draft, which is neither sent nor deleted
    expect(await db.get('report_drafts', a.id)).toMatchObject({ id: a.id, owner: SUB_A, consent: 'tapped' });
    await p.consent.refresh();
    expect(p.consent.ask.value).toBeUndefined();
    const bPage = page(b);
    await bPage.consent.refresh();
    await bPage.sender.drain();
    expect(bPage.consent.ask.value).toBeUndefined();
    expect(world.coord.reports).toEqual([]);
    // A signs in again: the report A tapped goes, with A's credentials
    const again = page(await nextPage(SUB_A));
    await again.sender.drain();
    expect(sentIds()).toEqual([a.id]);
    expect(submittedAs()).toEqual([SUB_A.slice(0, 4)]);
  });

  // CHAL1 S1 (G1): the owner guard in read() is pinned; without it B's draft would be asked about as A's
  it('G1 a draft of account B left on the device is never asked about while A is signed in', async () => {
    await put({ owner: SUB_B });
    const p = page();
    await p.consent.refresh();
    expect(p.consent.ask.value).toBeUndefined();
  });

  // CHAL1 S6 (C3): a Send result outlives neither the sign-out nor the account
  it('C3 a result shown for A is gone after a sign-out, and B never sees A\'s report number', async () => {
    const d = await put();
    const p = page();
    reportConsent.value = p.consent;
    render(<ReportPrompt />);
    await act(() => p.consent.refresh());
    world.net.offline = true;
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: REPORT_TEXT.send }));
    await screen.findByText(REPORT_TEXT.waiting);
    await act(async () => {
      await tab.signOut();
      await p.consent.refresh();
    });
    expect(p.consent.ask.value).toBeUndefined();
    world.net.offline = false;
    // this page has left; B signs in in a fresh page while this one's controller is still around, and B's own sheet
    // is the one on screen
    let q: ReturnType<typeof page> | undefined;
    await act(async () => {
      q = page(await nextPage(SUB_B));
      await p.consent.refresh();
      reportConsent.value = q.consent;
      await q.consent.refresh();
    });
    expect(p.consent.ask.value).toBeUndefined();
    expect(q!.consent.ask.value).toBeUndefined();
    expect(screen.queryByText(REPORT_TEXT.number(d.id))).toBeNull();
    expect(screen.queryByText(REPORT_TEXT.waiting)).toBeNull();
  });

  it('a result shown for A is dropped when the next read finds B signed in (no signed-out read between; another tab switched)', async () => {
    const d = await put();
    const p = page();
    world.net.offline = true;
    await p.consent.refresh();
    await p.consent.answer(true);
    expect(p.consent.ask.value).toMatchObject({ id: d.id, state: 'waiting' });
    world.net.offline = false;
    // this page stays; another tab signs A out and B in, and this page's next token request reads B
    const bSession = await otherTabSwitchesTo(SUB_B);
    await tokenRequest(tab);
    const b = await put({ owner: SUB_B });
    await p.consent.refresh();
    // A's result is gone; this page, whose account another page changed, asks nothing until its reload ...
    expect(p.consent.ask.value).toBeUndefined();
    // ... and B's draft is asked about on B's own page
    const q = page(bSession);
    await q.consent.refresh();
    expect(q.consent.ask.value).toMatchObject({ id: b.id, state: 'ask' });
  });

  // R1 (recheck): the same two on a page whose current() stays true (no localStorage, so no epoch to read), so #186's
  // own guards are what hold: the owner check in answer() and the result's account in read()
  async function pageThatSeesNoEpoch() {
    const s = world.tab();
    await s.start();
    expect(s.sub()).toBe(SUB_A);
    return { s, p: page(s) };
  }

  it("same page, current() true: an ask left over from A is not answered once this page's session reads B", async () => {
    const a = await put();
    const { s, p } = await pageThatSeesNoEpoch();
    await p.consent.refresh();
    expect(p.consent.ask.value).toMatchObject({ id: a.id, state: 'ask' });
    await otherTabSwitchesTo(SUB_B);
    await tokenRequest(s);
    expect([s.current(), s.sub()]).toEqual([true, SUB_B]);
    await db.put('report_drafts', { ...a });
    await p.consent.answer(true);
    expect(await consentOf(a.id)).toBeNull();
    expect(world.coord.reports).toEqual([]);
  });

  it("same page, current() true: A's result is dropped when the next read finds B, and B's own ask shows", async () => {
    const d = await put();
    const { s, p } = await pageThatSeesNoEpoch();
    world.net.offline = true;
    await p.consent.refresh();
    await p.consent.answer(true);
    expect(p.consent.ask.value).toMatchObject({ id: d.id, state: 'waiting' });
    world.net.offline = false;
    await otherTabSwitchesTo(SUB_B);
    await tokenRequest(s);
    expect([s.current(), s.sub()]).toEqual([true, SUB_B]);
    const b = await put({ owner: SUB_B });
    await p.consent.refresh();
    expect(p.consent.ask.value).toMatchObject({ id: b.id, state: 'ask' });
  });

  it('a result stays for the account it was shown for: a refresh by A keeps it', async () => {
    const d = await put();
    const p = page();
    world.net.offline = true;
    await p.consent.refresh();
    await p.consent.answer(true);
    await put();
    await p.consent.refresh();
    expect(p.consent.ask.value).toMatchObject({ id: d.id, state: 'waiting' });
  });

  // CHAL2 R6: "Not sent yet" must outlast the session going offline or needing a new sign-in (still A's account)
  it('R6 a result stays when a Send with a stale token goes offline and the status refresh runs', async () => {
    const d = await put();
    const p = page();
    reportConsent.value = p.consent;
    render(<ReportPrompt />);
    await act(() => p.consent.refresh());
    world.t += 6 * 3600_000;
    world.net.offline = true;
    await userEvent.setup().click(screen.getByRole('button', { name: REPORT_TEXT.send }));
    await vi.waitFor(() => expect(p.consent.ask.value?.state).toBe('waiting'));
    expect(tab.status.peek()).toBe('offline');
    await act(() => p.consent.refresh());
    expect(p.consent.ask.value).toMatchObject({ id: d.id, state: 'waiting' });
    expect(screen.getByText(REPORT_TEXT.waiting)).toBeTruthy();
    expect(await consentOf(d.id)).toBe('tapped');
  });

  it('a result stays when the session needs a new sign-in, and goes on the sign-out after it', async () => {
    const d = await put();
    const p = page();
    world.net.offline = true;
    await p.consent.refresh();
    await p.consent.answer(true);
    world.net.offline = false;
    world.idp.revokeAll(SUB_A);
    world.t += 6 * 3600_000;
    await tab.fetch(`${APP_ORIGIN}/x`).catch(() => undefined);
    expect(tab.status.peek()).toBe('reauth-required');
    await p.consent.refresh();
    expect(p.consent.ask.value).toMatchObject({ id: d.id, state: 'waiting' });
    await tab.signOut();
    await p.consent.refresh();
    expect(p.consent.ask.value).toBeUndefined();
  });

  it('a draft still waiting for an answer is not asked about while the session is offline', async () => {
    await put();
    const p = page();
    await p.consent.refresh();
    expect(p.consent.ask.value?.state).toBe('ask');
    world.t += 6 * 3600_000;
    world.net.offline = true;
    await tab.fetch(`${APP_ORIGIN}/x`).catch(() => undefined);
    expect(tab.status.peek()).toBe('offline');
    await p.consent.refresh();
    expect(p.consent.ask.value).toBeUndefined();
  });
});

describe('sessionAccounts: the two views of the session the controller reads', () => {
  const fake = (status: AuthStatus, sub: string | undefined, current = true) => ({ status: signal(status), sub: () => sub, current: () => current });
  it('sub is the signed-in account only; account is held until signed out', () => {
    for (const [status, sub, account] of [
      ['signed-in', SUB_A, SUB_A],
      ['offline', undefined, SUB_A],
      ['reauth-required', undefined, SUB_A],
      ['signed-out', undefined, undefined],
    ] as const) {
      const v = sessionAccounts(fake(status, SUB_A));
      expect([status, v.sub(), v.account()]).toEqual([status, sub, account]);
    }
  });

  // ACCT-SWITCH: the page's own view is stale once another page changed the device's account (the epoch the account
  // writes check, session.current()): it answers, sends and shows a result for nobody until its reload
  it('neither names an account once another page changed the device’s account, in any status', () => {
    for (const status of ['signed-in', 'offline', 'reauth-required', 'signed-out'] as const) {
      const v = sessionAccounts(fake(status, SUB_A, false));
      expect([status, v.sub(), v.account()]).toEqual([status, undefined, undefined]);
    }
  });

  it('a result for A is dropped when the session is signed out though it still names A (a store cleared under it)', async () => {
    const d = await put();
    const s = fake('signed-in', SUB_A);
    const c = createReportConsent({ db: () => tab.localDb(), ...sessionAccounts(s), drain: () => Promise.resolve(), now: () => world.t });
    await c.refresh();
    await c.answer(true);
    expect(c.ask.value).toMatchObject({ id: d.id, state: 'waiting' });
    s.status.value = 'offline';
    await c.refresh();
    expect(c.ask.value).toMatchObject({ id: d.id, state: 'waiting' });
    s.status.value = 'signed-out';
    await c.refresh();
    expect(c.ask.value).toBeUndefined();
    c.stop();
  });
});

describe('U6t the switch, per account', () => {
  it("writes the account's report_prefs row; account B sees its own unset state", async () => {
    const p = page();
    await p.consent.refresh();
    expect(p.consent.always.value).toBe(false);
    await p.consent.setAlways(true);
    expect(p.consent.always.value).toBe(true);
    expect(await readPref(db, SUB_A)).toMatchObject({ sub: SUB_A, choice: 'always', always_since_ms: world.t });
    await p.consent.setAlways(false);
    expect(await readPref(db, SUB_A)).toMatchObject({ choice: 'ask', always_since_ms: null });
    await p.consent.setAlways(true);
    await tab.signOut();
    // this page has left; B signs in in a fresh page
    const q = page(await nextPage(SUB_B));
    await q.consent.refresh();
    expect(q.consent.always.value).toBe(false);
    expect(await readPref(db, SUB_B)).toBeUndefined();
  });

  it('off cancels an auto-send in flight: the Submit is aborted, the draft stays, nothing more goes', async () => {
    const p = page();
    await p.consent.setAlways(true);
    world.t += 1000;
    await put();
    world.net.hanging.add(APP_ORIGIN);
    const draining = p.sender.drain();
    await vi.waitFor(() => expect(world.net.calls.filter((c) => c.includes('ReportService'))).toHaveLength(1));
    await p.consent.setAlways(false);
    await draining;
    world.net.hanging.clear();
    await p.sender.drain();
    expect(world.coord.reports).toEqual([]);
    expect(await listDrafts(db)).toHaveLength(1);
  });

  it('a change made on another page shows here; signed out, the switch has no state and writes nothing', async () => {
    const p = page();
    const q = page();
    await p.consent.refresh();
    await q.consent.setAlways(true);
    await vi.waitFor(() => expect(p.consent.always.value).toBe(true));
    await tab.signOut();
    await p.consent.setAlways(false);
    expect(await readPref(db, SUB_A)).toMatchObject({ choice: 'always' });
  });
});

describe('U7t the Always send checkbox', () => {
  it('starts unchecked; tapping Send alone never turns Always on', async () => {
    await put();
    const p = page();
    reportConsent.value = p.consent;
    render(<ReportPrompt />);
    await act(() => p.consent.refresh());
    const box = screen.getByRole('checkbox', { name: REPORT_TEXT.always });
    expect(box).not.toBeChecked();
    await userEvent.setup().click(screen.getByRole('button', { name: REPORT_TEXT.send }));
    await screen.findByText(REPORT_TEXT.sent);
    expect(await readPref(db, SUB_A)).toBeUndefined();
  });

  it('checked, then Send: Always is on for this account from now; checked, then Not now: it is not', async () => {
    const first = await put();
    world.t += 1000;
    const second = await put();
    const p = page();
    reportConsent.value = p.consent;
    render(<ReportPrompt />);
    await act(() => p.consent.refresh());
    const user = userEvent.setup();
    await user.click(screen.getByRole('checkbox', { name: REPORT_TEXT.always }));
    await user.click(screen.getByRole('button', { name: REPORT_TEXT.notNow }));
    await waitFor(() => expect(p.consent.ask.value?.id).toBe(second.id));
    expect(await consentOf(first.id)).toBe('declined');
    expect(await readPref(db, SUB_A)).toBeUndefined();
    // a new draft resets the box
    expect(screen.getByRole('checkbox', { name: REPORT_TEXT.always })).not.toBeChecked();
    await user.click(screen.getByRole('checkbox', { name: REPORT_TEXT.always }));
    await user.click(screen.getByRole('button', { name: REPORT_TEXT.send }));
    await screen.findByText(REPORT_TEXT.sent);
    expect(await readPref(db, SUB_A)).toMatchObject({ choice: 'always', always_since_ms: world.t });
  });
});

describe('the controller never throws into the app', () => {
  it('a store that will not open: refresh, answer and setAlways resolve, nothing is asked', async () => {
    const broken = createReportConsent({ db: () => Promise.reject(new Error('closed')), sub: () => SUB_A, drain: () => Promise.resolve(), now: () => world.t });
    await expect(broken.refresh()).resolves.toBeUndefined();
    await expect(broken.answer(true)).resolves.toBeUndefined();
    await expect(broken.setAlways(true)).resolves.toBeUndefined();
    expect(broken.ask.value).toBeUndefined();
    broken.stop();
  });

  it('a store that fails once the draft is asked about: the sheet closes, nothing is sent', async () => {
    await put();
    let fail = false;
    const p = createReportConsent({
      db: () => (fail ? Promise.reject(new Error('closed')) : tab.localDb()),
      sub: () => SUB_A,
      drain: () => Promise.reject(new Error('never')),
      now: () => world.t,
    });
    await p.refresh();
    expect(p.ask.value).toBeDefined();
    fail = true;
    await expect(p.answer(true)).resolves.toBeUndefined();
    expect(p.ask.value).toBeUndefined();
    expect(world.coord.reports).toEqual([]);
    p.stop();
  });

  it('an expired draft is never asked about', async () => {
    await put({ created_ms: world.t - REPORT_EXPIRY_MS });
    const p = page();
    await p.consent.refresh();
    expect(p.consent.ask.value).toBeUndefined();
  });
});
