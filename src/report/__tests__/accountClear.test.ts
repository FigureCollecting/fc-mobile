// LGMOB-2 U3a M6 and M4b, through the real AuthSession: an account's drafts and the page's trace ring leave with the
// account, beside its images (media/accountImages.ts), with the same rule: a clear that fails keeps the record, and
// the next change of account clears first. Signed-out drafts (owner null) stay for the next sign-in.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SUB_A, SUB_B } from '../../auth/__tests__/fakes';
import { World } from '../../auth/__tests__/world';
import type { LocalDb } from '../../storage/localDb';
import { inDiagIdsBuild } from '../../test/diagIdsBuild';
import { listDrafts, type ReportDraft } from '../drafts';
import { noteTrace, recentTraces } from '../traces';

inDiagIdsBuild();

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const draft = (id: string, owner: string | null): ReportDraft => ({ id, owner, created_ms: 1, bytes: 2, consent: null, message: {} });

beforeEach(() => {
  vi.stubEnv('VITE_ERROR_REPORTS', 'true');
  localStorage.clear();
});
afterEach(() => localStorage.clear());

/** A tab whose local store refuses report_drafts writes while `failing` is set. */
function failingTab(world: World, state: { failing: boolean }) {
  return world.tab({
    db: async (open) => {
      const real = await open();
      return new Proxy(real, {
        get(target, prop) {
          if (prop === 'transaction') {
            return (stores: string | string[], mode?: IDBTransactionMode) => {
              if (state.failing && mode === 'readwrite' && ([] as string[]).concat(stores).includes('report_drafts')) {
                throw new DOMException('refused', 'UnknownError');
              }
              return target.transaction(stores as never, mode);
            };
          }
          const v = Reflect.get(target, prop, target) as unknown;
          return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
        },
      }) as LocalDb;
    },
  });
}

const ids = async (world: World) => (await listDrafts(await world.inspect())).map((d) => d.id).sort();

describe('M6 the account clears, through the session', () => {
  it('a sign-out deletes the account drafts and keeps the signed-out ones', async () => {
    const world = await World.create();
    const tab = world.tab();
    await world.signIn(tab, SUB_A);
    const db = await tab.localDb();
    await db.put('report_drafts', draft('RAAAAAAA1', SUB_A));
    await db.put('report_drafts', draft('RAAAAAAA2', null));
    await tab.signOut();
    expect(await ids(world)).toEqual(['RAAAAAAA2']);
  });

  it('signing in as B deletes A drafts before B is the account; owner null survives', async () => {
    const world = await World.create();
    const tab = world.tab();
    await world.signIn(tab, SUB_A);
    const db = await tab.localDb();
    await db.put('report_drafts', draft('RAAAAAAA1', SUB_A));
    await db.put('report_drafts', draft('RAAAAAAA2', null));
    const other = world.tab();
    await world.signIn(other, SUB_B);
    expect(other.sub()).toBe(SUB_B);
    expect(await ids(world)).toEqual(['RAAAAAAA2']);
  });

  it('the same account signing in again keeps its drafts', async () => {
    const world = await World.create();
    const tab = world.tab();
    await world.signIn(tab, SUB_A);
    await (await tab.localDb()).put('report_drafts', draft('RAAAAAAA1', SUB_A));
    await world.signIn(world.tab(), SUB_A);
    expect(await ids(world)).toEqual(['RAAAAAAA1']);
  });

  it('a sign-out whose drafts clear fails still signs out; the next sign-in, of B, clears them first', async () => {
    const world = await World.create();
    const state = { failing: false };
    const tab = failingTab(world, state);
    await world.signIn(tab, SUB_A);
    await (await tab.localDb()).put('report_drafts', draft('RAAAAAAA1', SUB_A));
    state.failing = true;
    await tab.signOut();
    expect(tab.status.value).toBe('signed-out');
    expect(await ids(world)).toEqual(['RAAAAAAA1']);
    state.failing = false;
    const next = failingTab(world, state);
    await world.signIn(next, SUB_B);
    expect(await ids(world)).toEqual([]);
  });

  it('a sign-in of B whose drafts clear fails is refused, and A drafts stay unsent and unshown to B', async () => {
    const world = await World.create();
    const state = { failing: false };
    const tab = failingTab(world, state);
    await world.signIn(tab, SUB_A);
    await (await tab.localDb()).put('report_drafts', draft('RAAAAAAA1', SUB_A));
    state.failing = true;
    await expect(world.signIn(failingTab(world, state), SUB_B)).rejects.toMatchObject({ code: 'storage' });
    expect(await ids(world)).toEqual(['RAAAAAAA1']);
  });
});

describe('M4b the trace ring leaves with the account', () => {
  it('sign out A, sign in B: the ring is empty', async () => {
    const world = await World.create();
    const tab = world.tab();
    await world.signIn(tab, SUB_A);
    noteTrace(TRACE);
    expect(recentTraces()).toContain(TRACE);
    await tab.signOut();
    expect(recentTraces()).toEqual([]);
    noteTrace(TRACE);
    await world.signIn(world.tab(), SUB_B);
    // only what B's own calls minted after its sign-in (its enrolment), never the id from before it
    expect(recentTraces()).not.toContain(TRACE);
    expect(recentTraces().length).toBeLessThanOrEqual(1);
  });
});
