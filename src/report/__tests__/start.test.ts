// LGMOB-2 U3a: the page's error reports start only in a build with VITE_ERROR_REPORTS=true (M11); then the window
// listeners, the capture sink and the sender run on the page's one session, and the sender drains once it is signed in.
import { signal } from '@preact/signals';
import { create, toJson } from '@bufbuild/protobuf';
import { ClientReportSchema } from '@figurecollecting/fc-api-contract';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthStatus } from '../../auth/statusGate';
import { openLocalDb, type LocalDb } from '../../storage/localDb';

const status = signal<AuthStatus>('loading');
let db: LocalDb;
const fetchCalls: string[] = [];
/** The account each fetch was pinned to (ACCT-SWITCH: a Submit only as the account it is sent for). */
const fetchAccounts: Array<string | undefined> = [];
/** Like AuthSession: sub() is undefined until start() has read the stored account. */
let subOf: () => string | undefined = () => (status.peek() === 'signed-in' ? 'user-a' : undefined);
let startGate: Promise<void> = Promise.resolve();
const session = {
  status,
  sub: () => subOf(),
  start: async () => {
    await startGate;
    return status.peek();
  },
  localDb: () => Promise.resolve(db),
  // no other page changed the device's account (ACCT-SWITCH)
  current: () => true,
  fetch: async (input: string, init?: { account?: string }) => {
    fetchCalls.push(input);
    fetchAccounts.push(init?.account);
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  },
};
const getAuthSession = vi.fn(() => session);
vi.mock('../../auth', () => ({ getAuthSession: () => getAuthSession() }));

beforeEach(async () => {
  localStorage.clear();
  db = await openLocalDb({ factory: new IDBFactory() });
  status.value = 'loading';
  subOf = () => (status.peek() === 'signed-in' ? 'user-a' : undefined);
  startGate = Promise.resolve();
  fetchCalls.length = 0;
  fetchAccounts.length = 0;
  getAuthSession.mockClear();
  vi.stubEnv('VITE_BUILD_ID', 'sha-e774239');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  db.close();
});

