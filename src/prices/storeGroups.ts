// PRC-1 r3: ONE normalisation pass over every Compare answer for a figure (by its head, and by each of its barcodes).
// Every head and edition id goes into one edition_of graph (an edition links to the head that lists it). The figure's
// own set is resolved first: the connected part of that graph that holds its head and the heads its own answer names
// (its editions, a head listing it as an edition, that head's other editions). Every other id then lands in exactly one
// "same barcode, not yet linked" group: one group per connected part. No id is drawn twice, and no own id is drawn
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
    for (const e of h.editions) {
      add(e.id, e.stores, e.label, false).parents.add(h.id);
      link.set(find(e.id), find(h.id));
    }
  };
  own.forEach(visit);
  others.forEach((answer) => answer.forEach(visit));

  const ownHeads = [...new Set(own.map((h) => h.id))];
  const mergedAway = ownHeads.length > 0 && !ownHeads.includes(headId);
  const ownParts = new Set([...ownHeads, ...(nodes.has(headId) ? [headId] : [])].map(find));
  // the heads each part is drawn under: the own answer's heads; else the figure's head; else a head no other lists
  const drawnBy = new Map<string, string[]>();
  for (const id of order) {
    const part = find(id);
    if (!drawnBy.has(part)) drawnBy.set(part, []);
  }
  for (const id of ownHeads) drawnBy.get(find(id))!.push(id);
  if (ownHeads.length === 0 && nodes.has(headId)) drawnBy.get(find(headId))!.push(headId);
  for (const [part, drawn] of drawnBy) {
    if (drawn.length > 0 || ownParts.has(part)) continue;
    const members = order.filter((id) => find(id) === part);
    const root = members.find((id) => nodes.get(id)!.head && ![...nodes.get(id)!.parents].some((p) => find(p) === part)) ?? members.find((id) => nodes.get(id)!.head)!;
    drawn.push(root);
  }

  const firstOwn = ownHeads[0] ?? (nodes.has(headId) && !mergedAway ? headId : undefined);
  const blocks = new Map<string, GroupView[]>();
  for (const drawn of drawnBy.values()) for (const id of drawn) blocks.set(id, []);
  for (const id of order) {
    if (blocks.has(id) || (mergedAway && id === headId)) continue;
    const part = find(id);
    const drawn = drawnBy.get(part)!;
    const n = nodes.get(id)!;
    // under the head it is an edition of; else under the head that is its edition; else the part's first head
    const target = drawn.find((d) => n.parents.has(d)) ?? drawn.find((d) => nodes.get(d)!.parents.has(id)) ?? drawn[0] ?? firstOwn!;
    blocks.get(target)!.push({ id, ...(n.label !== undefined ? { label: n.label } : {}), ...(n.parents.size === 0 ? { kind: 'parent' as const } : {}), stores: n.stores });
  }

  const view = (id: string): HeadView => ({ id, stores: nodes.get(id)!.stores, editions: blocks.get(id)! });
  return {
    own: (ownHeads.length > 0 ? ownHeads : firstOwn !== undefined ? [firstOwn] : []).map(view),
    sameBarcode: [...drawnBy].filter(([part]) => !ownParts.has(part)).flatMap(([, drawn]) => drawn.map(view)),
  };
}
