// SC-MOBILE-PREFS PR-2: the theme, the case look and the recent searches on the account.
// Read rule: the account's value when the key has any event (a DELETE is the app default), else the device's legacy
// value, so nothing looks lost before the one-time push (PR-4). Writes go through store.writeFacet (PR-1's coalescing and
// hold). A2 theme, A3 case look, A4 recents, F1 offline and the stale-tab guard, F2 two devices, M2 the owner check,
// M6 sanitising. Every search term here is synthetic.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signal } from '@preact/signals';
import { Code, ConnectError } from '@connectrpc/connect';
import type { AuthStatus } from '../../auth/statusGate';
import { PREF_HOLD_MS } from '../../storage/userStore';
import { theme } from '../../stores/theme';
import { CASE_PREFS_KEY, DEFAULT_CASE_PREFS, readCasePrefs } from '../../components/display/casePrefs';
import { RECENT_SEARCHES_KEY } from '../recentSearches';
import { localSession, type LocalSession } from '../session';
import { ACCOUNT_EPOCH_KEY } from '../accountWrites';
import { FakeCoordinator } from '../../sync/__tests__/fakeCoordinator';
import { FakeClock, OTHER_DEVICE } from '../../sync/__tests__/harness';
import { rig, type Rig } from '../../sync/__tests__/engineSupport';
import { act, renderHook } from '@testing-library/preact';
import { useCasePrefs } from '../../components/display/useCasePrefs';
import { useSearch } from '../../hooks/useSearch';
import { queryWrapper } from './localHarness';
import { accountPrefs, clearRecents, recentSearches, saveRecent, setThemePref, startAccountPrefs, writeLook } from '../accountPrefs';
import { SYNCED_LOOK_KEYS } from '../prefsMap';

let stop: (() => void) | undefined;
let current = true;

function publish(r: Rig, sub = 'user-a', status: AuthStatus = 'signed-in'): LocalSession {
  const session = {
    engine: r.engine,
    status: signal<AuthStatus>(status),
    sub: () => sub,
    current: () => current,
    signIn: vi.fn(),
    signOut: vi.fn(),
    clients: {} as LocalSession['clients'],
  } as LocalSession;
  localSession.value = session;
  return session;
}

/** A device signed in to the account on `server`, its prefs loaded. */
async function device(server: FakeCoordinator, clock: FakeClock, deviceId?: string): Promise<Rig> {
  const r = await rig({ server, clock, ...(deviceId === undefined ? {} : { device: deviceId }) });
  publish(r);
  await vi.waitFor(() => expect(accountPrefs.value).toBeDefined());
  return r;
}

const pushedKeys = (server: FakeCoordinator) =>
  server.calls.filter((c) => c.rpc === 'push').flatMap((c) => (c.request as { events: { facetKey: string }[] }).events.map((e) => e.facetKey));

beforeEach(() => {
  localStorage.clear();
  current = true;
  theme.value = 'dark';
  stop = startAccountPrefs();
});

