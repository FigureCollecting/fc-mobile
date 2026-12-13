// ADD-SEARCH U2: before a created entry is saved, the figures it may already be. The typed name and
// maker are searched in the user's collection (on the device, the same index and rule as the Search
// page: each word in some field; the name alone when name + maker finds nothing) and in the catalog
// (SearchProducts, online only). At most 3 of each. It only shows; it never holds the save back.
import { useCallback, useMemo } from 'preact/hooks';
import type { ProductCard } from '@figurecollecting/fc-api-contract';
import { NgramIndex } from '../local/search/ngram';
import { useSnapshot } from '../local/useLocal';
import type { LocalFigure } from '../local/figures';
import { toSearchable } from './useSearch';
import { useCatalogSearch } from './useCatalogSearch';
import type { CatalogView } from './catalogSearch';

export const GUARD_MAX = 3;

export interface DuplicateGuard {
  local: LocalFigure[];
  /** Catalog figures not already among `local`. */
  cards: ProductCard[];
  catalog: CatalogView;
}

const words = (...parts: string[]): string => parts.map((p) => p.trim()).filter((p) => p !== '').join(' ');

export function useDuplicateGuard(name: string, maker: string, active: boolean): DuplicateGuard {
  const text = active ? words(name, maker) : '';
  const snapshot = useSnapshot(useCallback(toSearchable, []), active);
  const data = snapshot.data;
  const index = useMemo(() => (data === undefined ? undefined : NgramIndex.build(data.docs)), [data]);
  const local = useMemo(() => {
    if (index === undefined || text === '') return [];
    const ids = index.search(text);
    const found = ids.length > 0 || maker.trim() === '' ? ids : index.search(name);
    return found.slice(0, GUARD_MAX).map((id) => data!.figures.get(id)!);
  }, [index, data, text, name, maker]);
  const { view } = useCatalogSearch(text);
  const cards = useMemo(() => {
    if (view.kind !== 'hits') return [];
    const listed = new Set(local.flatMap((f) => f.local.heads));
    return view.hits.filter((c) => !listed.has(c.headId)).slice(0, GUARD_MAX);
  }, [view, local]);
  return { local, cards, catalog: view };
}
