import { describe, it, expect, vi, beforeEach } from 'vitest';
import { navModeNow, setTemp, toggleNavMode, useNavMode } from '../navMode';

// NAV-EYE (plan section 3): the hat's mode, latched for the session (a card opened and closed, a Go-to, the case left
// and come back to keep it) and Move again on a reload: it lives in memory only, never in storage.

beforeEach(() => useNavMode.setState({ latched: 'move', temp: null }));

describe('the hat\'s mode', () => {
  it('starts in Move; a toggle latches Look, another Move', () => {
    expect(navModeNow()).toBe('move');
    toggleNavMode();
    expect(useNavMode.getState().latched).toBe('look');
    expect(navModeNow()).toBe('look');
    toggleNavMode();
    expect(navModeNow()).toBe('move');
  });

  it('a temporary Look (NAVLOOK 2a) is Look while it lasts and leaves the latched mode as it was', () => {
    setTemp('look');
    expect(navModeNow()).toBe('look');
    expect(useNavMode.getState().latched).toBe('move');
    setTemp(null);
    expect(navModeNow()).toBe('move');
  });

  it('NAV-1127 N2: a temporary depth is depth while it lasts (never Look), over either latched mode, and leaves it as it was', () => {
    setTemp('depth');
    expect(navModeNow()).toBe('depth');
    expect(useNavMode.getState()).toMatchObject({ latched: 'move', temp: 'depth' });
    setTemp(null);
    expect(navModeNow()).toBe('move');
    toggleNavMode();
    setTemp('depth');
    expect(navModeNow()).toBe('depth');
    // the eye toggled while it is held: the release restores the mode latched NOW
    toggleNavMode();
    expect(navModeNow()).toBe('depth');
    setTemp(null);
    expect(navModeNow()).toBe('move');
  });

  it('(g) a reload starts in Move: a fresh module is Move, and nothing was stored', async () => {
    toggleNavMode();
    expect(navModeNow()).toBe('look');
    vi.resetModules();
    const fresh = await import('../navMode');
    expect(fresh.navModeNow()).toBe('move');
    expect(fresh.useNavMode.getState()).toMatchObject({ latched: 'move', temp: null });
    expect(Object.keys(localStorage).filter((k) => /nav|mode|look/i.test(k))).toEqual([]);
    expect(Object.keys(sessionStorage).filter((k) => /nav|mode|look/i.test(k))).toEqual([]);
  });
});
