// SC-MOBILE-PREFS PR-2 (d): the device's values mapped to the contract's and back.
// F7: legacy and malformed values never throw and are never pushed as they are: each is mapped, clamped or dropped per
// field, and an inbound id this client does not know shows the default and is carried unchanged on a rewrite.
// F8: a write that would not change the list is skipped. Every search term here is synthetic.
import { describe, expect, it } from 'vitest';
import { buildPayload, readPayload } from '../../sync/payload';
import { DEFAULT_CASE_PREFS } from '../../components/display/casePrefs';
import { CLEARANCE_MAX_MM } from '../../components/display/cabinetProfile';
import { addRecent, lookFromPayload, lookPayload, readTheme, recentsFromPayload, sanitizeRecents, themeOf, MAX_RECENTS } from '../prefsMap';

const AT = new Date(Date.UTC(2026, 11, 6, 12));
const accepted = (family: 'pref/case' | 'pref/recents' | 'pref/theme', fields: Record<string, unknown>) =>
  readPayload(family, buildPayload(family, fields, AT, 'UTC')) !== undefined;

describe('F7 theme', () => {
  it.each([
    ['dark', 'dark'],
    ['light', 'light'],
    ['system', 'system'],
    ['blue', undefined],
    [null, undefined],
    [7, undefined],
  ])('reads %j as %j', (raw, want) => {
    expect(readTheme(raw)).toBe(want);
  });

  it('reads an account payload, its DELETE as the default, and an unreadable one as the default', () => {
    expect(themeOf({ op: 'upsert', payload: JSON.stringify({ theme: 'light', edited_at: '2026-12-06T06:00:00-06:00', tz: 'UTC' }) })).toBe('light');
    expect(themeOf({ op: 'delete', payload: '' })).toBe('dark');
    expect(themeOf({ op: 'upsert', payload: JSON.stringify({ theme: 'sepia' }) })).toBe('dark');
  });
});

describe('F7 case look: mapped, clamped or dropped per field', () => {
  it('maps the default look to the contract and back', () => {
    const fields = lookPayload(DEFAULT_CASE_PREFS);
    expect(fields).toEqual({
      pattern: 'ikea-klingsbo',
      ceiling_tenths_mm: 24384,
      clearance_tenths_mm: 254,
      wall: 'cream',
      wall_custom: '#d8d2c4',
      arrange: 'series-scale-name',
      show_estimated: false,
    });
    expect(accepted('pref/case', fields)).toBe(true);
    const back = lookFromPayload(fields);
    expect(back).toEqual({
      pattern: DEFAULT_CASE_PREFS.pattern,
      ceilingMm: DEFAULT_CASE_PREFS.ceilingMm,
      clearanceMm: DEFAULT_CASE_PREFS.clearanceMm,
      wall: DEFAULT_CASE_PREFS.wall,
      wallCustom: DEFAULT_CASE_PREFS.wallCustom,
      arrange: DEFAULT_CASE_PREFS.arrange,
      showEstimated: false,
    });
  });

  it.each([
    ['a ceiling of 0', { ceilingMm: 0 }, { ceiling_tenths_mm: 24384 }],
    ['a ceiling of 20 m', { ceilingMm: 20_000 }, { ceiling_tenths_mm: 100_000 }],
    ['a ceiling of NaN', { ceilingMm: Number.NaN }, { ceiling_tenths_mm: 24384 }],
    ['a ceiling of 0.04 mm', { ceilingMm: 0.04 }, { ceiling_tenths_mm: 1 }],
    ['a negative clearance', { clearanceMm: -3 }, { clearance_tenths_mm: 0 }],
    ['a clearance of 2 m', { clearanceMm: 2000 }, { clearance_tenths_mm: 10_000 }],
    ['a clearance of Infinity', { clearanceMm: Number.POSITIVE_INFINITY }, { clearance_tenths_mm: 254 }],
    ['an uppercase hex colour', { wallCustom: '#1F3A5C' }, { wall_custom: '#1f3a5c' }],
    ['a hex colour that is not one', { wallCustom: 'red' }, { wall_custom: '#d8d2c4' }],
    ['an unknown pattern of a bad shape', { pattern: 'Not An Id!' }, { pattern: 'ikea-klingsbo' }],
    ['an unknown wall', { wall: 'Purple' as never }, { wall: 'cream' }],
    ['an unknown order', { arrange: '' as never }, { arrange: 'series-scale-name' }],
  ])('%s', (_name, patch, want) => {
    const fields = lookPayload({ ...DEFAULT_CASE_PREFS, ...patch });
    expect(fields).toMatchObject(want);
    expect(accepted('pref/case', fields)).toBe(true);
  });

  it('rounds the mm to whole tenths (8 ft is 24384)', () => {
    expect(lookPayload({ ...DEFAULT_CASE_PREFS, ceilingMm: 2438.44, clearanceMm: 6.35 })).toMatchObject({ ceiling_tenths_mm: 24384, clearance_tenths_mm: 64 });
  });

  it('reads tenths back to mm, clamping the clearance to what the case supports', () => {
    const look = lookFromPayload({ ...lookPayload(DEFAULT_CASE_PREFS), ceiling_tenths_mm: 27432, clearance_tenths_mm: 10_000 });
    expect(look.ceilingMm).toBe(2743.2);
    expect(look.clearanceMm).toBe(CLEARANCE_MAX_MM);
  });

  it('shows the default for an inbound id it does not know, and carries the id unchanged when another field is rewritten', () => {
    const inbound = { pattern: 'vitrine-2027', ceiling_tenths_mm: 24384, clearance_tenths_mm: 254, wall: 'slate-blue', wall_custom: '#d8d2c4', arrange: 'maker-name', show_estimated: false };
    const look = lookFromPayload(inbound);
    expect(look).toMatchObject({ pattern: DEFAULT_CASE_PREFS.pattern, wall: DEFAULT_CASE_PREFS.wall, arrange: DEFAULT_CASE_PREFS.arrange });
    // the user turns the estimates outline on: only that field is the device's; the rest is carried
    const rewritten = lookPayload({ ...DEFAULT_CASE_PREFS, ...look, showEstimated: true }, { base: inbound, changed: ['showEstimated'] });
    expect(rewritten).toEqual({ ...inbound, show_estimated: true });
    expect(accepted('pref/case', rewritten)).toBe(true);
  });

  it('a malformed base field is never carried: the device\'s value goes instead', () => {
    const base = { pattern: 'NOT VALID', ceiling_tenths_mm: 'tall', clearance_tenths_mm: -1, wall: 3, wall_custom: '#ZZZZZZ', arrange: null, show_estimated: 'yes' };
    const fields = lookPayload(DEFAULT_CASE_PREFS, { base, changed: [] });
    expect(fields).toEqual(lookPayload(DEFAULT_CASE_PREFS));
  });

  it('reads garbage as the default look, field by field', () => {
    expect(lookFromPayload(undefined)).toEqual(lookFromPayload(lookPayload(DEFAULT_CASE_PREFS)));
    expect(lookFromPayload({ ceiling_tenths_mm: 0, clearance_tenths_mm: 'x', show_estimated: 1 })).toMatchObject({
      ceilingMm: DEFAULT_CASE_PREFS.ceilingMm,
      clearanceMm: DEFAULT_CASE_PREFS.clearanceMm,
      showEstimated: false,
    });
  });
});

