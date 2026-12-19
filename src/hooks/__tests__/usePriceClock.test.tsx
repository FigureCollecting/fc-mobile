// HL-APP A2: a price goes at its fresh_until with the page open, with no request and no new data.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/preact';
import type { Figure } from '@figurecollecting/fc-shared';
import type { Headline } from '../../prices/headline';

const offset = vi.hoisted(() => ({ ms: undefined as number | undefined, status: 1 }));
// the hook's own selector runs, over a snapshot whose meta carries the last Status's offset and time
vi.mock('../../local/useLocal', () => ({
  useSnapshot: (select: (s: unknown) => unknown) => ({ data: offset.ms === undefined ? undefined : select({ meta: { offset_ms: offset.ms, status_at: offset.status } }) }),
}));

import { usePriceClock, usePricesShown } from '../usePriceClock';
import { resetPriceClock } from '../../prices/priceClock';

const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const price = (freshUntil: number): Headline => ({ usdFrom: '85.33', freshUntil, asOf: '2026-12-01T09:00:00.000000Z' });
const figure = (id: string, p?: Headline) => ({ _id: id, name: id, local: { kind: 'owned', ...(p === undefined ? {} : { price: p }) } }) as unknown as Figure;
const priced = (figures: Figure[]) => figures.filter((f) => 'price' in (f as unknown as { local: object }).local).map((f) => f._id);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  offset.ms = undefined;
  offset.status = 1;
  localStorage.clear();
  // each test is a fresh page
  resetPriceClock();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('usePricesShown', () => {
  it('drops each price at its own moment, and leaves every other figure as it is', () => {
    const figures = [figure('soon', price(NOW + 1_000)), figure('later', price(NOW + HOUR)), figure('past', price(NOW - 1)), figure('none')];
    const { result } = renderHook(() => usePricesShown(figures));
    expect(priced(result.current)).toEqual(['soon', 'later']);
    expect(result.current.map((f) => f._id)).toEqual(['soon', 'later', 'past', 'none']);
    expect(result.current[1]).toBe(figures[1]);
    act(() => void vi.advanceTimersByTime(999));
    expect(priced(result.current)).toEqual(['soon', 'later']);
    act(() => void vi.advanceTimersByTime(1));
    expect(priced(result.current)).toEqual(['later']);
    act(() => void vi.advanceTimersByTime(HOUR));
    expect(priced(result.current)).toEqual([]);
    // what was stored is not touched
    expect(priced(figures)).toEqual(['soon', 'later', 'past']);
  });

  it('hands back the very list while nothing has expired, so nothing downstream is redone', () => {
    const figures = [figure('a', price(NOW + HOUR)), figure('b')];
    const { result, rerender } = renderHook(() => usePricesShown(figures));
    expect(result.current).toBe(figures);
    act(() => void vi.advanceTimersByTime(1_000));
    rerender();
    expect(result.current).toBe(figures);
  });

  it('takes a fixture with no local state', () => {
    const bare = [{ _id: 'x', name: 'x' } as Figure];
    expect(renderHook(() => usePricesShown(bare)).result.current).toBe(bare);
  });
});

describe('usePriceClock', () => {
  it('waits out a fresh_until past the longest timer a browser takes (about 24 days)', () => {
    const armed = vi.spyOn(globalThis, 'setTimeout');
    const { result } = renderHook(() => usePriceClock([NOW + 30 * DAY]));
    // a browser fires a longer delay at once, over and over; the fake timers do not, so the delay itself is read
    const delays = armed.mock.calls.map(([, ms]) => ms ?? 0);
    expect(Math.max(...delays)).toBe(2 ** 31 - 1);
    armed.mockRestore();
    act(() => void vi.advanceTimersByTime(30 * DAY - 1));
    expect(result.current).toBeLessThan(NOW + 30 * DAY);
    act(() => void vi.advanceTimersByTime(1));
    expect(result.current).toBe(NOW + 30 * DAY);
  });

  it('looks at the clock again when the page comes back to the front: a phone that slept ran no timer', () => {
    const { result } = renderHook(() => usePriceClock([NOW + HOUR]));
    vi.setSystemTime(NOW + 2 * HOUR);
    expect(result.current).toBe(NOW);
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    expect(result.current).toBe(NOW + 2 * HOUR);
  });

  it('a device clock behind the server: the server\'s time decides', () => {
    offset.ms = 2 * HOUR;
    expect(renderHook(() => usePriceClock([NOW + HOUR])).result.current).toBe(NOW + 2 * HOUR);
  });

  it('a device clock ahead of the server never keeps a price longer', () => {
    offset.ms = -2 * HOUR;
    expect(renderHook(() => usePriceClock([NOW + HOUR])).result.current).toBe(NOW);
  });

  describe('B2: a device clock set back, offline, never brings an expired price back', () => {
    it.each([
      ['an hour', HOUR],
      ['30 days', 30 * DAY],
    ])('page open, set back %s: hidden after the change, after a re-render and on the page coming back', (_name, back) => {
      offset.ms = 0;
      const figures = [figure('a', price(NOW + HOUR))];
      const { result, rerender } = renderHook(() => usePricesShown(figures));
      act(() => void vi.advanceTimersByTime(2 * HOUR));
      expect(priced(result.current)).toEqual([]);
      vi.setSystemTime(NOW + 2 * HOUR - back);
      rerender();
      expect(priced(result.current)).toEqual([]);
      act(() => void document.dispatchEvent(new Event('visibilitychange')));
      expect(priced(result.current)).toEqual([]);
    });

    it.each([
      ['an hour', HOUR],
      ['30 days', 30 * DAY],
    ])('a reload with the clock set back %s: still hidden', async (_name, back) => {
      offset.ms = 0;
      const figures = [figure('a', price(NOW + HOUR))];
      const first = renderHook(() => usePricesShown(figures));
      act(() => void vi.advanceTimersByTime(2 * HOUR));
      expect(priced(first.result.current)).toEqual([]);
      first.unmount();
      vi.setSystemTime(NOW + 2 * HOUR - back);
      // the reload: a fresh page, only what the device keeps is left
      resetPriceClock();
      expect(priced(renderHook(() => usePricesShown(figures)).result.current)).toEqual([]);
    });

    it('online, the next Status puts a mark from a clock once ahead right, and the price shows again', () => {
      offset.ms = 0;
      vi.setSystemTime(NOW + 30 * DAY);
      const figures = [figure('a', price(NOW + HOUR))];
      const { result, rerender } = renderHook(() => usePricesShown(figures));
      expect(priced(result.current)).toEqual([]);
      vi.setSystemTime(NOW);
      rerender();
      expect(priced(result.current)).toEqual([]);
      offset.status = 2;
      rerender();
      expect(priced(result.current)).toEqual(['a']);
    });
  });

  it('leaves no timer and no listener behind', () => {
    // the hook's own timer, the one for the price's moment an hour away; Preact's own scheduling may hold others
    const armed = vi.spyOn(globalThis, 'setTimeout');
    const cleared = vi.spyOn(globalThis, 'clearTimeout');
    const listening = vi.spyOn(document, 'removeEventListener');
    const { unmount } = renderHook(() => usePriceClock([NOW + HOUR]));
    const mine = armed.mock.results[armed.mock.calls.findIndex(([, ms]) => ms === HOUR)]!.value;
    expect(mine).toBeDefined();
    unmount();
    expect(cleared).toHaveBeenCalledWith(mine);
    expect(listening).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
  });
});
