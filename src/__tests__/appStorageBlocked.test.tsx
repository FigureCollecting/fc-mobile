// F9 (SC-MOBILE-PREFS): localStorage unavailable end to end. The app boots when storage throws: a failed
// read of the onboarding flag shows the onboarding once this session, and a failed write carries on.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/preact';

vi.mock('framer-motion', () => import('../test/framerMotionMock'));

const fake = vi.hoisted(() => ({ session: undefined as unknown, sync: undefined as unknown }));
vi.mock('../auth', () => ({ getAuthSession: () => fake.session }));
vi.mock('../sync/browser', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../sync/browser')>()),
  startBrowserSync: () => fake.sync,
}));

import { renderWithProviders } from '../test/testUtils';
import { fakeAuthSession, fakeBrowserSync } from '../test/appSession';
import { localSession } from '../local/session';

const blocked = () => {
  throw new DOMException('The operation is insecure.', 'SecurityError');
};

beforeEach(async () => {
  fake.session = fakeAuthSession('signed-in');
  fake.sync = await fakeBrowserSync();
  localStorage.setItem('onboarding_complete', '1');
});

afterEach(() => {
  vi.restoreAllMocks();
  localSession.value = undefined;
  localStorage.clear();
});

describe('F9 the app when localStorage throws', () => {
  it('mounts when getItem throws', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked);
    const { App } = await import('../app');
    renderWithProviders(<App />, { initialPath: '/' });
    await waitFor(() => expect(screen.getAllByText(/collection/i).length).toBeGreaterThan(0));
  });

  it('finishes the onboarding when setItem throws, and does not show it again this session', async () => {
    localStorage.clear();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);
    const { App } = await import('../app');
    const first = renderWithProviders(<App />, { initialPath: '/' });
    // a failed read shows the onboarding; Skip completes it as a guest
    const skip = await screen.findByRole('button', { name: 'Skip' });
    expect(() => fireEvent.click(skip)).not.toThrow();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Skip' })).toBeNull());
    first.unmount();
    renderWithProviders(<App />, { initialPath: '/' });
    await waitFor(() => expect(screen.getAllByText(/collection/i).length).toBeGreaterThan(0));
    expect(screen.queryByRole('button', { name: 'Skip' })).toBeNull();
  });
});
