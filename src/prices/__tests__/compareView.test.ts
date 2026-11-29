// PRC-1: the tolerant reader of Compare's result_json. Optional fields stay optional, unknown keys are ignored, a piece of
// the wrong shape is skipped and counted, and only a blob with no readable heads at all is a shape error.
import { describe, expect, it } from 'vitest';
import { CompareShapeError, readCompare } from '../compareView';
import { FX_EDITION, FX_HEAD, FX_OTHER_HEAD, STORE_FIXTURES, head, offer, result, store } from '../../dev-fixtures/storeFixtures';

const read = (j: unknown) => readCompare(JSON.stringify(j));

describe('readCompare', () => {
  it('three stores on one head: every store in the order served, every offer, amounts kept as the strings sent', () => {
    const v = readCompare(STORE_FIXTURES.threeStores.byHead);
    expect(v.heads.map((h) => h.id)).toEqual([FX_HEAD]);
    const stores = v.heads[0]!.stores;
    expect(stores.map((s) => s.source)).toEqual(['amiami', 'hobbysearch', 'solaris', 'mfc']);
    expect(stores[0]!.offers).toHaveLength(2);
    expect(stores[2]!.offers.map((o) => [o.condition, o.price?.amount, o.price?.currency])).toEqual([
      ['new', '224.86', 'USD'],
      ['used', '189.5', 'USD'],
    ]);
    expect(stores[2]!.offers[0]).toMatchObject({ price: { taxInclusion: 'excluded', shippingInclusion: 'included', asOf: '2026-11-20T12:00:00.000Z' }, availability: { state: 'in_stock' }, verdict: { verdict: 'ORDERABLE', freshness: 'aging' } });
    expect(stores[3]!.offers[0]).toMatchObject({ reference: { amount: '14300', currency: 'JPY', kind: 'list' } });
    expect(stores[3]!.offers[0]!.price).toBeUndefined();
    expect(v.redacted).toEqual([]);
    expect(v.skipped).toBe(0);
  });

  it('a deposit keeps fullKnown, and a deposit-only offer has no price', () => {
    const o = readCompare(STORE_FIXTURES.depositOnly.byHead).heads[0]!.stores[0]!.offers[0]!;
    expect(o.deposit).toEqual({ amount: '3000', currency: 'JPY', asOf: '2026-11-20T12:00:00.000Z', fullKnown: false });
    expect(o.price).toBeUndefined();
  });

  it('editions are their own groups, never folded into the head\'s stores', () => {
    const h = readCompare(STORE_FIXTURES.edition.byHead).heads[0]!;
    expect(h.stores.map((s) => s.source)).toEqual(['hobbysearch']);
    expect(h.editions).toEqual([expect.objectContaining({ id: FX_EDITION, label: 'Limited edition' })]);
    expect(h.editions[0]!.stores.map((s) => s.source)).toEqual(['goodsmile']);
  });

  it('a stale offer keeps its freshness and the store its last known orderable pick, with that pick\'s own date', () => {
    const s = readCompare(STORE_FIXTURES.stale.byHead).heads[0]!.stores[0]!;
    expect(s.offers[0]!.verdict).toMatchObject({ freshness: 'stale', qualifier: 'stale' });
    expect(s.lastKnown).toEqual([{ condition: 'new', amount: '9800', currency: 'JPY', asOf: '2026-08-02T12:00:00.000Z' }]);
  });

  it('coverage.redacted is read; a served stock count is read when there is one', () => {
    expect(readCompare(STORE_FIXTURES.redacted.byHead).redacted).toEqual(['inventory_levels']);
    expect(readCompare(STORE_FIXTURES.redacted.byHead).heads[0]!.stores[0]!.offers[0]!.stock).toBeUndefined();
    expect(readCompare(STORE_FIXTURES.entitled.byHead).heads[0]!.stores[0]!.offers[0]!.stock).toBe(3);
  });

  it('no heads is an answer, not an error', () => {
    expect(readCompare(STORE_FIXTURES.empty.byHead)).toEqual({ heads: [], redacted: [], skipped: 0 });
    expect(read({})).toEqual({ heads: [], redacted: [], skipped: 0 });
  });

  it('an unknown store key is kept as it is', () => {
    expect(readCompare(STORE_FIXTURES.unknownStore.byHead).heads[0]!.stores.map((s) => s.source)).toEqual(['zz-newstore']);
  });

  it('every head of a barcode answer is read, each with its own stores', () => {
    const v = readCompare(STORE_FIXTURES.sameBarcode.byGtin[Object.keys(STORE_FIXTURES.sameBarcode.byGtin)[0]!]!);
    expect(v.heads.map((h) => [h.id, h.stores.map((s) => s.source)])).toEqual([
      [FX_HEAD, ['hobbysearch']],
      [FX_OTHER_HEAD, ['surugaya']],
    ]);
  });

  it('not JSON, not an object, or heads not a list: a shape error', () => {
    for (const bad of [STORE_FIXTURES.malformed.byHead, 'null', '[]', '"x"', '{"heads":"nope"}', '{"heads":{}}']) {
      expect(() => readCompare(bad), bad).toThrow(CompareShapeError);
    }
  });

  it('ignores unknown keys at every level (shape drift the spine adds without a wire bump)', () => {
    const o = { ...offer({ price: { amount: '100', currency: 'JPY' } }), listingTitle: 'new field', future: { x: 1 } };
    const v = read({ ...result([{ ...head(FX_HEAD, [{ ...store('amiami', 'JPY', [o]), sellerType: 'shop', nextThing: [] }]), more: 1 }]), extra: true });
    expect(v.heads[0]!.stores[0]!.offers[0]!.price?.amount).toBe('100');
    expect(v.skipped).toBe(0);
  });

  it('skips and counts the pieces of the wrong shape, keeping the rest', () => {
    const good = offer({ price: { amount: '100', currency: 'JPY' } });
    const v = read(
      result([
        head(FX_HEAD, [
          store('amiami', 'JPY', [good, 'junk', { ...good, price: { amount: 100.5, currency: 'JPY' } }, { ...good, price: { amount: '1e5', currency: 'JPY' } }, { ...good, deposit: { amount: '5', currency: 3 } }]),
          { source: 7, offers: [] },
          { source: 'hlj', offers: 'nope' },
          'junk',
        ]),
        { head: 42 },
        'junk',
      ]),
    );
    expect(v.heads.map((h) => h.id)).toEqual([FX_HEAD]);
    const stores = v.heads[0]!.stores;
    expect(stores.map((s) => s.source)).toEqual(['amiami', 'hlj']);
    // a JSON number amount has already lost digits in JSON.parse, so it is not a price; nor is an exponent or a non-string currency
    expect(stores[0]!.offers.map((o) => o.price?.amount)).toEqual(['100', undefined, undefined, '100']);
    expect(stores[0]!.offers[3]!.deposit).toBeUndefined();
    expect(stores[1]!.offers).toEqual([]);
    // the junk offer, the number price, the exponent price, the bad deposit, the numberless store, hlj's offers, the junk
    // store, two bad heads
    expect(v.skipped).toBe(9);
  });

  it('an edition with no product id is skipped and counted; one with no label keeps none', () => {
    const v = read(result([head(FX_HEAD, [], ['junk', { editionLabel: 'x' }, { productId: FX_EDITION, perStore: [] }])]));
    expect(v.heads[0]!.editions).toEqual([{ id: FX_EDITION, stores: [] }]);
    expect(v.skipped).toBe(2);
  });

  it('optional pieces of a wrong type are left out, never invented', () => {
    const o = {
      offerType: 5,
      condition: null,
      availability: { state: 3 },
      orderability: { verdict: 'ORDERABLE', qualifier: 1, freshness: 'weird' },
      inventory: { stockOnHand: '3' },
      reference: { amount: '1', currency: 'JPY', kind: 9 },
      deposit: { amount: '1', currency: 'JPY' },
    };
    const v = read(result([{ head: FX_HEAD, perStore: [{ source: 'amiami', offers: [o], lastKnownOrderable: { new: { amount: 1 }, used: 'x', unknown: { amount: '5', currency: 'JPY' } } }], editions: 'x' }], {}, ['inventory_levels', 7]));
    const got = v.heads[0]!.stores[0]!.offers[0]!;
    // no offer type and no kind are invented; a deposit that does not say the full price is known is read as not known
    expect(got).toEqual({ condition: 'unknown', reference: { amount: '1', currency: 'JPY' }, deposit: { amount: '1', currency: 'JPY', fullKnown: false }, verdict: { verdict: 'ORDERABLE', qualifier: '' } });
    expect(v.heads[0]!.stores[0]!.lastKnown).toEqual([{ condition: 'unknown', amount: '5', currency: 'JPY' }]);
    expect(v.heads[0]!.editions).toEqual([]);
    expect(v.redacted).toEqual(['inventory_levels']);
  });

  it('a number amount past 2^53, a float with noise and a negative amount are skipped and counted, never shown', () => {
    const json = `{"heads":[{"head":"h","perStore":[{"source":"amiami","offers":[{"condition":"new","price":{"amount":12345678901234567891,"currency":"JPY"}},{"condition":"new","price":{"amount":224.85999999999999,"currency":"USD"}},{"condition":"new","price":{"amount":"-12800","currency":"JPY"}},{"condition":"new","deposit":{"amount":"-1","currency":"JPY"}}]}]}]}`;
    const v = readCompare(json);
    expect(v.heads[0]!.stores[0]!.offers.map((o) => [o.price, o.deposit])).toEqual([
      [undefined, undefined],
      [undefined, undefined],
      [undefined, undefined],
      [undefined, undefined],
    ]);
    expect(v.skipped).toBe(4);
  });

  it('a last known price that is a number, not a decimal, or negative is left out and counted', () => {
    const lk = { new: { amount: 9800, currency: 'JPY' }, used: { amount: '1e3', currency: 'JPY' }, unknown: { amount: '-5', currency: 'JPY' } };
    const v = read(result([head(FX_HEAD, [store('hlj', 'JPY', [], { lastKnownOrderable: lk })])]));
    expect(v.heads[0]!.stores[0]!.lastKnown).toEqual([]);
    expect(v.skipped).toBe(3);
  });

  it('the condition is the spine\'s effective one (a store\'s unknown resolved to new at read), else the observed one', () => {
    const resolved = { ...offer({ price: { amount: '1', currency: 'JPY' } }), condition: 'unknown', conditionEffective: 'new' };
    const old = { ...offer({ price: { amount: '1', currency: 'JPY' } }), condition: 'used', conditionEffective: undefined };
    const v = read(result([head(FX_HEAD, [store('amiami', 'JPY', [resolved, old])])]));
    expect(v.heads[0]!.stores[0]!.offers.map((o) => o.condition)).toEqual(['new', 'used']);
  });

  it('an effective condition that is not a string is not taken: the observed one is', () => {
    const odd = [5, null, { c: 'new' }].map((conditionEffective) => ({ ...offer({ price: { amount: '1', currency: 'JPY' } }), condition: 'used', conditionEffective }));
    const v = read(result([head(FX_HEAD, [store('amiami', 'JPY', odd)])]));
    expect(v.heads[0]!.stores[0]!.offers.map((o) => o.condition)).toEqual(['used', 'used', 'used']);
  });

  it('a condition with no last known price (null, as the spine writes an empty pick in lowestOrderable) is no entry and nothing skipped', () => {
    const lk = { new: null, used: { amount: '7000', currency: 'JPY', lastKnownAsOf: '2026-08-02T12:00:00.000Z' }, unknown: null };
    const v = read(result([head(FX_HEAD, [store('hlj', 'JPY', [], { lastKnownOrderable: lk })])]));
    expect(v.heads[0]!.stores[0]!.lastKnown).toEqual([{ condition: 'used', amount: '7000', currency: 'JPY', asOf: '2026-08-02T12:00:00.000Z' }]);
    expect(v.skipped).toBe(0);
  });

  it('an offer the spine flags edition-ambiguous says so; only a true flag counts', () => {
    const base = offer({ price: { amount: '1', currency: 'JPY' } });
    const v = read(result([head(FX_HEAD, [store('amiami', 'JPY', [{ ...base, editionAmbiguous: true }, base, { ...base, editionAmbiguous: 'yes' }])])]));
    expect(v.heads[0]!.stores[0]!.offers.map((o) => o.editionAmbiguous)).toEqual([true, undefined, undefined]);
  });

  it('a deposit keeps its own date, for a deposit-only offer\'s "seen" line', () => {
    const o = readCompare(STORE_FIXTURES.depositOnly.byHead).heads[0]!.stores[0]!.offers[0]!;
    expect(o.deposit?.asOf).toBe('2026-11-20T12:00:00.000Z');
  });
});
