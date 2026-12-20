// HL-APP A7, A9: the card's price on the local figure: from the stored card only, none from a card stored before the field,
// the older cards read again in the background a batch at a time, and each account's cards its own.
import { describe, expect, it } from 'vitest';
import { create } from '@bufbuild/protobuf';
import { PriceHeadlineSchema, ProductCardSchema, type PriceHeadline, type ProductCard } from '@figurecollecting/fc-api-contract';
import { CARD_SCHEMA_VERSION, type ProductRecord } from '../../storage/records';
import { PRODUCT_BATCH, PRODUCT_TTL_JITTER_MS, PRODUCT_TTL_MS } from '../../sync/engine';
import { headOf, rig, seedCopies } from '../../sync/__tests__/engineSupport';
import { OTHER_DEVICE, openStore } from '../../sync/__tests__/harness';
import { H, O, copy } from '../../sync/__tests__/viewFixtures';
import { buildFigures, figureOf, type FigureInputs } from '../figures';
import { instant, seedPrice } from './seedFigures';

const card = (priceHeadline?: PriceHeadline): ProductCard =>
  create(ProductCardSchema, { headId: H[0], requestedAs: [{ ref: { case: 'headId', value: H[0] } }], ...(priceHeadline === undefined ? {} : { priceHeadline }) });
const inputs = (c: ProductCard): FigureInputs => ({
  sub: 'user-a',
  facets: copy(O[0], H[0], 'owned'),
  products: [{ sub: 'user-a', head_id: H[0], card: c, as_of: null, fetched_at: 0 } satisfies ProductRecord],
  stale: false,
});

describe('the price on a local figure', () => {
  it('carries what the card shows and nothing of the stores\' own amounts', () => {
    const p = seedPrice('85.33', { usdTo: '129.99' });
    const expected = { usdFrom: '85.33', usdTo: '129.99', freshUntil: Date.parse(p.freshUntil), asOf: p.asOf };
    expect(buildFigures(inputs(card(p)))[0]!.local.price).toEqual(expected);
    expect(figureOf(inputs(card(p)), H[0])!.local.price).toEqual(expected);
  });

  it('a card stored before the field, or with a broken headline, has no price key at all', () => {
    expect('price' in buildFigures(inputs(card()))[0]!.local).toBe(false);
    const broken = create(PriceHeadlineSchema, { ...seedPrice('85.33'), storeCount: 0 });
    expect('price' in buildFigures(inputs(card(broken)))[0]!.local).toBe(false);
  });
});

describe('cards stored before the price', () => {
  it('are read again at once but a batch a pass, and their price then stands in the store', async () => {
    const n = PRODUCT_BATCH + 10;
    const r = await rig();
    seedCopies(r.server, n);
    r.server.seedProducts(Array.from({ length: n }, (_, i) => headOf(i)));
    await r.engine.trigger('start');
    for (const rec of await r.store.listProducts()) await r.db.put('products', { ...rec, card_schema: 3 });
    for (const [head, c] of r.server.products) r.server.products.set(head, create(ProductCardSchema, { ...c, priceHeadline: seedPrice('85.33') }));
    const priced = async () => (await r.store.listProducts()).filter((p) => p.card.priceHeadline !== undefined).length;
    // a minute on, far inside the 24 h a card keeps
    r.clock.advance(60_000);
    const before = r.server.count('getProducts');
    await r.engine.trigger('manual');
    expect(await priced()).toBe(PRODUCT_BATCH);
    await r.engine.trigger('manual');
    expect(await priced()).toBe(n);
    await r.engine.trigger('manual');
    expect(r.server.count('getProducts') - before).toBe(2);
    expect((await r.store.listProducts()).every((p) => p.card_schema === CARD_SCHEMA_VERSION)).toBe(true);
  });

  it('an expired price alone does not make a card due: it waits for the card\'s own refresh', async () => {
    const r = await rig();
    seedCopies(r.server, 1);
    // run out by the engine's clock and by the real one
    const now = Math.min(r.clock.wallMs(), Date.now());
    const expired = create(PriceHeadlineSchema, { ...seedPrice('85.33'), asOf: instant(now - 2 * 60_000), freshUntil: instant(now - 60_000) });
    r.server.products.set(headOf(0), create(ProductCardSchema, { headId: headOf(0), requestedAs: [{ ref: { case: 'headId', value: headOf(0) } }], priceHeadline: expired }));
    await r.engine.trigger('start');
    expect((await r.store.getProduct(headOf(0)))?.card.priceHeadline?.freshUntil).toBe(expired.freshUntil);
    expect(r.server.count('getProducts')).toBe(1);
    r.clock.advance(60_000);
    await r.engine.trigger('manual');
    expect(r.server.count('getProducts')).toBe(1);
    r.clock.advance(PRODUCT_TTL_MS + PRODUCT_TTL_JITTER_MS);
    await r.engine.trigger('manual');
    expect(r.server.count('getProducts')).toBe(2);
  });

  it('another account on the device holds none of the first one\'s cards, so none of its prices', async () => {
    const r = await rig();
    await r.store.putProducts([card(seedPrice('85.33'))]);
    const other = await openStore(r.db, { sub: 'user-b', deviceId: OTHER_DEVICE });
    expect(await other.listProducts()).toEqual([]);
    expect(await r.store.listProducts()).toHaveLength(1);
  });
});
