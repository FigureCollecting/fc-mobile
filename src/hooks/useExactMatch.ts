// ADD-SEARCH U1: the Exact match for an identifier typed or pasted in the search field. A barcode
// goes to CatalogService.GetProducts{gtin14}, an MFC item to GetProducts{source_item{site:"mfc"}};
// the coordinator and the spine resolve it (a gtin14 answers active heads only, compare's rule).
// Online and signed in only, once typing pauses (the catalog search's debounce), bounded by its
// timeout. Nothing is ever fetched from the pasted link itself. No failure is silent: offline,
// unavailable (Unavailable, Unimplemented, DeadlineExceeded), sign in again (Unauthenticated) and
// any other error each have a view; only a store that needs a reload shows nothing (the app asks).
import { useEffect, useState } from 'preact/hooks';
import { useQuery } from '@tanstack/react-query';
import { Code, ConnectError } from '@connectrpc/connect';
import type { ProductCard } from '@figurecollecting/fc-api-contract';
import { MFC_SITE, type Intent } from '../search/classifyQuery';
import { CATALOG_DEBOUNCE_MS, CATALOG_TIMEOUT_MS } from './catalogSearch';
import { useOnlineStatus } from './useOnlineStatus';
import { localSession, type LocalSession } from '../local/session';
import { useAuthPhase } from '../local/useLocal';

export type Identifier = Extract<Intent, { kind: 'barcode' | 'mfc' }>;

export type ExactView =
  | { kind: 'none' }
  | { kind: 'offline' | 'looking' | 'notFound' | 'unavailable' | 'signin' | 'failed'; id: Identifier }
  | { kind: 'found'; id: Identifier; cards: ProductCard[] };

const UNAVAILABLE = new Set([Code.Unavailable, Code.Unimplemented, Code.DeadlineExceeded]);

const keyOf = (id: Identifier): string => (id.kind === 'barcode' ? `gtin14:${id.gtin14}` : `${MFC_SITE}:${id.nativeId}`);

function refOf(id: Identifier) {
  return id.kind === 'barcode'
    ? { ref: { case: 'gtin14' as const, value: id.gtin14 } }
    : { ref: { case: 'sourceItem' as const, value: { site: MFC_SITE, nativeId: id.nativeId } } };
}

async function lookUp(session: LocalSession, id: Identifier, signal: AbortSignal): Promise<ProductCard[]> {
  const bound = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    bound.abort();
  }, CATALOG_TIMEOUT_MS);
  const cancel = () => bound.abort();
  signal.addEventListener('abort', cancel);
  try {
    const page = await session.clients.catalog.getProducts({ refs: [refOf(id)] }, { signal: bound.signal });
    return page.products;
  } catch (err) {
    if (timedOut) throw new ConnectError('the catalog did not answer in time', Code.DeadlineExceeded);
    throw err;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}

function failure(err: unknown): ExactView['kind'] {
  const { code } = ConnectError.from(err);
  if (UNAVAILABLE.has(code)) return 'unavailable';
  if (code === Code.Unauthenticated) return 'signin';
  if (code === Code.FailedPrecondition) return 'none';
  return 'failed';
}

export function useExactMatch(id: Identifier | null): { view: ExactView; retry: () => void } {
  const session = localSession.value;
  const phase = useAuthPhase();
  const network = useOnlineStatus().value;
  const reachable = session?.engine.state.value.reachability !== 'unreachable';
  const online = network && reachable;
  const key = id === null ? null : keyOf(id);
  // The key typing has paused on: a barcode typed digit by digit is looked up once, whole.
  const [settled, setSettled] = useState<string | null>(null);
  useEffect(() => {
    if (key === null) return;
    const timer = setTimeout(() => setSettled(key), CATALOG_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [key]);

  const query = useQuery({
    queryKey: ['catalog', 'exact-match', session?.sub() ?? '', key],
    enabled: session !== undefined && phase === 'signed-in' && online && key !== null && settled === key,
    retry: false,
    staleTime: 60_000,
    queryFn: ({ signal }) => lookUp(session!, id!, signal),
  });
  const retry = () => void query.refetch();

  if (id === null || session === undefined || phase !== 'signed-in') return { view: { kind: 'none' }, retry };
  if (!online) return { view: { kind: 'offline', id }, retry };
  if (settled !== key || query.isFetching || query.isPending) return { view: { kind: 'looking', id }, retry };
  if (query.isError) {
    const kind = failure(query.error);
    return { view: kind === 'none' ? { kind } : { kind: kind as Exclude<ExactView['kind'], 'none' | 'found'>, id }, retry };
  }
  const cards = query.data;
  return { view: cards.length > 0 ? { kind: 'found', id, cards } : { kind: 'notFound', id }, retry };
}
