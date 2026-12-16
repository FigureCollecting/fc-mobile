import type { BrowserContext, Route } from '@playwright/test';

/**
 * IMPORT-FILL U6a: the coordinator (same origin, /api) answered by a route, for a member whose MFC import held rows the
 * catalogue has no card for yet. Made-up data only. Before the import the member holds one catalogued figure and one
 * own entry (a labelled v5 head); the import adds three placeholder heads (fc1d0001-, two with their MFC title as a
 * label; two Owned, one Ordered) and one more copy of the catalogued figure. `imported: true` starts after the import.
 */

const ZERO_DEVICE = '0'.repeat(32);
const AS_OF = '2026-12-01T00:00:00.000000Z';
const STAMP = { edited_at: '2026-12-15T21:00:00.000-06:00', tz: 'America/Chicago' };

export const CARDED = '5eed0000-0000-4000-8000-00000000a001';
export const OWN_ENTRY = '886313e1-3b8a-5372-9b90-0c9aee199e5d';
/** ph('mfc', 61092), ph('mfc', 1234567), ph('mfc', 999999999). */
export const QUEUED = ['fc1d0001-0000-8000-8000-00000000eea4', 'fc1d0001-0000-8000-8012-00000000d687', 'fc1d0001-0000-8003-8b9a-00000000c9ff'] as const;
export const QUEUED_NAMES = ['Rem: Crystal Dress 1/7', 'Saber Lily: Distant Avalon 1/7'] as const;

interface Event {
  facetKey: string;
  version: string;
  op: 'SYNC_OP_UPSERT';
  payload: string;
  commitCursor?: string;
}

let counter = 0;
const version = (): string => `2026-12-15T12:00:00.000000Z#${String(++counter).padStart(10, '0')}#${ZERO_DEVICE}`;
const upsert = (facetKey: string, value: Record<string, unknown>): Event => ({ facetKey, version: version(), op: 'SYNC_OP_UPSERT', payload: JSON.stringify({ ...value, ...STAMP }) });
const copy = (occ: string, head: string, status: string): Event[] => [upsert(`occ/${occ}/head`, { head_id: head }), upsert(`occ/${occ}/status`, { status })];
const commit = (events: Event[], cursor: string): Event[] => events.map((e, i) => (i === events.length - 1 ? { ...e, commitCursor: cursor } : e));

function transactions(): { before: Event[]; importTx: Event[] } {
  counter = 0;
  const before = commit(
    [
      ...copy('a0000001-0000-4000-8000-000000000001', CARDED, 'owned'),
      upsert(`uf/${OWN_ENTRY}/label`, { name: 'Yor Forger (my repaint)', maker: 'Garage kit' }),
      ...copy('a0000002-0000-4000-8000-000000000001', OWN_ENTRY, 'owned'),
    ],
    'c1',
  );
  const importTx = commit(
    [
      upsert(`uf/${QUEUED[0]}/label`, { name: QUEUED_NAMES[0] }),
      upsert(`uf/${QUEUED[1]}/label`, { name: QUEUED_NAMES[1] }),
      ...copy('b0000001-0000-4000-8000-000000000001', QUEUED[0], 'owned'),
      ...copy('b0000002-0000-4000-8000-000000000001', QUEUED[1], 'ordered'),
      ...copy('b0000003-0000-4000-8000-000000000001', QUEUED[2], 'owned'),
      ...copy('b0000004-0000-4000-8000-000000000001', CARDED, 'owned'),
    ],
    'c2',
  );
  return { before, importTx };
}

export interface QueuedCoordinator {
  /** Every GetProducts ask, by its head refs. */
  productAsks: string[][];
  imports: number;
}

export async function routeQueuedCoordinator(context: BrowserContext, opts: { imported: boolean }): Promise<QueuedCoordinator> {
  const { before, importTx } = transactions();
  let imported = opts.imported;
  const seen: QueuedCoordinator = { productAsks: [], imports: 0 };
  await context.route('**/api/**', async (route: Route) => {
    const url = new URL(route.request().url());
    const json = (status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    const head = imported ? 'c2' : 'c1';
    switch (url.pathname) {
      case '/api/auth/devices':
        return json(201, { deviceId: '0f3a5c7e-9b1d-4f4a-8c8e-0b2d4f6a8c0e', enrolledAt: AS_OF });
      case '/api/coordinator.v1.SyncService/Status':
        return json(200, { cursor: head, pendingReview: '0', serverNowIso: new Date().toISOString().replace('Z', '000Z') });
      case '/api/coordinator.v1.SyncService/Delta': {
        const from = String(body['cursor'] ?? '');
        const events = from === '' ? [...before, ...(imported ? importTx : [])] : from === 'c1' && imported ? importTx : [];
        return json(200, { events, nextCursor: head, hasMore: false });
      }
      case '/api/coordinator.v1.CatalogService/GetProducts': {
        const refs = ((body['refs'] ?? []) as Array<{ headId?: string }>).map((r) => r.headId ?? '');
        seen.productAsks.push(refs);
        const products = refs
          .filter((h) => h === CARDED)
          .map((h) => ({ headId: h, requestedAs: [{ headId: h }], title: { value: 'Hatsune Miku Coreful Figure', asOf: AS_OF }, manufacturer: { value: 'Taito', asOf: AS_OF }, scale: { value: 'Non-scale', asOf: AS_OF } }));
        return json(200, { products, unresolved: refs.filter((h) => h !== CARDED).map((h) => ({ headId: h })), nextPageToken: '' });
      }
      case '/api/coordinator.v1.ImportService/ImportMfcExport':
        imported = true;
        seen.imports += 1;
        return json(200, { resolved: 1, added: 4, occurrencesAdded: 4, facetsWritten: 10, importNumber: 1 });
      default:
        return json(200, {});
    }
  });
  return seen;
}
