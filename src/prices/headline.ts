// HL-APP: the card's price (ProductCard.price_headline, catalog.proto PriceHeadline). The server decides what the lowest
// available price is; this only reads it. A headline that breaks any rule of the contract is no headline, never repaired,
// and one is shown only before its fresh_until (shownHeadline), online or offline. Amounts stay the decimal strings sent:
// they are compared digit by digit, never as floats.
import type { PriceHeadline } from '@figurecollecting/fc-api-contract';

/** What the app shows, sorts and filters on: the approximate US dollar values. */
export interface Headline {
  usdFrom: string;
  /** The top edition's lowest price; absent for one price. */
  usdTo?: string;
  /** The server's instant, in ms, from which it is not shown. */
  freshUntil: number;
  /** The oldest read behind it, as sent. */
  asOf: string;
}

const AMOUNT = /^(?:0|[1-9]\d*)(?:\.\d+)?$/;
const CURRENCY = /^[A-Z]{3}$/;
const MONTH = /^\d{4}-(?:0[1-9]|1[0-2])$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

const isAmount = (v: unknown): v is string => typeof v === 'string' && AMOUNT.test(v) && /[1-9]/.test(v);
const isCurrency = (v: unknown): boolean => typeof v === 'string' && CURRENCY.test(v);
const isStore = (v: unknown): boolean => typeof v === 'string' && v !== '' && v.trim() === v;

/** A canonical instant (UTC, six fractional digits, a date that exists). */
function isInstant(v: unknown): v is string {
  if (typeof v !== 'string' || !INSTANT.test(v)) return false;
  const ms = Date.parse(v);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 23) === v.slice(0, 23);
}

/** Below zero when a < b, zero when equal, above when a > b, for two amounts of the form AMOUNT. */
export function compareAmounts(a: string, b: string): number {
  const [aWhole = '', aPart = ''] = a.split('.');
  const [bWhole = '', bPart = ''] = b.split('.');
  if (aWhole.length !== bWhole.length) return aWhole.length - bWhole.length;
  const digits = Math.max(aPart.length, bPart.length);
  const [x, y] = [aWhole + aPart.padEnd(digits, '0'), bWhole + bPart.padEnd(digits, '0')];
  return x < y ? -1 : x > y ? 1 : 0;
}

/** The card's headline, or undefined: none sent, a card stored before the field, or any rule broken. */
export function readHeadline(h: PriceHeadline | undefined): Headline | undefined {
  if (typeof h !== 'object' || h === null) return undefined;
  if (!isAmount(h.fromAmount) || !isCurrency(h.fromCurrency) || !isStore(h.fromStore) || !isAmount(h.approxUsdFrom)) return undefined;
  if (typeof h.fxMonth !== 'string' || !MONTH.test(h.fxMonth)) return undefined;
  if (!Number.isInteger(h.storeCount) || h.storeCount < 1) return undefined;
  // both canonical, so their text orders them, to the microsecond
  if (!isInstant(h.asOf) || !isInstant(h.freshUntil) || h.freshUntil <= h.asOf) return undefined;
  // Date.parse drops the microseconds, so the moment is never later than the one sent
  const one: Headline = { usdFrom: h.approxUsdFrom, freshUntil: Date.parse(h.freshUntil), asOf: h.asOf };
  if ([h.toAmount, h.toCurrency, h.toStore, h.approxUsdTo].every((v) => v === undefined)) return one;
  if (!isAmount(h.toAmount) || !isCurrency(h.toCurrency) || !isStore(h.toStore) || !isAmount(h.approxUsdTo)) return undefined;
  return compareAmounts(h.approxUsdTo, h.approxUsdFrom) > 0 ? { ...one, usdTo: h.approxUsdTo } : undefined;
}

/** The headline at `now` (ms): not shown at or after its fresh_until. */
export const shownHeadline = (h: Headline | undefined, now: number): Headline | undefined => (h !== undefined && now < h.freshUntil ? h : undefined);

/** A figure's price, on its local state (src/local/figures.ts); a fixture may have none. */
export const priceOf = (figure: object): Headline | undefined => (figure as { local?: { price?: Headline } }).local?.price;

export interface PriceBand {
  /** As the URL names it. */
  value: string;
  label: string;
  /** The first amount past it; absent for the last. */
  below?: string;
}

/** The filter's bands, cheapest first; each starts where the one before it ends. */
export const PRICE_BANDS: readonly PriceBand[] = [
  { value: '0-50', label: 'Under $50', below: '50' },
  { value: '50-100', label: '$50 to $100', below: '100' },
  { value: '100-200', label: '$100 to $200', below: '200' },
  { value: '200-500', label: '$200 to $500', below: '500' },
  { value: '500-', label: '$500 and up' },
];

/** The band an amount falls in. */
export const bandOf = (usd: string): string => PRICE_BANDS.find((b) => b.below === undefined || compareAmounts(usd, b.below) < 0)!.value;
