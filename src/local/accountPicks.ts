// SC-MOBILE-PREFS PR-3 (A5): the photo picks on the account (photo/{head}/pick, sync.proto rule 6 PHOTO PICK).
// Read rule, as PR-2's: the account's pick when any head of the figure holds an event (a DELETE is "use default"), else
// the device's legacy pick (src/media/photoChoice.ts), which stays on the device until PR-4's one-time push.
// - A pick is stored as its derivative_id (src/local/pickMap.ts); an address of any other form writes nothing.
// - While signed in here, a pick always goes to the account, read or not yet read: the write decides its key in the
//   store (S1), so the device record never takes a pick from a signed-in user.
// - One write per pick, through the engine to store.writeFacet: one facet group each, coalesced per key while unsent
//   (PR-1), so no Push batch ever carries more than the picks it batched.
// - Shown only while signed in here, and only the signed-in account's (the owner check); hidden at sign-out (D3).
// - A read of the picks that fails is tried again on its own, a few times, further apart each time.
// - A stale tab (SHOWC-U6a F1: another page changed the account) writes nothing.
// Picks are member data: nothing here logs, whatever fails.
import { effect, signal } from '@preact/signals';
import { photoPickKey } from '@figurecollecting/fc-api-contract';
import type { FacetRecord } from '../storage/records';
import type { UserStore } from '../storage/userStore';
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

/** How many times a failed read of the picks is tried again before it waits for the next engine change. */
export const LOAD_RETRIES = 4;
/** The first retry's delay; each next one waits twice as long (100, 200, 400, 800 ms). */
export const LOAD_RETRY_MS = 100;

// Every load and every local write takes the next number; a load whose number is no longer the latest is dropped.
let generation = 0;
// The heads the store's cards display each head under, for the account the last load read.
let display: { sub: string; of: (head: string) => string } | undefined;
let retry: ReturnType<typeof setTimeout> | undefined;

const samePicks = (a: ReadonlyMap<string, PickDecision>, b: ReadonlyMap<string, PickDecision>): boolean =>
  a.size === b.size && [...a].every(([d, x]) => {
    const y = b.get(d);
    return y !== undefined && y.pick === x.pick && y.target === x.target && y.version === x.version;
  });
const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size === b.size && [...a].every((h) => b.has(h));

const pickRows = async (store: UserStore): Promise<FacetRecord[]> => (await store.listFacets()).filter((f) => f.family === 'photo/pick');

async function load(session: LocalSession, mine: number, attempt = 0): Promise<void> {
  const sub = session.sub();
  let read;
  try {
    // The owner check: only the store of the account this session is signed in as.
    read = await session.engine.read(async (store) => (store.sub === sub ? { facets: await pickRows(store), products: await store.listProducts() } : undefined));
  } catch {
    // no store now (closed, a transient failure): the picks stay as they were, and the read is tried again
    if (attempt < LOAD_RETRIES && mine === generation) {
      retry = setTimeout(() => {
        retry = undefined;
        if (mine === generation && localSession.peek() === session) void load(session, mine, attempt + 1);
      }, LOAD_RETRY_MS * 2 ** attempt);
    }
    return;
  }
  if (read === undefined || sub === undefined || mine !== generation || localSession.peek() !== session || session.sub() !== sub) return;
  const decided = decidePicks(read.products, read.facets);
  display = { sub, of: decided.displayOf };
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
    clearTimeout(retry);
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
    clearTimeout(retry);
    generation += 1;
  };
}

/**
 * `sub` picked `address` for the figure displayed as `headId`, or (null) went back to the default photo. Answers false
 * when the page is not signed in as `sub` (the dev fixtures, a signed-out page): the device keeps the pick. Otherwise
 * the account takes it, whether its picks are read yet or not (or refuses it: an address naming no pick, a stale tab),
 * and the answer is true.
 */
export function writeAccountPick(sub: string, headId: string, address: string | null): boolean {
  const session = localSession.peek();
  if (session === undefined || authPhase() !== 'signed-in' || session.sub() !== sub) return false;
  const id = address === null ? null : pickIdOf(address);
  // F7: an address of any other form names no pick
  if (id === undefined || !beforeAccountWrite()) return true;
  // Shown at once: over the account's picks when they are this account's, else over none (the device's still show).
  const before = accountPicks.peek();
  const held = before?.sub === sub ? before : undefined;
  const shownAs = display?.sub === sub ? display.of(headId) : headId;
  const picks = new Map(held?.picks);
  // re-added last: the newest pick (src/media/keptImages.ts keeps the newest first)
  picks.delete(shownAs);
  picks.set(shownAs, { pick: id, target: held?.picks.get(shownAs)?.target ?? shownAs, version: '' });
  const mine = ++generation;
  const shown: AccountPicks = { sub, picks, covered: new Set([...(held?.covered ?? []), shownAs, headId]) };
  accountPicks.value = shown;
  // The key is decided in the store, as it holds the cards and picks now: the deciding head's, else the card's head.
  void session.engine
    .write(async (store) => {
      if (store.sub !== sub) throw new Error('the store is another account\'s');
      const decided = decidePicks(await store.listProducts(), await pickRows(store));
      const figure = decided.displayOf(headId);
      const target = decided.picks.get(figure)?.target ?? figure;
      return store.writeFacet(photoPickKey(target), id === null ? null : { derivative_id: id });
    })
    .catch(() => {
      // A failed write (out of space, the store closed or another account's, a key the store refuses): what was shown
      // before it, then what the store holds. Not after a newer pick or load (FU-5): that one shows what holds, once its
      // own write lands, and a read now would hide the newer pick until then.
      if (generation !== mine) return;
      if (accountPicks.peek() === shown) accountPicks.value = before;
      if (localSession.peek() === session) void load(session, ++generation);
    });
  return true;
}
