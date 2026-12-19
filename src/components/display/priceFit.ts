// HL-APP A8: a tile draws its price only where every word of it fits whole on a line. An amount is never cut, so a tile
// too narrow for one (a narrow tile on the Fold's cover, large text) draws none: the tile still speaks it and the Info card
// shows it. Measured with the browser's own text measure at the tile's font.
import type { Headline } from '../../prices/headline';
import { headlineWords } from '../../prices/priceText';

/** The tile's inset on each side (6 px, the plate's and the caption's padding), and 2 px for the digits the measure draws narrower. */
export const PRICE_INSET_PX = 2 * 6 + 2;

/** --font-2xs, the tile price's size, in rem. */
const PRICE_REM = 0.6875;

let canvas: OffscreenCanvas | undefined;

/** The width of a text at the tile price's font, as this page draws it now; undefined where the browser has no canvas to measure with. */
export function tileMeasure(): ((text: string) => number) | undefined {
  if (typeof OffscreenCanvas === 'undefined') return undefined;
  // one canvas, made again only if the page's canvas class is not the one it was made from
  if (!(canvas instanceof OffscreenCanvas)) canvas = new OffscreenCanvas(1, 1);
  const ctx = canvas.getContext('2d');
  if (ctx === null) return undefined;
  const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  ctx.font = `600 ${rem * PRICE_REM}px ${getComputedStyle(document.body).fontFamily || 'sans-serif'}`;
  return (text) => ctx.measureText(text).width;
}

/** Whether every word of the price fits whole in a tile `width` px wide; true when it cannot be measured. */
export function priceFits(price: Headline, width: number, measure: ((text: string) => number) | undefined): boolean {
  if (measure === undefined) return true;
  return Math.max(...headlineWords(price).map(measure)) + PRICE_INSET_PX <= width;
}
