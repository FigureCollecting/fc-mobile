// LGMOB-2 U3b (U6t, the screen half): Settings > Privacy carries the "Error reports: always send" switch with its
// note, for the signed-in account, in a build with error reports. It shows the account's state and writes through
// the consent controller (consent.test.tsx proves what that writes, the per-account row and the abort).
import { signal } from '@preact/signals';
import { act, screen } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('framer-motion', () => import('../../test/framerMotionMock'));
vi.mock('../../storage/cacheManager', () => ({
  getCacheStats: vi.fn().mockResolvedValue({ figureCount: 0, pendingOpsCount: 0, estimatedSizeKb: 0 }),
  clearAllCaches: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../pwa/storage', () => ({ readStorageStatus: vi.fn().mockResolvedValue(null) }));

import { REPORT_TEXT, reportConsent, type ReportAsk, type ReportConsent } from '../../report/consentState';
import { renderWithProviders } from '../../test/testUtils';
import { Settings } from '../Settings';

function fakeConsent(initial: boolean | undefined) {
  const always = signal<boolean | undefined>(initial);
  const setAlways = vi.fn(async (on: boolean) => {
    always.value = on;
  });
  const consent: ReportConsent = {
    ask: signal<ReportAsk | undefined>(undefined),
    always,
    answer: vi.fn(async () => undefined),
    close: vi.fn(),
    setAlways,
  };
  return { consent, always, setAlways };
}

const privacy = () => screen.getByRole('heading', { name: 'Privacy' }).closest('section')!;

beforeEach(() => vi.stubEnv('VITE_ERROR_REPORTS', 'true'));
afterEach(() => {
  reportConsent.value = undefined;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('Settings > Privacy: Error reports: always send', () => {
  it('signed in: the switch, in Privacy, with its note, off where the account has no choice; a tap turns it on, another off', async () => {
    const { consent, setAlways } = fakeConsent(false);
    reportConsent.value = consent;
    renderWithProviders(<Settings />, { initialPath: '/settings' });
    const sw = screen.getByRole('switch', { name: REPORT_TEXT.settingsLabel });
    expect(privacy()).toContainElement(sw);
    expect(sw).toHaveAttribute('aria-checked', 'false');
    expect(sw).toHaveAccessibleDescription(REPORT_TEXT.settingsNote);
    expect(privacy()).toContainElement(screen.getByText(REPORT_TEXT.settingsNote));
    const user = userEvent.setup();
    await user.click(sw);
    expect(setAlways).toHaveBeenLastCalledWith(true);
    expect(sw).toHaveAttribute('aria-checked', 'true');
    await user.click(sw);
    expect(setAlways).toHaveBeenLastCalledWith(false);
    expect(sw).toHaveAttribute('aria-checked', 'false');
  });

  it("follows the account: another account's state, and none while signed out", async () => {
    const { consent, always } = fakeConsent(true);
    reportConsent.value = consent;
    renderWithProviders(<Settings />, { initialPath: '/settings' });
    expect(screen.getByRole('switch', { name: REPORT_TEXT.settingsLabel })).toHaveAttribute('aria-checked', 'true');
    act(() => {
      always.value = undefined;
    });
    expect(screen.queryByRole('switch', { name: REPORT_TEXT.settingsLabel })).toBeNull();
    expect(screen.queryByText(REPORT_TEXT.settingsNote)).toBeNull();
    act(() => {
      always.value = false;
    });
    expect(screen.getByRole('switch', { name: REPORT_TEXT.settingsLabel })).toHaveAttribute('aria-checked', 'false');
  });

  it('a build without error reports, or before they have started: no switch and none of its words', () => {
    renderWithProviders(<Settings />, { initialPath: '/settings' });
    expect(screen.queryByText(REPORT_TEXT.settingsLabel)).toBeNull();
    reportConsent.value = fakeConsent(true).consent;
    vi.stubEnv('VITE_ERROR_REPORTS', undefined);
    renderWithProviders(<Settings />, { initialPath: '/settings' });
    expect(screen.queryByText(REPORT_TEXT.settingsLabel)).toBeNull();
    expect(screen.queryByText(REPORT_TEXT.settingsNote)).toBeNull();
  });
});
