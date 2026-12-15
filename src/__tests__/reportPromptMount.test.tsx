import { signal } from '@preact/signals';
import { screen } from '@testing-library/preact';
import { afterEach, describe, expect, it, vi } from 'vitest';

// LGMOB-2 U3b: the error-report sheet is drawn over the app (a lazy chunk) only in a build with error reports.
vi.mock('framer-motion', () => import('../test/framerMotionMock'));

const fake = vi.hoisted(() => ({ session: undefined as unknown, sync: undefined as unknown }));
vi.mock('../auth', () => ({ getAuthSession: () => fake.session }));
vi.mock('../sync/browser', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../sync/browser')>()),
  startBrowserSync: () => fake.sync,
}));

import { App } from '../app';
import { localSession } from '../local/session';
import { REPORT_TEXT, reportConsent, type ReportAsk } from '../report/consentState';
import { fakeAuthSession, fakeBrowserSync } from '../test/appSession';
import { renderWithProviders } from '../test/testUtils';

async function boot(): Promise<void> {
  fake.session = fakeAuthSession('signed-in');
  fake.sync = await fakeBrowserSync();
  localStorage.setItem('onboarding_complete', '1');
  reportConsent.value = {
    ask: signal<ReportAsk | undefined>({ id: 'RAAAAAAA1', body: '{"report":{}}', state: 'ask' }),
    always: signal<boolean | undefined>(false),
    answer: vi.fn(async () => undefined),
    close: vi.fn(),
    setAlways: vi.fn(async () => undefined),
  };
}

afterEach(() => {
  localSession.value = undefined;
  reportConsent.value = undefined;
  vi.unstubAllEnvs();
});

describe('the error-report sheet in the app', () => {
  it('a build with error reports draws it over the app when a draft is asked about', async () => {
    vi.stubEnv('VITE_ERROR_REPORTS', 'true');
    await boot();
    renderWithProviders(<App />, { initialPath: '/' });
    expect(await screen.findByText(REPORT_TEXT.ask)).toBeInTheDocument();
  });

  it('a build without them never draws it', async () => {
    await boot();
    renderWithProviders(<App />, { initialPath: '/' });
    await screen.findAllByRole('navigation');
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText(REPORT_TEXT.ask)).toBeNull();
  });
});
