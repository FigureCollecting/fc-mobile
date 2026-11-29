// PRC-1 (STORES-TAB v1): a figure's store prices, for its Stores section. The coordinator's Compare by the figure's head
// (the spine resolves a head merged into another to the survivor), and by each of its barcodes, at most BARCODES_MAX, each
// once (STORES1 b): a head a barcode names that is not this figure goes to "same barcode, not yet linked", never into the
// figure's own stores. Online only. The answer is held in the query cache in memory and nowhere else: an entitled caller's
// stock is gated data that must not sit on a phone (catalog.proto INVENTORY), so nothing here writes IndexedDB, Web
// Storage or the Cache Storage, and the app's QueryClient has no persister.
import { useQuery } from '@tanstack/react-query';
import { Code, ConnectError } from '@connectrpc/connect';
import { localSession } from '../local/session';
import { useAuthPhase } from '../local/useLocal';
import { useOnlineStatus } from './useOnlineStatus';
import { CompareShapeError, readCompare, type CompareView, type HeadView } from '../prices/compareView';
import { isFixtureMode } from '../dev-fixtures/fixtures';
import { getFixtureStores, type StoreFixture } from '../dev-fixtures/storeFixtures';

/** As the barcode lookup's: one Compare answers within this, or the section says it took too long. */
export const STORES_TIMEOUT_MS = 15_000;
/** At most this many of a figure's barcodes are asked about (one Compare each). */
export const BARCODES_MAX = 4;

export type CompareSeed = { case: 'headId'; value: string } | { case: 'gtin14'; value: string };
/** One Compare: its result_json and the coverage the coordinator lifted out of it. */
export type CompareAsk = (seed: CompareSeed) => Promise<{ json: string; redacted: readonly string[] }>;

export type StorePricesFailure = 'unreachable' | 'timeout' | 'unreadable' | 'failed';

export class StorePricesError extends Error {
  readonly reason: StorePricesFailure;
  constructor(reason: StorePricesFailure) {
    super(`store prices: ${reason}`);
    this.name = 'StorePricesError';
    this.reason = reason;
  }
}

export interface StorePrices {
  /** The figure's own head (or the survivor it was merged into), with its stores and editions. */
  own: HeadView[];
  /** Heads the figure's barcodes name that are not this figure: shown apart, with no pick across them. */
  sameBarcode: HeadView[];
  /** Something was withheld from this caller (coverage.redacted). */
  redacted: boolean;
  skipped: number;
  barcodes: { checked: number; total: number; failed: boolean };
}

function failureOf(e: unknown): StorePricesFailure {
  if (e instanceof CompareShapeError) return 'unreadable';
  if (e instanceof ConnectError && e.code === Code.Unavailable) return 'unreachable';
  if (e instanceof ConnectError && e.code === Code.DeadlineExceeded) return 'timeout';
  return 'failed';
}

/** The figure's prices from one ask per seed: its head first, then its barcodes, all in flight at once. */
export async function gatherStorePrices(ask: CompareAsk, headId: string, gtins: readonly string[]): Promise<StorePrices> {
  const unique = [...new Set(gtins)];
  const asked = unique.slice(0, BARCODES_MAX);
  const [own, ...byGtin] = await Promise.allSettled([ask({ case: 'headId', value: headId }), ...asked.map((value) => ask({ case: 'gtin14', value }))]);
  if (own!.status === 'rejected') throw new StorePricesError(failureOf(own!.reason));
  let view: CompareView;
  try {
    view = readCompare(own!.value.json);
  } catch (e) {
    throw new StorePricesError(failureOf(e));
  }
  let redacted = own!.value.redacted.length > 0 || view.redacted.length > 0;
  let skipped = view.skipped;
  // the figure's own editions too: edition_of is not a redirect, so a barcode of an edition answers the edition as a head
  const seen = new Set([headId, ...view.heads.flatMap((h) => [h.id, ...h.editions.map((e) => e.id)])]);
  const sameBarcode: HeadView[] = [];
  let checked = 0;
  let failed = false;
  for (const answer of byGtin) {
    if (answer.status === 'rejected') {
      failed = true;
      continue;
    }
    let other: CompareView;
    try {
      other = readCompare(answer.value.json);
    } catch {
      failed = true;
      continue;
    }
    checked++;
    skipped += other.skipped;
    redacted ||= answer.value.redacted.length > 0 || other.redacted.length > 0;
    for (const h of other.heads) {
      if (seen.has(h.id)) continue;
      seen.add(h.id);
      sameBarcode.push(h);
    }
  }
  return { own: view.heads, sameBarcode, redacted, skipped, barcodes: { checked, total: unique.length, failed } };
}

/** The dev fixtures' answers (?fxstores=<case>): by head, whatever the head; by barcode, the case's own. */
const fixtureAsk =
  (f: StoreFixture): CompareAsk =>
  async (seed) => ({ json: seed.case === 'headId' ? f.byHead : (f.byGtin[seed.value] ?? '{"heads":[]}'), redacted: [] });

export function useStorePrices(headId: string | undefined, gtins: readonly string[]) {
  const session = localSession.value;
  const phase = useAuthPhase();
  const online = useOnlineStatus().value;
  const reachable = online && session?.engine.state.value.reachability !== 'unreachable';
  const fixture = isFixtureMode() ? getFixtureStores() : null;
  const query = useQuery<StorePrices>({
    queryKey: ['online', 'stores', headId, [...gtins], fixture !== null],
    queryFn: ({ signal }) => {
      if (fixture !== null) return gatherStorePrices(fixtureAsk(fixture), headId!, fixture.gtins);
      const compare = session!.clients.compare;
      const ask: CompareAsk = async (seed) => {
        const res = await compare.compare({ seed, nowIso: new Date().toISOString() }, { signal, timeoutMs: STORES_TIMEOUT_MS });
        return { json: res.resultJson, redacted: res.coverage?.redacted ?? [] };
      };
      return gatherStorePrices(ask, headId!, gtins);
    },
    enabled: headId !== undefined && (fixture !== null || (!isFixtureMode() && session !== undefined && phase === 'signed-in' && reachable)),
    retry: false,
    staleTime: 60_000,
    gcTime: 5 * 60_000,
    networkMode: 'always',
  });
  return { ...query, offline: fixture === null && headId !== undefined && !reachable };
}
