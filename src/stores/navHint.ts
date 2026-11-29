import { create } from 'zustand';
import { localSession } from '../local/session';
import { isFixtureMode } from '../dev-fixtures/fixtures';

/**
 * NAV-1127 N1 hint (Ross 11-27 "a+b"; R6 a): the one-line "Double-tap the centre to reset" (NavHint) shows after the view
 * has stood zoomed or off-front a while, at most NAV_HINT.times times. Counted per device in localStorage, keyed by the
 * account subject (fixture mode and signed out each have a key of their own). Per-account sync needs a contract key and
 * is a later unit. `resettable`: the scene says whether the view is zoomed or off-front now (CabinetScene).
 */
interface NavHintState {
  resettable: boolean;
}

export const useNavHint = create<NavHintState>(() => ({ resettable: false }));

/** The scene: the view is zoomed or off-front (true), or neither (false). */
export function setResettable(on: boolean): void {
  if (useNavHint.getState().resettable !== on) useNavHint.setState({ resettable: on });
}

const PREFIX = 'fc-nav-reset-hint:';

/** The count's storage key: the account subject's, else fixture mode's or signed out's. */
export function hintKey(): string {
  const sub = localSession.value?.sub();
  return PREFIX + (sub ?? (isFixtureMode() ? 'fixture' : 'signed-out'));
}

/** How many times the hint has shown under `key` (0 when unread, junk or storage is unavailable). */
export function hintCount(key: string): number {
  try {
    const raw = localStorage.getItem(key);
    return raw !== null && /^\d+$/.test(raw) ? Number(raw) : 0;
  } catch {
    return 0;
  }
}

/** The hint showed once more under `key` (nothing when storage is unavailable). */
export function countHint(key: string): void {
  try {
    localStorage.setItem(key, String(hintCount(key) + 1));
  } catch {
    /* storage unavailable: the count is lost, never an error */
  }
}