describe('startErrorReports', () => {
  it('a build without the flag: no session, no listener, nothing', async () => {
    const add = vi.spyOn(window, 'addEventListener');
    const { startErrorReports } = await import('../start');
    const stop = startErrorReports(window);
    expect(getAuthSession).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
    stop();
  });

  it('with the flag, a session that cannot be made: the window listeners stay harmless, no sender, nothing thrown', async () => {
    vi.stubEnv('VITE_ERROR_REPORTS', 'true');
    getAuthSession.mockImplementationOnce(() => {
      throw new Error('no session');
    });
    const add = vi.spyOn(window, 'addEventListener');
    const { startErrorReports } = await import('../start');
    const { captureFailure, captureStats } = await import('../capture');
    const stop = startErrorReports(window);
    await expect(captureFailure(new Error('x'), 'window')).resolves.toBeUndefined();
    await new Promise((r) => setTimeout(r, 20));
    expect(add.mock.calls.map((c) => c[0]).sort()).toEqual(['error', 'unhandledrejection']);
    expect(captureStats().failed).toBeGreaterThanOrEqual(1);
    stop();
  });

  it('with the flag: listens on the window, drafts a failure, and sends a tapped draft once signed in', async () => {
    vi.stubEnv('VITE_ERROR_REPORTS', 'true');
    const add = vi.spyOn(window, 'addEventListener');
    const { startErrorReports } = await import('../start');
    const { listDrafts, setConsent } = await import('../drafts');
    const { captureFailure } = await import('../capture');
    const stop = startErrorReports(window);
    // the window listeners at once; the sender's online once the lazy auth chunk is there
    expect(add.mock.calls.map((c) => c[0]).sort()).toEqual(['error', 'unhandledrejection']);
    await vi.waitFor(() => expect(add.mock.calls.map((c) => c[0]).sort()).toEqual(['error', 'online', 'unhandledrejection']));
    expect(getAuthSession).toHaveBeenCalledTimes(1);
    await captureFailure(new Error('x'), 'window');
    const [d] = await listDrafts(db);
    expect(d!.owner).toBeNull();
    await setConsent(db, d!.id, 'tapped');
    expect(fetchCalls).toEqual([]);
    status.value = 'signed-in';
    await vi.waitFor(() => expect(fetchCalls).toEqual(['/api/coordinator.v1.ReportService/Submit']));
    expect(fetchAccounts).toEqual(['user-a']);
    await vi.waitFor(async () => expect(await listDrafts(db)).toEqual([]));
    stop();
    const remove = vi.spyOn(window, 'removeEventListener');
    stop();
    expect(remove).not.toHaveBeenCalled();
  });

  it('S1: a failure while a signed-in session is still starting is owned by its account, never null', async () => {
    vi.stubEnv('VITE_ERROR_REPORTS', 'true');
    status.value = 'signed-in';
    let started = false;
    let open!: () => void;
    startGate = new Promise<void>((r) => (open = r)).then(() => {
      started = true;
    });
    subOf = () => (started ? 'user-a' : undefined);
    const { startErrorReports } = await import('../start');
    const { listDrafts } = await import('../drafts');
    const stop = startErrorReports(window);
    window.dispatchEvent(new ErrorEvent('error', { error: new RangeError('boot') }));
    await new Promise((r) => setTimeout(r, 30));
    expect(await listDrafts(db)).toEqual([]);
    open();
    await vi.waitFor(async () => expect((await listDrafts(db)).map((d) => d.owner)).toEqual(['user-a']));
    stop();
  });

  it('U3b: publishes the consent for the sheet and the switch; a new draft is asked about once signed in; Send sends it; stop takes it away', async () => {
    vi.stubEnv('VITE_ERROR_REPORTS', 'true');
    const { startErrorReports } = await import('../start');
    const { reportConsent } = await import('../consentState');
    const { captureFailure } = await import('../capture');
    expect(reportConsent.value).toBeUndefined();
    const stop = startErrorReports(window);
    await vi.waitFor(() => expect(reportConsent.value).toBeDefined());
    const consent = reportConsent.value!;
    // signed out: the signed-out draft waits, nothing is asked and the switch has no state
    await captureFailure(new Error('x'), 'window');
    await new Promise((r) => setTimeout(r, 30));
    expect(consent.ask.value).toBeUndefined();
    expect(consent.always.value).toBeUndefined();
    status.value = 'signed-in';
    await vi.waitFor(() => expect(consent.ask.value?.state).toBe('ask'));
    expect(consent.always.value).toBe(false);
    // a new draft while one is asked about leaves the sheet on the first
    const first = consent.ask.value!.id;
    await captureFailure(new RangeError('y'), 'window');
    await new Promise((r) => setTimeout(r, 30));
    expect(consent.ask.value!.id).toBe(first);
    await consent.answer(true);
    expect(fetchCalls).toEqual(['/api/coordinator.v1.ReportService/Submit']);
    expect(consent.ask.value).toMatchObject({ id: first, state: 'sent' });
    // signing out takes the switch's state away
    status.value = 'signed-out';
    await vi.waitFor(() => expect(consent.always.value).toBeUndefined());
    stop();
    expect(reportConsent.value).toBeUndefined();
  });

  it('C34: a session that needs a sign-in again sends nothing, though it still names its account', async () => {
    vi.stubEnv('VITE_ERROR_REPORTS', 'true');
    status.value = 'reauth-required';
    subOf = () => 'user-a';
    const { startErrorReports } = await import('../start');
    const message = toJson(
      ClientReportSchema,
      create(ClientReportSchema, {
        reportId: 'RAAAAAAA1', kind: 1, errorClass: 1, connectCode: 17, route: 1, buildId: 'sha-e774239', device: 1,
        minute: Math.floor(Date.now() / 60_000),
      }),
    );
    await db.put('report_drafts', { id: 'RAAAAAAA1', owner: 'user-a', created_ms: Date.now(), bytes: 1, consent: 'tapped', message });
    const stop = startErrorReports(window);
    await new Promise((r) => setTimeout(r, 50));
    expect(fetchCalls).toEqual([]);
    // control: the same draft goes once the session is signed in
    status.value = 'signed-in';
    await vi.waitFor(() => expect(fetchCalls).toEqual(['/api/coordinator.v1.ReportService/Submit']));
    stop();
  });
});
