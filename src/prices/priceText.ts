// PRC-1 (STORES-TAB v1): the words and numbers of the Stores section. A price is formatted in its own (native) currency
// from the string the spine sent: Intl.NumberFormat formats a decimal string exactly (ES2023 Intl.NumberFormat v3), so a long
// amount keeps every digit, and the fraction digits are never capped below what was sent. An amount or a currency Intl
// cannot take is shown as sent, never dropped and never guessed. No conversion to another currency (that is PRC-2).
import type { Money } from './compareView';
import { compareAmounts, type Headline } from './headline';

const DECIMAL = /^\d+(\.\d+)?$/;
/** Intl's own ceiling on fraction digits: past it, the digits Intl drew are swapped for the ones sent. */
const MAX_FRACTION = 100;

/** The app's words are English (as SyncBadge's dates); the reader's time zone still sets the day. */
const LOCALE = 'en-US';

/** `whole`: an amount already rounded to whole units (HL-APP's approximate dollars), drawn without the currency's fraction. */
function moneyWith(m: Money, locale: string, currencyDisplay: 'symbol' | 'name', whole = false): string {
  if (!DECIMAL.test(m.amount)) return `${m.amount} ${m.currency}`;
  const fraction = m.amount.split('.')[1] ?? '';
  const sent = fraction.length;
  try {
    const base = new Intl.NumberFormat(locale, { style: 'currency', currency: m.currency, currencyDisplay });
    const min = whole ? 0 : (base.resolvedOptions().minimumFractionDigits ?? 0);
    const fmt = new Intl.NumberFormat(locale, { style: 'currency', currency: m.currency, currencyDisplay, minimumFractionDigits: min, maximumFractionDigits: Math.min(MAX_FRACTION, Math.max(min, sent)) });
    if (sent <= MAX_FRACTION) return fmt.format(m.amount as Intl.StringNumericLiteral);
    // cut (never round) to the digits Intl takes, draw all of them, then put back every digit sent
    const cut = `${m.amount.split('.')[0]}.${fraction.slice(0, MAX_FRACTION)}`;
    const all = new Intl.NumberFormat(locale, { style: 'currency', currency: m.currency, currencyDisplay, minimumFractionDigits: MAX_FRACTION, maximumFractionDigits: MAX_FRACTION });
    return all
      .formatToParts(cut as Intl.StringNumericLiteral)
      .map((p) => (p.type === 'fraction' ? fraction : p.value))
      .join('');
  } catch {
    // a currency code Intl does not take (the spine only stores ISO codes today, but this is the client's own guard)
    return `${m.amount} ${m.currency}`;
  }
}

/** The price as it reads: `¥12,800`, `$224.86`. */
export const formatMoney = (m: Money, locale = LOCALE): string => moneyWith(m, locale, 'symbol');

/** The price as it is spoken: `12,800 Japanese yen`. */
export const moneyLabel = (m: Money, locale = LOCALE): string => moneyWith(m, locale, 'name');

/** A whole number written in digits, plus one, digit by digit (no float: any length). */
function plusOne(digits: string): string {
  let out = '';
  let carry = 1;
  for (let i = digits.length - 1; i >= 0; i--) {
    const d = Number(digits[i]) + carry;
    carry = d === 10 ? 1 : 0;
    out = `${d % 10}${out}`;
  }
  return carry === 1 ? `1${out}` : out;
}

interface Approx {
  amount: string;
  whole: boolean;
}

/**
 * HL-APP (main's ruling, 12-19): an approximate amount of $10 and more reads in whole dollars, rounded to the nearest, a half
 * up, on the digits sent; under $10 it keeps its cents, rounded to the cent the same way (N1: never a sub-cent digit), and
 * one that rounds up to $10 reads "$10". An amount above zero never reads $0.00: it reads $0.01. Only what is drawn and
 * spoken: the sort and the filter read the exact amount.
 */
