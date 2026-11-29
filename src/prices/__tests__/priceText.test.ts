// PRC-1: the words and numbers the Stores section shows. A price is formatted from its string amount, never through
// Number(), so a long amount keeps every digit; an amount or a currency Intl cannot take is shown as it was sent.
import { describe, expect, it } from 'vitest';
import { VERDICT_WORDS, availabilityText, conditionText, formatDay, formatMoney, moneyLabel, offerTypeText, shippingText, storeName, taxText, verdictWords } from '../priceText';

describe('formatMoney', () => {
  it('formats the native currency from the string amount', () => {
    expect(formatMoney({ amount: '12800', currency: 'JPY' }, 'en-US')).toBe('¥12,800');
    expect(formatMoney({ amount: '224.86', currency: 'USD' }, 'en-US')).toBe('$224.86');
    expect(formatMoney({ amount: '189.5', currency: 'USD' }, 'en-US')).toBe('$189.50');
  });

  it('keeps every digit of a long amount, and never rounds a fraction away', () => {
    expect(formatMoney({ amount: '123456789012345678901', currency: 'JPY' }, 'en-US')).toBe('¥123,456,789,012,345,678,901');
    expect(formatMoney({ amount: '90071992547409931.37', currency: 'USD' }, 'en-US')).toBe('$90,071,992,547,409,931.37');
    expect(formatMoney({ amount: '1500.5', currency: 'JPY' }, 'en-US')).toBe('¥1,500.5');
    expect(formatMoney({ amount: '9.999', currency: 'USD' }, 'en-US')).toBe('$9.999');
  });

  it('more fraction digits than Intl takes (100) are kept as sent, never rounded', () => {
    const a = `1.${'0'.repeat(100)}9`;
    expect(formatMoney({ amount: a, currency: 'USD' }, 'en-US')).toBe(`$${a}`);
    expect(formatMoney({ amount: `1234.${'9'.repeat(101)}`, currency: 'JPY' }, 'en-US')).toBe(`¥1,234.${'9'.repeat(101)}`);
    expect(formatMoney({ amount: `5.${'0'.repeat(100)}1`, currency: 'JPY' }, 'en-US')).toBe(`¥5.${'0'.repeat(100)}1`);
    expect(moneyLabel({ amount: a, currency: 'USD' }, 'en-US')).toBe(`${a} US dollars`);
  });

  it('an amount or a currency it cannot format is shown as sent', () => {
    expect(formatMoney({ amount: '-5', currency: 'JPY' }, 'en-US')).toBe('-5 JPY');
    expect(formatMoney({ amount: 'abc', currency: 'JPY' }, 'en-US')).toBe('abc JPY');
    expect(formatMoney({ amount: '100', currency: 'NOT-A-CODE' }, 'en-US')).toBe('100 NOT-A-CODE');
  });

  it('the spoken label names the currency', () => {
    expect(moneyLabel({ amount: '12800', currency: 'JPY' }, 'en-US')).toBe('12,800 Japanese yen');
    expect(moneyLabel({ amount: '1', currency: 'USD' }, 'en-US')).toBe('1.00 US dollars');
    expect(moneyLabel({ amount: 'abc', currency: 'JPY' }, 'en-US')).toBe('abc JPY');
  });
});

describe('formatDay', () => {
  it('a day in the reader\'s calendar; nothing for a date it cannot read', () => {
    expect(formatDay('2026-08-02T12:00:00.000Z', 'en-US')).toBe('Aug 2, 2026');
    expect(formatDay('not a date', 'en-US')).toBeUndefined();
    expect(formatDay(undefined, 'en-US')).toBeUndefined();
  });
});

describe('labels', () => {
  it('names the stores it knows, and shows any other key as it is', () => {
    expect(storeName('amiami')).toBe('AmiAmi');
    expect(storeName('hobbysearch')).toBe('HobbySearch');
    expect(storeName('mfc')).toBe('MyFigureCollection');
    expect(storeName('zz-newstore')).toBe('zz-newstore');
    expect(storeName('')).toBe('Unnamed store');
  });

  it('availability, condition and offer type in words; an unknown value shown readably, never dropped', () => {
    expect(availabilityText('in_stock')).toBe('In stock');
    expect(availabilityText('preorder')).toBe('Preorder');
    expect(availabilityText('out_of_stock')).toBe('Sold out');
    expect(availabilityText('order_closed')).toBe('Orders closed');
    expect(availabilityText('some_new_state')).toBe('some new state');
    expect(conditionText('new')).toBe('New');
    expect(conditionText('used')).toBe('Used');
    expect(conditionText('unknown')).toBe('Condition not stated');
    expect(conditionText('mint')).toBe('mint');
    expect(offerTypeText('regular')).toBe('Regular');
    expect(offerTypeText('early_bird')).toBe('Early bird');
    expect(offerTypeText('promo')).toBe('Promo');
    expect(offerTypeText('flash_sale')).toBe('flash sale');
    expect(offerTypeText(undefined)).toBeUndefined();
  });

  it('tax and shipping inclusion as labels', () => {
    expect(taxText('included')).toBe('Tax included');
    expect(taxText('excluded')).toBe('Tax extra');
    expect(taxText('unknown')).toBe('Tax not stated');
    expect(taxText(undefined)).toBe('Tax not stated');
    expect(taxText('partial')).toBe('Tax: partial');
    expect(shippingText('included')).toBe('Shipping included');
    expect(shippingText('excluded')).toBe('Shipping extra');
    expect(shippingText(undefined)).toBe('Shipping not stated');
    expect(shippingText('free_over_x')).toBe('Shipping: free over x');
  });

});

