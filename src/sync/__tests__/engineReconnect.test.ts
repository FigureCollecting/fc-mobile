// OFFLINE-O7 (the 12-07 phone recording, O7): back on the network after about 19 minutes offline, the "can't reach the
// server" strips stayed up, although photos loaded at once. The phone's browser never said it was offline (the strip read
// "Can't reach the server", the online wording), so no 'online' event came either: the only way back was the next backoff
// retry, which after that many failures is anywhere in [0, 5 min). Here: a request that succeeds elsewhere (a hint) probes
// at once, at most once per HINT_MIN_MS, and the 'online' event starts the backoff again from its shortest step.
import { describe, expect, it, vi } from 'vitest';
import { Code, ConnectError } from '@connectrpc/connect';
import { BACKOFF_MAX_MS, HINT_MIN_MS, type SyncEngineDeps } from '../engine';
import { rig } from './engineSupport';

const down = () => ({ kind: 'throw' as const, error: new ConnectError('down', Code.Unavailable) });

function env() {
  const win = new EventTarget();
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
  return { win, doc };
}

/** A hint source the test fires by hand, as src/net/reachHints.ts does for the app. */
function hintSource() {
  const listeners = new Set<() => void>();
  return {
    listen(fn: () => void) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    fire() {
      for (const fn of listeners) fn();
    },
    get size() {
      return listeners.size;
    },
  };
}

/** An engine that was reachable, then failed `fails` passes in a row (offline for a while, the page visible). */
async function longOffline(fails: number, deps: Partial<SyncEngineDeps> = {}) {
  const { win, doc } = env();
  const r = await rig({ deps: { window: win, document: doc, random: () => 0.9, ...deps } });
  r.engine.start();
  await vi.waitFor(() => expect(r.engine.state.value).toMatchObject({ phase: 'idle', reachability: 'reachable' }));
  for (let i = 0; i < fails; i++) {
    r.server.fault('status', down());
    await r.engine.trigger('retry');
  }
  expect(r.engine.state.value.reachability).toBe('unreachable');
  return { r, win };
}

describe('OFFLINE-O7: the way back after a long time offline', () => {
  it('after 9 failures in a row the next retry is minutes away: the cause of O7 when no online event comes', async () => {
    const { r } = await longOffline(9);
    expect(r.timers.delays()).toEqual([Math.floor(0.9 * BACKOFF_MAX_MS)]);
    r.engine.stop();
  });

  it('a request succeeding elsewhere (a hint) probes at once while unreachable, and the state reads reachable and synced', async () => {
    const hints = hintSource();
    const { r } = await longOffline(9, { hints });
    const before = r.server.count('status');
    r.clock.advance(60_000);
    hints.fire();
    await vi.waitFor(() => expect(r.engine.state.value).toMatchObject({ reachability: 'reachable', phase: 'idle', lastError: null }));
    expect(r.server.count('status')).toBe(before + 1);
    expect(r.engine.state.value.lastSyncedAt).toBe(r.clock.wallMs());
    r.engine.stop();
    expect(hints.size).toBe(0);
  });

  it('hints probe at most once per HINT_MIN_MS while unreachable (no storm from a sheet of photos loading)', async () => {
    const hints = hintSource();
    const { r } = await longOffline(3, { hints });
    const before = r.server.count('status');
    r.server.fault('status', down(), down());
    hints.fire();
    await vi.waitFor(() => expect(r.engine.state.value.phase).toBe('idle'));
    for (let i = 0; i < 10; i++) hints.fire();
    r.clock.advance(HINT_MIN_MS - 1);
    hints.fire();
    await vi.waitFor(() => expect(r.engine.state.value.phase).toBe('idle'));
    expect(r.server.count('status')).toBe(before + 1);
    r.clock.advance(1);
    hints.fire();
    await vi.waitFor(() => expect(r.server.count('status')).toBe(before + 2));
    r.engine.stop();
  });

  it('a hint while reachable, or while a pass runs, sends nothing of its own', async () => {
    const hints = hintSource();
    const { win, doc } = env();
    const r = await rig({ deps: { window: win, document: doc, hints } });
    await r.engine.trigger('start');
    const before = r.server.count('status');
    hints.fire();
    expect(r.engine.state.value.phase).toBe('idle');
    expect(r.server.count('status')).toBe(before);
    r.engine.stop();
    hints.fire();
    expect(r.server.count('status')).toBe(before);
  });

  it('a hint while a pass is already probing adds no pass of its own', async () => {
    const hints = hintSource();
    const { r } = await longOffline(2, { hints });
    r.server.fault('status', { kind: 'hang' });
    const before = r.server.count('status');
    const pass = r.engine.trigger('retry');
    await vi.waitFor(() => expect(r.server.count('status')).toBe(before + 1));
    expect(r.engine.state.value.phase).toBe('syncing');
    hints.fire();
    r.timeouts.expireAll();
    await pass;
    expect(r.server.count('status')).toBe(before + 1);
    expect(r.engine.state.value.reachability).toBe('unreachable');
    r.engine.stop();
  });

  it('a hint while connecting (a cold launch still warming) probes too', async () => {
    const hints = hintSource();
    const { doc } = env();
    const r = await rig({ deps: { document: doc, coldRetry: true, hints } });
    r.server.fault('status', down());
    await r.engine.trigger('start');
    expect(r.engine.state.value.reachability).toBe('connecting');
    hints.fire();
    await vi.waitFor(() => expect(r.engine.state.value.reachability).toBe('reachable'));
  });

  it("the 'online' event starts the backoff over: a first probe that fails while the radio warms is retried within 2 s, not minutes", async () => {
    const { r, win } = await longOffline(9);
    r.server.fault('status', down());
    win.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(r.timers.delays()).toEqual([1_800])); // 2 s * 0.9: the first step again
    r.timers.fireAll();
    await vi.waitFor(() => expect(r.engine.state.value).toMatchObject({ reachability: 'reachable', phase: 'idle' }));
    r.engine.stop();
  });
});
