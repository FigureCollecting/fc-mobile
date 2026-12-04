// PRC-1 (STORES-TAB v1): a tolerant reader of Compare's result_json (fc-aggregation src/read/compare.ts CompareResult,
// passed through the coordinator byte for byte). The spine evolves that shape without a wire bump, so: optional fields stay
// optional, unknown keys are ignored, a piece of the wrong shape is left out and counted in `skipped` (the section says
// some entries could not be read), and only a blob with no readable list of heads is a CompareShapeError. Amounts stay the
// strings the spine sent (never Number()); nothing here ranks across stores, heads or editions, as the spine does not.

export class CompareShapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CompareShapeError';
  }
}

export interface Money {
  /** A plain decimal, as sent: digits, an optional sign and fraction. */
  amount: string;
  currency: string;
}

export interface OfferView {
  offerType?: string;
  /** new | used | unknown: the spine's conditionEffective (a store's unstated condition resolved at read), else the observed one. */
  condition: string;
  /** The spine flags the offer as possibly another edition's (it keeps it out of its own picks). */
  editionAmbiguous?: true;
  price?: Money & { asOf?: string; taxInclusion?: string; shippingInclusion?: string; endsAt?: string };
  reference?: Money & { kind?: string };
  deposit?: Money & { asOf?: string; fullKnown: boolean };
  availability?: { state: string; inherited?: boolean };
  verdict?: { verdict: string; qualifier: string; freshness?: 'fresh' | 'aging' | 'stale'; asOf?: string };
  /** Units on hand, only when the caller may see it (inventory_levels). */
  stock?: number;
}

export interface LastKnownView extends Money {
  condition: string;
  asOf?: string;
}

export interface StoreView {
  /** The spine's site key (amiami, hobbysearch, mfc...): any key, known or not. */
  source: string;
  offers: OfferView[];
  /** The store's last known orderable price per condition, each with its own date. */
  lastKnown: LastKnownView[];
}

export interface GroupView {
  id: string;
  label?: string;
  /** Drawn beside a head it is not an edition of: 'parent' = the main listing that lists that head; 'other' = a head that only shares an edition with it; 'nested' = an edition of some other block. */
  kind?: 'parent' | 'other' | 'nested';
  /** With kind 'nested' (an edition of an edition, or of a main listing the head is not drawn under): the name of the listing it is an edition of. */
  of?: string;
  stores: StoreView[];
}

export interface HeadView extends GroupView {
  /** The head's editions, each its own group: never folded into `stores`. */
  editions: GroupView[];
}

export interface CompareView {
  heads: HeadView[];
  /** The entitlement classes withheld from this answer (coverage.redacted), e.g. inventory_levels. */
  redacted: string[];
  /** How many pieces were of a shape this reader could not take, and were left out. */
  skipped: number;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
/** A price is a plain decimal string, never negative: a JSON number has already lost digits in JSON.parse. */
const DECIMAL = /^\d+(\.\d+)?$/;
const FRESHNESS = new Set(['fresh', 'aging', 'stale']);
const CONDITIONS = ['new', 'used', 'unknown'] as const;

/** The reading of one blob: what was left out is counted as it goes. */
class Reader {
  skipped = 0;

  /** A money piece: absent stays absent; present but unreadable is left out and counted. */
  money(v: unknown): Money | undefined {
    if (v === undefined) return undefined;
    const amount = isObj(v) ? str(v.amount) : undefined;
    const currency = isObj(v) ? str(v.currency) : undefined;
    if (amount === undefined || currency === undefined || !DECIMAL.test(amount)) {
      this.skipped++;
      return undefined;
    }
    return { amount, currency };
  }