afterEach(() => {
  stop?.();
  localSession.value = undefined;
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('A2 theme on the account', () => {
  it('set on device X, shown on device Y after its pull; the cache follows', async () => {
    const clock = new FakeClock();
    const server = new FakeCoordinator(clock.wall);
    const x = await device(server, clock);
    setThemePref('light');
    expect(theme.value).toBe('light');
    await vi.waitFor(async () => expect((await x.store.getFacet('pref/theme'))?.value?.op).toBe('upsert'));
    await x.engine.trigger('manual');
    expect(pushedKeys(server)).toEqual(['pref/theme']);
    x.engine.stop();

    theme.value = 'dark';
    localStorage.setItem('fc-theme', 'dark');
    const y = await device(server, clock, OTHER_DEVICE);
    await y.engine.trigger('manual');
    await vi.waitFor(() => expect(theme.value).toBe('light'));
    expect(localStorage.getItem('fc-theme')).toBe('light');
    y.engine.stop();
  });

  it('"system" is stored as system, resolved per device', async () => {
    const r = await device(new FakeCoordinator(Date.now()), new FakeClock());
    setThemePref('system');
    await vi.waitFor(async () => expect(JSON.parse((await r.store.getFacet('pref/theme'))!.value!.payload).theme).toBe('system'));
    expect(theme.value).toBe('system');
    r.engine.stop();
  });

  it('an account DELETE is the app default (dark)', async () => {
    const r = await device(new FakeCoordinator(Date.now()), new FakeClock());
    theme.value = 'light';
    await r.engine.write((s) => s.writeFacet('pref/theme', null));
    await vi.waitFor(() => expect(theme.value).toBe('dark'));
    r.engine.stop();
  });

  it('pre-paint uses the cache; with no account event the device value stays; an account value replaces it', async () => {
    theme.value = 'light';
    const r = await device(new FakeCoordinator(Date.now()), new FakeClock());
    expect(accountPrefs.value!.theme).toBeUndefined();
    expect(theme.value).toBe('light');
    await r.engine.write((s) => s.writeFacet('pref/theme', { theme: 'system' }));
    await vi.waitFor(() => expect(theme.value).toBe('system'));
    r.engine.stop();
  });

  it('signed out: the theme is the device\'s and nothing is written to any store', () => {
    setThemePref('light');
    expect(theme.value).toBe('light');
    expect(accountPrefs.value).toBeUndefined();
  });
});

describe('A3 case look on the account', () => {
  it('the 7 synced fields round-trip, ceiling and clearance through tenths, the hex lowercased', async () => {
    const r = await device(new FakeCoordinator(Date.now()), new FakeClock());
    writeLook({ ...DEFAULT_CASE_PREFS, pattern: 'ikea-detolf', ceilingMm: 2743.2, clearanceMm: 12.7, wall: 'custom', wallCustom: '#1F3A5C', arrange: 'name', showEstimated: true }, ['pattern', 'ceilingMm', 'clearanceMm', 'wall', 'wallCustom', 'arrange', 'showEstimated']);
    await vi.waitFor(async () => expect((await r.store.getFacet('pref/case'))?.value).not.toBeNull());
    const sent = JSON.parse((await r.store.getFacet('pref/case'))!.value!.payload);
    expect(sent).toMatchObject({ pattern: 'ikea-detolf', ceiling_tenths_mm: 27432, clearance_tenths_mm: 127, wall: 'custom', wall_custom: '#1f3a5c', arrange: 'name', show_estimated: true });
    await vi.waitFor(() => expect(accountPrefs.value!.look?.value).toMatchObject({ pattern: 'ikea-detolf', ceilingMm: 2743.2, clearanceMm: 12.7, wallCustom: '#1f3a5c' }));
    r.engine.stop();
  });

  it('tabOrder and misfitsDismissed never leave the device: changing only them sends nothing', async () => {
    const r = await device(new FakeCoordinator(Date.now()), new FakeClock());
    writeLook({ ...DEFAULT_CASE_PREFS, tabOrder: ['refine', 'info', 'view'], misfitsDismissed: ['x'] }, ['tabOrder', 'misfitsDismissed'] as never);
    expect(await r.store.listOutbox()).toEqual([]);
    expect(readCasePrefs().tabOrder).toEqual(['refine', 'info', 'view']);
    writeLook({ ...DEFAULT_CASE_PREFS, showEstimated: true }, ['showEstimated']);
    await vi.waitFor(async () => expect(await r.store.listOutbox()).toHaveLength(1));
    expect(Object.keys(JSON.parse((await r.store.listOutbox())[0].payload))).not.toContain('tabOrder');
    r.engine.stop();
  });

  it('NAV-1218-W: furthestMm never leaves the device: changing only it sends nothing, and a synced write carries no trace of it', async () => {
    const r = await device(new FakeCoordinator(Date.now()), new FakeClock());
    expect(SYNCED_LOOK_KEYS as readonly string[]).not.toContain('furthestMm');
    const shown = accountPrefs.value;
    writeLook({ ...DEFAULT_CASE_PREFS, furthestMm: 1750 }, ['furthestMm']);
    // The account record is not rewritten (writeThrough swaps it synchronously), and the outbox is flushed before it is
    // read: a later write to another facet lands after any earlier one, so a case event would show beside the theme's.
    expect(accountPrefs.value).toBe(shown);
    setThemePref('light');
    await vi.waitFor(async () => expect((await r.store.listOutbox()).map((e) => e.facet_key)).toContain('pref/theme'));
    expect((await r.store.listOutbox()).map((e) => e.facet_key)).toEqual(['pref/theme']);
    expect(readCasePrefs().furthestMm).toBe(1750);
    writeLook({ ...DEFAULT_CASE_PREFS, furthestMm: 2000, ceilingMm: 2743.2 }, ['furthestMm', 'ceilingMm']);
    await vi.waitFor(async () => expect((await r.store.listOutbox()).map((e) => e.facet_key)).toContain('pref/case'));
    const payload = (await r.store.listOutbox()).find((e) => e.facet_key === 'pref/case')!.payload;
    expect(payload).not.toMatch(/furthest/i);
    expect(payload).not.toContain('2000');
    r.engine.stop();
  });

  it('a colour-picker drag (40 input steps) sends one event', async () => {
    const r = await device(new FakeCoordinator(Date.now()), new FakeClock());
    for (let i = 0; i < 40; i++) writeLook({ ...DEFAULT_CASE_PREFS, wall: 'custom', wallCustom: `#0000${i.toString(16).padStart(2, '0')}` }, ['wall', 'wallCustom']);
    await vi.waitFor(async () => expect(JSON.parse((await r.store.listOutbox())[0]?.payload ?? '{}').wall_custom).toBe('#000027'));
    expect(await r.store.listOutbox()).toHaveLength(1);
    r.clock.advance(PREF_HOLD_MS);
    await r.engine.trigger('manual');
    expect(pushedKeys(r.server)).toEqual(['pref/case']);
    r.engine.stop();
  });

  it('an unknown id from another client shows the default and is carried unchanged when this client rewrites the look', async () => {
    const r = await device(new FakeCoordinator(Date.now()), new FakeClock());
    const inbound = { pattern: 'vitrine-2027', ceiling_tenths_mm: 24384, clearance_tenths_mm: 254, wall: 'slate-blue', wall_custom: '#d8d2c4', arrange: 'maker-name', show_estimated: false };
    await r.engine.write((s) => s.writeFacet('pref/case', inbound));
    await vi.waitFor(() => expect(accountPrefs.value!.look?.raw?.pattern).toBe('vitrine-2027'));
    expect(accountPrefs.value!.look!.value.pattern).toBe(DEFAULT_CASE_PREFS.pattern);
    writeLook({ ...DEFAULT_CASE_PREFS, showEstimated: true }, ['showEstimated']);
    await vi.waitFor(async () => expect(JSON.parse((await r.store.getFacet('pref/case'))!.value!.payload).show_estimated).toBe(true));
    expect(JSON.parse((await r.store.getFacet('pref/case'))!.value!.payload)).toMatchObject({ pattern: 'vitrine-2027', wall: 'slate-blue', arrange: 'maker-name' });
    r.engine.stop();
  });

  it('the account look is mirrored into the device cache in the same format (an old tab keeps working)', async () => {
    const r = await device(new FakeCoordinator(Date.now()), new FakeClock());
    localStorage.setItem(CASE_PREFS_KEY, JSON.stringify({ ...DEFAULT_CASE_PREFS, tabOrder: ['info', 'view', 'refine'] }));
    await r.engine.write((s) => s.writeFacet('pref/case', { pattern: 'ikea-detolf', ceiling_tenths_mm: 24384, clearance_tenths_mm: 254, wall: 'white', wall_custom: '#d8d2c4', arrange: 'name', show_estimated: false }));
    await vi.waitFor(() => expect(readCasePrefs().pattern).toBe('ikea-detolf'));
    expect(readCasePrefs()).toMatchObject({ wall: 'white', arrange: 'name', tabOrder: ['info', 'view', 'refine'] });
    r.engine.stop();
  });

  it('a rewrite that changes nothing on the account sends nothing', async () => {
    const r = await device(new FakeCoordinator(Date.now()), new FakeClock());
    writeLook({ ...DEFAULT_CASE_PREFS, arrange: 'name' }, ['arrange']);
    await vi.waitFor(async () => expect(await r.store.listOutbox()).toHaveLength(1));
    await vi.waitFor(() => expect(accountPrefs.value!.look).toBeDefined());
    const before = (await r.store.listOutbox())[0].edit_version;
    writeLook({ ...DEFAULT_CASE_PREFS, arrange: 'name' }, ['arrange']);
    await new Promise((res) => setTimeout(res, 20));
    expect((await r.store.listOutbox())[0].edit_version).toBe(before);
    r.engine.stop();
  });
});

describe('A4 recents on the account', () => {
  it('sanitised to the contract, newest first, case-insensitive dedupe keeping the newer, at most 10', async () => {
    const r = await device(new FakeCoordinator(Date.now()), new FakeClock());
    for (let i = 0; i < 12; i++) saveRecent(`synthetic ${i}`);
    saveRecent('  SYNTHETIC 11  ');
    await vi.waitFor(async () => expect(JSON.parse((await r.store.getFacet('pref/recents'))!.value!.payload).searches[0]).toBe('SYNTHETIC 11'));
    const searches = JSON.parse((await r.store.getFacet('pref/recents'))!.value!.payload).searches as string[];
    expect(searches).toHaveLength(10);
    expect(searches.slice(0, 3)).toEqual(['SYNTHETIC 11', 'synthetic 10', 'synthetic 9']);
    expect(recentSearches()).toEqual(searches);
    r.engine.stop();
  });

  it('M6: a search with a tab inside is left out, and the write never fails', async () => {
    const r = await device(new FakeCoordinator(Date.now()), new FakeClock());
    saveRecent('synthetic one');
    expect(() => saveRecent('synthetic\ttwo')).not.toThrow();
    saveRecent('synthetic three');
    await vi.waitFor(async () => expect(JSON.parse((await r.store.getFacet('pref/recents'))!.value!.payload).searches).toEqual(['synthetic three', 'synthetic one']));
    expect(recentSearches()).toEqual(['synthetic three', 'synthetic one']);
    r.engine.stop();
  });

  it('clearing is a DELETE, never an empty list', async () => {
    const r = await device(new FakeCoordinator(Date.now()), new FakeClock());
    saveRecent('synthetic one');
    clearRecents();
    expect(recentSearches()).toEqual([]);
    await vi.waitFor(async () => expect((await r.store.getFacet('pref/recents'))?.value?.op).toBe('delete'));
    expect((await r.store.listOutbox()).map((e) => [e.op, e.payload])).toEqual([['delete', '']]);
    r.engine.stop();
  });

  it('F8: re-running the newest search writes nothing', async () => {
    const r = await device(new FakeCoordinator(Date.now()), new FakeClock());
    saveRecent('synthetic one');
    await vi.waitFor(async () => expect(await r.store.listOutbox()).toHaveLength(1));
    const v = (await r.store.listOutbox())[0].edit_version;
    saveRecent('synthetic one');
    saveRecent(' synthetic one ');
    await new Promise((res) => setTimeout(res, 20));
    expect((await r.store.listOutbox())[0].edit_version).toBe(v);
    r.engine.stop();
  });

  it('with no account event the device\'s legacy list shows, and the first search keeps it', async () => {
    localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(['synthetic legacy', 7]));
    const r = await device(new FakeCoordinator(Date.now()), new FakeClock());
    expect(recentSearches()).toEqual(['synthetic legacy']);
    saveRecent('synthetic new');
    await vi.waitFor(async () => expect(JSON.parse((await r.store.getFacet('pref/recents'))?.value?.payload ?? '{}').searches).toEqual(['synthetic new', 'synthetic legacy']));
    r.engine.stop();
  });

  it('signed out: the legacy list in localStorage, as before, read safely', () => {
    localStorage.setItem(RECENT_SEARCHES_KEY, '{"not":"a list"}');
    expect(recentSearches()).toEqual([]);
    saveRecent('synthetic out');
    expect(JSON.parse(localStorage.getItem(RECENT_SEARCHES_KEY)!)).toEqual(['synthetic out']);
    clearRecents();
    expect(localStorage.getItem(RECENT_SEARCHES_KEY)).toBeNull();
  });

  it('never logged: no console call carries a search, and the recents modules call no logger', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    const r = await device(new FakeCoordinator(Date.now()), new FakeClock());
    r.server.fault('push', { kind: 'throw', error: new ConnectError('boom synthetic-never-logged', Code.Internal) });
    saveRecent('synthetic-never-logged');
    saveRecent('synthetic\tbad-never-logged');
    r.clock.advance(PREF_HOLD_MS);
    await r.engine.trigger('manual');
    clearRecents();
    for (const spy of spies) for (const call of spy.mock.calls) expect(JSON.stringify(call)).not.toMatch(/synthetic(-|\\t)?\w*never-logged/);
    r.engine.stop();
    for (const file of ['src/local/accountPrefs.ts', 'src/local/prefsMap.ts', 'src/storage/accountRecents.ts', 'src/hooks/useSearch.ts']) {
      expect(fs.readFileSync(path.resolve(file), 'utf8'), file).not.toMatch(/console\.|\blogger\b/);
    }
  });
});

