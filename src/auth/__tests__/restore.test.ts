// ACCT-SWITCH A5: a page the browser restores from its back-forward cache after the device's account changed elsewhere
// is hidden at once and reloaded; one restored with the account unchanged keeps the cache's instant Back.
import { describe, expect, it, vi } from 'vitest';
import { ACCOUNT_EPOCH_KEY } from '../../local/accountWrites';
import { reloadOnAccountChange, type RestoreWindow } from '../restore';

function memoryStorage(): Storage {
  const m = new Map<string, string>();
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
  return { win, show, reload, style };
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
  });
});
