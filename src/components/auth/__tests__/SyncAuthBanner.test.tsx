import { describe, expect, it, vi } from 'vitest';
import { signal } from '@preact/signals';
import { fireEvent, screen, waitFor } from '@testing-library/preact';
import { SyncAuthBanner } from '../SyncAuthBanner';
import { renderWithProviders } from '../../../test/testUtils';
import type { AuthStatus } from '../../../auth/session';

function setup(status: AuthStatus, path = '/') {
  const session = { status: signal<AuthStatus>(status), signIn: vi.fn(async () => undefined) };
  const reload = vi.fn();
  const view = renderWithProviders(<SyncAuthBanner session={session} reload={reload} />, { initialPath: path });
  return { session, reload, view };
}

describe('SyncAuthBanner', () => {
  it.each<AuthStatus>(['loading', 'signed-in', 'offline'])('stays out of the way while %s', (status) => {
    setup(status);
    expect(screen.queryByRole('button', { name: /sign in/i })).toBeNull();
  });

  it('offers sign-in to sync when no one is signed in, returning to the current screen', () => {
    const { session, view } = setup('signed-out', '/figure/7');
    expect(screen.getByText(/sign in to sync/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }));
    expect(session.signIn).toHaveBeenCalledWith('/figure/7');
    expect(view.currentPath()).toBe('/figure/7');
  });

  // jsdom lays nothing out: e2e/end-of-sign-in.spec.ts measures the line at 360 and 320 px
  it('keeps the words of its button on one line, and lets the text beside it wrap', () => {
    setup('reauth-required');
    const button = getComputedStyle(screen.getByRole('button', { name: 'Sign in' }));
    expect([button.whiteSpace, button.flexShrink]).toEqual(['nowrap', '0']);
    expect(getComputedStyle(screen.getByText(/^Sign in to sync\./)).whiteSpace).not.toBe('nowrap');
  });

  it('says local changes are kept when the session needs signing in again', async () => {
    const { session } = setup('reauth-required');
    expect(screen.getByRole('status')).toHaveTextContent(/sign in to sync/i);
    expect(screen.getByRole('status')).toHaveTextContent(/kept on this device/i);
    session.status.value = 'signed-in';
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
  });

  it('says that the sign-in cannot be checked right now, asks nothing of the person, and goes by itself', async () => {
    const { session } = setup('unconfirmed');
    expect(screen.getByRole('status')).toHaveTextContent(/^We can't check your sign-in right now\. Your changes are kept on this device, and the app keeps trying\.$/);
    expect(screen.queryAllByRole('button')).toEqual([]);
    session.status.value = 'signed-in';
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
  });

  it('asks for a reload, not a sign-in, when this page cannot use the local store', async () => {
    const { session, reload } = setup('reload-required', '/figure/7');
    expect(screen.getByRole('status')).toHaveTextContent(/reload/i);
    expect(screen.getByRole('status')).toHaveTextContent(/kept on this device/i);
    expect(screen.queryByRole('button', { name: /sign in/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(session.signIn).not.toHaveBeenCalled();
    session.status.value = 'signed-in';
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
  });

  it('leaves no unhandled rejection when the sign-in cannot start: the status shows why', async () => {
    // A plain function: a vi.fn would itself handle the rejection it returns.
    const calls: (string | undefined)[] = [];
    const session = {
      status: signal<AuthStatus>('signed-out'),
      signIn: (returnTo?: string): Promise<void> => {
        calls.push(returnTo);
        return Promise.reject(new Error('this page needs a reload'));
      },
    };
    renderWithProviders(<SyncAuthBanner session={session} reload={vi.fn()} />, { initialPath: '/figure/7' });
    const seen: unknown[] = [];
    const onUnhandled = (reason: unknown): void => void seen.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      fireEvent.click(screen.getByRole('button', { name: /sign in/i }));
      await new Promise((resolve) => setTimeout(resolve, 10));
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
    expect(calls).toEqual(['/figure/7']);
    expect(seen).toEqual([]);
  });

  it('offers no reload for a session that only needs signing in again', () => {
    setup('reauth-required');
    expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull();
  });
});
