import { create } from 'zustand';

/**
 * NAV-EYE (handoff FINAL 11-17 B; plan section 3): what the floating hat drives, Move (the jog) or Look (the Look drive).
 * The eye's tap latches it for the session (NAV-1127 N1: the hat's double tap resets the view now, never the mode): a card opened and closed, a Go-to
 * and the case left and come back to keep it; it lives in memory only, so a reload starts in Move. NAVLOOK 2a: the eye
 * pressed and slid onto the hat is a temporary Look, for as long as that finger is down, over whichever is latched.
 * NAV-1127 N2: the depth latch on the hat's lower-left shoulder, pressed and slid on the same way, is a temporary depth.
 */
export type NavMode = 'move' | 'look';
/** What the hat drives at a press: the latched mode, or a temporary one (a Look from the eye, a depth from the latch). */
export type HatMode = NavMode | 'depth';
/** A temporary mode held by a slide: from the eye (Look) or the depth latch (depth). */
export type TempMode = 'look' | 'depth';

interface NavModeState {
  /** The mode the eye has latched. */
  latched: NavMode;
  /** A temporary mode holds the hat now (null: none; the latched mode drives). */
  temp: TempMode | null;
}

export const useNavMode = create<NavModeState>(() => ({ latched: 'move', temp: null }));

/** The mode the hat drives at a press now: a temporary one, else the latched mode. */
export const navModeNow = (): HatMode => {
  const s = useNavMode.getState();
  return s.temp ?? s.latched;
};

/** The eye's tap: Move <-> Look. */
export function toggleNavMode(): void {
  useNavMode.setState((s) => ({ latched: s.latched === 'move' ? 'look' : 'move' }));
}

/** A slide (the eye's or the depth latch's) has the hat (its mode), or its finger has gone (null): the latched mode again. */
export function setTemp(temp: TempMode | null): void {
  useNavMode.setState({ temp });
}
