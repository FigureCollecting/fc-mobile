import { afterEach, beforeEach, vi } from 'vitest';

/**
 * The time zone this device's browser reports (Intl.DateTimeFormat().resolvedOptions().timeZone), as the test
 * says: a zone name, undefined or '' for a browser that names none, or an Error for an Intl that throws.
 * Only the reported zone changes; dates still format in the host's own zone.
 */
const real = Intl.DateTimeFormat.prototype.resolvedOptions;

export function stubTimeZone(zone: string | undefined | Error): { mockRestore(): void } {
  return vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(function (this: Intl.DateTimeFormat) {
    if (zone instanceof Error) throw zone;
    return { ...real.call(this), timeZone: zone as string };
  });
}

/**
 * Runs the tests of the file or describe it is called in as a build with diagnostic ids
 * (VITE_DIAG_IDS=true, src/config/features.ts) on a device whose region defaults them on (America/Chicago),
 * whatever zone the host runs in (CI runs in UTC, which defaults them off). The LGMOB suites call it: they
 * test the behaviour a build with ids has, while .env.test leaves the flag unset (off). A test that is about
 * the region default stubs its own zone after this.
 */
export function inDiagIdsBuild(): void {
  let zone: { mockRestore(): void } | undefined;
  beforeEach(() => {
    vi.stubEnv('VITE_DIAG_IDS', 'true');
    zone = stubTimeZone('America/Chicago');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    zone?.mockRestore();
  });
}
