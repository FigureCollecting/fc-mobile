// LGMOB-2 U3a (C32): an edit's origin_trace, the one join already proven live, goes into the report trace ring when
// the sync engine pushes it, and not when ids may not leave (the Push then carries none).
import type { PushRequest } from '@figurecollecting/fc-api-contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { diagIdsDefault, setDiagIds } from '../../auth/diagIds';
import { rig } from '../../sync/__tests__/engineSupport';
import { status, T0, write } from '../../sync/__tests__/harness';
import { inDiagIdsBuild } from '../../test/diagIdsBuild';
import { clearTraces, recentTraces } from '../traces';

inDiagIdsBuild();

beforeEach(() => {
  vi.stubEnv('VITE_ERROR_REPORTS', 'true');
  clearTraces();
});
afterEach(() => {
  setDiagIds(diagIdsDefault());
  clearTraces();
});

const pushedTraces = (calls: { rpc: string; request: unknown }[]) =>
  calls.filter((c) => c.rpc === 'push').flatMap((c) => (c.request as PushRequest).events.map((e) => e.originTrace));

describe("the engine's Push feeds the ring", () => {
  it('every origin_trace a Push sends is in the ring afterwards', async () => {
    const r = await rig();
    await r.store.onStatus(status(T0), 0);
    await write(r.store, 0, 'note', 'a');
    await write(r.store, 1, 'note', 'b');
    await r.engine.trigger('manual');
    const sent = pushedTraces(r.server.calls).filter((t): t is string => t !== undefined);
    expect(sent.length).toBeGreaterThan(0);
    for (const t of sent) expect(recentTraces()).toContain(t);
  });

  it('a Push sent while ids are off carries none and notes none', async () => {
    const r = await rig();
    await r.store.onStatus(status(T0), 0);
    await write(r.store, 0, 'note', 'a');
    setDiagIds(false);
    await r.engine.trigger('manual');
    expect(pushedTraces(r.server.calls).every((t) => t === undefined)).toBe(true);
    setDiagIds(true);
    expect(recentTraces()).toEqual([]);
  });
});
