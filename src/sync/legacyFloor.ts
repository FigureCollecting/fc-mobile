// SC-MOBILE-PREFS PR-4 (P3): the instant every one-time push is minted at, before the preference and pick families were
// accepted: every real account event outranks it, so the server answers STALE where the account holds any event, live or
// tombstoned, even one that arrived after this device's Delta (proved against coordinator ae75d28).
export const LEGACY_FLOOR = '2026-11-21T00:00:00.000000Z';

/** A version minted at the floor (by any device): a one-time push of what a device kept, never an edit made since. */
export const isFloorVersion = (version: string): boolean => version.startsWith(`${LEGACY_FLOOR}#`);
