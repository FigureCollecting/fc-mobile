// OFFLINE-O7/O8: how the app learns the network may be back, and who is told.
//
// A hint: our server answered (a coordinator call, whatever its status), an image from our image host came over the
// network (not from a cache), or the phone's network changed. The sync engine probes on it while it cannot reach the
// server (src/sync/engine.ts HINT_MIN_MS bounds how often): a phone whose browser never said offline sends no 'online'
// event, and then only the backoff (at most SYNC_RETRY_MAX_MS while visible) or a hint brings the strip down.
//
// A "maybe back": the browser's 'online' event, a hint, or the engine reaching the server after it could not. Nothing is
// retried on it directly: what failed while offline (a photo tile) first checks our image host (useRetryOnReturn), so a
// retry is spent only on a confirmed return. No time window drops a signal here; each listener sets its own limits.
import { effect, type ReadonlySignal } from '@preact/signals';
import type { Reachability } from '../sync/engine';

const hintListeners = new Set<() => void>();
const backListeners = new Set<() => void>();

function maybeBack(): void {
  for (const fn of [...backListeners]) fn();
}

/** Our server (or our image host, over the network) answered. */
export function networkHint(): void {
  for (const fn of [...hintListeners]) fn();
  maybeBack();
}

/** The sync engine's hints dependency. */
export const reachHints = {
  listen(fn: () => void): () => void {
    hintListeners.add(fn);
    return () => void hintListeners.delete(fn);
  },
};

/** The phone's network changed (Network Information's change, where the browser has it): a hint. */
export function watchConnection(connection: EventTarget | undefined = (globalThis.navigator as { connection?: EventTarget } | undefined)?.connection): () => void {
  if (connection === undefined) return () => undefined;
  connection.addEventListener('change', networkHint);
  return () => connection.removeEventListener('change', networkHint);
}

/**
 * S5: an image (or any request) from our image host whose bytes came over the network is a hint. A load event is not
 * proof: Chromium fires it for a picture it holds in a cache, offline too. A resource timing entry with transferSize
 * above 0 is; a cache answer reads 0, and so does any cross-origin answer without Timing-Allow-Origin (the image host
 * must send it for this to hear anything; see the OFFLINE-O7 report).
 */
export function watchImageHost(base: string, Observer: typeof PerformanceObserver | undefined = globalThis.PerformanceObserver): () => void {
  if (Observer === undefined) return () => undefined;
  const prefix = `${base}/`;
  const observer = new Observer((list) => {
    if (list.getEntries().some((e) => e.name.startsWith(prefix) && (e as PerformanceResourceTiming).transferSize > 0)) networkHint();
  });
  try {
    observer.observe({ type: 'resource' });
  } catch {
    return () => undefined;
  }
  return () => observer.disconnect();
}

/** Hear every maybe back; the window's online event is listened for while anyone listens. */
export function onMaybeBack(fn: () => void): () => void {
  if (backListeners.size === 0) window.addEventListener('online', maybeBack);
  backListeners.add(fn);
  return () => {
    if (backListeners.delete(fn) && backListeners.size === 0) window.removeEventListener('online', maybeBack);
  };
}

/** The engine reaching the server after it could not, or while a cold launch was still connecting, is a maybe back. */
export function watchReachability(state: ReadonlySignal<{ reachability: Reachability }>): () => void {
  let before: Reachability | undefined;
  return effect(() => {
    const now = state.value.reachability;
    if (now === 'reachable' && (before === 'unreachable' || before === 'connecting')) maybeBack();
    before = now;
  });
}
