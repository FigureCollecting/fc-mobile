// HL-APP A8: a tile draws its price only where the whole of it fits inside the tile. An amount is never cut, so a tile too
// narrow, or too short for the lines the price wraps to (large text), draws none: it still speaks it, and the Info card
// shows it. Measured as the browser laid it out, after layout and before paint, so no guess at widths or line heights; again
// whenever the layout can have changed (the width, the density, the root font size, the page fonts finishing their load).
import { useEffect, useLayoutEffect, useState } from 'preact/hooks';
import type { RefObject } from 'preact';

/** Sub-pixel rounding of the boxes. */
const EPS = 0.5;

/** Whether a word of the tile's drawn price lies outside the tile's box (a plate clips it; a caption would spill out). */
export function priceOverflows(tile: Element): boolean {
  const t = tile.getBoundingClientRect();
  return [...tile.querySelectorAll('.jrows__price > span')].some((word) => {
    const b = word.getBoundingClientRect();
    return b.left < t.left - EPS || b.right > t.right + EPS || b.top < t.top - EPS || b.bottom > t.bottom + EPS;
  });
}

const NONE: ReadonlySet<string> = new Set();

/**
 * The price keys (`data-price-key`: the figure and its words) whose price did not fit its tile in this layout. `layout`
 * names everything else the tiles' sizes depend on; a new one measures every price again.
 */
export function useUnfitPrices(host: RefObject<HTMLElement>, layout: string): ReadonlySet<string> {
  const [fonts, setFonts] = useState(0);
  useEffect(() => {
    const set = document.fonts as EventTarget | undefined;
    if (set === undefined) return;
    const loaded = () => setFonts((n) => n + 1);
    set.addEventListener('loadingdone', loaded);
    return () => set.removeEventListener('loadingdone', loaded);
  }, []);
  const key = `${layout}|${fonts}`;
  const [unfit, setUnfit] = useState<{ key: string; prices: ReadonlySet<string> }>({ key, prices: NONE });
  const current = unfit.key === key ? unfit.prices : NONE;
  useLayoutEffect(() => {
    const tiles = host.current?.querySelectorAll<HTMLElement>('.jrows__item[data-price-key]') ?? [];
    const found = [...tiles].filter(priceOverflows).map((t) => t.dataset['priceKey']!);
    if (unfit.key !== key || found.some((k) => !current.has(k))) setUnfit({ key, prices: new Set([...current, ...found]) });
  });
  return current;
}
