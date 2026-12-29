// TAP-FIRST: whole photos, many MB each, share the connection: all of a figure's asked for at once, they all came at the end, and
// a photo tapped among them no sooner. Two at a time now, those on the screen first, and none begins while a tapped one is on its
// way. What is under way is never broken off.
import { useLayoutEffect, useRef, useState } from 'preact/hooks';

const PLACES = 2;
/**
 * A tile without a result this long gives its place on, and no longer holds the others up; it is still drawn if it comes. The page
 * sees no progress of an <img>, so a slow photo and a silent connection look the same here. Two photos of 17 MB take this long at
 * 4.5 Mbit/s; on a slower line a third then loads beside them, which costs time but loses nothing.
 */
export const PLACE_MS = 60_000;
/** How far off the screen a tile is asked for: about where a browser's loading="lazy" has it. */
const NEAR_PX = 4000;

export interface TileToPlace {
  url: string;
  /** Whether its file is a whole photo. */
  whole: boolean;
  /** Drawn, or said to have failed. */
  settled: boolean;
}

/**
 * Whether a tile's photo may be asked for now. `tapped`: the photo picked last; its tile is asked for at once, and as the worker
 * makes one download of the tile's and the large picture's requests, the tile tells when it has come.
 */
export function useTilePlaces(tiles: readonly TileToPlace[], tapped: string | undefined, elementOf: (url: string) => HTMLElement | undefined): (url: string) => boolean {
  /** The whole photos asked for and without a result yet, and when. */
  const [under, setUnder] = useState<ReadonlyMap<string, number>>(() => new Map());
  const [, look] = useState(0);
  const idle = useRef(false);

  useLayoutEffect(() => {
    const now = performance.now();
    const waiting = new Set(tiles.filter((t) => t.whole && !t.settled).map((t) => t.url));
    const next = new Map([...under].filter(([url]) => waiting.has(url)));
    const start = (url: string) => next.set(url, now);
    if (tapped !== undefined && waiting.has(tapped) && !next.has(tapped)) start(tapped);

    const counted = (url: string) => now - next.get(url)! < PLACE_MS;
    const held = tapped !== undefined && next.has(tapped) && counted(tapped);
    let free = held ? 0 : PLACES - [...next.keys()].filter(counted).length;
    if (free > 0) {
      /** How far off the screen, 0 on it. */
      const away = (url: string): number => {
        const r = elementOf(url)?.getBoundingClientRect();
        return r === undefined ? Infinity : Math.max(0, r.left - window.innerWidth + 1, 1 - r.right, r.top - window.innerHeight + 1, 1 - r.bottom);
      };
      const order = [...waiting].filter((url) => !next.has(url)).map((url) => ({ url, px: away(url) }));
      for (const { url } of order.filter(({ px }) => px <= NEAR_PX).sort((a, b) => a.px - b.px).slice(0, free)) {
        start(url);
        free -= 1;
      }
    }
    // places left and tiles too far off: a swipe looks again
    idle.current = free > 0 && next.size < waiting.size;
    if (next.size !== under.size || [...next.keys()].some((url) => !under.has(url))) setUnder(next);

    const ends = [...next].filter(([url]) => counted(url)).map(([, at]) => at + PLACE_MS - now);
    if (ends.length === 0) return;
    const timer = setTimeout(() => look((n) => n + 1), Math.min(...ends));
    return () => clearTimeout(timer);
  });

  useLayoutEffect(() => {
    const swiped = () => {
      if (idle.current) look((n) => n + 1);
    };
    document.addEventListener('scroll', swiped, { capture: true, passive: true });
    return () => document.removeEventListener('scroll', swiped, { capture: true });
  }, []);

  return (url) => under.has(url);
}
