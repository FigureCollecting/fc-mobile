// HL-APP: a price is hidden at its fresh_until, with the page open and offline too. The clock here re-renders at the next
// moment one runs out, and usePricesShown takes the expired ones off the figures in one place, so the cards, the sort and
// the filter cannot disagree.
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { Figure } from '@figurecollecting/fc-shared';
import { useSnapshot, type Snapshot } from '../local/useLocal';
import { priceOf } from '../prices/headline';
import { priceNow, type ServerClock } from '../prices/priceClock';

/** The longest delay a browser's timer takes; a longer one fires at once. */
const TIMER_MAX_MS = 2 ** 31 - 1;

const serverClock = (s: Snapshot): ServerClock => ({ offset: s.meta.offset_ms, status: s.meta.status_at });

/**
 * The time the prices are judged by (ms; src/prices/priceClock.ts: it never goes back, and only a new Status from the server
 * can lower it), re-rendering when the next of `untils` passes and when the page comes back to the front.
 */
export function usePriceClock(untils: readonly number[]): number {
  const server = useSnapshot(serverClock).data;
  const [turn, setTurn] = useState(0);
  const now = priceNow(server);
  const next = untils.reduce((min, t) => (t > now && t < min ? t : min), Infinity);
  useEffect(() => {
    if (next === Infinity) return;
    const look = () => setTurn((n) => n + 1);
    // priceNow moves at the device clock's pace, so the wait is the distance to the moment
    const timer = setTimeout(look, Math.min(TIMER_MAX_MS, Math.max(0, next - now)));
    document.addEventListener('visibilitychange', look);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', look);
    };
    // `now` with `next`: a new wait whenever either moves
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [next, turn]);
  return now;
}

function withoutPrice<T extends Figure>(figure: T): T {
  const { price: _expired, ...local } = (figure as T & { local: { price?: unknown } }).local;
  return { ...figure, local };
}

/** The figures with every expired price taken off; the very same list while none has expired. */
export function usePricesShown<T extends Figure>(figures: T[]): T[] {
  const untils = useMemo(() => figures.flatMap((f) => priceOf(f)?.freshUntil ?? []), [figures]);
  const now = usePriceClock(untils);
  const expired = untils.filter((t) => t <= now).length;
  return useMemo(
    () => (expired === 0 ? figures : figures.map((f) => ((priceOf(f)?.freshUntil ?? Infinity) <= now ? withoutPrice(f) : f))),
    // how many have expired says which ones: `now` itself changes on every render
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [figures, expired],
  );
}
