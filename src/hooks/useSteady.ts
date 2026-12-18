// OFFLINE-O7 A1: a value shown at most one change per STEADY_MS. The first change shows at once; one inside STEADY_MS of
// the last waits for the rest of it and then shows the latest value (a flap back to what is shown changes nothing).
// `urgent(from, to)` lets a change through at once whatever the time. The time is the monotonic clock (performance.now):
// a wall clock set back (NTP/NITZ on reconnect) must not hold a change for as long as it went back.
import { useEffect, useRef, useState } from 'preact/hooks';

export const STEADY_MS = 5_000;

const monotonic = (): number => performance.now();

export function useSteady<T>(value: T, urgent?: (from: T, to: T) => boolean, ms: number = STEADY_MS): T {
  const [shown, setShown] = useState(value);
  const changedAt = useRef(Number.NEGATIVE_INFINITY);
  const urgentRef = useRef(urgent);
  urgentRef.current = urgent;
  useEffect(() => {
    if (Object.is(value, shown)) return;
    const show = () => {
      changedAt.current = monotonic();
      setShown(() => value);
    };
    const wait = urgentRef.current?.(shown, value) === true ? 0 : changedAt.current + ms - monotonic();
    if (wait <= 0) {
      show();
      return;
    }
    const id = setTimeout(show, wait);
    return () => clearTimeout(id);
  }, [value, shown, ms]);
  return shown;
}
