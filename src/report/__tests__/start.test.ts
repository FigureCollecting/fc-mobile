// LGMOB-2 U3a: the page's error reports start only in a build with VITE_ERROR_REPORTS=true (M11); then the window
// listeners, the capture sink and the sender run on the page's one session, and the sender drains once it is signed in.
import { signal } from '@preact/signals';
import { ReportKind } from '@figurecollecting/fc-api-contract';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthStatus } from '../../auth/statusGate';
import { openLocalDb, type LocalDb } from '../../storage/localDb';

const status = signal<AuthStatus>('loading');
let db: LocalDb;
const fetchCalls: string[] = [];
const session = {
  status,
  sub: () => (status.peek() === 'signed-in' ? 'user-a' : undefined),
  localDb: () => Promise.resolve(db),
  fetch: async (input: string) => {
    fetchCalls.push(input);
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  },
};
const getAuthSession = vi.fn(() => session);
vi.mock('../../auth', () => ({ getAuthSession: () => getAuthSession() }));

beforeEach(async () => {
  db = await openLocalDb({ factory: new IDBFactory() });
  status.value = 'loading';
  fetchCalls.length = 0;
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
    await expect(captureFailure(new Error('x'), ReportKind.WINDOW_ERROR)).resolves.toBeUndefined();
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
    await captureFailure(new Error('x'), ReportKind.WINDOW_ERROR);
    const [d] = await listDrafts(db);
    expect(d!.owner).toBeNull();
    await setConsent(db, d!.id, 'tapped');
    expect(fetchCalls).toEqual([]);
    status.value = 'signed-in';
    await vi.waitFor(() => expect(fetchCalls).toEqual(['/api/coordinator.v1.ReportService/Submit']));
    await vi.waitFor(async () => expect(await listDrafts(db)).toEqual([]));
    stop();
    const remove = vi.spyOn(window, 'removeEventListener');
    stop();
    expect(remove).not.toHaveBeenCalled();
  });
});
