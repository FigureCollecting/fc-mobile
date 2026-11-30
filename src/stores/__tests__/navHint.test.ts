import { describe, it, expect, vi, afterEach } from 'vitest';
import { countHint, hintCount, hintKey, setResettable, useNavHint } from '../navHint';
import { currentHintKey } from '../../components/display/NavHint';
import { localSession, type LocalSession } from '../../local/session';
import { setFixtureMode } from '../../dev-fixtures/fixtures';

// NAV-1127 N1 hint (R6 a): the "Double-tap the centre to reset" line shows at most NAV_HINT.times times, counted per
// device and keyed by the account subject (localStorage), with a key of its own for fixture mode and for signed out. The
// per-account sync is a later contract unit. Whether the view can be reset (zoomed or off-front) is the scene's to say.

const session = (sub: string | undefined) => ({ sub: () => sub }) as unknown as LocalSession;

afterEach(() => {
  localSession.value = undefined;
  vi.restoreAllMocks();
});

describe('the hint\'s key', () => {
  it('the account subject when signed in; fixture mode and signed out each their own', () => {
    expect(hintKey('sub-123', true)).toBe('fc-nav-reset-hint:sub-123');
    expect(hintKey(undefined, true)).toBe('fc-nav-reset-hint:fixture');
    expect(hintKey(undefined, false)).toBe('fc-nav-reset-hint:signed-out');
  });

  it('NavHint reads them from the session and fixture mode now', () => {
    localSession.value = session('sub-123');
    expect(currentHintKey()).toBe('fc-nav-reset-hint:sub-123');
    localSession.value = session(undefined);
    setFixtureMode(true);
    expect(currentHintKey()).toBe('fc-nav-reset-hint:fixture');
    setFixtureMode(false);
    expect(currentHintKey()).toBe('fc-nav-reset-hint:signed-out');
    localSession.value = undefined;
    expect(currentHintKey()).toBe('fc-nav-reset-hint:signed-out');
  });
});

describe('the count', () => {
  it('starts at 0; each count adds one; kept in storage (a reload reads it); one key never touches another', () => {
    expect(hintCount('k1')).toBe(0);
    countHint('k1');
    countHint('k1');
    expect(hintCount('k1')).toBe(2);
    expect(localStorage.getItem('k1')).toBe('2');
    expect(hintCount('k2')).toBe(0);
  });

  it('a value not a whole number from 0 (junk, negative, fractional) reads as 0', () => {
    for (const bad of ['x', '-1', '1.5', '', 'NaN', '1e3x']) {
      localStorage.setItem('k', bad);
      expect(hintCount('k'), bad).toBe(0);
    }
    localStorage.setItem('k', '7');
    expect(hintCount('k')).toBe(7);
  });

  it('storage unavailable (private mode): reads 0 and counting never throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    expect(hintCount('k')).toBe(0);
    expect(() => countHint('k')).not.toThrow();
  });
});

describe('resettable', () => {
  it('the scene sets it; it starts false', () => {
    expect(useNavHint.getState().resettable).toBe(false);
    setResettable(true);
    expect(useNavHint.getState().resettable).toBe(true);
    setResettable(false);
    expect(useNavHint.getState().resettable).toBe(false);
  });
});