describe('F1 offline, and a stale tab', () => {
  it('searches offline land locally, coalesce, and go once on reconnect', async () => {
    const clock = new FakeClock();
    const server = new FakeCoordinator(clock.wall);
    const r = await device(server, clock);
    server.fault('status', ...Array.from({ length: 30 }, () => ({ kind: 'throw' as const, error: new ConnectError('down', Code.Unavailable) })));
    for (let i = 0; i < 20; i++) {
      saveRecent(`synthetic ${i}`);
      await vi.waitFor(async () => expect(JSON.parse((await r.store.listOutbox())[0]?.payload ?? '{"searches":[]}').searches[0]).toBe(`synthetic ${i}`));
      await r.engine.trigger('write');
    }
    expect(pushedKeys(server)).toEqual([]);
    expect(await r.store.listOutbox()).toHaveLength(1);
    server.calls.length = 0;
    (server as unknown as { faults: Map<string, unknown[]> }).faults.clear();
    clock.advance(PREF_HOLD_MS);
    await r.engine.trigger('online');
    expect(pushedKeys(server)).toEqual(['pref/recents']);
    r.engine.stop();
  });

  it('a stale tab (another page moved the account epoch) writes nothing to the store', async () => {
    const r = await device(new FakeCoordinator(Date.now()), new FakeClock());
    current = false;
    localStorage.setItem(ACCOUNT_EPOCH_KEY, '99');
    saveRecent('synthetic stale');
    setThemePref('light');
    writeLook({ ...DEFAULT_CASE_PREFS, arrange: 'name' }, ['arrange']);
    await new Promise((res) => setTimeout(res, 20));
    expect(await r.store.listOutbox()).toEqual([]);
    expect(recentSearches()).not.toContain('synthetic stale');
    r.engine.stop();
  });
});