function approx(amount: string): Approx {
  const [dollars = '0', cents = ''] = amount.split('.');
  if (compareAmounts(amount, '10') >= 0) return { amount: (cents[0] ?? '0') >= '5' ? plusOne(dollars) : dollars, whole: true };
  // the amount in whole cents, as digits, a half cent up
  let inCents = `${dollars}${cents.padEnd(2, '0').slice(0, 2)}`;
  if ((cents[2] ?? '0') >= '5') inCents = plusOne(inCents);
  const whole = inCents.slice(0, -2).replace(/^0+(?=\d)/, '') || '0';
  const part = inCents.slice(-2);
  if (compareAmounts(whole, '10') >= 0) return { amount: whole, whole: true };
  return { amount: whole === '0' && part === '00' ? '0.01' : `${whole}.${part}`, whole: false };
}

const usdWith = (a: Approx, display: 'symbol' | 'name'): string => moneyWith({ amount: a.amount, currency: 'USD' }, LOCALE, display, a.whole);

/** The two ends as drawn; a range whose ends round to the same amount reads as its one "from" amount. */
function ends(h: Headline): [Approx, Approx | undefined] {
  const low = approx(h.usdFrom);
  const high = h.usdTo === undefined ? undefined : approx(h.usdTo);
  return [low, high !== undefined && high.amount !== low.amount ? high : undefined];
}

/** HL-APP: the card's price word by word; a line may break between words, never inside an amount. */
export function headlineWords(h: Headline): string[] {
  const [low, high] = ends(h);
  return high === undefined ? ['from', '≈', usdWith(low, 'symbol')] : ['≈', usdWith(low, 'symbol'), 'to', usdWith(high, 'symbol')];
}

/** The card's price as it reads: `from ≈ $85`, `≈ $85 to $130`, `from ≈ $9.99`. */
export const headlineText = (h: Headline): string => headlineWords(h).join(' ');

/** The card's price as it is spoken, the same amounts: `from about 85 US dollars`. */
export function headlineLabel(h: Headline): string {
  const [low, high] = ends(h);
  return high === undefined ? `from about ${usdWith(low, 'name')}` : `about ${usdWith(low, 'name')} to ${usdWith(high, 'name')}`;
}

/** A day in the reader's calendar (`Aug 2, 2026`); undefined for a date it cannot read. */
export function formatDay(iso: string | undefined, locale = LOCALE): string | undefined {
  if (iso === undefined) return undefined;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return undefined;
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(t);
}

/** The spine's site keys this app has a name for; any other key is shown as it is. */
const STORE_NAMES: Record<string, string> = {
  amiami: 'AmiAmi',
  hobbysearch: 'HobbySearch',
  goodsmile: 'Good Smile',
  goodsmileus: 'Good Smile US',
  hlj: 'HLJ',
  mandarake: 'Mandarake',
  ninnin: 'Nin-Nin-Game',
  surugaya: 'Suruga-ya',
  bbts: 'BigBadToyStore',
  solaris: 'Solaris Japan',
  crunchyroll: 'Crunchyroll',
  cdjapan: 'CDJapan',
  plazajapan: 'Plaza Japan',
  projectke: 'Project KE',
  hpoi: 'Hpoi',
  akimomo: 'Akimomo',
  anitoys: 'Anitoys',
  gkloot: 'GKLoot',
  orzgk: 'OrzGK',
  mfc: 'MyFigureCollection',
};

export function storeName(source: string): string {
  if (source === '') return 'Unnamed store';
  return Object.hasOwn(STORE_NAMES, source) ? STORE_NAMES[source]! : source;
}

const words = (v: string) => v.replace(/_/g, ' ');

const AVAILABILITY: Record<string, string> = {
  in_stock: 'In stock',
  preorder: 'Preorder',
  backorder: 'Backorder',
  made_to_order: 'Made to order',
  out_of_stock: 'Sold out',
  discontinued: 'Discontinued',
  order_closed: 'Orders closed',
  not_yet_available: 'Not yet open',
  check_required: 'Check at the store',
  unknown: 'Availability not stated',
};
export const availabilityText = (state: string): string => (Object.hasOwn(AVAILABILITY, state) ? AVAILABILITY[state]! : words(state));

