// PRC-1 (STORES-TAB v1): Compare answers for the figure card's Stores section, hand-written from the spine's shapes
// (fc-aggregation src/read/compare.ts CompareResult / HeadGroup / StoreOffers / Offer, orderability.ts
// OrderabilityVerdict) until PRC-0's golden vectors exist; the edge cases (editions, ended windows, stale deposits) are also
// covered by the spine's own output in spineCompare.ts. The vitest suites read them, and so does the dev fixture mode
// (`?fxstores=<case>` with `?fxphotos=1`, which gives every fixture figure a local item): no session, no coordinator.
// Amounts are strings, timestamps ISO-8601 UTC, as JSON.stringify of the spine's CompareResult gives them; every one at
// noon UTC, so its day is the same day in any reader's time zone the tests run in.

const SEMANTICS = '0123456789abcdef';
const NOTE = 'JAN is a seed; re-releases with another JAN are not linked yet';

export const FX_HEAD = 'a0000000-0000-4000-8000-000000000001';
export const FX_EDITION = 'a0000000-0000-4000-8000-0000000000e1';
export const FX_OTHER_HEAD = 'a0000000-0000-4000-8000-000000000002';
export const FX_LOSER = 'a0000000-0000-4000-8000-0000000000aa';
export const FX_GTIN = '04580590123456';

type Json = Record<string, unknown>;

interface VerdictOpts {
  verdict?: 'ORDERABLE' | 'NOT_ORDERABLE' | 'UNKNOWN';
  qualifier?: string;
  freshness?: 'fresh' | 'aging' | 'stale';
  asOf?: string;
  depositOnly?: true;
  lastKnown?: { verdict: string; qualifier: string; asOf: string };
}

const verdict = (o: VerdictOpts = {}): Json => ({
  verdict: o.verdict ?? 'ORDERABLE',
  qualifier: o.qualifier ?? 'preorder',
  ...(o.depositOnly ? { depositOnly: true } : {}),
  confidence: 'high',
  asOf: o.asOf ?? '2026-11-27T12:00:00.000Z',
  ageSeconds: 86_400,
  freshness: o.freshness ?? 'fresh',
  ...(o.lastKnown ? { lastKnown: o.lastKnown } : {}),
  evidence: [],
  semanticsRev: SEMANTICS,
});

interface OfferOpts {
  productId?: string;
  offerType?: 'regular' | 'early_bird' | 'promo';
  condition?: 'new' | 'used' | 'unknown';
  price?: { amount: string; currency: string; asOf?: string; tax?: string; shipping?: string; endsAt?: string };
  reference?: { amount: string; currency: string; kind?: 'list' | 'reference' };
  deposit?: { amount: string; currency: string; fullKnown: boolean };
  availability?: { state: string; asOf?: string; inherited?: boolean };
  inventory?: Json;
  verdict?: VerdictOpts;
}

export const offer = (o: OfferOpts = {}): Json => ({
  productId: o.productId ?? FX_HEAD,
  offerType: o.offerType ?? 'regular',
  condition: o.condition ?? 'new',
  conditionEffective: o.condition ?? 'new',
  conditionProvenance: 'observed',
  editionAmbiguous: false,
  ...(o.price
    ? {
        price: {
          amount: o.price.amount,
          currency: o.price.currency,
          asOf: o.price.asOf ?? '2026-11-20T12:00:00.000Z',
          priceKind: 'actual',
          taxInclusion: o.price.tax ?? 'included',
          shippingInclusion: o.price.shipping ?? 'excluded',
          ...(o.price.endsAt ? { endsAt: o.price.endsAt } : {}),
          conf: 'high',
        },
      }
    : {}),
  ...(o.reference ? { reference: { ...o.reference, kind: o.reference.kind ?? 'list', asOf: '2026-06-01T12:00:00.000Z' } } : {}),
  ...(o.deposit ? { deposit: { ...o.deposit, asOf: '2026-11-20T12:00:00.000Z' } } : {}),
  ...(o.availability ? { availability: { state: o.availability.state, asOf: o.availability.asOf ?? '2026-11-27T12:00:00.000Z', conf: 'high', inherited: o.availability.inherited ?? false } } : {}),
  ...(o.inventory ? { inventory: o.inventory } : {}),
  orderability: verdict(o.verdict),
});

