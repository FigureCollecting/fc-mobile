// PRC-1 (STORES-TAB v1): the words and numbers of the Stores section. A price is formatted in its own (native) currency
// from the string the spine sent: Intl.NumberFormat formats a decimal string exactly (ES2023 Intl.NumberFormat v3), so a long
// amount keeps every digit, and the fraction digits are never capped below what was sent. An amount or a currency Intl
// cannot take is shown as sent, never dropped and never guessed. No conversion to another currency (that is PRC-2).
import type { Money } from './compareView';

const DECIMAL = /^\d+(\.\d+)?$/;
/** Intl's own ceiling on fraction digits: past it, the digits Intl drew are swapped for the ones sent. */
const MAX_FRACTION = 100;

/** The app's words are English (as SyncBadge's dates); the reader's time zone still sets the day. */
const LOCALE = 'en-US';

function moneyWith(m: Money, locale: string, currencyDisplay: 'symbol' | 'name'): string {
  if (!DECIMAL.test(m.amount)) return `${m.amount} ${m.currency}`;
  const fraction = m.amount.split('.')[1] ?? '';
  const sent = fraction.length;
  try {
    const base = new Intl.NumberFormat(locale, { style: 'currency', currency: m.currency, currencyDisplay });
    const min = base.resolvedOptions().minimumFractionDigits ?? 0;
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

const NOT_ORDERABLE: Record<string, string> = { order_closed: 'orders closed', not_yet_open: 'not open' };
/** The spine's orderability verdict, for an offer that is not plainly orderable: undefined when it is ORDERABLE. */
export function orderabilityText(verdict: string, qualifier: string): string | undefined {
  if (verdict === 'ORDERABLE') return undefined;
  if (verdict !== 'NOT_ORDERABLE') return "Can't confirm it can be ordered";
  if (qualifier === '') return "Can't order now";
  const why = Object.hasOwn(NOT_ORDERABLE, qualifier) ? NOT_ORDERABLE[qualifier]! : words(qualifier);
  return qualifier === 'not_yet_open' ? `Can't order yet: ${why}` : `Can't order now: ${why}`;
}
export const shippingText = (v: string | undefined): string => inclusion('Shipping', v);
