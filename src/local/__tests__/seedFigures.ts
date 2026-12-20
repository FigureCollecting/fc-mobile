// Figures for the screen tests: copies another device wrote (on the fake coordinator) and their
// product cards, pulled by one engine pass, so the store holds them as known (not pending).
import { create } from '@bufbuild/protobuf';
import { PriceHeadlineSchema, ProductCardSchema, SyncOp, occFacetKey, ufFacetKey, type OccurrenceStatus, type PriceHeadline, type ProductKind } from '@figurecollecting/fc-api-contract';
import { T0 } from '../../sync/__tests__/harness';
import { STAMP, headOf, serverVersion, uuid } from '../../sync/__tests__/engineSupport';
import type { LocalRig } from './localHarness';

export interface SeedFigure {
  title: string;
  manufacturer?: string;
  character?: string;
  series?: string;
  gtin?: string;
  status?: OccurrenceStatus;
  copies?: number;
  /** The disposal of each copy, with status former. */
  disposal?: Record<string, unknown>;
  /** What the coordinator says the product is (FIGURES-ONLY-1); absent = it states none. */
  kind?: ProductKind;
  /** The source's own category name, as the card carries it. */
  category?: string;
  /** The size the card states (mm); absent = it states none (SIZE-BASIS-1). */
  size?: { heightMm?: number; widthMm?: number; depthMm?: number };
  /** The scale the card states ("1/7"). */
  scale?: string;
  /** A figure the catalogue has no product for: no card is seeded, a uf/label facet is written. */
  label?: Record<string, unknown>;
  /** The card's price headline (HL-APP: seedPrice); absent = the card carries none. */
  price?: PriceHeadline;
}

const AS_OF = '2026-10-01T09:30:00.000000Z';

/** An instant as the contract writes it: UTC, six fractional digits. */
export const instant = (ms: number): string => new Date(ms).toISOString().replace('Z', '000Z');

/** A well-formed headline, read an hour ago and fresh for a day (or `freshForMs`) from now; its offers are in yen. */
export function seedPrice(usdFrom: string, { usdTo, freshForMs = 24 * 60 * 60 * 1000 }: { usdTo?: string; freshForMs?: number } = {}): PriceHeadline {
  const now = Date.now();
  return create(PriceHeadlineSchema, {
    fromAmount: '12800',
    fromCurrency: 'JPY',
    fromStore: 'amiami',
    ...(usdTo === undefined ? {} : { toAmount: '19800', toCurrency: 'JPY', toStore: 'solaris', approxUsdTo: usdTo }),
    approxUsdFrom: usdFrom,
    fxMonth: '2026-11',
    asOf: instant(now - 60 * 60 * 1000),
    freshUntil: instant(now + freshForMs),
    storeCount: 2,
  });
}

/** Seed `figs` (figure i is headOf(i)) and pull them; returns the heads and each figure's occ ids. */
export async function seedFigures(r: LocalRig, figs: SeedFigure[]): Promise<{ heads: string[]; occs: string[][] }> {
  let counter = 0;
  let occN = 0;
  const events: Parameters<LocalRig['server']['write']>[0] = [];
  const occs: string[][] = [];
  figs.forEach((f, i) => {
    const head = headOf(i);
    const mine: string[] = [];
    for (let c = 0; c < (f.copies ?? 1); c++) {
      const occ = uuid(++occN, 'a');
      mine.push(occ);
      const stamp = { ...STAMP };
      events.push({ facetKey: occFacetKey(occ, 'head'), version: serverVersion(T0 - 60_000, ++counter), op: SyncOp.UPSERT, payload: JSON.stringify({ head_id: head, ...stamp }) });
      events.push({ facetKey: occFacetKey(occ, 'status'), version: serverVersion(T0 - 60_000, ++counter), op: SyncOp.UPSERT, payload: JSON.stringify({ status: f.status ?? 'owned', ...stamp }) });
      if (f.disposal !== undefined) {
        events.push({ facetKey: occFacetKey(occ, 'disposal'), version: serverVersion(T0 - 60_000, ++counter), op: SyncOp.UPSERT, payload: JSON.stringify({ ...f.disposal, ...stamp }) });
      }
    }
    occs.push(mine);
    if (f.label !== undefined) {
      events.push({ facetKey: ufFacetKey(head, 'label'), version: serverVersion(T0 - 60_000, ++counter), op: SyncOp.UPSERT, payload: JSON.stringify({ ...f.label, ...STAMP }) });
      return;
    }
    r.server.products.set(
      head,
      create(ProductCardSchema, {
        headId: head,
        requestedAs: [{ ref: { case: 'headId', value: head } }],
        title: { value: f.title, asOf: AS_OF },
        ...(f.manufacturer === undefined ? {} : { manufacturer: { value: f.manufacturer, asOf: AS_OF } }),
        ...(f.character === undefined ? {} : { character: { value: f.character, asOf: AS_OF } }),
        ...(f.series === undefined ? {} : { series: { value: f.series, asOf: AS_OF } }),
        ...(f.kind === undefined ? {} : { kind: f.kind }),
        ...(f.category === undefined ? {} : { category: { value: f.category, asOf: AS_OF } }),
        ...(f.size ?? {}),
        ...(f.scale === undefined ? {} : { scale: { value: f.scale, asOf: AS_OF } }),
        gtin14s: f.gtin === undefined ? [] : [f.gtin],
        ...(f.price === undefined ? {} : { priceHeadline: f.price }),
      }),
    );
  });
  if (events.length > 0) r.server.write(events);
  await r.engine.trigger('manual');
  return { heads: figs.map((_, i) => headOf(i)), occs };
}
