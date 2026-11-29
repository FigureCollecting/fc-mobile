/**
 * NAV-1127 N1 hint (Ross 11-27 "a"): how the hat's reset is found. Once the view has stood zoomed or off-front (the
 * scene's `resettable`, stores/navHint) for NAV_HINT.afterMs with no finger down anywhere, one line above the hat says
 * "Double-tap the centre to reset" for NAV_HINT.showMs, fading in and out (no fade under reduced motion). A finger going
 * down or the view being reset takes it away at once; it shows once an episode (the view must stand reset before it can
 * show again) and at most NAV_HINT.times times on a device, counted under the account's key (R6 a). It is a part of the
 * floating controls (FloatingNav), so it goes while they do (a card over the case); it takes no touch.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { Style } from '../../styles/Style';
import { countHint, hintCount, hintKey, useNavHint } from '../../stores/navHint';
import { localSession } from '../../local/session';
import { isFixtureMode } from '../../dev-fixtures/fixtures';

/** The hint's count key for whoever uses this device now (R6 a): the account subject, else fixture mode or signed out. */
export const currentHintKey = (): string => hintKey(localSession.value?.sub(), isFixtureMode());
import { NAV_GLYPH, NAV_HINT } from './navTuning';

export const HINT_TEXT = 'Double-tap the centre to reset';

export function NavHint() {
  const resettable = useNavHint((s) => s.resettable);
  /** How many fingers (pointers) are down anywhere on the page. */
  const [down, setDown] = useState(0);
  const [shown, setShown] = useState(false);
  /** This episode's showing is used up (it showed, or was taken away). */
  const spent = useRef(false);

  useEffect(() => {
    const ids = new Set<number>();
    const on = (e: PointerEvent) => {
      ids.add(e.pointerId);
      setDown(ids.size);
    };
    const off = (e: PointerEvent) => {
      ids.delete(e.pointerId);
      setDown(ids.size);
    };
    window.addEventListener('pointerdown', on, true);
    window.addEventListener('pointerup', off, true);
    window.addEventListener('pointercancel', off, true);
    return () => {
      window.removeEventListener('pointerdown', on, true);
      window.removeEventListener('pointerup', off, true);
      window.removeEventListener('pointercancel', off, true);
    };
  }, []);

  // a view reset ends the episode: the next time it stands zoomed or off-front may show it again
  useEffect(() => {
    if (!resettable) spent.current = false;
  }, [resettable]);

  // the wait: resettable and no finger down for NAV_HINT.afterMs, while showings are left
  useEffect(() => {
    if (!resettable || down > 0 || spent.current) return;
    const key = currentHintKey();
    if (hintCount(key) >= NAV_HINT.times) return;
    const timer = setTimeout(() => {
      spent.current = true;
      countHint(key);
      setShown(true);
    }, NAV_HINT.afterMs);
    return () => clearTimeout(timer);
  }, [resettable, down]);

  // the showing: gone after NAV_HINT.showMs, or at once when a finger goes down or the view is reset
  useEffect(() => {
    if (!shown) return;
    if (!resettable || down > 0) {
      setShown(false);
      return;
    }
    const timer = setTimeout(() => setShown(false), NAV_HINT.showMs);
    return () => clearTimeout(timer);
  }, [shown, resettable, down]);

  return (
    <>
      {shown && (
        <div class="nav-hint" data-nav="hint" role="status">
          {HINT_TEXT}
        </div>
      )}
      <Style css={styles} />
    </>
  );
}

const styles = `
  .nav-hint {
    position: fixed;
    z-index: 98;
    right: calc(max(var(--safe-area-right, 0px), var(--nav-right, 0px)) + var(--hat-right));
    bottom: calc(var(--nav-base) + var(--hat-size) + 24px);
    max-width: 60vw;
    padding: 4px 10px;
    border-radius: var(--radius-full);
    background: var(--nav-active);
    color: ${NAV_GLYPH};
    font-size: 13px;
    line-height: 18px;
    text-align: center;
    pointer-events: none;
    user-select: none;
    animation: nav-hint-fade ${NAV_HINT.showMs}ms linear both;
  }
  @keyframes nav-hint-fade {
    0% { opacity: 0; }
    8% { opacity: 1; }
    85% { opacity: 1; }
    100% { opacity: 0; }
  }
  @media (prefers-reduced-motion: reduce) {
    .nav-hint { animation: none; }
  }
`;
