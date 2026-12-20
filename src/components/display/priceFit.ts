// HL-APP A8: a tile draws its price only where the whole of it can be read: inside the tile and clear of the corner badges
// (the count, Pending, Offline, "as of", drawn over the tile). An amount is never cut or covered, so a tile too narrow, too
// short for the lines the price wraps to (large text), or with a badge in the way draws none: it still speaks it, and the Info
// card shows it. Measured as the browser laid it out, after layout and before paint, so no guess at widths or line heights;
// again whenever the layout can have changed: the width, the density, the labels, the text size (a probe in the price's own
// font, watched by a ResizeObserver, so a change with the page open counts at once), the page fonts finishing their load,
// and each tile's own width (a sort or a filter moves the tiles).
import { useEffect, useLayoutEffect, useState } from 'preact/hooks';
import type { RefObject } from 'preact';

/** Sub-pixel rounding of the boxes. */
const EPS = 0.5;

/** Whether two boxes share an area (more than the rounding), not merely an edge. */
const overlap = (a: DOMRect, b: DOMRect): boolean =>
  Math.min(a.right, b.right) - Math.max(a.left, b.left) > EPS && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > EPS;

/**
 * Whether a word of the tile's drawn price lies outside the tile's box (a plate clips it; a caption would spill out) or under
 * a corner badge (B1, challenger r1). A badge with no area (the quiet "Synced") covers nothing.
 */
export function priceOverflows(tile: Element): boolean {
  const t = tile.getBoundingClientRect();
  const badges = [...tile.querySelectorAll('.jrows__corner > *')].map((b) => b.getBoundingClientRect());
  return [...tile.querySelectorAll('.jrows__price > span')].some((word) => {
    const b = word.getBoundingClientRect();
    return b.left < t.left - EPS || b.right > t.right + EPS || b.top < t.top - EPS || b.bottom > t.bottom + EPS || badges.some((badge) => overlap(b, badge));
  });
}

/** The text-size probe's box as text: it changes with the root font size, the browser's text size and its zoom. */
function probeSize(host: HTMLElement | null): string {
  const probe = host?.querySelector('.jrows__font-probe');
  if (probe === null || probe === undefined) return '';
  const b = probe.getBoundingClientRect();
  return `${b.width}x${b.height}`;
}

/** The text size the tiles' prices are drawn at, kept current by a ResizeObserver on the probe (where the browser has one). */
function useTextSize(host: RefObject<HTMLElement>): string {
  const [size, setSize] = useState('');
  useLayoutEffect(() => {
    const read = () => setSize(probeSize(host.current));
    read();
    const probe = host.current?.querySelector('.jrows__font-probe');
    if (typeof ResizeObserver === 'undefined' || probe === null || probe === undefined) return;
    const watch = new ResizeObserver(read);
    watch.observe(probe);
    return () => watch.disconnect();
  }, [host]);
  return size;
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
  const text = useTextSize(host);
  const key = `${layout}|${text}|${fonts}`;
  const [unfit, setUnfit] = useState<{ key: string; prices: ReadonlySet<string> }>({ key, prices: NONE });
  const current = unfit.key === key ? unfit.prices : NONE;
  useLayoutEffect(() => {
    const tiles = host.current?.querySelectorAll<HTMLElement>('.jrows__item[data-price-key]') ?? [];
    const found = [...tiles].filter(priceOverflows).map((t) => t.dataset['priceKey']!);
    if (unfit.key !== key || found.some((k) => !current.has(k))) setUnfit({ key, prices: new Set([...current, ...found]) });
  });
  return current;
}