describe('M2 the owner check: one account never shows another\'s values', () => {
  it('a load that finishes after the account changed is dropped', async () => {
    const r = await device(new FakeCoordinator(Date.now()), new FakeClock());
    await r.engine.write((s) => s.writeFacet('pref/recents', { searches: ['synthetic of a'] }));
    await vi.waitFor(() => expect(recentSearches()).toEqual(['synthetic of a']));
    // a slow read of A's store while B signs in on this page
    let release = () => {};
    const gate = new Promise<void>((res) => (release = res));
    const read = r.engine.read.bind(r.engine);
    vi.spyOn(r.engine, 'read').mockImplementation(async (fn) => {
      const out = await read(fn);
      await gate;
      return out;
    });
    const a = localSession.value!;
    const b = { ...a, sub: () => 'user-b', status: signal<AuthStatus>('signed-in') } as LocalSession;
    await r.engine.trigger('manual');
    localSession.value = b;
    release();
    await new Promise((res) => setTimeout(res, 30));
    expect(recentSearches()).not.toContain('synthetic of a');
    r.engine.stop();
  });

  it('signed out (or loading), no account value is shown: recents hidden, theme and look stay', async () => {
    const r = await device(new FakeCoordinator(Date.now()), new FakeClock());
    await r.engine.write((s) => s.writeFacet('pref/recents', { searches: ['synthetic of a'] }));
    setThemePref('light');
    await vi.waitFor(() => expect(recentSearches()).toEqual(['synthetic of a']));
    publish(r, 'user-a', 'signed-out');
    await vi.waitFor(() => expect(accountPrefs.value).toBeUndefined());
    expect(recentSearches()).toEqual([]);
    expect(theme.value).toBe('light');
    r.engine.stop();
  });
});