const CONDITION: Record<string, string> = { new: 'New', used: 'Used', unknown: 'Condition not stated' };
export const conditionText = (c: string): string => (Object.hasOwn(CONDITION, c) ? CONDITION[c]! : words(c));

const OFFER_TYPE: Record<string, string> = { regular: 'Regular', early_bird: 'Early bird', promo: 'Promo' };
export const offerTypeText = (t: string | undefined): string | undefined => (t === undefined ? undefined : Object.hasOwn(OFFER_TYPE, t) ? OFFER_TYPE[t]! : words(t));

function inclusion(what: 'Tax' | 'Shipping', v: string | undefined): string {
  if (v === undefined || v === 'unknown') return `${what} not stated`;
  if (v === 'included') return `${what} included`;
  if (v === 'excluded') return `${what} extra`;
  return `${what}: ${words(v)}`;
}
export const taxText = (v: string | undefined): string => inclusion('Tax', v);

export interface VerdictWords {
  /** The verdict line; absent when there is nothing to say (an orderable offer). */
  text?: string;
  /** The store's own availability label would contradict the line (a "Preorder" beside an ended window): left out. */
  hideAvailability: boolean;
  /** Says no more than a stale row's "not seen recently" line already does: left out there. */
  quietWhenStale: boolean;
}

const UNCONFIRMED = "Can't confirm it can be ordered";
const orderable: VerdictWords = { hideAvailability: false, quietWhenStale: true };
const blocked = (text: string): VerdictWords => ({ text, hideAvailability: true, quietWhenStale: false });
const unconfirmed = (text = UNCONFIRMED): VerdictWords => ({ text, hideAvailability: false, quietWhenStale: true });

/**
 * Every verdict + qualifier pair fc-aggregation's orderability ladder emits (src/read/orderability.ts), in words. A
 * blocking verdict, an ended order window (step 6 sends UNKNOWN + order_window_ended, whatever the store's state said)
 * and a store asking to confirm each replace the store's availability label; the "can't confirm" ones stay quiet on a
 * stale row, whose own line already says the offer is unconfirmed.
 */
export const VERDICT_WORDS: Record<string, Record<string, VerdictWords>> = {
  ORDERABLE: { in_hand: orderable, preorder: orderable, backorder: orderable, made_to_order: orderable, open_order: orderable },
  NOT_ORDERABLE: {
    sold_out: blocked("Can't order now: sold out"),
    discontinued: blocked("Can't order now: discontinued"),
    order_closed: blocked("Can't order now: orders closed"),
    not_yet_open: blocked('Not open for orders yet'),
  },
  UNKNOWN: {
    order_window_ended: blocked('Order window ended'),
    check_required: blocked('The store must confirm it can be ordered'),
    no_signal: unconfirmed(),
    unobserved: unconfirmed(),
    not_reobserved: unconfirmed("Not re-checked: can't confirm it can be ordered"),
    stale: unconfirmed(),
  },
};

/** The words for the spine's verdict; a pair the table does not know reads by its verdict alone. */
export function verdictWords(verdict: string, qualifier: string): VerdictWords {
  const byVerdict = Object.hasOwn(VERDICT_WORDS, verdict) ? VERDICT_WORDS[verdict]! : undefined;
  if (byVerdict !== undefined && Object.hasOwn(byVerdict, qualifier)) return byVerdict[qualifier]!;
  if (verdict === 'ORDERABLE') return orderable;
  if (verdict === 'NOT_ORDERABLE') return blocked(qualifier === '' ? "Can't order now" : `Can't order now: ${words(qualifier)}`);
  return unconfirmed();
}
export const shippingText = (v: string | undefined): string => inclusion('Shipping', v);
