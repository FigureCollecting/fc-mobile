// OFFLINE-O7: what the offline strip (OfflineBanner) and the "Last synced" chip show about reaching the server, one
// answer for both so they come and go together. The browser saying offline outranks the engine's own state.
// A flapping network changes it at most once per STEADY_MS; a problem getting worse, and any change from Connecting… (a
// launch's one short retry, never a flap), show at once.
import { localSession } from '../local/session';
import { useOnlineStatus } from './useOnlineStatus';
import { useSteady } from './useSteady';

export type ReachShown = 'none' | 'offline' | 'unreachable' | 'connecting';
const RANK: Record<ReachShown, number> = { none: 0, connecting: 1, unreachable: 2, offline: 2 };
const urgent = (from: ReachShown, to: ReachShown): boolean => from === 'connecting' || RANK[to] > RANK[from];

export function useReachShown(): ReachShown {
  const online = useOnlineStatus();
  const reachability = localSession.value?.engine.state.value.reachability;
  const now: ReachShown = !online.value ? 'offline' : reachability === 'unreachable' ? 'unreachable' : reachability === 'connecting' ? 'connecting' : 'none';
  return useSteady(now, urgent);
}