// Every verdict + qualifier pair the spine can emit (fc-aggregation src/read/orderability.ts at ade0949):
//   ORDERABLE: step 3 in_hand / backorder, step 4 open_order, step 5 in_hand (in_stock) / preorder / backorder / made_to_order;
//   NOT_ORDERABLE: step 2 ceiling and step 5 sold_out / discontinued / order_closed, step 5 not_yet_open (step 6 never re-labels these);
//   UNKNOWN: step 0 unobserved, step 1 / 2 not_reobserved, step 5 no_signal / check_required, step 6 order_window_ended
//   (any ended window or passed deadline, whatever the rung above said), step 8 stale, step 9 unobserved.
// (The Qualifier type also names available_unspecified and listing_level; no rung emits them.)
// [verdict, qualifier, the line drawn (undefined = none), the store's availability label hidden, quiet on a stale row]
const SPINE_PAIRS: Array<[string, string, string | undefined, boolean, boolean]> = [
  ['ORDERABLE', 'in_hand', undefined, false, true],
  ['ORDERABLE', 'preorder', undefined, false, true],
  ['ORDERABLE', 'backorder', undefined, false, true],
  ['ORDERABLE', 'made_to_order', undefined, false, true],
  ['ORDERABLE', 'open_order', undefined, false, true],
  ['NOT_ORDERABLE', 'sold_out', "Can't order now: sold out", true, false],
  ['NOT_ORDERABLE', 'discontinued', "Can't order now: discontinued", true, false],
  ['NOT_ORDERABLE', 'order_closed', "Can't order now: orders closed", true, false],
  ['NOT_ORDERABLE', 'not_yet_open', 'Not open for orders yet', true, false],
  ['UNKNOWN', 'order_window_ended', 'Order window ended', true, false],
  ['UNKNOWN', 'check_required', 'The store must confirm it can be ordered', true, false],
  ['UNKNOWN', 'no_signal', "Can't confirm it can be ordered", false, true],
  ['UNKNOWN', 'unobserved', "Can't confirm it can be ordered", false, true],
  ['UNKNOWN', 'not_reobserved', "Not re-checked: can't confirm it can be ordered", false, true],
  ['UNKNOWN', 'stale', "Can't confirm it can be ordered", false, true],
];

describe('verdictWords: the spine\'s orderability verdict, from one table', () => {
  it.each(SPINE_PAIRS)('%s + %s', (verdict, qualifier, text, hideAvailability, quietWhenStale) => {
    expect(verdictWords(verdict, qualifier)).toEqual({ ...(text === undefined ? {} : { text }), hideAvailability, quietWhenStale });
  });

  it('the table is exactly the pairs the spine emits: no pair missing, none it never sends', () => {
    expect(Object.entries(VERDICT_WORDS).flatMap(([v, qs]) => Object.keys(qs).map((q) => `${v}+${q}`)).sort()).toEqual(SPINE_PAIRS.map(([v, q]) => `${v}+${q}`).sort());
  });

  it('a pair the table does not know reads by its verdict, its qualifier in plain words', () => {
    expect(verdictWords('NOT_ORDERABLE', 'some_new_reason')).toEqual({ text: "Can't order now: some new reason", hideAvailability: true, quietWhenStale: false });
    expect(verdictWords('NOT_ORDERABLE', '')).toEqual({ text: "Can't order now", hideAvailability: true, quietWhenStale: false });
    expect(verdictWords('UNKNOWN', 'some_new_reason')).toEqual({ text: "Can't confirm it can be ordered", hideAvailability: false, quietWhenStale: true });
    expect(verdictWords('ORDERABLE', 'some_new_reason')).toEqual({ hideAvailability: false, quietWhenStale: true });
    expect(verdictWords('SOMETHING_NEW', 'x')).toEqual({ text: "Can't confirm it can be ordered", hideAvailability: false, quietWhenStale: true });
    expect(verdictWords('UNKNOWN', 'toString')).toEqual({ text: "Can't confirm it can be ordered", hideAvailability: false, quietWhenStale: true });
  });
});
