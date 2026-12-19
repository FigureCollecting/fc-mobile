// HL-APP: the card's price (ProductCard.price_headline) as the app reads it, held to the contract's golden vectors.
import { describe, expect, it } from 'vitest';
import { create, fromJson, type JsonValue } from '@bufbuild/protobuf';
import { PriceHeadlineSchema, type PriceHeadline } from '@figurecollecting/fc-api-contract';
import vectorsText from '@figurecollecting/fc-api-contract/golden/price-headline-vectors.json?raw';
import { PRICE_BANDS, bandOf, compareAmounts, readHeadline, shownHeadline } from '../headline';
import { headlineLabel, headlineText } from '../priceText';

interface Case {
  name: string;
  headline: JsonValue | null;
  wellFormed: boolean;
  checks: { at: string; expect: { shown: 'none' | 'from' | 'range'; approxUsdFrom?: string; approxUsdTo?: string } }[];
}
const { cases } = JSON.parse(vectorsText) as { cases: Case[] };

const GOOD = {
  fromAmount: '12800',
  fromCurrency: 'JPY',
  fromStore: 'amiami',
  approxUsdFrom: '85.33',
  fxMonth: '2026-11',
  asOf: '2026-12-01T09:00:00.000000Z',
  freshUntil: '2026-12-02T09:00:00.000000Z',
  storeCount: 2,
};
const TO = { toAmount: '129.99', toCurrency: 'USD', toStore: 'solaris', approxUsdTo: '129.99' };
const headline = (over: Partial<PriceHeadline> = {}): PriceHeadline => create(PriceHeadlineSchema, { ...GOOD, ...over });

describe("the contract's golden vectors (A1, A2)", () => {
  it('has the cases this reads', () => {
    expect(cases.length).toBeGreaterThan(30);
  });

  for (const c of cases) {
    it(c.name, () => {
      const read = readHeadline(c.headline === null ? undefined : fromJson(PriceHeadlineSchema, c.headline));
      expect(read !== undefined).toBe(c.wellFormed);
      for (const check of c.checks) {
        const shown = shownHeadline(read, Date.parse(check.at));
        const kind = shown === undefined ? 'none' : shown.usdTo === undefined ? 'from' : 'range';
        expect({ shown: kind, approxUsdFrom: shown?.usdFrom, approxUsdTo: shown?.usdTo }).toEqual({ approxUsdFrom: undefined, approxUsdTo: undefined, ...check.expect });
      }
    });
  }
});

describe('readHeadline: any broken rule is no headline, never a repair', () => {
  it('reads nothing from a card stored before the field, whatever stands there', () => {
    expect(readHeadline(undefined)).toBeUndefined();
    expect(readHeadline(null as never)).toBeUndefined();
    expect(readHeadline('85.33' as never)).toBeUndefined();
    expect(readHeadline({} as never)).toBeUndefined();
  });

  it.each<[string, Partial<PriceHeadline>]>([
    ['a store that starts with a space', { fromStore: ' amiami' }],
    ['a store that ends with a space', { ...TO, toStore: 'solaris ' }],
    ['month 00', { fxMonth: '2026-00' }],
    ['a month with something before it', { fxMonth: 'x2026-11' }],
    ['a fractional store count', { storeCount: 1.5 }],
    ['a fresh_until that does not exist', { freshUntil: '2026-12-32T09:00:00.000000Z' }],
    ['a fresh_until one microsecond before as_of', { asOf: '2026-12-02T09:00:00.000002Z', freshUntil: '2026-12-02T09:00:00.000001Z' }],
    ['a newline after an amount', { fromAmount: '12800\n' }],
    ['approx_usd_to below approx_usd_from', { ...TO, approxUsdTo: '9.99' }],
  ])('%s', (_name, over) => {
    expect(readHeadline(headline(over))).toBeUndefined();
  });

  it('hides at fresh_until to the millisecond, and never later for its microseconds', () => {
    const read = readHeadline(headline({ freshUntil: '2026-12-02T09:00:00.000900Z' }));
    expect(shownHeadline(read, Date.parse('2026-12-02T08:59:59.999Z'))).toBe(read);
    expect(shownHeadline(read, Date.parse('2026-12-02T09:00:00.000Z'))).toBeUndefined();
  });
});

