import type { Figure } from '@figurecollecting/fc-shared';
import type { ListFilters } from '../hooks/useFigureListParams';
import { PRICE_BANDS, bandOf, priceOf } from '../prices/headline';

export interface FacetValue {
  value: string;
  /** What it is shown as; the value itself when absent. */
  label?: string;
  count: number;
}

export type FacetKind = 'mfr' | 'dist' | 'scale' | 'origin' | 'cat' | 'type' | 'tag' | 'price';

/** Scale synthesizes "Unspecified" for non-scale figures (desktop parity). */
export const UNSPECIFIED = 'Unspecified';

function facetValuesOf(figure: Figure, kind: FacetKind): string[] {
  switch (kind) {
    case 'mfr':
      return figure.manufacturer ? [figure.manufacturer] : [];
    case 'dist':
      return (figure.companyRoles ?? [])
        .filter((r) => r.roleName?.toLowerCase().includes('distrib') && r.companyName)
        .map((r) => r.companyName!) ;
    case 'scale':
      return [figure.scale && figure.scale !== '' ? figure.scale : UNSPECIFIED];
    case 'origin':
      return figure.origin ? [figure.origin] : [];
    case 'cat':
      // Missing category counts as the dominant default so the preselected
      // Prepainted chip never hides uncategorized figures.
      return [figure.category ?? 'Prepainted'];
    case 'type':
      return [figure.classification ?? 'Figures'];
    case 'tag':
      return figure.tags ?? [];
    case 'price': {
      const price = priceOf(figure);
      return price === undefined ? [] : [bandOf(price.usdFrom)];
    }
  }
}

/** Distinct values for a facet with counts, sorted by count desc then name. */
export function getFacet(figures: Figure[], kind: FacetKind): FacetValue[] {
  const counts = new Map<string, number>();
  for (const f of figures) {
    for (const v of facetValuesOf(f, kind)) {
      counts.set(v, (counts.get(v) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

/** HL-APP: every price band with its count, cheapest first. */
export function priceFacet(figures: Figure[]): FacetValue[] {
  const counts = new Map(getFacet(figures, 'price').map((v) => [v.value, v.count]));
  return PRICE_BANDS.map(({ value, label }) => ({ value, label, count: counts.get(value) ?? 0 }));
}

function matchesList(figure: Figure, kind: FacetKind, selected: string[]): boolean {
  if (selected.length === 0) return true;
  const values = facetValuesOf(figure, kind);
  return values.some((v) => selected.includes(v));
}

/** Where a figure is held: its local kind (owned, ordered, wished, former), else (a fixture) its collection status. */
export function holdingOf(figure: Figure): string {
  return (figure as Figure & { local?: { kind: string } }).local?.kind ?? figure.collectionStatus ?? '';
}

/** In the chosen holdings (`status`); none chosen: every holding but No longer owned, which is out of the collection. */
function held(figure: Figure, status: string[]): boolean {
  const holding = holdingOf(figure);
  return status.length === 0 ? holding !== 'former' : status.includes(holding);
}

/**
 * Apply the full filter state to a figure list (client-side; the query/idb
 * layer stays the single source of figures — eventual-consistency friendly).
 */
export function applyFilters(figures: Figure[], filters: ListFilters): Figure[] {
  return figures.filter((f) => {
    if (!held(f, filters.status)) {
      return false;
    }
    return (
      matchesList(f, 'mfr', filters.mfr) &&
      matchesList(f, 'dist', filters.dist) &&
      matchesList(f, 'scale', filters.scale) &&
      matchesList(f, 'origin', filters.origin) &&
      matchesList(f, 'cat', filters.cat) &&
      matchesList(f, 'type', filters.type) &&
      matchesList(f, 'tag', filters.tag) &&
      matchesList(f, 'price', filters.price)
    );
  });
}

/** How many figures the price filter hides only because they have no price; none while it is off. */
export function hiddenUnpriced(figures: Figure[], filters: ListFilters): number {
  if (filters.price.length === 0) return 0;
  return applyFilters(figures, { ...filters, price: [] }).filter((f) => priceOf(f) === undefined).length;
}

/** Count of active filter selections beyond the defaults (for the badge). */
export function countActiveFilters(filters: ListFilters): number {
  return (
    filters.status.length +
    filters.mfr.length +
    filters.dist.length +
    filters.scale.length +
    filters.origin.length +
    filters.tag.length +
    filters.price.length
  );
}

/** Whether every filter list holds just its default values (in any order). */
export function isDefaultFilters(filters: ListFilters, defaults: ListFilters): boolean {
  return (Object.keys(defaults) as (keyof ListFilters)[]).every((key) => {
    const now = filters[key];
    const base = defaults[key];
    return now.length === base.length && now.every((v) => base.includes(v));
  });
}
