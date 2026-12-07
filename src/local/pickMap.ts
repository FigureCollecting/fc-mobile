// SC-MOBILE-PREFS PR-3 (A5): the photo pick's rules (sync.proto rule 6 PHOTO PICK, ER MERGES), pure.
// - The account stores a pick as its derivative_id; this device holds the image's address, which is
//   <MEDIA_PUBLIC_BASE_URL>/<derivative_id> (ADDR-1; fc-coordinator sends only that form). An address of any other form
//   names no pick.
// - A pick shows only while the figure's image list carries its id.
// - After an ER merge, among the events of every head of the card the greatest version decides (the lower head id on a
//   tie). What shows is the decider's pick when it is a live one (a tombstone, or a payload this client cannot read,
//   shows as no pick, never an older pick in its place); a new pick or "use default" is written to the decider's head,
//   or to the card's head when no head of the card holds an event.
import { compareVersion } from '@figurecollecting/fc-api-contract';
import { MEDIA_PUBLIC_BASE_URL, isMediaUrl } from '../media/address';
import { readPayload } from '../sync/payload';
import type { FacetRecord, ProductRecord } from '../storage/records';

/** What the account decided for one figure (its card's head). */
export interface PickDecision {
  /** The derivative_id shown when the image list carries it; null for "use default" (or a pick this client cannot read). */
  pick: string | null;
  /** The head whose photo/{head}/pick key the next pick or "use default" is written to. */
  target: string;
  /** The deciding event's version ('' while a local write has not been read back). */
  version: string;
}

export interface DecidedPicks {
  /** By the figure's displayed head (its card's head): only figures any head of which holds an event. */
  picks: ReadonlyMap<string, PickDecision>;
  /** The head a figure is displayed under: its card's head, or itself when no card names it. */
  displayOf: (head: string) => string;
  /** Every head of a figure in `picks` (its card's heads and the heads holding its events): the device's own pick under any of them is not shown. */
  covered: ReadonlySet<string>;
}

/** The derivative_id an address names, or undefined when it is not exactly <base>/<64 lowercase hex>. */
export function pickIdOf(address: unknown, base: string = MEDIA_PUBLIC_BASE_URL): string | undefined {
  return typeof address === 'string' && isMediaUrl(address, base) ? address.slice(base.length + 1) : undefined;
}

/** The address a derivative_id is served at. */
export function pickAddress(id: string, base: string = MEDIA_PUBLIC_BASE_URL): string {
  return `${base}/${id}`;
}

/** The id shown as the pick: the pick when the figure's image list carries it, else null (shown as no pick). */
export function shownPick(pick: string | null, images: readonly string[]): string | null {
  return pick !== null && images.includes(pick) ? pick : null;
}

interface PickEvent {
  head: string;
  version: string;
  pick: string | null;
}

/** The event that decides: the greater version, the lower head id between equal versions. */
const decides = (a: PickEvent, b: PickEvent): boolean => {
  const order = compareVersion(a.version, b.version);
  return order > 0 || (order === 0 && a.head < b.head);
};

/** Every figure's decided pick, from the store's cards and its photo/{head}/pick rows (live or tombstoned). */
export function decidePicks(products: readonly ProductRecord[], facets: readonly FacetRecord[]): DecidedPicks {
  const display = new Map<string, string>();
  for (const p of products) {
    for (const r of p.card.requestedAs) if (r.ref.case === 'headId') display.set(r.ref.value, p.card.headId);
    display.set(p.card.headId, p.card.headId);
  }
  const displayOf = (head: string): string => display.get(head) ?? head;
  const deciders = new Map<string, PickEvent>();
  for (const rec of facets) {
    if (rec.family !== 'photo/pick' || rec.head_id === undefined || rec.value === null) continue;
    const { op, version, payload } = rec.value;
    const id = op === 'upsert' ? readPayload('photo/pick', payload)?.['derivative_id'] : undefined;
    const event: PickEvent = { head: rec.head_id, version, pick: typeof id === 'string' ? id : null };
    const d = displayOf(rec.head_id);
    const held = deciders.get(d);
    if (held === undefined || decides(event, held)) deciders.set(d, event);
  }
  const picks = new Map<string, PickDecision>();
  for (const [d, e] of deciders) picks.set(d, { pick: e.pick, target: e.head, version: e.version });
  const covered = new Set(picks.keys());
  for (const [head, d] of display) if (picks.has(d)) covered.add(head);
  for (const rec of facets) if (rec.family === 'photo/pick' && rec.head_id !== undefined && picks.has(displayOf(rec.head_id))) covered.add(rec.head_id);
  return { picks, displayOf, covered };
}
