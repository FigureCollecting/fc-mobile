// LGMOB-2 U3a M4 (build time): the trace ids a report may carry are the last 8 this page minted and sent, and none
// while ids may not leave. Fed by trace.ts (traceparent) and the engine's Push (origin_trace).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inDiagIdsBuild } from '../../test/diagIdsBuild';

inDiagIdsBuild();

type Traces = typeof import('../traces');
type DiagIds = typeof import('../../auth/diagIds');
let t: Traces;
let ids: DiagIds;
const id = (n: number) => n.toString(16).padStart(32, '0');

beforeEach(async () => {
  vi.stubEnv('VITE_ERROR_REPORTS', 'true');
  vi.resetModules();
  localStorage.clear();
  t = await import('../traces');
  ids = await import('../../auth/diagIds');
});
afterEach(() => localStorage.clear());

describe('the trace ring', () => {
  it('keeps the last 8 ids, oldest first, each once', () => {
    for (let n = 1; n <= 10; n++) t.noteTrace(id(n));
    t.noteTrace(id(5));
    expect(t.recentTraces()).toEqual([3, 4, 6, 7, 8, 9, 10, 5].map(id));
  });

  it('takes only W3C trace ids, nothing else', () => {
    t.noteTrace(undefined);
    t.noteTrace('5b0c7c7e-2f1d-4c1e-9a1b-3c4d5e6f7a8b');
    t.noteTrace('ABCDEF'.repeat(6).slice(0, 32));
    t.noteTrace(`${id(1)}x`);
    expect(t.recentTraces()).toEqual([]);
  });

  it('gives none while ids are off', () => {
    t.noteTrace(id(1));
    ids.setDiagIds(false);
    expect(t.recentTraces()).toEqual([]);
  });

  it('the off itself empties the ring: with no read while off, an id from before it never comes back once on (S3a)', () => {
    t.noteTrace(id(1));
    ids.setDiagIds(false);
    ids.setDiagIds(true);
    ids.diagIdsClearDone(ids.diagIdsClearPending()!);
    expect(t.recentTraces()).toEqual([]);
  });

  it('a note while ids may not leave keeps nothing and empties the ring', () => {
    t.noteTrace(id(1));
    localStorage.setItem(ids.DIAG_IDS_CLEAR_KEY, 'owed-by-another-tab');
    t.noteTrace(id(2));
    localStorage.removeItem(ids.DIAG_IDS_CLEAR_KEY);
    expect(t.recentTraces()).toEqual([]);
  });

  it("another tab's off (its storage event) empties the ring here; an unrelated key does not", () => {
    t.noteTrace(id(1));
    window.dispatchEvent(new StorageEvent('storage', { key: 'fc-theme', newValue: 'light' }));
    expect(t.recentTraces()).toEqual([id(1)]);
    window.dispatchEvent(new StorageEvent('storage', { key: ids.DIAG_IDS_KEY, newValue: 'on' }));
    expect(t.recentTraces()).toEqual([id(1)]);
    window.dispatchEvent(new StorageEvent('storage', { key: ids.DIAG_IDS_KEY, newValue: 'off' }));
    expect(t.recentTraces()).toEqual([]);
    t.noteTrace(id(2));
    window.dispatchEvent(new StorageEvent('storage', { key: ids.DIAG_IDS_CLEAR_KEY, newValue: 'mark' }));
    expect(t.recentTraces()).toEqual([]);
    t.noteTrace(id(3));
    window.dispatchEvent(new StorageEvent('storage', { key: ids.DIAG_IDS_CLEAR_KEY, newValue: null }));
    expect(t.recentTraces()).toEqual([id(3)]);
    // localStorage.clear() in another tab: key null
    window.dispatchEvent(new StorageEvent('storage', { key: null }));
    expect(t.recentTraces()).toEqual([]);
  });

  it('clearTraces forgets every id', () => {
    t.noteTrace(id(1));
    t.clearTraces();
    expect(t.recentTraces()).toEqual([]);
  });

  it('a build without reports keeps nothing', () => {
    vi.stubEnv('VITE_ERROR_REPORTS', '');
    t.noteTrace(id(1));
    vi.stubEnv('VITE_ERROR_REPORTS', 'true');
    expect(t.recentTraces()).toEqual([]);
  });
});

describe('the writers feed it', () => {
  it('every traceparent this page sets goes into the ring', async () => {
    const trace = await import('../../auth/trace');
    const header = trace.traceparent(id(7));
    expect(header).toBe(`00-${id(7)}-${header.slice(36, 52)}-01`);
    const fresh = trace.traceparent('bad').slice(3, 35);
    expect(t.recentTraces()).toEqual([id(7), fresh]);
  });
});
