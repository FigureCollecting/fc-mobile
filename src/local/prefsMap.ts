// SC-MOBILE-PREFS (d): the device's theme, case look and recent searches mapped to the contract's payloads
// (pref/theme, pref/case, pref/recents) and back. Pure. A value the contract cannot hold is mapped, clamped or
// dropped per field, never pushed as it is; an inbound value this client cannot read shows the default for that
// field. Recent searches are private: nothing here logs.
import prefCaseSchema from '@figurecollecting/fc-api-contract/schemas/pref-case.schema.json?raw';
import prefRecentsSchema from '@figurecollecting/fc-api-contract/schemas/pref-recents.schema.json?raw';
import { compileSchema, type Check, type Schema } from '../sync/schemaCheck';
import { readPayload } from '../sync/payload';
import type { FacetValue } from '../storage/records';
import type { Theme } from '../stores/theme';
import { DEFAULT_CASE_PREFS, WALL_PATTERNS, type CasePrefs } from '../components/display/casePrefs';
import { CLEARANCE_MAX_MM } from '../components/display/cabinetProfile';
import { isCaseArrangement } from '../components/display/caseArrangement';
import { isHexColour, isWallPreset } from '../components/display/wallColour';

export const MAX_RECENTS = 10;
export const DEFAULT_THEME: Theme = 'dark';
const THEMES: readonly string[] = ['dark', 'light', 'system'];

/** The case look's synced fields (tabOrder and misfitsDismissed stay on the device: sync.proto rule 6). */
export type SyncedLook = Pick<CasePrefs, 'pattern' | 'ceilingMm' | 'clearanceMm' | 'wall' | 'wallCustom' | 'arrange' | 'showEstimated'>;
export const SYNCED_LOOK_KEYS: readonly (keyof SyncedLook)[] = ['pattern', 'ceilingMm', 'clearanceMm', 'wall', 'wallCustom', 'arrange', 'showEstimated'];

type Props = Record<string, Schema>;
const caseProps = (JSON.parse(prefCaseSchema) as { properties: Props }).properties;
const field = (name: string): Check => compileSchema(caseProps[name]!);
const CASE_FIELD: Record<string, Check> = Object.fromEntries(
  ['pattern', 'ceiling_tenths_mm', 'clearance_tenths_mm', 'wall', 'wall_custom', 'arrange', 'show_estimated'].map((k) => [k, field(k)]),
);
const SEARCH: Check = compileSchema((JSON.parse(prefRecentsSchema) as { properties: { searches: { items: Schema } } }).properties.searches.items);

// The contract field each synced look field maps to.
export const WIRE: Readonly<Record<keyof SyncedLook, string>> = {
  pattern: 'pattern',
  ceilingMm: 'ceiling_tenths_mm',
  clearanceMm: 'clearance_tenths_mm',
  wall: 'wall',
  wallCustom: 'wall_custom',
  arrange: 'arrange',
  showEstimated: 'show_estimated',
};

/** A theme as stored on the device or in a payload, or undefined when it is not one. */
export function readTheme(raw: unknown): Theme | undefined {
  return typeof raw === 'string' && THEMES.includes(raw) ? (raw as Theme) : undefined;
}

/** The account's theme: its value, or the app default for a DELETE or a payload this client cannot read. */
export function themeOf(value: Pick<FacetValue, 'op' | 'payload'>): Theme {
  if (value.op !== 'upsert') return DEFAULT_THEME;
  return readTheme(readPayload('pref/theme', value.payload)?.theme) ?? DEFAULT_THEME;
}

const tenths = (mm: number, min: number, max: number, fallback: number): number =>
  Number.isFinite(mm) ? Math.min(max, Math.max(min, Math.round(mm * 10))) : fallback;

/** The device's value of each synced field, as the contract holds it. */
function wireOf(look: SyncedLook): Record<string, unknown> {
  const d = DEFAULT_CASE_PREFS;
  const valid = (name: string, v: unknown, fallback: unknown) => (CASE_FIELD[name]!(v) === null ? v : fallback);
  const hex = isHexColour(look.wallCustom) ? look.wallCustom.toLowerCase() : d.wallCustom;
  return {
    pattern: valid('pattern', look.pattern, d.pattern),
    ceiling_tenths_mm: look.ceilingMm > 0 ? tenths(look.ceilingMm, 1, 100_000, Math.round(d.ceilingMm * 10)) : Math.round(d.ceilingMm * 10),
    clearance_tenths_mm: tenths(look.clearanceMm, 0, 10_000, Math.round(d.clearanceMm * 10)),
    wall: valid('wall', look.wall, d.wall),
    wall_custom: hex,
    arrange: valid('arrange', look.arrange, d.arrange),
    show_estimated: look.showEstimated === true,
  };
}

/**
 * The pref/case fields for `look`. With a `base` (the account's stored payload), every field `changed` does not name keeps
 * the base's value when the contract can hold it, so an id this client does not know is carried unchanged.
 */
export function lookPayload(look: SyncedLook, opts?: { base: Record<string, unknown> | undefined; changed: readonly string[] }): Record<string, unknown> {
  const mine = wireOf(look);
  if (opts?.base === undefined) return mine;
  const out: Record<string, unknown> = {};
  for (const key of SYNCED_LOOK_KEYS) {
    const wire = WIRE[key];
    const carried = opts.base[wire];
    out[wire] = !opts.changed.includes(key) && CASE_FIELD[wire]!(carried) === null ? carried : mine[wire];
  }
  return out;
}

/** The look a pref/case payload shows: each field this client cannot read is the default for that field. */
export function lookFromPayload(fields: Record<string, unknown> | undefined): SyncedLook {
  const d = DEFAULT_CASE_PREFS;
  const f = fields ?? {};
  const ok = (name: string) => CASE_FIELD[name]!(f[name]) === null && name in f;
  return {
    pattern: ok('pattern') && WALL_PATTERNS.some((p) => p.id === f.pattern) ? (f.pattern as string) : d.pattern,
    ceilingMm: ok('ceiling_tenths_mm') ? (f.ceiling_tenths_mm as number) / 10 : d.ceilingMm,
    clearanceMm: ok('clearance_tenths_mm') ? Math.min(CLEARANCE_MAX_MM, (f.clearance_tenths_mm as number) / 10) : d.clearanceMm,
    wall: ok('wall') && isWallPreset(f.wall) ? f.wall : d.wall,
    wallCustom: ok('wall_custom') ? (f.wall_custom as string) : d.wallCustom,
    arrange: ok('arrange') && isCaseArrangement(f.arrange) ? f.arrange : d.arrange,
    showEstimated: f.show_estimated === true,
  };
}

/** A stored list as the contract holds one: trimmed, valid searches only, case-insensitively once (the newer kept), at most ten. */
export function sanitizeRecents(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const term = item.trim();
    if (SEARCH(term) !== null) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(term);
    if (out.length === MAX_RECENTS) break;
  }
  return out;
}

/** The account's searches: its list, or none for a DELETE or a payload this client cannot read. */
export function recentsFromPayload(value: Pick<FacetValue, 'op' | 'payload'>): string[] {
  if (value.op !== 'upsert') return [];
  return sanitizeRecents(readPayload('pref/recents', value.payload)?.searches);
}

/** The list with `term` searched now, or null when nothing would change (F8) or the term is not one the contract holds. */
export function addRecent(current: readonly string[], term: string): string[] | null {
  const trimmed = term.trim();
  if (SEARCH(trimmed) !== null) return null;
  const next = sanitizeRecents([trimmed, ...current]);
  const same = next.length === current.length && next.every((s, i) => s === current[i]);
  return same ? null : next;
}