const pick = (amount: string, currency: string, freshness: 'fresh' | 'aging' | 'stale' = 'fresh'): Json => ({
  productId: FX_HEAD,
  offerType: 'regular',
  amount,
  currency,
  priceAsOf: '2026-11-20T12:00:00.000Z',
  verdictAsOf: '2026-11-27T12:00:00.000Z',
  freshness,
  confidence: 'high',
  note: '',
});

// lists of `unknown`: the reader's tests put pieces of the wrong shape among them
export const store = (source: string, currency: string, offers: unknown[], extra: Json = {}): Json => ({
  source,
  productIds: [FX_HEAD],
  currency,
  offers,
  lowestOrderable: {},
  ...extra,
});

export const head = (id: string, perStore: unknown[], editions: unknown[] = []): Json => ({
  head: id,
  productIds: [id],
  editionMarkers: [],
  editionFlags: [],
  editionAmbiguous: false,
  perStore,
  editions,
});

export const result = (heads: unknown[], seed: Json = { headId: FX_HEAD }, redacted?: unknown[]): Json => ({
  seed,
  heads,
  related: [],
  coverage: { crossReleaseLinked: false, semanticsRev: SEMANTICS, note: NOTE, ...(redacted ? { redacted } : {}) },
});

// ---- the cases ------------------------------------------------------------------------------------------------------

const amiami = store(
  'amiami',
  'JPY',
  [
    offer({ price: { amount: '12800', currency: 'JPY' }, availability: { state: 'preorder' } }),
    offer({ offerType: 'early_bird', deposit: { amount: '3000', currency: 'JPY', fullKnown: false }, availability: { state: 'preorder' }, verdict: { depositOnly: true } }),
  ],
  { lowestOrderable: { new: pick('12800', 'JPY') } },
);
/** The showcase's AmiAmi: also an early bird whose window ended (UNKNOWN + order_window_ended, the spine's step 6) and an offer the spine flags edition-ambiguous. */
const amiamiShowcase = store(
  'amiami',
  'JPY',
  [
    ...(amiami.offers as unknown[]),
    offer({ offerType: 'early_bird', price: { amount: '11000', currency: 'JPY', endsAt: '2026-11-10T12:00:00.000Z' }, availability: { state: 'preorder' }, verdict: { verdict: 'UNKNOWN', qualifier: 'order_window_ended' } }),
    { ...offer({ price: { amount: '19800', currency: 'JPY' }, availability: { state: 'preorder' } }), editionAmbiguous: true },
  ],
  { lowestOrderable: { new: pick('12800', 'JPY') } },
);
const hobbysearch = store('hobbysearch', 'JPY', [offer({ price: { amount: '11520', currency: 'JPY', tax: 'included', shipping: 'excluded' }, availability: { state: 'in_stock' }, verdict: { qualifier: 'in_hand' } })], {
  lowestOrderable: { new: pick('11520', 'JPY') },
});
const solaris = store(
  'solaris',
  'USD',
  [
    offer({ price: { amount: '224.86', currency: 'USD', tax: 'excluded', shipping: 'included' }, availability: { state: 'in_stock' }, verdict: { qualifier: 'in_hand', freshness: 'aging' } }),
    offer({ condition: 'used', price: { amount: '189.5', currency: 'USD', tax: 'excluded', shipping: 'excluded' }, availability: { state: 'in_stock' }, verdict: { qualifier: 'in_hand' } }),
  ],
  { lowestOrderable: { new: pick('224.86', 'USD', 'aging'), used: pick('189.5', 'USD') } },
);
const mfc = store('mfc', 'JPY', [offer({ reference: { amount: '14300', currency: 'JPY', kind: 'list' }, verdict: { verdict: 'UNKNOWN', qualifier: 'no_signal' } })]);
const hljStale = store(
  'hlj',
  'JPY',
  [
    offer({
      price: { amount: '9800', currency: 'JPY', asOf: '2026-08-02T12:00:00.000Z' },
      availability: { state: 'in_stock', asOf: '2026-08-02T12:00:00.000Z' },
      verdict: { verdict: 'UNKNOWN', qualifier: 'stale', freshness: 'stale', asOf: '2026-08-02T12:00:00.000Z', lastKnown: { verdict: 'ORDERABLE', qualifier: 'in_hand', asOf: '2026-08-02T12:00:00.000Z' } },
    }),
  ],
  { lastKnownOrderable: { new: { ...pick('9800', 'JPY', 'stale'), lastKnownAsOf: '2026-08-02T12:00:00.000Z' } } },
);
const goodsmileEdition = {
  productId: FX_EDITION,
  editionKey: 'limited',
  editionLabel: 'Limited edition',
  productIds: [FX_EDITION],
  editionAmbiguous: false,
  perStore: [store('goodsmile', 'JPY', [offer({ productId: FX_EDITION, price: { amount: '18000', currency: 'JPY' }, availability: { state: 'preorder' } })], { productIds: [FX_EDITION], lowestOrderable: { new: pick('18000', 'JPY') } })],
};
const surugayaOther = store('surugaya', 'JPY', [offer({ productId: FX_OTHER_HEAD, condition: 'used', price: { amount: '7480', currency: 'JPY' }, availability: { state: 'in_stock' }, verdict: { qualifier: 'in_hand' } })], {
  productIds: [FX_OTHER_HEAD],
  lowestOrderable: { used: pick('7480', 'JPY') },
});

