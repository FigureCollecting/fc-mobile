// SC-MOBILE-PREFS PR-3 (A5): the photo picks on the account (photo/{head}/pick, sync.proto rule 6 PHOTO PICK).
// Read rule, as PR-2's: the account's pick when any head of the figure holds an event (a DELETE is "use default"), else
// the device's legacy pick (src/media/photoChoice.ts), which stays on the device until PR-4's one-time push.
// - A pick is stored as its derivative_id (src/local/pickMap.ts); an address of any other form writes nothing.
// - One write per pick, through the engine to store.writeFacet: one facet group each, coalesced per key while unsent
//   (PR-1), so no Push batch ever carries more than the picks it batched.
// - Shown only while signed in here, and only the signed-in account's (the owner check); hidden at sign-out (D3).
// - A stale tab (SHOWC-U6a F1: another page changed the account) writes nothing.
// Picks are member data: nothing here logs, whatever fails.
import { effect, signal } from '@preact/signals';
import { photoPickKey } from '@figurecollecting/fc-api-contract';
import { beforeAccountWrite } from './accountWrites';
import { decidePicks, pickIdOf, type PickDecision } from './pickMap';
import { authPhase, localSession, type LocalSession } from './session';

export interface AccountPicks {
  /** The account these are. */
  sub: string;
  /** By the figure's displayed head: what the account decided, for every figure any head of which holds an event. */
  picks: ReadonlyMap<string, PickDecision>;
  /** Heads whose device pick does not show: every head of a figure in `picks`. */
  covered: ReadonlySet<string>;
}

/** undefined: nobody signed in on this page, or the account's picks are not read yet. Replaced only when a pick changes. */
export const accountPicks = signal<AccountPicks | undefined>(undefined);

// Every load and every local write takes the next number; a load whose number is no longer the latest is dropped.
let generation = 0;
// The heads the store's cards display each head under, as the last load read them.
let displayOf: (head: string) => string = (head) => head;

const samePicks = (a: ReadonlyMap<string, PickDecision>, b: ReadonlyMap<string, PickDecision>): boolean =>
  a.size === b.size && [...a].every(([d, x]) => {
    const y = b.get(d);
    return y !== undefined && y.pick === x.pick && y.target === x.target && y.version === x.version;
  });
const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size === b.size && [...a].every((h) => b.has(h));

async function load(session: LocalSession, mine: number): Promise<void> {
  const sub = session.sub();
  let read;
  try {
    // The owner check: only the store of the account this session is signed in as.
    read = await session.engine.read(async (store) =>
      store.sub === sub ? { facets: (await store.listFacets()).filter((f) => f.family === 'photo/pick'), products: await store.listProducts() } : undefined,
    );
  } catch {
    return; // no store now (closed, not enrolled): the picks stay as they were
  }
  if (read === undefined || sub === undefined || mine !== generation || localSession.peek() !== session || session.sub() !== sub) return;
  const decided = decidePicks(read.products, read.facets);
  displayOf = decided.displayOf;
  const held = accountPicks.peek();
  // The same picks keep the same value: the screens rerun their image work on a new map.
  if (held?.sub === sub && samePicks(held.picks, decided.picks) && sameSet(held.covered, decided.covered)) return;
  accountPicks.value = { sub, picks: decided.picks, covered: decided.covered };
}

/** Follow the signed-in account's picks on every engine change. Returns a stop. */
export function startAccountPicks(): () => void {
  let shownFor: LocalSession | undefined;
  const stopLoads = effect(() => {
    const session = localSession.value;
    const phase = authPhase();
    void session?.engine.changes.value;
    const mine = ++generation;
    if (session === undefined || phase !== 'signed-in') {
      shownFor = undefined;
      accountPicks.value = undefined;
      return;
    }
    // Another account (or page session): nothing of the last one shows while this one's picks load.
    if (shownFor !== session) accountPicks.value = undefined;
    shownFor = session;
    void load(session, mine);
  });
  return () => {
    stopLoads();
    generation += 1;
  };
}

/**
 * `sub` picked `address` for the figure displayed as `headId`, or (null) went back to the default photo. Answers false
 * when the account's picks are not this page's to write (nobody signed in here as `sub`, or not read yet): the device
 * keeps the pick. Otherwise the account takes it (or refuses it: an address naming no pick, a stale tab) and the
 * answer is true.
 */
export function writeAccountPick(sub: string, headId: string, address: string | null): boolean {
  const session = localSession.peek();
  const held = accountPicks.peek();
  if (session === undefined || held === undefined || held.sub !== sub || session.sub() !== sub) return false;
  const id = address === null ? null : pickIdOf(address);
  // F7: an address of any other form names no pick
  if (id === undefined || !beforeAccountWrite()) return true;
  const shownAs = displayOf(headId);
  const target = held.picks.get(shownAs)?.target ?? shownAs;
  const picks = new Map(held.picks);
  // re-added last: the newest pick (src/media/keptImages.ts keeps the newest first)
  picks.delete(shownAs);
  picks.set(shownAs, { pick: id, target, version: '' });
  generation += 1;
  accountPicks.value = { sub, picks, covered: new Set([...held.covered, shownAs, headId]) };
  // A failed write (out of space, the store closed, a key the store refuses) shows what the store holds again.
  void session.engine
    .write((store) => store.writeFacet(photoPickKey(target), id === null ? null : { derivative_id: id }))
    .catch(() => {
      if (localSession.peek() === session) void load(session, ++generation);
    });
  return true;
}
