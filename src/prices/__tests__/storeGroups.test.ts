// PRC-1 r4: one normalisation pass over every Compare answer (the figure's head and each barcode). Every head and
// edition id goes into one edition_of graph; the figure's own set is resolved first, then every other id lands in exactly
// one "same barcode" group. Nothing is drawn twice, and the figure's own ids never leave its own group.
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { groupStores } from '../storeGroups';
import type { GroupView, HeadView, StoreView } from '../compareView';
import { propertySeed } from '../../test/propertySeed';

// each node's one store is named after the node, so a test can see whose prices were drawn where
const st = (id: string): StoreView[] => [{ source: `s-${id}`, offers: [], lastKnown: [] }];
const ed = (id: string, label?: string): GroupView => ({ id, ...(label ? { label } : {}), stores: st(id) });
const hd = (id: string, editions: GroupView[] = []): HeadView => ({ id, stores: st(id), editions });

/** Every id drawn, with where it was drawn: o = own group, s<n> = the n-th same-barcode group. */
function drawn(g: ReturnType<typeof groupStores>): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const h of g.own) for (const id of [h.id, ...h.editions.map((e) => e.id)]) out.push([id, 'o']);
  g.sameBarcode.forEach((h, i) => {
    for (const id of [h.id, ...h.editions.map((e) => e.id)]) out.push([id, `s${i}`]);
  });
  return out;
}