/** One compare answer per seed: what the figure's head answers and what each of its barcodes answers. */
export interface StoreFixture {
  /** The figure's own barcodes (zero-padded GTIN-14), as its card would list them. */
  gtins: string[];
  byHead: string;
  byGtin: Record<string, string>;
}

const s = (j: Json) => JSON.stringify(j);
const only = (byHead: Json, gtins: string[] = [], byGtin: Record<string, Json> = {}): StoreFixture => ({
  gtins,
  byHead: s(byHead),
  byGtin: Object.fromEntries(Object.entries(byGtin).map(([g, j]) => [g, s(j)])),
});

export const STORE_FIXTURES = {
  threeStores: only(result([head(FX_HEAD, [amiami, hobbysearch, solaris, mfc])])),
  edition: only(result([head(FX_HEAD, [hobbysearch], [goodsmileEdition])])),
  depositOnly: only(result([head(FX_HEAD, [store('amiami', 'JPY', [offer({ deposit: { amount: '3000', currency: 'JPY', fullKnown: false }, availability: { state: 'preorder' }, verdict: { depositOnly: true } })])])])),
  stale: only(result([head(FX_HEAD, [hljStale])])),
  redacted: only(result([head(FX_HEAD, [store('amiami', 'JPY', [offer({ price: { amount: '12800', currency: 'JPY' }, availability: { state: 'preorder' }, inventory: { mode: 'tracked', asOf: '2026-11-27T12:00:00.000Z' } })])])], { headId: FX_HEAD }, ['inventory_levels'])),
  entitled: only(result([head(FX_HEAD, [store('amiami', 'JPY', [offer({ price: { amount: '12800', currency: 'JPY' }, availability: { state: 'in_stock' }, inventory: { mode: 'tracked', stockOnHand: 3, asOf: '2026-11-27T12:00:00.000Z' } })])])])),
  empty: only(result([])),
  sameBarcode: only(result([head(FX_HEAD, [hobbysearch])]), [FX_GTIN], { [FX_GTIN]: result([head(FX_HEAD, [hobbysearch]), head(FX_OTHER_HEAD, [surugayaOther])], { gtin14: FX_GTIN }) }),
  unknownStore: only(result([head(FX_HEAD, [store('zz-newstore', 'EUR', [offer({ price: { amount: '149.99', currency: 'EUR' }, availability: { state: 'in_stock' } })])])])),
  malformed: { gtins: [], byHead: '{"heads": "nope"', byGtin: {} } as StoreFixture,
  /** The screenshots' case: most of the above on one figure. */
  showcase: only(result([head(FX_HEAD, [amiamiShowcase, hobbysearch, solaris, hljStale, mfc], [goodsmileEdition])], { headId: FX_HEAD }, ['inventory_levels']), [FX_GTIN], {
    [FX_GTIN]: result([head(FX_HEAD, [hobbysearch]), head(FX_OTHER_HEAD, [surugayaOther])], { gtin14: FX_GTIN }),
  }),
} satisfies Record<string, StoreFixture>;

export type StoreFixtureCase = keyof typeof STORE_FIXTURES;

const FIXTURE_STORES_PARAM = 'fxstores';

/** Dev-only: `?fxstores=<case>` answers every fixture figure's Stores section with that case; null when absent or unknown. */
export function getFixtureStores(): StoreFixture | null {
  const raw = new URLSearchParams(location.search).get(FIXTURE_STORES_PARAM);
  return raw !== null && Object.hasOwn(STORE_FIXTURES, raw) ? STORE_FIXTURES[raw as StoreFixtureCase] : null;
}
