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
/** How far off the screen a tile is asked for, along the strip and down the grid: where Chrome's loading="lazy" has it (measured). */
const NEAR_ASIDE_PX = 600;
const NEAR_BELOW_PX = 1200;

export interface TileToPlace {
  url: string;
  /** Whether its file is a whole photo. */
  whole: boolean;
  /** Drawn, or said to have failed. */
  settled: boolean;
}

/**
 * Whether a tile's photo may be asked for now. `tapped`: the photo picked last; its tile is asked for at once, and as the worker
 * makes one download of the tile's and the large picture's requests, the tile tells when it has come. `sheetOf`: the sheet the
 * tiles stand in; call this after the effects that scroll them.
 */
export function useTilePlaces(
  tiles: readonly TileToPlace[],
  tapped: string | undefined,
  elementOf: (url: string) => HTMLElement | undefined,
  sheetOf: () => HTMLElement | null,
): (url: string) => boolean {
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
      // up and down from the sheet, whose foot is the screen's once it is up: it opens from below the screen
      const sheet = sheetOf()?.getBoundingClientRect();
      /** How far off the screen, 0 on it; Infinity past the reach. */
      const away = (url: string): number => {
        const r = elementOf(url)?.getBoundingClientRect();
        if (r === undefined || sheet === undefined) return Infinity;
        const aside = Math.max(0, r.left - window.innerWidth + 1, 1 - r.right);
        const below = Math.max(0, r.top - sheet.bottom + 1, sheet.top - r.bottom + 1);
        return aside <= NEAR_ASIDE_PX && below <= NEAR_BELOW_PX ? Math.max(aside, below) : Infinity;
      };
      const order = [...waiting].filter((url) => !next.has(url)).map((url) => ({ url, px: away(url) }));
      for (const { url } of order.filter(({ px }) => px < Infinity).sort((a, b) => a.px - b.px).slice(0, free)) {
        start(url);
        free -= 1;
      }
    }
    // places left and tiles too far off: a swipe looks again, and a window of another size
    idle.current = free > 0 && next.size < waiting.size;
    if (next.size !== under.size || [...next.keys()].some((url) => !under.has(url))) setUnder(next);

    const ends = [...next].filter(([url]) => counted(url)).map(([, at]) => at + PLACE_MS - now);
    if (ends.length === 0) return;
    const timer = setTimeout(() => look((n) => n + 1), Math.min(...ends));
    return () => clearTimeout(timer);
  });

  useLayoutEffect(() => {
    const moved = () => {
      if (idle.current) look((n) => n + 1);
    };
    document.addEventListener('scroll', moved, { capture: true, passive: true });
    window.addEventListener('resize', moved);
    return () => {
      document.removeEventListener('scroll', moved, { capture: true });
      window.removeEventListener('resize', moved);
    };
  }, []);

  return (url) => under.has(url);
}
