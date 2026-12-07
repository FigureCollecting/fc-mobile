// SC-MOBILE-PREFS PR-3 (A5): the photo pick's pure rules, against the contract's golden vectors
// (golden/photo-pick-vectors.json, the file fc-coordinator is tested against): the address the device holds to the
// derivative_id the account stores (F7: a non-matching address maps to nothing), golden `shown` (7 cases) and golden
// `merged` (18 cases: the decider, what shows, and where the next write goes).
import { describe, expect, it } from 'vitest';
import { photoPickKey } from '@figurecollecting/fc-api-contract';
import { MEDIA_PUBLIC_BASE_URL } from '../../media/address';
import { shownImage, type CachedImage } from '../../media/keptImages';
import { decidePicks, pickAddress, pickIdOf, shownPick } from '../pickMap';
import { cardOf, headOfKey, pickVectors as vectors, rowOf } from './pickVectors';

const ID = '0123456789abcdef'.repeat(4);
const at = (id: string) => `${MEDIA_PUBLIC_BASE_URL}/${id}`;

describe('A5 a pick is stored as its derivative_id (F7: a non-matching address gets none)', () => {
  it('the trailing 64 hex of an address on the public image address', () => {
    expect(pickIdOf(at(ID))).toBe(ID);
    expect(pickAddress(ID)).toBe(at(ID));
    expect(pickIdOf(pickAddress(ID))).toBe(ID);
  });

  it.each([
    ['a foreign base', `https://elsewhere.example/d/${ID}`],
    ['an uppercase id', at(ID.toUpperCase())],
    ['a short id', at(ID.slice(1))],
    ['a long id', at(`${ID}0`)],
    ['a query', `${at(ID)}?raw=1`],
    ['a fragment', `${at(ID)}#x`],
    ['a traversal', `${MEDIA_PUBLIC_BASE_URL}/../originals/${ID}`],
    ['an extra path segment', `${MEDIA_PUBLIC_BASE_URL}/x/${ID}`],
    ['the bare id, no address', ID],
    ['an empty string', ''],
    ['an embedded NUL', `${at(ID)}\u0000`],
  ])('%s: no id', (_name, address) => {
    expect(pickIdOf(address)).toBeUndefined();
  });

  it.each([[null], [undefined], [42], [{ url: at(ID) }]])('not a string (%s): no id, no throw', (value) => {
    expect(pickIdOf(value)).toBeUndefined();
  });
});

describe('golden `shown`: a pick shows only while the figure\'s image list carries its id', () => {
  it('carries all 7 cases', () => expect(vectors.shown).toHaveLength(7));

  it.each(vectors.shown.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    expect(shownPick(c.pick, c.images)).toBe(c.expect);
  });

  // The consumers (Info, the case, the tiles, search) take the shown image through keptImages' shownImage or the same
  // find by address: the pick's address while the list carries it, else the primary (null reads exactly as no pick).
  it.each(vectors.shown.map((c) => [c.name, c] as const))('through the consumers\' rule: %s', (_name, c) => {
    const list: CachedImage[] = c.images.map((id, i) => ({ url: at(id), width: 600, height: 800, role: 'gallery', primary: i === 0 }));
    const shown = shownImage(list, c.pick === null ? undefined : pickAddress(c.pick));
    expect(shown?.url).toBe(c.expect === null ? list[0]?.url : at(c.expect));
  });
});

