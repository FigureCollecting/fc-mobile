// OFFLINE-O7/O8: how the app learns the network is back. A request answered anywhere is a hint (the sync engine probes on
// it while it cannot reach the server); the browser's 'online' event or the engine reaching the server again is a
// reconnect, said at most once per RECONNECT_QUIET_MS, which the failed photo tiles retry on.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signal } from '@preact/signals';
import type { Reachability } from '../../sync/engine';
import { RECONNECT_QUIET_MS, networkHint, onReconnect, reachHints, resetReconnects, watchConnection, watchReachability } from '../reachHints';

beforeEach(() => {
  vi.useFakeTimers();
  resetReconnects();
});
afterEach(() => vi.useRealTimers());

describe('hints', () => {
  it('tells every listener, and none after it stops listening', () => {
    const a = vi.fn();
    const b = vi.fn();
    const stopA = reachHints.listen(a);
    const stopB = reachHints.listen(b);
    networkHint();
    expect([a.mock.calls.length, b.mock.calls.length]).toEqual([1, 1]);
    stopA();
    networkHint();
    expect([a.mock.calls.length, b.mock.calls.length]).toEqual([1, 2]);
    stopB();
    networkHint();
    expect(b).toHaveBeenCalledTimes(2);
  });

  it("a change of the phone's network (Network Information) is a hint; nothing listens once stopped or without the API", () => {
    const heard = vi.fn();
    const stop = reachHints.listen(heard);
    const connection = new EventTarget();
    const unwatch = watchConnection(connection);
    connection.dispatchEvent(new Event('change'));
    expect(heard).toHaveBeenCalledTimes(1);
    unwatch();
    connection.dispatchEvent(new Event('change'));
    expect(heard).toHaveBeenCalledTimes(1);
    expect(() => watchConnection(undefined)()).not.toThrow();
    stop();
  });
});

describe('reconnects', () => {
  it("the window's online event is a reconnect; a second within RECONNECT_QUIET_MS is the same one", () => {
    const heard = vi.fn();
    const stop = onReconnect(heard);
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('online'));
    expect(heard).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(RECONNECT_QUIET_MS - 1);
    window.dispatchEvent(new Event('online'));
    expect(heard).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    window.dispatchEvent(new Event('online'));
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
    vi.advanceTimersByTime(RECONNECT_QUIET_MS);
    window.dispatchEvent(new Event('online'));
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it('stays on the online event while any listener is left; a second stop of the same listener changes nothing', () => {
    const a = vi.fn();
    const b = vi.fn();
    const stopA = onReconnect(a);
    const stopB = onReconnect(b);
    stopA();
    stopA();
    window.dispatchEvent(new Event('online'));
    expect([a.mock.calls.length, b.mock.calls.length]).toEqual([0, 1]);
    stopB();
  });

  it('the engine reaching the server after it could not (or while connecting) is a reconnect; reachable from unknown is not', () => {
    const heard = vi.fn();
    const stop = onReconnect(heard);
    const state = signal<{ reachability: Reachability }>({ reachability: 'unknown' });
    const unwatch = watchReachability(state);
    state.value = { reachability: 'reachable' };
    expect(heard).not.toHaveBeenCalled();
    state.value = { reachability: 'unreachable' };
    state.value = { reachability: 'unreachable' };
    expect(heard).not.toHaveBeenCalled();
    state.value = { reachability: 'reachable' };
    expect(heard).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(RECONNECT_QUIET_MS);
    state.value = { reachability: 'connecting' };
    state.value = { reachability: 'reachable' };
    expect(heard).toHaveBeenCalledTimes(2);
    unwatch();
    vi.advanceTimersByTime(RECONNECT_QUIET_MS);
    state.value = { reachability: 'unreachable' };
    state.value = { reachability: 'reachable' };
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
  });

  it('the online event and the engine reaching the server for the same return are one reconnect', () => {
    const heard = vi.fn();
    const stop = onReconnect(heard);
    const state = signal<{ reachability: Reachability }>({ reachability: 'unreachable' });
    const unwatch = watchReachability(state);
    window.dispatchEvent(new Event('online'));
    vi.advanceTimersByTime(2_000);
    state.value = { reachability: 'reachable' };
    expect(heard).toHaveBeenCalledTimes(1);
    unwatch();
    stop();
  });
});
