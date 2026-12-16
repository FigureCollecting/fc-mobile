// ACCT-SWITCH A5: a page the browser restores from its back-forward cache after the device's account changed elsewhere
// is hidden at once and reloaded; one restored with the account unchanged keeps the cache's instant Back.
import { describe, expect, it, vi } from 'vitest';
import { ACCOUNT_EPOCH_KEY, moveAccountEpoch, type AccountMove } from '../../local/accountWrites';
import { fakeCaches } from '../../test/fakeCaches';
import { reloadOnAccountChange, type RestoreWindow } from '../restore';
import { SUB_A } from './fakes';
import { World } from './world';

/** A page's localStorage; pages of one origin each get their own over the same items (`m`). */
function memoryStorage(m = new Map<string, string>()): Storage {
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v)),
  };
}

function page(storage: () => Storage | undefined) {
  const events = new EventTarget();
  const style = { visibility: '' };
  const reload = vi.fn();
  const win: RestoreWindow = {
    addEventListener: (type, listener) => events.addEventListener(type, listener as EventListener),
    get localStorage() {
      return storage();
    },
    location: { reload },
    document: { documentElement: { style } },
  };
  const show = (persisted: boolean) => {
    events.dispatchEvent(new PageTransitionEvent('pageshow', { persisted }));
    // read in the same task as the event: what the restored page's first frame would show
    return { hidden: style.visibility === 'hidden', reloads: reload.mock.calls.length };
  };
  /** The page leaves for another (it goes into the back-forward cache). */
  const leave = () => void events.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
  return { win, show, leave, reload, style };
}

