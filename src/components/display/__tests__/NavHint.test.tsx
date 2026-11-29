import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, render } from '@testing-library/preact';
import { NavHint, HINT_TEXT, currentHintKey } from '../NavHint';
import { NAV_HINT } from '../navTuning';
import { hintKey, setResettable, useNavHint } from '../../../stores/navHint';

// NAV-1127 N1 hint (Ross 11-27 "a"): "Double-tap the centre to reset" shows once the view has stood zoomed or off-front
// for NAV_HINT.afterMs with no finger down anywhere; it fades in and out over NAV_HINT.showMs (no fade under reduced
// motion), goes at once when a finger goes down or the view is reset, never during a gesture, and shows at most
// NAV_HINT.times times on a device (the count survives a reload). Once an episode: the view must stand reset (not
// resettable) before it can show again.

const line = () => document.querySelector('[data-nav="hint"]');
const wait = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });
const press = (type: 'pointerdown' | 'pointerup' | 'pointercancel', id = 1) =>
  act(() => {
    const e = new Event(type);
    Object.defineProperty(e, 'pointerId', { value: id });
    window.dispatchEvent(e);
  });
const resettable = (on: boolean) => act(() => setResettable(on));
/** One episode: resettable, the hint shown and gone, then reset. */
const episode = () => {
  resettable(true);
  wait(NAV_HINT.afterMs);
  const shown = line() !== null;
  wait(NAV_HINT.showMs);
  resettable(false);
  return shown;
};

beforeEach(() => {
  vi.useFakeTimers();
  useNavHint.setState({ resettable: false });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('NavHint', () => {
  it(`shows after ${NAV_HINT.afterMs} ms resettable, not before; a status line with the text; gone after ${NAV_HINT.showMs} ms`, () => {
    render(<NavHint />);
    resettable(true);
    wait(NAV_HINT.afterMs - 1);
    expect(line()).toBeNull();
    wait(1);
    expect(line()).not.toBeNull();
    expect(line()!.textContent).toBe(HINT_TEXT);
    expect(HINT_TEXT).toBe('Double-tap the centre to reset');
    expect(line()!.getAttribute('role')).toBe('status');
    wait(NAV_HINT.showMs - 1);
    expect(line()).not.toBeNull();
    wait(1);
    expect(line()).toBeNull();
    // the episode is spent: no second showing while it stays resettable
    wait(NAV_HINT.afterMs * 3);
    expect(line()).toBeNull();
  });

  it('never while not resettable', () => {
    render(<NavHint />);
    wait(NAV_HINT.afterMs * 3);
    expect(line()).toBeNull();
  });

  it('never during a gesture: a finger down holds the wait off; its lift starts it again from 0', () => {
    render(<NavHint />);
    resettable(true);
    wait(NAV_HINT.afterMs - 500);
    press('pointerdown', 4);
    wait(NAV_HINT.afterMs * 2);
    expect(line()).toBeNull();
    // a second finger lifting is not the first's
    press('pointerdown', 5);
    press('pointerup', 5);
    wait(NAV_HINT.afterMs);
    expect(line()).toBeNull();
    press('pointercancel', 4);
    wait(NAV_HINT.afterMs - 1);
    expect(line()).toBeNull();
    wait(1);
    expect(line()).not.toBeNull();
  });

  it('shown, a finger going down takes it away at once; so does the view being reset', () => {
    render(<NavHint />);
    resettable(true);
    wait(NAV_HINT.afterMs);
    expect(line()).not.toBeNull();
    press('pointerdown', 1);
    expect(line()).toBeNull();
    press('pointerup', 1);
    resettable(false);
    resettable(true);
    wait(NAV_HINT.afterMs);
    expect(line()).not.toBeNull();
    resettable(false);
    expect(line()).toBeNull();
  });

  it('once an episode: a view left resettable shows the hint once, though fingers go down and lift (the wait restarts) before it is reset', () => {
    render(<NavHint />);
    resettable(true);
    wait(NAV_HINT.afterMs);
    expect(line()).not.toBeNull();
    wait(NAV_HINT.showMs);
    expect(line()).toBeNull();
    for (let i = 0; i < 2; i++) {
      press('pointerdown', 7);
      press('pointerup', 7);
      wait(NAV_HINT.afterMs + NAV_HINT.showMs + 100);
      expect(line(), `back to back after touch ${i + 1}`).toBeNull();
    }
    expect(localStorage.getItem(currentHintKey())).toBe('1');
    // reset ends the episode: the next one may show
    resettable(false);
    resettable(true);
    wait(NAV_HINT.afterMs);
    expect(line()).not.toBeNull();
    expect(localStorage.getItem(currentHintKey())).toBe('2');
  });

  it(`at most ${NAV_HINT.times} times, and the count survives a reload (remount, storage kept)`, () => {
    const { unmount } = render(<NavHint />);
    const shown: boolean[] = [];
    for (let i = 0; i < NAV_HINT.times - 1; i++) shown.push(episode());
    unmount();
    // a reload: a new mount reads the count from storage
    render(<NavHint />);
    shown.push(episode());
    shown.push(episode());
    expect(shown).toEqual([...Array.from({ length: NAV_HINT.times }, () => true), false]);
    expect(localStorage.getItem(currentHintKey())).toBe(String(NAV_HINT.times));
    expect(currentHintKey()).toBe(hintKey(undefined, false));
  });

  it('unmounted (the controls hidden: a card over the case) mid-wait or mid-show: nothing left behind', () => {
    const { unmount } = render(<NavHint />);
    resettable(true);
    wait(NAV_HINT.afterMs / 2);
    unmount();
    wait(NAV_HINT.afterMs * 2);
    expect(line()).toBeNull();
    const again = render(<NavHint />);
    wait(NAV_HINT.afterMs);
    expect(line()).not.toBeNull();
    again.unmount();
    expect(line()).toBeNull();
  });

  it('fades in and out by CSS (one animation over its time); none under reduced motion', () => {
    render(<NavHint />);
    resettable(true);
    wait(NAV_HINT.afterMs);
    const css = Array.from(document.querySelectorAll('style')).map((s) => s.textContent).join('\n');
    expect(css).toMatch(/\.nav-hint \{[^}]*animation: nav-hint-fade \d+ms/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.nav-hint \{ animation: none; \}/);
  });
});
