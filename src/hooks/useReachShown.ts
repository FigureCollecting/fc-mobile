// OFFLINE-O7: what the offline strip (OfflineBanner) and the "Last synced" chip show about reaching the server. The
// browser saying offline outranks the engine's own state.
// Fix round 1 (B1, B2): going away is never held: once the server has answered (or, with no session, the browser says
// online) the strip goes at once, as before this unit. What STEADY_MS holds back is a strip APPEARING again, or switching
// between its wordings, within STEADY_MS of the last change, so a flapping network shows it at most once per STEADY_MS.
// Leaving Connecting… (a launch's one short retry, never a flap) shows at once too.
import { localSession } from '../local/session';
import { useOnlineStatus } from './useOnlineStatus';
import { useSteady } from './useSteady';

export type ReachShown = 'none' | 'offline' | 'unreachable' | 'connecting';
const urgent = (from: ReachShown, to: ReachShown): boolean => to === 'none' || from === 'connecting';

export function useReachShown(): ReachShown {
  const online = useOnlineStatus();
  const reachability = localSession.value?.engine.state.value.reachability;
  const now: ReachShown = !online.value ? 'offline' : reachability === 'unreachable' ? 'unreachable' : reachability === 'connecting' ? 'connecting' : 'none';
  return useSteady(now, urgent);
}