describe('the screens\' hooks', () => {
  it('useCasePrefs shows the account look over the device record, and its setter writes the account', async () => {
    localStorage.setItem(CASE_PREFS_KEY, JSON.stringify({ ...DEFAULT_CASE_PREFS, tabOrder: ['info', 'view', 'refine'] }));
    const r = await device(new FakeCoordinator(Date.now()), new FakeClock());
    await r.engine.write((s) => s.writeFacet('pref/case', { pattern: 'ikea-detolf', ceiling_tenths_mm: 24384, clearance_tenths_mm: 254, wall: 'white', wall_custom: '#d8d2c4', arrange: 'name', show_estimated: false }));
    const { result } = renderHook(() => useCasePrefs());
    await vi.waitFor(() => expect(result.current[0]).toMatchObject({ pattern: 'ikea-detolf', wall: 'white', tabOrder: ['info', 'view', 'refine'] }));
    act(() => result.current[1]({ arrange: 'date-added' }));
    await vi.waitFor(async () => expect(JSON.parse((await r.store.getFacet('pref/case'))!.value!.payload).arrange).toBe('date-added'));
    expect(result.current[0]).toMatchObject({ pattern: 'ikea-detolf', arrange: 'date-added' });
    act(() => result.current[1]({ tabOrder: ['view', 'info', 'refine'] }));
    expect(readCasePrefs().tabOrder).toEqual(['view', 'info', 'refine']);
    r.engine.stop();
  });

  it('useSearch reads, saves and clears the account\'s searches', async () => {
    const r = await device(new FakeCoordinator(Date.now()), new FakeClock());
    const { result } = renderHook(() => useSearch(), { wrapper: queryWrapper() });
    act(() => result.current.saveRecentSearch('synthetic hook'));
    expect(result.current.getRecentSearches()).toEqual(['synthetic hook']);
    act(() => result.current.clearRecentSearches());
    expect(result.current.getRecentSearches()).toEqual([]);
    r.engine.stop();
  });
});

describe('the device cache', () => {
  it('loads once per engine change, and stops when stopped', async () => {
    const r = await device(new FakeCoordinator(Date.now()), new FakeClock());
    stop!();
    stop = undefined;
    const before = accountPrefs.value;
    await r.engine.write((s) => s.writeFacet('pref/theme', { theme: 'light' }));
    await new Promise((res) => setTimeout(res, 20));
    expect(accountPrefs.value).toBe(before);
    r.engine.stop();
  });

  it('a read that fails leaves the values as they were', async () => {
    const r = await device(new FakeCoordinator(Date.now()), new FakeClock());
    const before = accountPrefs.value;
    vi.spyOn(r.engine, 'read').mockRejectedValue(new Error('closed'));
    await r.engine.trigger('manual');
    await new Promise((res) => setTimeout(res, 20));
    expect(accountPrefs.value).toBe(before);
    r.engine.stop();
  });
});
