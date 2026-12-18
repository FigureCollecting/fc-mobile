// OFFLINE-O7 A1: the offline strips follow the network, but a flapping one changes them at most once per STEADY_MS.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/preact';
import { STEADY_MS, useSteady } from '../useSteady';

function Probe({ value }: { value: string }) {
  return <output>{useSteady(value)}</output>;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const shown = () => document.querySelector('output')!.textContent;

describe('useSteady', () => {
  it('shows the first value, and the first change at once', () => {
    const { rerender } = render(<Probe value="a" />);
    expect(shown()).toBe('a');
    rerender(<Probe value="b" />);
    expect(shown()).toBe('b');
  });

  it('a change inside STEADY_MS of the last waits for the rest of it, and shows the latest value then', () => {
    const { rerender } = render(<Probe value="a" />);
    rerender(<Probe value="b" />);
    vi.advanceTimersByTime(1_000);
    rerender(<Probe value="c" />);
    expect(shown()).toBe('b');
    rerender(<Probe value="d" />);
    act(() => void vi.advanceTimersByTime(STEADY_MS - 1_000 - 1));
    expect(shown()).toBe('b');
    act(() => void vi.advanceTimersByTime(1));
    expect(shown()).toBe('d');
  });

  it('a flap back to what is shown inside STEADY_MS changes nothing, then or later', () => {
    const { rerender } = render(<Probe value="a" />);
    rerender(<Probe value="b" />);
    rerender(<Probe value="a" />);
    rerender(<Probe value="b" />);
    act(() => void vi.advanceTimersByTime(STEADY_MS * 3));
    expect(shown()).toBe('b');
  });

  it('an urgent change shows at once inside STEADY_MS; a plain one after it still waits', () => {
    function Urgent({ value }: { value: number }) {
      return <output>{useSteady(value, (from, to) => to > from)}</output>;
    }
    const { rerender } = render(<Urgent value={0} />);
    rerender(<Urgent value={1} />);
    rerender(<Urgent value={2} />);
    expect(shown()).toBe('2');
    rerender(<Urgent value={0} />);
    expect(shown()).toBe('2');
    act(() => void vi.advanceTimersByTime(STEADY_MS));
    expect(shown()).toBe('0');
  });

  // S6 (fix round 1): the steady time is kept by the monotonic clock. A phone that sets its wall clock back on reconnect
  // (NTP/NITZ) must not hold the strip for as long as the clock went back.
  it('a wall clock set back an hour right after a change does not stall the next one', () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
    const { rerender } = render(<Probe value="offline" />);
    rerender(<Probe value="unreachable" />);
    expect(shown()).toBe('unreachable');
    vi.setSystemTime(Date.now() - 3_600_000);
    rerender(<Probe value="none" />);
    act(() => void vi.advanceTimersByTime(STEADY_MS));
    expect(shown()).toBe('none');
  });

  it('flapping every second for a minute changes what is shown at most once per STEADY_MS', () => {
    const { rerender } = render(<Probe value="off" />);
    const seen: string[] = [shown()!];
    for (let s = 1; s <= 60; s++) {
      rerender(<Probe value={s % 2 === 0 ? 'off' : 'on'} />);
      act(() => void vi.advanceTimersByTime(1_000));
      if (seen.at(-1) !== shown()) seen.push(shown()!);
    }
    expect(seen.length - 1).toBeLessThanOrEqual(60_000 / STEADY_MS);
  });
});