  offer(o: unknown): OfferView | undefined {
    if (!isObj(o)) {
      this.skipped++;
      return undefined;
    }
    const out: OfferView = { condition: str(o.conditionEffective) ?? str(o.condition) ?? 'unknown' };
    const offerType = str(o.offerType);
    if (offerType !== undefined) out.offerType = offerType;
    if (o.editionAmbiguous === true) out.editionAmbiguous = true;
    const price = this.money(o.price);
    if (price !== undefined) {
      const p = o.price as Obj;
      out.price = { ...price, ...opt('asOf', p.asOf), ...opt('taxInclusion', p.taxInclusion), ...opt('shippingInclusion', p.shippingInclusion), ...opt('endsAt', p.endsAt) };
    }
    const reference = this.money(o.reference);
    if (reference !== undefined) out.reference = { ...reference, ...opt('kind', (o.reference as Obj).kind) };
    const deposit = this.money(o.deposit);
    if (deposit !== undefined) out.deposit = { ...deposit, ...opt('asOf', (o.deposit as Obj).asOf), fullKnown: (o.deposit as Obj).fullKnown === true };
    if (o.availability !== undefined) {
      const state = isObj(o.availability) ? str(o.availability.state) : undefined;
      if (state === undefined) this.skipped++;
      else out.availability = { state, ...(typeof (o.availability as Obj).inherited === 'boolean' ? { inherited: (o.availability as Obj).inherited as boolean } : {}) };
    }
    const v = o.orderability;
    if (isObj(v) && typeof v.verdict === 'string') {
      out.verdict = { verdict: v.verdict, qualifier: str(v.qualifier) ?? '', ...(FRESHNESS.has(v.freshness as string) ? { freshness: v.freshness as 'fresh' | 'aging' | 'stale' } : {}), ...opt('asOf', v.asOf) };
    }
    if (isObj(o.inventory) && typeof o.inventory.stockOnHand === 'number' && Number.isFinite(o.inventory.stockOnHand)) out.stock = o.inventory.stockOnHand;
    return out;
  }

  store(s: unknown): StoreView | undefined {
    if (!isObj(s) || typeof s.source !== 'string') {
      this.skipped++;
      return undefined;
    }
    let offers: OfferView[] = [];
    if (Array.isArray(s.offers)) offers = s.offers.map((o) => this.offer(o)).filter((o): o is OfferView => o !== undefined);
    else if (s.offers !== undefined) this.skipped++;
    const lastKnown: LastKnownView[] = [];
    if (isObj(s.lastKnownOrderable)) {
      for (const condition of CONDITIONS) {
        const raw = s.lastKnownOrderable[condition];
        if (raw === undefined || raw === null) continue;
        const pick: Obj = isObj(raw) ? raw : {};
        const amount = str(pick.amount);
        const currency = str(pick.currency);
        if (amount === undefined || currency === undefined || !DECIMAL.test(amount)) {
          this.skipped++;
          continue;
        }
        lastKnown.push({ condition, amount, currency, ...opt('asOf', pick.lastKnownAsOf) });
      }
    }
    return { source: s.source, offers, lastKnown };
  }

  stores(list: unknown): StoreView[] {
    if (!Array.isArray(list)) return [];
    return list.map((s) => this.store(s)).filter((s): s is StoreView => s !== undefined);
  }

  head(h: unknown): HeadView | undefined {
    if (!isObj(h) || typeof h.head !== 'string' || h.head === '') {
      this.skipped++;
      return undefined;
    }
    const editions: GroupView[] = [];
    if (Array.isArray(h.editions)) {
      for (const e of h.editions) {
        if (!isObj(e) || typeof e.productId !== 'string') {
          this.skipped++;
          continue;
        }
        editions.push({ id: e.productId, ...opt('label', e.editionLabel), stores: this.stores(e.perStore) });
      }
    }
    return { id: h.head, stores: this.stores(h.perStore), editions };
  }
}

function opt<K extends string>(key: K, v: unknown): Partial<Record<K, string>> {
  return typeof v === 'string' ? ({ [key]: v } as Record<K, string>) : {};
}

/** Reads one result_json. Throws CompareShapeError when it is not JSON, not an object, or its heads are not a list. */
export function readCompare(json: string): CompareView {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new CompareShapeError('result_json is not JSON');
  }
  if (!isObj(parsed)) throw new CompareShapeError('result_json is not an object');
  if (parsed.heads !== undefined && !Array.isArray(parsed.heads)) throw new CompareShapeError('result_json heads is not a list');
  const r = new Reader();
  const heads = ((parsed.heads as unknown[] | undefined) ?? []).map((h) => r.head(h)).filter((h): h is HeadView => h !== undefined);
  const raw = isObj(parsed.coverage) && Array.isArray(parsed.coverage.redacted) ? parsed.coverage.redacted : [];
  return { heads, redacted: raw.filter((x): x is string => typeof x === 'string'), skipped: r.skipped };
}
