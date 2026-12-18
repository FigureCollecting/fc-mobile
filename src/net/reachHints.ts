// OFFLINE-O7/O8: how the app learns the network is back, and who is told.
//
// A hint: a request outside the sync engine got an answer (a coordinator call, a photo drawn), or the phone's network
// changed. The engine probes on it while it cannot reach the server (src/sync/engine.ts HINT_MIN_MS bounds how often);
// a phone whose browser never said offline sends no 'online' event, and the backoff alone can be minutes away.
//
// A reconnect: the browser's 'online' event, or the engine reaching the server after it could not. What failed while
// offline (a photo tile) is tried again on it. One return is one reconnect: a second within RECONNECT_QUIET_MS is the
// same one, so a flapping network or the event and the probe for the same return never retry twice.
import { effect, type ReadonlySignal } from '@preact/signals';
import type { Reachability } from '../sync/engine';

export const RECONNECT_QUIET_MS = 5_000;

const hintListeners = new Set<() => void>();
const reconnectListeners = new Set<() => void>();
let lastReconnect = Number.NEGATIVE_INFINITY;

/** Something reached the network. */
export function networkHint(): void {
  for (const fn of [...hintListeners]) fn();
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

function reconnected(): void {
  const now = Date.now();
  if (now - lastReconnect < RECONNECT_QUIET_MS) return;
  lastReconnect = now;
  for (const fn of [...reconnectListeners]) fn();
}

/** Hear every reconnect; the window's online event is listened for while anyone listens. */
export function onReconnect(fn: () => void): () => void {
  if (reconnectListeners.size === 0) window.addEventListener('online', reconnected);
  reconnectListeners.add(fn);
  return () => {
    if (reconnectListeners.delete(fn) && reconnectListeners.size === 0) window.removeEventListener('online', reconnected);
  };
}

/** The engine reaching the server after it could not, or while a cold launch was still connecting, is a reconnect. */
export function watchReachability(state: ReadonlySignal<{ reachability: Reachability }>): () => void {
  let before: Reachability | undefined;
  return effect(() => {
    const now = state.value.reachability;
    if (now === 'reachable' && (before === 'unreachable' || before === 'connecting')) reconnected();
    before = now;
  });
}

/** Tests: forget the last reconnect. */
export function resetReconnects(): void {
  lastReconnect = Number.NEGATIVE_INFINITY;
}
