// The contract's photo pick golden vectors (golden/photo-pick-vectors.json, never edited here) and the store rows a
// merged case names, for the PR-3 tests.
import pickVectorsText from '@figurecollecting/fc-api-contract/golden/photo-pick-vectors.json?raw';
import type { FacetRecord, ProductRecord } from '../../storage/records';

export interface ShownCase {
  name: string;
  pick: string | null;
  images: string[];
  expect: string | null;
}
export interface MergedEvent {
  key: string;
  op: 'UPSERT' | 'DELETE';
  version: string;
  derivative_id?: string;
}
export interface MergedCase {
  name: string;
  card: { head_id: string; requested_as: string[] };
  events: MergedEvent[];
  images: string[];
  expect: { shown: string | null; write_to: string };
}

export const pickVectors = JSON.parse(pickVectorsText) as { shown: ShownCase[]; merged: MergedCase[] };

export const STAMP = { edited_at: '2026-11-20T10:00:00.000-06:00', tz: 'America/Chicago' };

/** The head a pick key names. */
export const headOfKey = (key: string): string => key.split('/')[1]!;

/** The card a merged case names, as the store keeps it. */
export function cardOf(card: MergedCase['card']): ProductRecord {
  return {
    head_id: card.head_id,
    card: { headId: card.head_id, requestedAs: card.requested_as.map((value) => ({ ref: { case: 'headId', value } })) },
  } as unknown as ProductRecord;
}

/** The payload a golden event carries on the wire. */
export const payloadOf = (e: MergedEvent): string => (e.op === 'DELETE' ? '' : JSON.stringify({ derivative_id: e.derivative_id, ...STAMP }));

/** One golden event as the replica row the store holds for its key. */
export function rowOf(e: MergedEvent, sub = 'user-a'): FacetRecord {
  const value = { version: e.version, op: e.op === 'DELETE' ? ('delete' as const) : ('upsert' as const), payload: payloadOf(e) };
  return { sub, facet_key: e.key, family: 'photo/pick', head_id: headOfKey(e.key), value, known: value, pending_id: null, overwritten: null };
}