describe('F7 recents: sanitised to the contract', () => {
  const s = (n: number) => `synthetic ${n}`;

  it.each([
    ['trims each search', ['  synthetic a  '], ['synthetic a']],
    ['drops an empty or white-space search', ['', '   ', '　', 'synthetic a'], ['synthetic a']],
    ['drops a search with a tab inside', ['synthetic\ta', 'synthetic b'], ['synthetic b']],
    ['drops a search with a NUL', ['synthetic\u0000a', 'synthetic b'], ['synthetic b']],
    ['drops a search with a line break', ['synthetic\na'], []],
    ['drops a lone surrogate', ['a\udc00b', 'synthetic b'], ['synthetic b']],
    ['drops a search of 201 characters and keeps one of 200', ['x'.repeat(201), 'y'.repeat(200)], ['y'.repeat(200)]],
    ['drops a 300-character search', ['z'.repeat(300)], []],
    ['keeps the newer of two that differ only in case', ['Synthetic A', 'synthetic a', 'SYNTHETIC A'], ['Synthetic A']],
    ['drops non-strings', [3, null, { a: 1 }, 'synthetic a'], ['synthetic a']],
    ['keeps at most ten, the newest first', Array.from({ length: 12 }, (_, i) => s(i)), Array.from({ length: 10 }, (_, i) => s(i))],
  ])('%s', (_name, raw, want) => {
    const out = sanitizeRecents(raw);
    expect(out).toEqual(want);
    if (out.length > 0) expect(accepted('pref/recents', { searches: out })).toBe(true);
  });

  it('reads a non-array value as no searches, never throws', () => {
    expect(sanitizeRecents('synthetic a')).toEqual([]);
    expect(sanitizeRecents({ searches: ['x'] })).toEqual([]);
    expect(sanitizeRecents(undefined)).toEqual([]);
    expect(MAX_RECENTS).toBe(10);
  });

  it('reads an account payload, its DELETE as none, and an unreadable one as none', () => {
    expect(recentsFromPayload({ op: 'upsert', payload: JSON.stringify({ searches: ['synthetic b', 'synthetic a'], edited_at: '2026-12-06T06:00:00-06:00', tz: 'UTC' }) })).toEqual(['synthetic b', 'synthetic a']);
    expect(recentsFromPayload({ op: 'delete', payload: '' })).toEqual([]);
    expect(recentsFromPayload({ op: 'upsert', payload: '["synthetic a"]' })).toEqual([]);
  });
});

describe('F8 a recents write only when the list changes', () => {
  it('puts a new search first, moving an older copy up (case-insensitive)', () => {
    expect(addRecent(['synthetic b', 'synthetic a'], 'Synthetic A')).toEqual(['Synthetic A', 'synthetic b']);
  });

  it('skips re-running the newest search (no write)', () => {
    expect(addRecent(['synthetic a', 'synthetic b'], 'synthetic a')).toBeNull();
    expect(addRecent(['synthetic a'], '  synthetic a ')).toBeNull();
  });

  it('skips a search the contract cannot hold, and never throws', () => {
    expect(addRecent(['synthetic a'], 'synthetic\tb')).toBeNull();
    expect(addRecent([], '   ')).toBeNull();
  });

  it('keeps ten, dropping the oldest', () => {
    const ten = Array.from({ length: 10 }, (_, i) => `synthetic ${i}`);
    expect(addRecent(ten, 'synthetic new')).toEqual(['synthetic new', ...ten.slice(0, 9)]);
  });
});
