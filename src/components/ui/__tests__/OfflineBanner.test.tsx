// The offline banner (WK-16 F9): it shows when the browser says offline AND when the sync engine's
// reachability probe failed while the browser still says online (captive Wi-Fi, a phone that kept
// its radio flag), so it appears within the probe's bound, and it counts what waits in the outbox.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/preact';
import { Code, ConnectError } from '@connectrpc/connect';
import { ufFacetKey } from '@figurecollecting/fc-api-contract';
import { localRig } from '../../../local/__tests__/localHarness';
import { localSession } from '../../../local/session';
import { headOf } from '../../../sync/__tests__/engineSupport';
import { OfflineBanner } from '../OfflineBanner';
import { SyncStatusLine } from '../../sync/SyncStatusLine';
import { COLD_RETRY_MS } from '../../../sync/engine';
import { networkHint, reachHints } from '../../../net/reachHints';

const setOnLine = (value: boolean) => {
  Object.defineProperty(navigator, 'onLine', { value, configurable: true });
  window.dispatchEvent(new Event(value ? 'online' : 'offline'));
};

afterEach(() => {
  act(() => setOnLine(true));
  localSession.value = undefined;
});

describe('OfflineBanner', () => {
  it('shows nothing while online and the server answers', async () => {
    const r = await localRig();
    await r.engine.trigger('manual');
    const { container } = render(<OfflineBanner />);
    expect(container.querySelector('.offline-banner')).toBeNull();
  });

  it('shows nothing while online before the first probe has answered, nor without a session', async () => {
    const r = await localRig();
    await r.engine.write((s) => s.writeFacet(ufFacetKey(headOf(0), 'note'), { note: 'a' }));
    expect(r.engine.state.value.reachability).toBe('unknown');
    const { container, unmount } = render(<OfflineBanner />);
    expect(container.querySelector('.offline-banner')).toBeNull();
    unmount();
    localSession.value = undefined;
    expect(render(<OfflineBanner />).container.querySelector('.offline-banner')).toBeNull();
  });

  it("shows when the reachability probe failed although the browser says online, with what waits", async () => {
    const r = await localRig();
    r.server.fault('status', { kind: 'throw', error: new ConnectError('down', Code.Unavailable) });
    await r.engine.write((s) => s.writeFacet(ufFacetKey(headOf(0), 'note'), { note: 'a' }));
    await r.engine.write((s) => s.writeFacet(ufFacetKey(headOf(1), 'note'), { note: 'b' }));
    await r.engine.trigger('manual');
    expect(r.engine.state.value.reachability).toBe('unreachable');
    render(<OfflineBanner />);
    expect(screen.getByRole('status')).toHaveTextContent("Can't reach the server — showing what's on this device (2 changes waiting to sync)");
  });

  it('says offline when the browser does, with one pending change', async () => {
    const r = await localRig();
    await r.engine.write((s) => s.writeFacet(ufFacetKey(headOf(0), 'note'), { note: 'a' }));
    render(<OfflineBanner />);
    act(() => setOnLine(false));
    expect(screen.getByRole('status')).toHaveTextContent("You're offline — showing what's on this device (1 change waiting to sync)");
  });

  // OFFLINE-BANNER-1 (Ross 10-18, Fold8): a cold launch's first probe may time out on a server that is fine
  describe('a cold launch', () => {
    const down = () => ({ kind: 'throw' as const, error: new ConnectError('down', Code.Unavailable) });
    const text = () => screen.queryByRole('status')?.textContent ?? null;

    it("says Connecting\u2026 after the first failed probe, not 'can't reach the server' or 'offline'; the retry that reaches it takes the banner away", async () => {
      const r = await localRig({ deps: { coldRetry: true } });
      r.server.fault('status', down());
      const { container } = render(<OfflineBanner />);
      // every text the banner takes, from the first pass to the retry's end
      const shown: (string | null)[] = [];
      const stop = r.engine.state.subscribe(() => queueMicrotask(() => shown.push(text())));
      await r.engine.trigger('start');
      expect(r.engine.state.value.reachability).toBe('connecting');
      expect(text()).toBe('Connecting\u2026');
      expect(container.querySelector('.offline-banner')).toHaveClass('offline-banner--connecting');
      act(() => r.timers.fireAll());
      await vi.waitFor(() => expect(r.engine.state.value.reachability).toBe('reachable'));
      expect(container.querySelector('.offline-banner')).toBeNull();
      await Promise.resolve();
      stop();
      expect(shown.filter((t) => t !== null && /reach|offline/i.test(t))).toEqual([]);
      expect(COLD_RETRY_MS).toBeLessThan(3_000);
    });

    it('a sustained failure still shows the banner: the retry fails too, and it reads "Can\'t reach the server"', async () => {
      const r = await localRig({ deps: { coldRetry: true } });
      r.server.fault('status', down(), down());
      render(<OfflineBanner />);
      await r.engine.trigger('start');
      expect(text()).toBe('Connecting\u2026');
      act(() => r.timers.fireAll());
      await vi.waitFor(() => expect(r.engine.state.value.reachability).toBe('unreachable'));
      expect(text()).toBe("Can't reach the server \u2014 showing what's on this device");
    });

    it('when the browser says offline, that is said, whatever the engine is doing', async () => {
      const r = await localRig({ deps: { coldRetry: true } });
      r.server.fault('status', down());
      render(<OfflineBanner />);
      await r.engine.trigger('start');
      expect(r.engine.state.value.reachability).toBe('connecting');
      act(() => setOnLine(false));
      expect(text()).toBe("You're offline \u2014 showing what's on this device");
    });

    it('while Connecting\u2026 what waits is still counted', async () => {
      const r = await localRig({ deps: { coldRetry: true } });
      await r.engine.write((s) => s.writeFacet(ufFacetKey(headOf(0), 'note'), { note: 'a' }));
      r.server.fault('status', down());
      render(<OfflineBanner />);
      await r.engine.trigger('manual');
      expect(text()).toBe('Connecting\u2026 (1 change waiting to sync)');
    });
  });

  // OFFLINE-O7 (the 12-07 recording): back on the network, the strip stayed up. The browser never said offline, so the
  // way back is a request answered elsewhere (a hint), or the online event.
  describe('the way back', () => {
    const down = () => ({ kind: 'throw' as const, error: new ConnectError('down', Code.Unavailable) });

    it('a request answered elsewhere takes the strip away without any user action, the edits kept and then sent', async () => {
      const r = await localRig({ deps: { hints: reachHints } });
      r.server.fault('status', down(), down(), down());
      await r.engine.write((s) => s.writeFacet(ufFacetKey(headOf(0), 'note'), { note: 'kept' }));
      for (let i = 0; i < 3; i++) await r.engine.trigger('retry');
      const { container } = render(<OfflineBanner />);
      expect(screen.getByRole('status')).toHaveTextContent("Can't reach the server — showing what's on this device (1 change waiting to sync)");
      act(() => networkHint());
      await vi.waitFor(() => expect(container.querySelector('.offline-banner')).toBeNull());
      expect(r.engine.state.value).toMatchObject({ reachability: 'reachable', pending: 0 });
      r.engine.stop();
    });

  });

  // OFFLINE-O7 fix round 1. B1: a reconnect is never slower than before this unit: once the server has answered (or the
  // browser, with no session, says online again) the strip goes at once. B2: the 5-s steadiness only holds a strip back
  // from APPEARING again, or from switching wording, within STEADY_MS of the last change.
  describe('steady, never slow (B1, B2)', () => {
    const down = () => ({ kind: 'throw' as const, error: new ConnectError('down', Code.Unavailable) });
    const fake = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
    afterEach(() => vi.useRealTimers());

    // the challenger's probe P1 (CHAL.md B1), as it was written
    it('back online after 60 s offline, the probe answering at once: the strip is gone within 1 s', async () => {
      const r = await localRig();
      await r.engine.trigger('manual');
      expect(r.engine.state.value.reachability).toBe('reachable');
      fake();
      const { container } = render(<OfflineBanner />);
      const text = () => container.querySelector('.offline-banner')?.textContent ?? null;
      r.server.fault('status', down());
      act(() => setOnLine(false));
      await act(async () => void (await r.engine.trigger('offline')));
      expect(r.engine.state.value.reachability).toBe('unreachable');
      act(() => void vi.advanceTimersByTime(60_000));
      expect(text()).toContain("You're offline");
      act(() => setOnLine(true));
      const seen: Array<string | null> = [text()];
      await act(async () => void (await r.engine.trigger('online')));
      expect(r.engine.state.value.reachability).toBe('reachable');
      seen.push(text());
      act(() => void vi.advanceTimersByTime(1_000));
      seen.push(text());
      expect(seen[1], 'the strip once the server answered').toBeNull();
      expect(seen[2], 'the strip 1 s after the server answered').toBeNull();
      r.engine.stop();
    });

    it("the online event's switch to the 'can't reach' wording starts no 5-s hold: the answer 1 s later takes the strip at once", async () => {
      const r = await localRig();
      await r.engine.trigger('manual');
      fake();
      const { container } = render(<OfflineBanner />);
      const text = () => container.querySelector('.offline-banner')?.textContent ?? null;
      r.server.fault('status', down(), down());
      act(() => setOnLine(false));
      await act(async () => void (await r.engine.trigger('offline')));
      act(() => void vi.advanceTimersByTime(60_000));
      // back on the network, but the first probe fails while the radio warms: the strip says it can't reach the server
      act(() => setOnLine(true));
      await act(async () => void (await r.engine.trigger('online')));
      expect(r.engine.state.value.reachability).toBe('unreachable');
      expect(text()).toContain("Can't reach the server");
      act(() => void vi.advanceTimersByTime(1_000));
      await act(async () => void (await r.engine.trigger('retry')));
      expect(r.engine.state.value.reachability).toBe('reachable');
      expect(text()).toBeNull();
      r.engine.stop();
    });

    it('a short drop: the server answering 1.3 s after the strip came takes it at once (no wait for the 5 s)', async () => {
      const r = await localRig();
      await r.engine.trigger('manual');
      fake();
      const { container } = render(<OfflineBanner />);
      const text = () => container.querySelector('.offline-banner')?.textContent ?? null;
      r.server.fault('status', down());
      act(() => setOnLine(false));
      await act(async () => void (await r.engine.trigger('offline')));
      expect(text()).toContain("You're offline");
      act(() => void vi.advanceTimersByTime(1_000));
      act(() => setOnLine(true));
      act(() => void vi.advanceTimersByTime(300));
      await act(async () => void (await r.engine.trigger('online')));
      expect(r.engine.state.value.reachability).toBe('reachable');
      expect(text()).toBeNull();
      r.engine.stop();
    });

    it('with no session (fixture mode, signed out), the browser back online 1 s after the strip came takes it at once', () => {
      fake();
      const { container } = render(<OfflineBanner />);
      act(() => setOnLine(false));
      expect(container.querySelector('.offline-banner')).not.toBeNull();
      act(() => void vi.advanceTimersByTime(1_000));
      act(() => setOnLine(true));
      expect(container.querySelector('.offline-banner')).toBeNull();
    });

    it('a network that drops and returns every second for 12 s: the strip appears at most once per 5 s, never within 5 s of going', () => {
      fake();
      const { container } = render(<OfflineBanner />);
      const strip = () => container.querySelector('.offline-banner') !== null;
      const changes: Array<[number, boolean]> = [];
      let last = strip();
      const note = (t: number) => {
        if (strip() !== last) {
          last = strip();
          changes.push([t, last]);
        }
      };
      for (let ms = 0; ms < 12_000; ms += 100) {
        if (ms % 1_000 === 0) act(() => setOnLine((ms / 1_000) % 2 === 1));
        note(ms);
        act(() => void vi.advanceTimersByTime(100));
      }
      act(() => setOnLine(true));
      note(12_000);
      expect(strip(), 'gone the moment the network is back for good').toBe(false);
      const shows = changes.filter(([, up]) => up).map(([t]) => t);
      const hides = changes.filter(([, up]) => !up).map(([t]) => t);
      expect(shows.length, 'it did show again during the flap (not vacuous)').toBeGreaterThanOrEqual(2);
      for (let i = 1; i < shows.length; i++) expect(shows[i]! - shows[i - 1]!, `show ${i} after the one before`).toBeGreaterThanOrEqual(5_000);
      for (const show of shows) for (const hide of hides) if (hide < show) expect(show - hide, `show at ${show} after the hide at ${hide}`).toBeGreaterThanOrEqual(5_000);
    });

    it('a drop 1 s after the strip went, that lasts, shows when the 5 s are up', () => {
      fake();
      const { container } = render(<OfflineBanner />);
      const strip = () => container.querySelector('.offline-banner') !== null;
      act(() => setOnLine(false));
      act(() => void vi.advanceTimersByTime(10_000));
      act(() => setOnLine(true));
      expect(strip()).toBe(false);
      act(() => void vi.advanceTimersByTime(1_000));
      act(() => setOnLine(false));
      act(() => void vi.advanceTimersByTime(3_999));
      expect(strip()).toBe(false);
      act(() => void vi.advanceTimersByTime(1));
      expect(strip()).toBe(true);
    });

    it("a switch of wording inside 5 s of the strip showing waits the rest of the 5 s (offline, then can't reach)", async () => {
      const r = await localRig();
      await r.engine.trigger('manual');
      fake();
      const { container } = render(<OfflineBanner />);
      const text = () => container.querySelector('.offline-banner')?.textContent ?? null;
      r.server.fault('status', down(), down());
      act(() => setOnLine(false));
      await act(async () => void (await r.engine.trigger('offline')));
      act(() => void vi.advanceTimersByTime(1_000));
      act(() => setOnLine(true));
      await act(async () => void (await r.engine.trigger('online')));
      expect(r.engine.state.value.reachability).toBe('unreachable');
      expect(text()).toContain("You're offline");
      act(() => void vi.advanceTimersByTime(3_999));
      expect(text()).toContain("You're offline");
      act(() => void vi.advanceTimersByTime(1));
      expect(text()).toContain("Can't reach the server");
      r.engine.stop();
    });
  });

  // S2 (fix round 1): one strip. The grey sync line and this strip, both mounted over the same unreachable session, say
  // "can't reach" once between them.
  it("says 'can't reach the server' once with the sync line mounted beside it", async () => {
    const r = await localRig();
    r.server.fault('status', { kind: 'throw', error: new ConnectError('down', Code.Unavailable) });
    await r.engine.write((s) => s.writeFacet(ufFacetKey(headOf(0), 'note'), { note: 'a' }));
    await r.engine.trigger('manual');
    expect(r.engine.state.value.reachability).toBe('unreachable');
    const { container } = render(
      <>
        <OfflineBanner />
        <SyncStatusLine state={r.engine.state} onDismissRejected={() => undefined} />
      </>,
    );
    expect(screen.getAllByText(/can.t reach/i)).toHaveLength(1);
    expect(container.querySelectorAll('[role="status"]')).toHaveLength(1);
  });
});
