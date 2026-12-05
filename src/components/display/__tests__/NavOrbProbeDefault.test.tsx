import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, render } from '@testing-library/preact';
import { FloatingNav } from '../FloatingNav';
import { offerJog, useJogStore, type JogTarget } from '../../../stores/jog';
import { useTiltStore } from '../../../stores/tilt';

// The test setup answers the motion probe ('none', as jsdom would after a real 1 s wait) before every test, so a page test
// that renders the orb without testing it starts no window listener and no real timer to outlive the jsdom teardown (CI
// 12-04: 'window is not defined' from the probe's 1 s timer). NavOrb.test resets the store to 'unknown' and so still
// exercises the probe. relativeOrientation is deliberately NOT mocked here.

const target = (): JogTarget => ({
  start: vi.fn(() => true),
  aim: vi.fn(),
  stop: vi.fn(),
  depth: { start: vi.fn(() => true), rate: vi.fn(), stop: vi.fn() },
  tilt: { set: vi.fn(() => true), fold: vi.fn() },
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useJogStore.setState({ target: null });
});

describe('a page test that renders the tilt orb starts no real motion probe', () => {
  it('the store starts answered, and no deviceorientation listener is added', async () => {
    const add = vi.spyOn(window, 'addEventListener');
    render(<FloatingNav />);
    act(() => void offerJog(target()));
    await act(async () => {});
    expect(add.mock.calls.filter(([t]) => String(t) === 'deviceorientation')).toHaveLength(0);
    expect(useTiltStore.getState().support).toBe('none');
  });

  it('no timer from the orb is pending once the test unmounts', async () => {
    vi.useFakeTimers();
    render(<FloatingNav />);
    act(() => void offerJog(target()));
    await vi.advanceTimersByTimeAsync(100);
    cleanup();
    await vi.advanceTimersByTimeAsync(100);
    expect(vi.getTimerCount()).toBe(0);
  });
});