describe('groupStores', () => {
  it('own heads keep their editions; a barcode that names an own edition as a head draws nothing more', () => {
    const g = groupStores('F', [hd('F', [ed('FE', 'Limited')])], [[hd('FE'), hd('O')]]);
    expect(g.own.map((h) => [h.id, h.editions.map((e) => e.id)])).toEqual([['F', ['FE']]]);
    expect(g.own[0]!.editions[0]).toMatchObject({ label: 'Limited', stores: st('FE') });
    expect(g.sameBarcode.map((h) => h.id)).toEqual(['O']);
  });

  it('R3: the figure IS an edition and its barcode names the parent: the parent joins the own group, once, as its main listing', () => {
    const g = groupStores('E', [hd('E')], [[hd('X', [ed('E', 'Limited')]), hd('E')]]);
    expect(drawn(g)).toEqual([
      ['E', 'o'],
      ['X', 'o'],
    ]);
    expect(g.own[0]!.editions).toEqual([{ id: 'X', kind: 'parent', stores: st('X') }]);
    expect(g.sameBarcode).toEqual([]);
  });

  it('a sibling edition (the parent\'s other edition) is the figure\'s too, drawn once', () => {
    const g = groupStores('E', [hd('E')], [[hd('X', [ed('E', 'Limited'), ed('E2', 'Deluxe')])]]);
    expect(drawn(g)).toEqual([
      ['E', 'o'],
      ['X', 'o'],
      ['E2', 'o'],
    ]);
    expect(g.own[0]!.editions.find((e) => e.id === 'E2')).toEqual({ id: 'E2', label: 'Deluxe', kind: 'nested', of: 'Main listing', stores: st('E2') });
  });

  it('R2: one JAN on a head and on its edition: one group, the edition once, under its head', () => {
    const g = groupStores('F', [hd('F')], [[hd('X', [ed('XE', 'Limited')]), hd('XE')]]);
    expect(g.sameBarcode.map((h) => [h.id, h.editions.map((e) => e.id)])).toEqual([['X', ['XE']]]);
    expect(g.sameBarcode[0]!.editions[0]!.label).toBe('Limited');
  });

  it('R2: the edition named by one barcode before its head is named by another: still one group, rooted at the head', () => {
    const g = groupStores('F', [hd('F')], [[hd('XE')], [hd('X', [ed('XE', 'Limited')])]]);
    expect(g.sameBarcode.map((h) => [h.id, h.editions.map((e) => [e.id, e.label])])).toEqual([['X', [['XE', 'Limited']]]]);
  });

  it('a local head merged into another: the answer names the survivor; the loser a barcode still names is the figure, not drawn', () => {
    const g = groupStores('L', [hd('S')], [[hd('S'), hd('L')]]);
    expect(drawn(g)).toEqual([['S', 'o']]);
  });

  it('a merged-away head\'s edition is still the figure\'s', () => {
    const g = groupStores('L', [hd('S')], [[hd('L', [ed('LE', 'Limited')])]]);
    expect(drawn(g)).toEqual([
      ['S', 'o'],
      ['LE', 'o'],
    ]);
  });

  it('with no own answer, the figure\'s head a barcode names is drawn as its own', () => {
    const g = groupStores('F', [], [[hd('X', [ed('F', 'Limited')]), hd('O')]]);
    expect(g.own.map((h) => [h.id, h.editions.map((e) => e.id)])).toEqual([['F', ['X']]]);
    expect(g.sameBarcode.map((h) => h.id)).toEqual(['O']);
  });

  it('with no own answer and the figure only an edition, the family is still drawn in the own group', () => {
    const g = groupStores('F', [], [[]]);
    expect(g).toEqual({ own: [], sameBarcode: [] });
    const h = groupStores('Z', [], [[hd('Y', [ed('Z', 'Limited')])]]);
    expect(drawn(h).every(([, where]) => where === 'o')).toBe(true);
  });

  it('an edition_of cycle (malformed) still draws each id once', () => {
    const g = groupStores('F', [hd('F')], [[hd('A', [ed('B')]), hd('B', [ed('A')])]]);
    expect(g.sameBarcode.map((h) => [h.id, h.editions.map((e) => e.id)])).toEqual([['A', ['B']]]);
  });

  it('two heads sharing an edition are one group: the second head is drawn once, beside it, as another listing', () => {
    const g = groupStores('F', [hd('F')], [[hd('A', [ed('E')]), hd('B', [ed('E')])]]);
    expect(g.sameBarcode.map((h) => [h.id, h.editions.map((e) => [e.id, e.kind])])).toEqual([
      [
        'A',
        [
          ['E', undefined],
          ['B', 'other'],
        ],
      ],
    ]);
  });

  it('an edition seen first by id alone takes the label a later answer gives it', () => {
    const g = groupStores('F', [hd('F')], [[hd('X', [ed('XE')])], [hd('X', [ed('XE', 'Limited')])]]);
    expect(g.sameBarcode[0]!.editions[0]!.label).toBe('Limited');
  });

  it('each edition is drawn under the head it is an edition of, not just the first head', () => {
    // A and B share an edition S, so they are one part with two own heads: BE belongs under B
    const g = groupStores('A', [hd('A', [ed('S')]), hd('B', [ed('BE', 'Limited'), ed('S')])], []);
    expect(g.own.map((h) => [h.id, h.editions.map((e) => e.id)])).toEqual([
      ['A', ['S']],
      ['B', ['BE']],
    ]);
    const two = groupStores('A', [hd('A')], [[hd('P', [ed('PE')]), hd('Q', [ed('PE'), ed('QE')])]]);
    expect(two.sameBarcode.map((h) => [h.id, h.editions.map((e) => e.id)])).toEqual([['P', ['PE', 'Q', 'QE']]]);
    const parentFirst = groupStores('E', [hd('F'), hd('E')], [[hd('X', [ed('E')])]]);
    expect(parentFirst.own.map((h) => [h.id, h.editions.map((e) => e.id)])).toEqual([
      ['F', []],
      ['E', ['X']],
    ]);
  });

  it('a co-head that only also lists one of the figure\'s editions is another listing: same-barcode group, own edition drawn once', () => {
    const g = groupStores('F', [hd('F', [ed('FE', 'Deluxe')])], [[hd('F', [ed('FE', 'Deluxe')]), hd('Y', [ed('FE', 'Deluxe'), ed('YE', 'Bonus')])]]);
    expect(g.own.map((h) => [h.id, h.editions.map((e) => e.id)])).toEqual([['F', ['FE']]]);
    expect(g.sameBarcode.map((h) => [h.id, h.editions.map((e) => e.id)])).toEqual([['Y', ['YE']]]);
    expect(drawn(g).map(([id]) => id).sort()).toEqual(['F', 'FE', 'Y', 'YE']);
  });

  it('an edition of the figure\'s edition is its own, labelled as an edition of that edition (not a direct one)', () => {
    const g = groupStores('F', [hd('F', [ed('G', 'Deluxe')])], [[hd('G', [ed('E', 'Bonus')])]]);
    expect(g.own[0]!.editions).toEqual([
      { id: 'G', label: 'Deluxe', stores: st('G') },
      { id: 'E', label: 'Bonus', kind: 'nested', of: 'Deluxe', stores: st('E') },
    ]);
  });

  it('an own head that is an edition of another own head is drawn once, as a head', () => {
    const g = groupStores('A', [hd('A', [ed('B')]), hd('B')], []);
    expect(drawn(g)).toEqual([
      ['A', 'o'],
      ['B', 'o'],
    ]);
    expect(g.own.map((h) => h.id)).toEqual(['A', 'B']);
  });
});