describe('ACCT-SWITCH A5: the account epoch checked as the back-forward cache restores the page', () => {
  it('(a) restored after the account changed: hidden in the same task, then reloaded once', () => {
    const local = memoryStorage();
    local.setItem(ACCOUNT_EPOCH_KEY, '3');
    const p = page(() => local);
    reloadOnAccountChange(p.win);
    local.setItem(ACCOUNT_EPOCH_KEY, '4');
    expect(p.show(true)).toEqual({ hidden: true, reloads: 1 });
  });

  it('(a) restored after the first account change of the device (no epoch at load)', () => {
    const local = memoryStorage();
    const p = page(() => local);
    reloadOnAccountChange(p.win);
    local.setItem(ACCOUNT_EPOCH_KEY, '1');
    expect(p.show(true)).toEqual({ hidden: true, reloads: 1 });
  });

  it('(b) restored with the account unchanged: no reload, nothing hidden (the cache keeps its instant Back)', () => {
    const local = memoryStorage();
    local.setItem(ACCOUNT_EPOCH_KEY, '3');
    const p = page(() => local);
    reloadOnAccountChange(p.win);
    expect(p.show(true)).toEqual({ hidden: false, reloads: 0 });
    expect(p.show(true)).toEqual({ hidden: false, reloads: 0 });
  });

  it("(b) the page's own sign-in moved the epoch (its clear first, then the sign-in): restored with no reload", () => {
    const local = memoryStorage();
    local.setItem(ACCOUNT_EPOCH_KEY, '3');
    const p = page(() => local);
    reloadOnAccountChange(p.win);
    // the /callback document clears the last account, completes the sign-in itself and routes on in the same document
    moveAccountEpoch(local, 'clear');
    moveAccountEpoch(local, 'sign-in');
    p.leave();
    expect(p.show(true)).toEqual({ hidden: false, reloads: 0 });
  });

  // B2: only the page's own sign-in is exempt; every other kind of own move reloads, so a kind added later fails safe
  it.each<[string, AccountMove]>([
    ['sign-out', 'sign-out'],
    ['clear', 'clear'],
    ['an unknown kind', 'refresh' as AccountMove],
  ])("(a) the page's own %s moved the epoch: hidden and reloaded", (_, kind) => {
    const local = memoryStorage();
    local.setItem(ACCOUNT_EPOCH_KEY, '3');
    const p = page(() => local);
    reloadOnAccountChange(p.win);
    moveAccountEpoch(local, kind);
    p.leave();
    expect(p.show(true)).toEqual({ hidden: true, reloads: 1 });
  });

  it("(a) the page's own sign-in, then its own sign-out: hidden and reloaded (the last move counts)", () => {
    const local = memoryStorage();
    local.setItem(ACCOUNT_EPOCH_KEY, '3');
    const p = page(() => local);
    reloadOnAccountChange(p.win);
    moveAccountEpoch(local, 'sign-in');
    moveAccountEpoch(local, 'sign-out');
    p.leave();
    expect(p.show(true)).toEqual({ hidden: true, reloads: 1 });
  });

  it("(a) another page moved the epoch after this page's own move: hidden and reloaded", () => {
    const local = memoryStorage();
    const p = page(() => local);
    reloadOnAccountChange(p.win);
    moveAccountEpoch(local, 'sign-in');
    p.leave();
    // B signs in in another tab while this page sits in the cache
    local.setItem(ACCOUNT_EPOCH_KEY, String(Number(local.getItem(ACCOUNT_EPOCH_KEY)) + 1));
    expect(p.show(true)).toEqual({ hidden: true, reloads: 1 });
  });

  it('(a) another page moved the epoch while this one was still shown, and it left before its reload: still reloaded', () => {
    const local = memoryStorage();
    local.setItem(ACCOUNT_EPOCH_KEY, '3');
    const p = page(() => local);
    reloadOnAccountChange(p.win);
    // tab 1's sign-out moves it first; this tab follows a link before the other pages' notice reloads it
    local.setItem(ACCOUNT_EPOCH_KEY, '4');
    p.leave();
    expect(p.show(true)).toEqual({ hidden: true, reloads: 1 });
  });

  it("(b) another storage's move is not this page's own", () => {
    const local = memoryStorage();
    local.setItem(ACCOUNT_EPOCH_KEY, '3');
    const p = page(() => local);
    reloadOnAccountChange(p.win);
    const other = memoryStorage();
    other.setItem(ACCOUNT_EPOCH_KEY, '3');
    moveAccountEpoch(other, 'sign-in');
    local.setItem(ACCOUNT_EPOCH_KEY, '4');
    expect(p.show(true)).toEqual({ hidden: true, reloads: 1 });
  });

  it('X1: the page that completes a real sign-in, then a plain Back with nothing changed elsewhere: no reload', async () => {
    const world = await World.create();
    const local = memoryStorage();
    const p = page(() => local);
    // main.tsx installs the check as the /callback document loads; Callback.tsx signs in and routes on in it
    reloadOnAccountChange(p.win);
    await world.signIn(world.tab({ caches: fakeCaches(), localStorage: local }), SUB_A);
    p.leave();
    expect(p.show(true)).toEqual({ hidden: false, reloads: 0 });
  });

  it('X1 control: the same page restored after B signed in in another page is hidden and reloaded', async () => {
    const world = await World.create();
    const items = new Map<string, string>();
    const local = memoryStorage(items);
    const caches = fakeCaches();
    const p = page(() => local);
    reloadOnAccountChange(p.win);
    await world.signIn(world.tab({ caches, localStorage: local }), SUB_A);
    p.leave();
    const other = world.tab({ caches, localStorage: memoryStorage(items) });
    await other.start();
    await other.signOut();
    expect(p.show(true)).toEqual({ hidden: true, reloads: 1 });
  });

  it('B2 (X11): the page that signed in and then signed out itself, restored by Back: reloaded into a fresh document whose Sign in navigates', async () => {
    const world = await World.create();
    const items = new Map<string, string>();
    const caches = fakeCaches();
    const local = memoryStorage(items);
    const p = page(() => local);
    reloadOnAccountChange(p.win);
    const tab = world.tab({ caches, localStorage: local });
    await world.signIn(tab, SUB_A);
    await tab.signOut();
    p.leave();
    expect(p.show(true)).toEqual({ hidden: true, reloads: 1 });
    // the reload: a fresh document over the same device, with no sign-out latch, starts the sign-in
    const fresh = world.tab({ caches, localStorage: memoryStorage(items) });
    await fresh.start();
    const before = world.navigations.length;
    await fresh.signIn('/');
    expect(world.navigations.slice(before).map((u) => new URL(u).pathname)).toEqual(['/application/o/authorize/']);
  });

  it('(c) an ordinary load (not restored) does nothing, even with the epoch moved', () => {
    const local = memoryStorage();
    local.setItem(ACCOUNT_EPOCH_KEY, '3');
    const p = page(() => local);
    reloadOnAccountChange(p.win);
    local.setItem(ACCOUNT_EPOCH_KEY, '4');
    expect(p.show(false)).toEqual({ hidden: false, reloads: 0 });
  });

  it('no reload loop: storage that throws on read, or that cannot be reached, never reloads', () => {
    const throwing = memoryStorage();
    throwing.getItem = () => {
      throw new DOMException('blocked', 'SecurityError');
    };
    const p = page(() => throwing);
    reloadOnAccountChange(p.win);
    expect(p.show(true)).toEqual({ hidden: false, reloads: 0 });
    const q = page(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    reloadOnAccountChange(q.win);
    expect(q.show(true)).toEqual({ hidden: false, reloads: 0 });
    const none = page(() => undefined);
    reloadOnAccountChange(none.win);
    expect(none.show(true)).toEqual({ hidden: false, reloads: 0 });
  });
});
