// OFFLINE-O7 A1: a value shown at most one change per STEADY_MS. The first change shows at once; one inside STEADY_MS of
// the last waits for the rest of it and then shows the latest value (a flap back to what is shown changes nothing).
// `urgent(from, to)` lets a change through at once whatever the time (a problem getting worse is said at once).
import { useEffect, useRef, useState } from 'preact/hooks';

export const STEADY_MS = 5_000;

export function useSteady<T>(value: T, urgent?: (from: T, to: T) => boolean, ms: number = STEADY_MS): T {
  const [shown, setShown] = useState(value);
  const changedAt = useRef(Number.NEGATIVE_INFINITY);
  const urgentRef = useRef(urgent);
  urgentRef.current = urgent;
  useEffect(() => {
    if (Object.is(value, shown)) return;
    const show = () => {
      changedAt.current = Date.now();
      setShown(() => value);
    };
    const wait = urgentRef.current?.(shown, value) === true ? 0 : changedAt.current + ms - Date.now();
    if (wait <= 0) {
      show();
      return;
    }
    const id = setTimeout(show, wait);
    return () => clearTimeout(id);
  }, [value, shown, ms]);
  return shown;
}
