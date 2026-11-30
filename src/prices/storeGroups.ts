// PRC-1 r4: ONE normalisation pass over every Compare answer for a figure (by its head, and by each of its barcodes).
// Every head and edition id goes into one edition_of graph (an edition links to the head that lists it). The figure's
// own set is resolved first: the figure's heads, the heads that list them (main listings) and everything below those.
// A head that only also lists one of the figure's editions is another listing, not the figure's. Every other id lands
// in exactly one "same barcode, not yet linked" group: one group per connected part. No id is drawn twice, and no own id is drawn
// outside the own group. The one id left out on purpose: the figure's local head when its own answer names another head
// (the spine resolved it to the survivor it was merged into), so a barcode still naming the loser does not draw it.
import type { GroupView, HeadView, StoreView } from './compareView';

export interface StoreGroups {
  /** The figure's own heads (as its head answer names them), each with the rest of its own set as edition blocks. */
  own: HeadView[];
  /** One head per other connected part, with the rest of that part as edition blocks. */
  sameBarcode: HeadView[];
}

interface Node {
  stores: StoreView[];
  label?: string;
  /** Seen as a head in some answer. */
  head: boolean;
  /** The heads that list it as an edition. */
  parents: Set<string>;
}

export function groupStores(headId: string, own: readonly HeadView[], others: readonly (readonly HeadView[])[]): StoreGroups {
  const nodes = new Map<string, Node>();
  const order: string[] = [];
  const link = new Map<string, string>();
  const find = (id: string): string => {
    let r = id;
    while (link.get(r) !== r) r = link.get(r)!;
    link.set(id, r);
    return r;
  };
  const add = (id: string, stores: StoreView[], label: string | undefined, head: boolean): Node => {
    let n = nodes.get(id);
    if (n === undefined) {
      n = { stores, head, parents: new Set() };
      nodes.set(id, n);
      order.push(id);
      link.set(id, id);
    }
    n.head ||= head;
    if (n.label === undefined && label !== undefined) n.label = label;
    return n;
  };
  const visit = (h: HeadView) => {
    add(h.id, h.stores, undefined, true);
    for (const e of h.editions) add(e.id, e.stores, e.label, false).parents.add(h.id);
  };
  own.forEach(visit);
  others.forEach((answer) => answer.forEach(visit));
  const childrenOf = (id: string) => order.filter((c) => nodes.get(c)!.parents.has(id));

  const ownHeads = [...new Set(own.map((h) => h.id))];
  const mergedAway = ownHeads.length > 0 && !ownHeads.includes(headId);
  // the own set: the figure's heads, the heads that list them (its main listings), and everything below those (their
  // editions, and editions of editions). A head that merely also lists one of the figure's editions is NOT own: it is
  // another listing and goes to the same-barcode group with its own editions.
  const seeds = [...ownHeads, ...(nodes.has(headId) && !ownHeads.includes(headId) ? [headId] : [])];
  const ownIds = new Set(seeds);
  for (const id of seeds) for (const p of nodes.get(id)!.parents) ownIds.add(p);
  for (const queue = [...ownIds]; queue.length > 0; ) for (const c of childrenOf(queue.pop()!)) if (!ownIds.has(c)) (ownIds.add(c), queue.push(c));
  // the rest: edition_of links among the other ids only, one group per connected part
  for (const id of order) if (!ownIds.has(id)) for (const p of nodes.get(id)!.parents) if (!ownIds.has(p)) link.set(find(id), find(p));

  const drawn = new Map<string, string[]>();
  const ownDrawn = ownHeads.length > 0 ? ownHeads : nodes.has(headId) && !mergedAway ? [headId] : [];
  drawn.set('', ownDrawn);
  for (const id of order) {
    if (ownIds.has(id)) continue;
    const part = find(id);
    if (!drawn.has(part)) drawn.set(part, []);
  }
  for (const [part, d] of drawn) {
    if (part === '') continue;
    const members = order.filter((id) => !ownIds.has(id) && find(id) === part);
    const isRoot = (id: string) => nodes.get(id)!.head && ![...nodes.get(id)!.parents].some((p) => find(p) === part);
    d.push(members.find(isRoot) ?? members.find((id) => nodes.get(id)!.head)!);
  }

  const blocks = new Map<string, GroupView[]>();
  for (const d of drawn.values()) for (const id of d) blocks.set(id, []);
  const wordFor = (id: string) => (mergedAway && id === headId ? 'a merged listing' : nodes.get(id)!.label ?? (nodes.get(id)!.head ? 'Main listing' : 'another edition'));
  for (const id of order) {
    if (blocks.has(id) || (mergedAway && id === headId)) continue;
    const d = drawn.get(ownIds.has(id) ? '' : find(id))!;
    const n = nodes.get(id)!;
    // under the head it is an edition of; else under the head that is its edition; else the part's first head
    const under = d.find((x) => n.parents.has(x));
    const above = under === undefined ? d.find((x) => nodes.get(x)!.parents.has(id)) : undefined;
    const target = under ?? above ?? d[0]!;
    // what the block is to the head it is drawn under
    const how: Pick<GroupView, 'kind' | 'of'> =
      under !== undefined ? {} : above !== undefined ? { kind: 'parent' } : n.head ? { kind: 'other' } : { kind: 'nested', of: wordFor([...n.parents][0]!) };
    blocks.get(target)!.push({ id, ...(n.label !== undefined ? { label: n.label } : {}), ...how, stores: n.stores });
  }

  const view = (id: string): HeadView => ({ id, stores: nodes.get(id)!.stores, editions: blocks.get(id)! });
  return {
    own: ownDrawn.map(view),
    sameBarcode: [...drawn].filter(([part]) => part !== '').flatMap(([, d]) => d.map(view)),
  };
}