describe('golden `merged`: one card after an ER merge', () => {
  it('carries all 18 cases', () => expect(vectors.merged).toHaveLength(18));

  it.each(vectors.merged.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    const decided = decidePicks([cardOf(c.card)], c.events.map((e) => rowOf(e)));
    const pick = decided.picks.get(c.card.head_id);
    expect(shownPick(pick?.pick ?? null, c.images)).toBe(c.expect.shown);
    expect(pick?.target ?? c.card.head_id).toBe(c.expect.write_to);
    // no event on any head of the card: nothing decided, so the device's own value (PR-4's legacy) is not covered
    const any = c.events.some((e) => [c.card.head_id, ...c.card.requested_as].includes(headOfKey(e.key)));
    expect(pick !== undefined).toBe(any);
  });

  it('every head of a card is covered once any of them holds an event; a head outside it is its own figure', () => {
    const c = vectors.merged.find((m) => m.name.startsWith('a newer pick on a head outside the card'))!;
    const decided = decidePicks([cardOf(c.card)], c.events.map((e) => rowOf(e)));
    for (const h of [c.card.head_id, ...c.card.requested_as]) expect(decided.displayOf(h)).toBe(c.card.head_id);
    const outside = headOfKey(c.events.find((e) => !c.card.requested_as.includes(headOfKey(e.key)))!.key);
    expect(decided.displayOf(outside)).toBe(outside);
    expect(decided.picks.get(outside)?.pick).toBe('c'.repeat(64));
  });
});

describe('the reader rule (READERS): an event this client cannot read decides, as no pick', () => {
  it('an unreadable payload on the newer head hides the older pick; the next write goes there', () => {
    const head = '5b0c7c7e-2f1d-4c1e-9a1b-3c4d5e6f7a8b';
    const other = '1b0c7c7e-2f1d-4c1e-9a1b-3c4d5e6f7a8b';
    const old = rowOf({ key: photoPickKey(head), op: 'UPSERT', version: '2026-11-20T10:00:00.000000Z#0000000000#0f3a5c7e9b1d2f4a6c8e0b2d4f6a8c0e', derivative_id: ID });
    const odd = rowOf({ key: photoPickKey(other), op: 'UPSERT', version: '2026-11-21T10:00:00.000000Z#0000000000#0f3a5c7e9b1d2f4a6c8e0b2d4f6a8c0e', derivative_id: ID });
    odd.value = { ...odd.value!, payload: JSON.stringify({ derivative_id: ID, extra: 1 }) };
    const decided = decidePicks([cardOf({ head_id: head, requested_as: [other, head] })], [old, odd]);
    expect(decided.picks.get(head)).toEqual({ pick: null, target: other, version: odd.value.version });
  });

  it('a card ref that names no head (an MFC id) groups nothing under it', () => {
    const head = '5b0c7c7e-2f1d-4c1e-9a1b-3c4d5e6f7a8b';
    const card = cardOf({ head_id: head, requested_as: [] });
    (card.card.requestedAs as unknown[]).push({ ref: { case: 'mfcId', value: '1b0c7c7e-2f1d-4c1e-9a1b-3c4d5e6f7a8b' } });
    const decided = decidePicks([card], []);
    expect(decided.displayOf('1b0c7c7e-2f1d-4c1e-9a1b-3c4d5e6f7a8b')).toBe('1b0c7c7e-2f1d-4c1e-9a1b-3c4d5e6f7a8b');
    expect(decided.displayOf(head)).toBe(head);
  });

  it('rows of other families, a row holding nothing and a key with no head are not picks', () => {
    const head = '5b0c7c7e-2f1d-4c1e-9a1b-3c4d5e6f7a8b';
    const pick = rowOf({ key: photoPickKey(head), op: 'UPSERT', version: '2026-11-20T10:00:00.000000Z#0000000000#0f3a5c7e9b1d2f4a6c8e0b2d4f6a8c0e', derivative_id: ID });
    const empty = { ...pick, facet_key: photoPickKey('1b0c7c7e-2f1d-4c1e-9a1b-3c4d5e6f7a8b'), head_id: '1b0c7c7e-2f1d-4c1e-9a1b-3c4d5e6f7a8b', value: null };
    const score = { ...pick, facet_key: `uf/${head}/score`, family: 'uf/score' as const };
    const headless = { ...pick, facet_key: 'photo/x/pick', head_id: undefined };
    const decided = decidePicks([], [score, empty, headless, pick]);
    expect([...decided.picks.keys()]).toEqual([head]);
    expect(decided.picks.get(head)?.pick).toBe(ID);
  });
});
