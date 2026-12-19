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

  it('one price: "from", in approximate US dollars, not the yen the store states', () => {
    expect(headlineText(from)).toBe('from ≈ $85.33');
  });

  it('several editions: a range in dollars, though the two offers are in yen and dollars', () => {
    expect(headlineText(range)).toBe('≈ $85.33 to $129.99');
    expect(headlineText({ ...range, usdFrom: '1085.33', usdTo: '1229.99' })).toBe('≈ $1,085.33 to $1,229.99');
  });

  it('keeps every digit of a long amount', () => {
    expect(headlineText({ ...range, usdFrom: '99999999999999999.98', usdTo: '99999999999999999.99' })).toBe('≈ $99,999,999,999,999,999.98 to $99,999,999,999,999,999.99');
  });

  it('speaks the currency by name and "about" for the sign, as the Stores tab speaks an amount', () => {
    expect(headlineLabel(from)).toBe('from about 85.33 US dollars');
    expect(headlineLabel(range)).toBe('about 85.33 US dollars to 129.99 US dollars');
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