describe('compareAmounts: exact, never a float', () => {
  it.each<[string, string, number]>([
    ['9.99', '10', -1],
    ['100.00', '99.99', 1],
    ['85.33', '85.330', 0],
    ['85', '85.01', -1],
    ['0.5', '0.49', 1],
    ['99999999999999999.98', '99999999999999999.99', -1],
  ])('%s against %s', (a, b, sign) => {
    expect(Math.sign(compareAmounts(a, b))).toBe(sign);
    expect(Math.sign(compareAmounts(b, a))).toBe(sign === 0 ? 0 : -sign);
  });
});

describe('the price in words (A1, A5, A6)', () => {
  const from = readHeadline(headline())!;
  const range = readHeadline(headline(TO))!;

  it('one price: "from", in approximate US dollars, not the yen the store states; whole dollars from $10', () => {
    expect(headlineText(from)).toBe('from ≈ $85');
  });

  it('several editions: a range in dollars, though the two offers are in yen and dollars; both ends whole', () => {
    expect(headlineText(range)).toBe('≈ $85 to $130');
    expect(headlineText({ ...range, usdFrom: '1085.33', usdTo: '1229.99' })).toBe('≈ $1,085 to $1,230');
  });

  it('rounds to the nearest dollar, a half up, on the digits sent', () => {
    const one = (usdFrom: string) => headlineText({ ...from, usdFrom });
    expect(['10', '10.49', '10.5', '99.5', '999.5', '12800.999'].map(one)).toEqual(['from ≈ $10', 'from ≈ $10', 'from ≈ $11', 'from ≈ $100', 'from ≈ $1,000', 'from ≈ $12,801']);
  });

  it('under $10 keeps its cents, at either end', () => {
    expect(headlineText({ ...from, usdFrom: '9.99' })).toBe('from ≈ $9.99');
    expect(headlineText({ ...from, usdFrom: '0.5' })).toBe('from ≈ $0.50');
    expect(headlineText({ ...range, usdFrom: '9.99', usdTo: '10.49' })).toBe('≈ $9.99 to $10');
  });

  it('N1: under $10, cents at most: a half cent up, never a sub-cent digit, never $0.00', () => {
    const one = (usdFrom: string) => headlineText({ ...from, usdFrom });
    expect(['9.994', '9.995', '9.9999', '0.5', '0.001', '0.004', '0.005', `1.${'9'.repeat(120)}`].map(one)).toEqual([
      'from ≈ $9.99',
      'from ≈ $10',
      'from ≈ $10',
      'from ≈ $0.50',
      'from ≈ $0.01',
      'from ≈ $0.01',
      'from ≈ $0.01',
      'from ≈ $2.00',
    ]);
    expect(headlineText({ ...range, usdFrom: '9.995', usdTo: '10.20' })).toBe('from ≈ $10');
    expect(headlineLabel({ ...from, usdFrom: '0.001' })).toBe('from about 0.01 US dollars');
  });

  it('a range whose two ends round to the same dollar reads as one "from" amount', () => {
    expect(headlineText({ ...range, usdFrom: '85.33', usdTo: '85.40' })).toBe('from ≈ $85');
    expect(headlineLabel({ ...range, usdFrom: '85.33', usdTo: '85.40' })).toBe('from about 85 US dollars');
    expect(headlineText({ ...range, usdFrom: '99999999999999999.98', usdTo: '99999999999999999.99' })).toBe('from ≈ $100,000,000,000,000,000');
  });

  it('keeps every digit of a long amount', () => {
    expect(headlineText({ ...range, usdFrom: '99999999999999997.98', usdTo: '99999999999999999.49' })).toBe('≈ $99,999,999,999,999,998 to $99,999,999,999,999,999');
  });

  it('speaks the currency by name and "about" for the sign, as the Stores tab speaks an amount, rounded as drawn', () => {
    expect(headlineLabel(from)).toBe('from about 85 US dollars');
    expect(headlineLabel(range)).toBe('about 85 US dollars to 130 US dollars');
    expect(headlineLabel({ ...from, usdFrom: '9.99' })).toBe('from about 9.99 US dollars');
  });
});

describe('the price bands of the filter (A4)', () => {
  it('each amount falls in exactly one, the lower edge included', () => {
    const labelOf = (usd: string) => PRICE_BANDS.find((b) => b.value === bandOf(usd))!.label;
    expect(['0.01', '49.99', '50', '50.00', '99.99', '100', '199.99', '200', '499.99', '500', '99999999999999999.99'].map(labelOf)).toEqual([
      'Under $50',
      'Under $50',
      '$50 to $100',
      '$50 to $100',
      '$50 to $100',
      '$100 to $200',
      '$100 to $200',
      '$200 to $500',
      '$200 to $500',
      '$500 and up',
      '$500 and up',
    ]);
  });
});
