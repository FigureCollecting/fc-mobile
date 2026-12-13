// The screens' reads of the local store: one snapshot (facets, product cards, sync_meta and the read
// model) per store change, shared by every hook through the query cache and narrowed by `select`.
import { useCallback } from 'preact/hooks';
import { keepPreviousData, useQuery, type UseQueryResult } from '@tanstack/react-query';
import type { FacetRecord, ProductRecord, SyncMeta } from '../storage/records';
import type { UserStore } from '../storage/userStore';
import { buildView, type CollectionView, type LocalView } from '../sync/occurrences';
import { buildFigures, type FigureInputs, type LocalFigure } from './figures';
import { authPhase, localSession, type AuthPhase } from './session';

export type { AuthPhase };

/** signed-in: a user's local data can be shown (offline, sign in to sync and reload required included). */
export function useAuthPhase(): AuthPhase {
  return authPhase();
}

export interface Snapshot extends FigureInputs {
  facets: FacetRecord[];
  products: ProductRecord[];
  meta: SyncMeta;
  figures: LocalFigure[];
  /** The four defaults and every user collection with a live name. */
  collections: CollectionView[];
  /** The occurrence view this change built, for the selects that need more than `figures`. */
  view: LocalView;
}

export async function readSnapshot(store: UserStore, stale: boolean): Promise<Snapshot> {
  const [facets, products, meta] = await Promise.all([store.listFacets(), store.listProducts(), store.getMeta()]);
  const inputs = { sub: store.sub, facets, products, stale, syncedAt: meta.status_at ?? null };
  const view = buildView(facets);
  return { ...inputs, meta, figures: buildFigures(inputs, view), collections: view.collections, view };
}

/**
 * The snapshot, narrowed by `select` (keep it stable: useCallback), re-read when the engine says the screens' data changed
 * (shownChanges, SC-PASS-QUIET: not on an idle pass) or the stale flag flips.
 */
export function useSnapshot<T>(select: (snapshot: Snapshot) => T, enabled = true): UseQueryResult<T> {
  const session = localSession.value;
  const phase = useAuthPhase();
  const engine = session?.engine;
  const rev = engine?.shownChanges.value ?? 0;
  const state = engine?.state.value;
  const stale = state?.reachability === 'unreachable' || state?.phase === 'paused';
  return useQuery({
    queryKey: ['local', session?.sub() ?? null, rev, stale],
    queryFn: () => engine!.read((store) => readSnapshot(store, stale)),
    enabled: engine !== undefined && phase === 'signed-in' && enabled,
    select,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
    gcTime: 60_000,
  });
}

const lastSynced = (s: Snapshot): number | null => s.meta.status_at ?? null;

/**
 * When this device last heard from the server, or null: sync_meta's last Status, or the engine's last completed pass when
 * newer (SC-PASS-QUIET: an idle pass does not re-read the snapshot, and the browser can say offline while the server answers).
 */
export function useLastSynced(): number | null {
  const stored = useSnapshot(useCallback(lastSynced, [])).data ?? null;
  const passed = localSession.value?.engine.state.value.lastSyncedAt ?? null;
  return stored === null || (passed !== null && passed > stored) ? passed : stored;
}