// ---- the property: random head/edition/barcode graphs ----------------------------------------------------------------

const IDS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
const idArb = fc.constantFrom(...IDS);
const headArb = fc.record({ id: idArb, editions: fc.uniqueArray(idArb, { maxLength: 3 }) }).map(({ id, editions }) => hd(id, editions.filter((e) => e !== id).map((e) => ed(e, `L-${e}`))));
const answerArb = fc.array(headArb, { maxLength: 4 });

/** The figure's own set, computed independently: its heads, the heads that list them, and everything below those. */
function ownSet(headId: string, own: HeadView[], others: HeadView[][]): Set<string> {
  const edges: Array<[string, string]> = [];
  for (const h of [...own, ...others.flat()]) for (const e of h.editions) edges.push([h.id, e.id]);
  const seeds = new Set([headId, ...own.map((h) => h.id)]);
  const s = new Set(seeds);
  for (const [a, b] of edges) if (seeds.has(b)) s.add(a);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [a, b] of edges) {
      if (s.has(a) && !s.has(b)) {
        s.add(b);
        grew = true;
      }
    }
  }
  return s;
}

describe('groupStores property', () => {
  it('over random graphs: no id drawn twice; own ids only in the own group; every id drawn once unless it is the merged-away figure head', () => {
    fc.assert(
      fc.property(idArb, answerArb, fc.array(answerArb, { maxLength: 4 }), (headId, own, others) => {
        const g = groupStores(headId, own, others);
        const d = drawn(g);
        const ids = d.map(([id]) => id);
        expect(new Set(ids).size).toBe(ids.length);
        const mine = ownSet(headId, own, others);
        for (const [id, where] of d) expect(where === 'o').toBe(mine.has(id));
        const input = new Set([...own, ...others.flat()].flatMap((h) => [h.id, ...h.editions.map((e) => e.id)]));
        // the one stated filter: the figure's own head, when the head answer named another (the survivor it merged into)
        const ownIds = new Set(own.map((h) => h.id));
        const filtered = own.length > 0 && !ownIds.has(headId) ? new Set([headId]) : new Set<string>();
        expect(new Set(ids)).toEqual(new Set([...input].filter((id) => !filtered.has(id))));
        // every own answer head is drawn as an own head, and each group draws its own node's prices (never another's)
        expect(g.own.map((h) => h.id).filter((id) => ownIds.has(id))).toEqual([...ownIds]);
        for (const h of [...g.own, ...g.sameBarcode]) for (const x of [h, ...h.editions]) expect(x.stores).toEqual(st(x.id));
      }),
      { numRuns: 2000, seed: propertySeed() },
    );
  });
});
