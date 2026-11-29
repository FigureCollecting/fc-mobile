// PRC-1: the words and numbers the Stores section shows. A price is formatted from its string amount, never through
// Number(), so a long amount keeps every digit; an amount or a currency Intl cannot take is shown as it was sent.
import { describe, expect, it } from 'vitest';
import { availabilityText, conditionText, formatDay, formatMoney, moneyLabel, offerTypeText, orderabilityText, shippingText, storeName, taxText } from '../priceText';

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

  it('the spine\'s orderability verdict in words: nothing for orderable, a "can\'t order" line otherwise', () => {
    expect(orderabilityText('ORDERABLE', 'preorder')).toBeUndefined();
    expect(orderabilityText('NOT_ORDERABLE', 'order_window_ended')).toBe("Can't order now: order window ended");
    expect(orderabilityText('NOT_ORDERABLE', 'sold_out')).toBe("Can't order now: sold out");
    expect(orderabilityText('NOT_ORDERABLE', 'order_closed')).toBe("Can't order now: orders closed");
    expect(orderabilityText('NOT_ORDERABLE', 'not_yet_open')).toBe("Can't order yet: not open");
    expect(orderabilityText('NOT_ORDERABLE', 'some_new_reason')).toBe("Can't order now: some new reason");
    expect(orderabilityText('NOT_ORDERABLE', '')).toBe("Can't order now");
    expect(orderabilityText('UNKNOWN', 'no_signal')).toBe("Can't confirm it can be ordered");
    expect(orderabilityText('SOMETHING_NEW', 'x')).toBe("Can't confirm it can be ordered");
  });
});
