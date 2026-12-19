// OFFLINE-O7/O8: how the app learns the network may be back. A request answered by our server is a hint (the sync engine
// probes on it while it cannot reach the server). The browser's 'online' event, a hint, or the engine reaching the server
// again is a "maybe back": the failed photo tiles check our image host on it before they spend a retry (useRetryOnReturn).
// Nothing here dedupes by time: what each listener does with a signal is its own limit.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { signal } from '@preact/signals';
import type { Reachability } from '../../sync/engine';
import { networkHint, onMaybeBack, reachHints, watchConnection, watchImageHost, watchReachability } from '../reachHints';

afterEach(() => vi.restoreAllMocks());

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

/** A PerformanceObserver the test feeds resource entries to by hand. */
function fakeObserver() {
  const made: Array<{ cb: (list: { getEntries(): unknown[] }) => void; types: string[]; disconnected: boolean }> = [];
  class Observer {
    private readonly rec: (typeof made)[number];
    constructor(cb: (list: { getEntries(): unknown[] }) => void) {
      this.rec = { cb, types: [], disconnected: false };
      made.push(this.rec);
    }
    observe(opts: { type: string }) {
      this.rec.types.push(opts.type);
    }
    disconnect() {
      this.rec.disconnected = true;
    }
  }
  const feed = (...entries: Array<{ name: string; transferSize: number }>) => {
    for (const m of made) if (!m.disconnected) m.cb({ getEntries: () => entries });
  };
  return { Observer: Observer as unknown as typeof PerformanceObserver, made, feed };
}

describe('watchImageHost (S5: an image from our host that came over the network, never one from a cache)', () => {
  const BASE = 'https://images.figurecollecting.com/d';

  it('a resource from the image host with bytes over the network is a hint; a cached one (transferSize 0) or another host is not', () => {
    const heard = vi.fn();
    const stop = reachHints.listen(heard);
    const o = fakeObserver();
    const unwatch = watchImageHost(BASE, o.Observer);
    expect(o.made[0]!.types).toEqual(['resource']);
    o.feed({ name: `${BASE}/${'a'.repeat(64)}`, transferSize: 0 });
    o.feed({ name: `https://elsewhere.example/${'a'.repeat(64)}`, transferSize: 9_000 });
    o.feed({ name: 'https://images.figurecollecting.com/other/x', transferSize: 9_000 });
    expect(heard).not.toHaveBeenCalled();
    o.feed({ name: `${BASE}/${'b'.repeat(64)}`, transferSize: 12_270 });
    expect(heard).toHaveBeenCalledTimes(1);
    o.feed({ name: `${BASE}/${'b'.repeat(64)}`, transferSize: 1 }, { name: `${BASE}/${'c'.repeat(64)}`, transferSize: 300 });
    expect(heard).toHaveBeenCalledTimes(2);
    unwatch();
    expect(o.made[0]!.disconnected).toBe(true);
    o.feed({ name: `${BASE}/${'b'.repeat(64)}`, transferSize: 12_270 });
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
  });

  it('does nothing where the browser has no PerformanceObserver, or one that cannot observe resources', () => {
    expect(() => watchImageHost(BASE, undefined)()).not.toThrow();
    class Refuses {
      observe() {
        throw new TypeError('type not supported');
      }
      disconnect() {}
    }
    expect(() => watchImageHost(BASE, Refuses as unknown as typeof PerformanceObserver)()).not.toThrow();
  });
});

describe('maybe back', () => {
  it("the window's online event, every one, while anyone listens; none once the last listener stops", () => {
    const a = vi.fn();
    const b = vi.fn();
    const stopA = onMaybeBack(a);
    const stopB = onMaybeBack(b);
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('online'));
    expect([a.mock.calls.length, b.mock.calls.length]).toEqual([2, 2]);
    stopA();
    stopA();
    window.dispatchEvent(new Event('online'));
    expect([a.mock.calls.length, b.mock.calls.length]).toEqual([2, 3]);
    const removed = vi.spyOn(window, 'removeEventListener');
    stopB();
    expect(removed.mock.calls.map((c) => c[0])).toEqual(['online']);
    window.dispatchEvent(new Event('online'));
    expect(b).toHaveBeenCalledTimes(3);
  });

  it('a hint (our server answered) is a maybe back too', () => {
    const heard = vi.fn();
    const stop = onMaybeBack(heard);
    networkHint();
    expect(heard).toHaveBeenCalledTimes(1);
    stop();
    networkHint();
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('the engine reaching the server after it could not (or while connecting) is one, every time; reachable from unknown is not', () => {
    const heard = vi.fn();
    const stop = onMaybeBack(heard);
    const state = signal<{ reachability: Reachability }>({ reachability: 'unknown' });
    const unwatch = watchReachability(state);
    state.value = { reachability: 'reachable' };
    expect(heard).not.toHaveBeenCalled();
    state.value = { reachability: 'unreachable' };
    state.value = { reachability: 'unreachable' };
    expect(heard).not.toHaveBeenCalled();
    state.value = { reachability: 'reachable' };
    expect(heard).toHaveBeenCalledTimes(1);
    // B3: a second return 1 s later is heard as well (no time window swallows it)
    state.value = { reachability: 'connecting' };
    state.value = { reachability: 'reachable' };
    expect(heard).toHaveBeenCalledTimes(2);
    unwatch();
    state.value = { reachability: 'unreachable' };
    state.value = { reachability: 'reachable' };
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
  });

  it('the online event and the engine reaching the server 2 s later are two signals: the second still reaches the tiles', () => {
    const heard = vi.fn();
    const stop = onMaybeBack(heard);
    const state = signal<{ reachability: Reachability }>({ reachability: 'unreachable' });
    const unwatch = watchReachability(state);
    window.dispatchEvent(new Event('online'));
    state.value = { reachability: 'reachable' };
    expect(heard).toHaveBeenCalledTimes(2);
    unwatch();
    stop();
  });
});
