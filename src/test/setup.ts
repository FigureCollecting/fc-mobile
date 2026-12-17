import '@testing-library/jest-dom/vitest';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, vi } from 'vitest';
import { cleanup } from '@testing-library/preact';
import { options } from 'preact';

// Install DOM polyfills BEFORE any modules that read them at import-time
// (e.g. stores/theme.ts subscribes to matchMedia on load). jsdom stubs these
// keys on `window` as undefined, so we install unconditionally.
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  configurable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }),
});

class NoopIntersectionObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}
(globalThis as unknown as { IntersectionObserver: typeof NoopIntersectionObserver }).IntersectionObserver =
  NoopIntersectionObserver;

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as unknown as { ResizeObserver: typeof NoopResizeObserver }).ResizeObserver = NoopResizeObserver;

// jsdom loads no picture, so none would ever be complete: each is one the browser has already, unless a test says otherwise
// (useReturningPicture).
Object.defineProperty(HTMLImageElement.prototype, 'complete', { configurable: true, get: () => true });

// preact/hooks flushes effects after paint through options.requestAnimationFrame when it is set.
// Its default pairs window.requestAnimationFrame with a 35 ms timer whose callback calls the global
// cancelAnimationFrame. A render late in a file leaves that timer pending past the jsdom teardown,
// which deletes the window globals, so it threw 'cancelAnimationFrame is not defined' and the run
// exited 1 with every test passed. The same pairing, touching the frame globals only while they
// exist (act() swaps its own in and restores this one).
options.requestAnimationFrame = (flush) => {
  let frame: number | undefined;
  const done = () => {
    clearTimeout(timer);
    if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame!);
    setTimeout(flush);
  };
  const timer = setTimeout(done, 35);
  if (typeof requestAnimationFrame === 'function') frame = requestAnimationFrame(done);
};

// The image answers' channel (hooks/imageAnswers.ts hearKeptSyncs) is opened per QueryClient, and each test makes its own
// client. Left open, every earlier test's client heard each later sync and ran its fire-and-forget dropImageAnswers; one
// still running after the file's jsdom teardown threw "self is not defined" with every test passed. The channels of that
// name a test opened are closed when it ends (a later test's client opens its own); a sync of that test still running
// then tells nobody, where a closed channel would throw.
const KEPT_SYNC_CHANNEL = 'fc-owned-images';
const keptSyncChannels = new Set<BroadcastChannel>();
const endedChannels = new WeakSet<BroadcastChannel>();
if (typeof BroadcastChannel === 'function') {
  const Native = BroadcastChannel;
  globalThis.BroadcastChannel = class extends Native {
    constructor(name: string) {
      super(name);
      if (name === KEPT_SYNC_CHANNEL) keptSyncChannels.add(this);
    }
    override postMessage(message: unknown): void {
      if (!endedChannels.has(this)) super.postMessage(message);
    }
  };
}
afterEach(() => {
  for (const channel of keptSyncChannels) {
    endedChannels.add(channel);
    channel.close();
  }
  keptSyncChannels.clear();
});

// Dynamic import AFTER polyfills are in place.
const { useAuthStore } = await import('../stores/auth');
const { useTiltStore } = await import('../stores/tilt');

// Reset DOM and in-memory state between tests so no stray elements / store
// values leak across.
afterEach(async () => {
  cleanup();
  document.body.innerHTML = '';
  localStorage.clear();
  sessionStorage.clear();
  useAuthStore.setState({
    user: null,
    isAuthenticated: false,
    lastActivity: 0,
    twoFactorPending: null,
  });
  // Wipe IDB content via the existing connection (swapping the global
  // indexedDB doesn't help because the cached `db` handle in storage/db.ts
  // still points at the old database).
  try {
    const { getDb } = await import('../storage/db');
    const db = await getDb();
    await db.clear('figures');
    await db.clear('metadata');
    await db.clear('pendingOps');
  } catch {
    // Best-effort; fake-indexeddb may not be loaded for non-page tests.
  }
  vi.restoreAllMocks();
});

beforeEach(() => {
  // The motion probe answered 'none', as jsdom answers it after a real 1 s wait (no sensor, no permission API). Otherwise
  // any page that renders the orb starts a window listener and a real 1 s timer that can outlive the jsdom teardown
  // ('window is not defined' in CI). A test of the probe sets 'unknown' itself (NavOrb.test).
  useTiltStore.setState({ support: 'none', on: false });
  // Default online state. Individual tests flip via Object.defineProperty.
  Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
});
