import { afterEach, describe, it, expect, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { SyncOp, importItemKey } from '@figurecollecting/fc-api-contract';

vi.mock('framer-motion', () => import('../../test/framerMotionMock'));

import { CHANGE_PASSWORD_RETURN, SIGN_OUT_EVERYWHERE_RETURN, TWO_FACTOR_RETURN } from '../../auth/config';
import { Profile } from '../Profile';
import { ReloadRequiredError } from '../../auth/errors';
import { flushAll, renderWithProviders } from '../../test/testUtils';
import { localRig } from '../../local/__tests__/localHarness';
import { seedFigures } from '../../local/__tests__/seedFigures';
import { localSession } from '../../local/session';
import { headOf, serverVersion } from '../../sync/__tests__/engineSupport';
import { T0 } from '../../sync/__tests__/harness';

afterEach(() => {
  localSession.value = undefined;
});

describe('Profile page', () => {
  it('shows the signed-in account and its collection counts from the local store', async () => {
    const r = await localRig();
    await seedFigures(r, [{ title: 'A', copies: 3 }]);
    renderWithProviders(<Profile />, { initialPath: '/profile' });
    expect(screen.getByText('Signed in')).toBeInTheDocument();
    await waitFor(() => expect(document.querySelector('.collection-stats__count')?.textContent).toBe('3'));
  });

  it('says Signed out over the account once its sign-in has ended, and Signed in again after the next one', async () => {
    const r = await localRig({ status: 'reauth-required' });
    renderWithProviders(<Profile />, { initialPath: '/profile' });
    expect(screen.getByRole('heading', { name: 'Signed out' })).toBeInTheDocument();
    expect(screen.queryByText('Signed in')).not.toBeInTheDocument();
    expect(screen.getByText('Account user-a')).toBeInTheDocument();
    r.status.value = 'signed-in';
    expect(await screen.findByRole('heading', { name: 'Signed in' })).toBeInTheDocument();
  });

  it.each(['unconfirmed', 'offline', 'reload-required'] as const)('still says Signed in while the session is %s', async (status) => {
    await localRig({ status });
    renderWithProviders(<Profile />, { initialPath: '/profile' });
    expect(screen.getByRole('heading', { name: 'Signed in' })).toBeInTheDocument();
  });

  it('prompts sign-in for guests', async () => {
    await localRig({ status: 'signed-out' });
    renderWithProviders(<Profile />, { initialPath: '/profile' });
    expect(screen.getByText('Sign in to sync your data')).toBeInTheDocument();
  });

  it('hides quick actions for screens with no backend (notifications, export, MFC sync)', async () => {
    await localRig();
    renderWithProviders(<Profile />, { initialPath: '/profile' });
    expect(screen.queryByText(/^notifications$/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/export & share/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/^mfc sync$/i)).not.toBeInTheDocument();
    expect(screen.getByText(/import your mfc export/i)).toBeInTheDocument();
  });

  it('says how many imported figures are queued for lookup on MFC, counting each figure once (IMPORT-FILL U6a)', async () => {
    const r = await localRig();
    await seedFigures(r, [{ title: 'A' }]);
    const PH = ['fc1d0001-0000-8000-8000-00000000eea4', 'fc1d0001-0000-8000-8012-00000000d687'];
    const occ = (i: number) => `a000000${i}-0000-4000-8000-000000000001`;
    const stamp = { edited_at: '2026-12-15T21:00:00.000-06:00', tz: 'America/Chicago' };
    const hold = (i: number, head: string, status: string) => [
      { facetKey: `occ/${occ(i)}/head`, version: serverVersion(T0, 100 + i * 2, '00000000000000000000000000000000'), op: SyncOp.UPSERT, payload: JSON.stringify({ head_id: head, ...stamp }) },
      { facetKey: `occ/${occ(i)}/status`, version: serverVersion(T0, 101 + i * 2, '00000000000000000000000000000000'), op: SyncOp.UPSERT, payload: JSON.stringify({ status, ...stamp }) },
    ];
    r.server.write([...hold(1, PH[0]!, 'owned'), ...hold(2, PH[0]!, 'wished'), ...hold(3, PH[1]!, 'ordered')]);
    await r.engine.trigger('manual');
    renderWithProviders(<Profile />, { initialPath: '/profile' });
    const importItem = screen.getByRole('button', { name: /import your mfc export/i });
    await waitFor(() => expect(importItem).toHaveTextContent('2 queued for lookup on MFC'));
  });

  it('says nothing of a lookup when no imported figure waits for one', async () => {
    const r = await localRig();
    await seedFigures(r, [{ title: 'A' }]);
    renderWithProviders(<Profile />, { initialPath: '/profile' });
    await waitFor(() => expect(document.querySelector('.collection-stats__count')?.textContent).toBe('1'));
    expect(screen.getByRole('button', { name: /import your mfc export/i })).not.toHaveTextContent(/queued/i);
  });

  it('links to the import review while items wait for an answer', async () => {
    const r = await localRig();
    await seedFigures(r, [{ title: 'A' }]);
    const payload = JSON.stringify({
      rev: 'r1',
      kind: 'conflict',
      import: 1,
      counts: { owned: { base: 0, app: 1, mfc: 0 }, ordered: { base: 0, app: 0, mfc: 1 }, wished: { base: 0, app: 0, mfc: 0 } },
      fields: { score: { status: 'nochange' }, note: { status: 'nochange' }, wishability: { status: 'nochange' } },
      copies: [],
      mfc_rows: [],
      preview: { keep: { copies: [], fields: [] }, take: { copies: [], fields: [] } },
    });
    r.server.write([{ facetKey: importItemKey('mfc', 'figure', headOf(0)), version: serverVersion(T0, 77, '00000000000000000000000000000000'), op: SyncOp.UPSERT, payload }]);
    await r.engine.trigger('manual');
    const user = userEvent.setup();
    const { currentPath } = renderWithProviders(<Profile />, { initialPath: '/profile' });
    await user.click(await screen.findByRole('button', { name: /review import \(1\)/i }));
    expect(currentPath()).toBe('/review');
  });

  it('opens the password and two-factor pages by way of the sign-in, never by a direct link', async () => {
    const r = await localRig();
    const user = userEvent.setup();
    renderWithProviders(<Profile />, { initialPath: '/profile' });
    const account = screen.getByRole('heading', { level: 3, name: 'Account' }).parentElement as HTMLElement;
    // Without a session on the sign-in server a direct link misses both pages: the sign-in makes one, then leads there.
    expect(within(account).queryAllByRole('link')).toEqual([]);
    expect(r.session.signIn).not.toHaveBeenCalled();
    await user.click(within(account).getByRole('button', { name: 'Change Password' }));
    expect(vi.mocked(r.session.signIn).mock.calls).toEqual([[CHANGE_PASSWORD_RETURN]]);
    await user.click(within(account).getByRole('button', { name: 'Two-Factor Authentication' }));
    expect(vi.mocked(r.session.signIn).mock.calls).toEqual([[CHANGE_PASSWORD_RETURN], [TWO_FACTOR_RETURN]]);
    // The email change waits for the sign-in server to offer it on that page (its settings flow changes the name only).
    expect(within(account).queryByText(/change email/i)).not.toBeInTheDocument();
  });

  describe('Sign Out Everywhere, where the server offers it', () => {
    // named by all it shows, so a voice command by either line finds it
    const EVERYWHERE = { name: 'Sign Out Everywhere Opens a page that asks you first' };
    /** The web server's /features.json as it stands now; `asked` counts the reads. */
    function features(body: unknown): { body: unknown; asked: number } {
      const server = { body, asked: 0 };
      vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
        if (String(input) !== '/features.json') throw new TypeError(`unexpected fetch of ${String(input)}`);
        server.asked += 1;
        return server.body === undefined ? new Response(null, { status: 404 }) : new Response(JSON.stringify(server.body), { status: 200 });
      });
      return server;
    }
    afterEach(() => vi.unstubAllGlobals());

    it('opens by way of the sign-in: the choice is made on the sign-in server, nothing ends here yet', async () => {
      features({ signOutEverywhere: true });
      const r = await localRig();
      const user = userEvent.setup();
      renderWithProviders(<Profile />, { initialPath: '/profile' });
      await user.click(await screen.findByRole('button', EVERYWHERE));
      await waitFor(() => expect(vi.mocked(r.session.signIn).mock.calls).toEqual([[SIGN_OUT_EVERYWHERE_RETURN]]));
      expect(r.session.signOut).not.toHaveBeenCalled();
      // the plain one stays its own row, with its own question
      expect(screen.getByRole('button', { name: 'Sign Out' })).toBeEnabled();
    });

    it.each([
      ['is missing', undefined],
      ['says no', { signOutEverywhere: false }],
      ['does not name it', {}],
    ])('is not there when the server’s answer %s, and the other rows are', async (_, body) => {
      const server = features(body);
      await localRig();
      renderWithProviders(<Profile />, { initialPath: '/profile' });
      await waitFor(() => expect(server.asked).toBe(1));
      await flushAll();
      expect(screen.queryByText('Sign Out Everywhere')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Two-Factor Authentication' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Sign Out' })).toBeEnabled();
    });

    it('turned off while the row is on screen: a press leads nowhere and takes the row away', async () => {
      const server = features({ signOutEverywhere: true });
      const r = await localRig();
      const user = userEvent.setup();
      renderWithProviders(<Profile />, { initialPath: '/profile' });
      const row = await screen.findByRole('button', EVERYWHERE);
      server.body = { signOutEverywhere: false };
      await user.click(row);
      await waitFor(() => expect(screen.queryByText('Sign Out Everywhere')).not.toBeInTheDocument());
      expect(r.session.signIn).not.toHaveBeenCalled();
    });

    it('follows the server when the person comes back to the open app, both ways', async () => {
      const server = features({ signOutEverywhere: true });
      await localRig();
      const view = renderWithProviders(<Profile />, { initialPath: '/profile' });
      await screen.findByRole('button', EVERYWHERE);
      server.body = { signOutEverywhere: false };
      document.dispatchEvent(new Event('visibilitychange'));
      await waitFor(() => expect(screen.queryByText('Sign Out Everywhere')).not.toBeInTheDocument());
      server.body = { signOutEverywhere: true };
      document.dispatchEvent(new Event('visibilitychange'));
      await screen.findByRole('button', EVERYWHERE);
      const asked = server.asked;
      view.unmount();
      document.dispatchEvent(new Event('visibilitychange'));
      expect(server.asked).toBe(asked);
    });

    it('asks nothing as the app goes to the background', async () => {
      const server = features({ signOutEverywhere: true });
      await localRig();
      renderWithProviders(<Profile />, { initialPath: '/profile' });
      await screen.findByRole('button', EVERYWHERE);
      const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      hidden.mockRestore();
      expect(server.asked).toBe(1);
    });

    it('goes by the later question when an earlier one is answered last', async () => {
      await localRig();
      const answers: ((offered: boolean) => void)[] = [];
      vi.stubGlobal('fetch', () => new Promise((resolve) => answers.push((offered) => resolve(new Response(JSON.stringify({ signOutEverywhere: offered }))))));
      renderWithProviders(<Profile />, { initialPath: '/profile' });
      await waitFor(() => expect(answers).toHaveLength(1));
      // not there before the server has answered at all
      expect(screen.queryByText('Sign Out Everywhere')).not.toBeInTheDocument();
      document.dispatchEvent(new Event('visibilitychange'));
      await waitFor(() => expect(answers).toHaveLength(2));
      answers[1]!(false);
      await flushAll();
      answers[0]!(true);
      await flushAll();
      expect(screen.queryByText('Sign Out Everywhere')).not.toBeInTheDocument();
    });
  });

  it.each(['reauth-required', 'offline', 'unconfirmed'] as const)('keeps the same rows while the session is %s: the app session does not gate them', async (status) => {
    await localRig({ status });
    renderWithProviders(<Profile />, { initialPath: '/profile' });
    const account = screen.getByRole('heading', { level: 3, name: 'Account' }).parentElement as HTMLElement;
    expect(within(account).getByRole('button', { name: 'Change Password' })).toBeEnabled();
    expect(within(account).getByRole('button', { name: 'Two-Factor Authentication' })).toBeEnabled();
  });

  it('offers no account change to a guest', async () => {
    await localRig({ status: 'signed-out' });
    renderWithProviders(<Profile />, { initialPath: '/profile' });
    expect(screen.queryByText(/change password|change email|two-factor/i)).not.toBeInTheDocument();
  });

  it('signs out through the session', async () => {
    const r = await localRig();
    const user = userEvent.setup();
    renderWithProviders(<Profile />, { initialPath: '/profile' });
    await user.click(screen.getByRole('button', { name: 'Sign Out' }));
    const confirm = (await screen.findByText('Sign Out?')).closest('.sign-out-confirm') as HTMLElement;
    await user.click(within(confirm).getByRole('button', { name: /^sign out$/i }));
    await waitFor(() => expect(r.session.signOut).toHaveBeenCalled());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('leaves a store of a newer build to the app’s own request for a reload', async () => {
    const r = await localRig();
    const user = userEvent.setup();
    vi.mocked(r.session.signOut).mockRejectedValueOnce(new ReloadRequiredError());
    const { currentPath } = renderWithProviders(<Profile />, { initialPath: '/profile' });
    await user.click(screen.getByRole('button', { name: 'Sign Out' }));
    const confirm = (await screen.findByText('Sign Out?')).closest('.sign-out-confirm') as HTMLElement;
    await user.click(within(confirm).getByRole('button', { name: /^sign out$/i }));
    await waitFor(() => expect(currentPath()).toBe('/'));
    await flushAll();
    expect(currentPath()).toBe('/');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each([
    [
      'the disk is full',
      new Error('no space'),
      'You are still signed in. This device could not delete your sign-in; it may be out of room. Free up some space, then press Sign Out again. Changes not synced yet may be lost.',
    ],
    [
      'another window holds the store',
      new DOMException('late', 'TimeoutError'),
      'You are still signed in. Another window of the app is busy. Close other windows of the app, then press Sign Out again.',
    ],
  ])('says so when a sign-out failed (%s), back on this page, until it is pressed again', async (_, error, words) => {
    const r = await localRig();
    const user = userEvent.setup();
    let fail!: () => void;
    vi.mocked(r.session.signOut).mockImplementationOnce(() => new Promise((_, reject) => (fail = () => reject(error))));
    window.history.replaceState(null, '', '/profile');
    renderWithProviders(<Profile />, { initialPath: '/profile' });
    const press = async () => {
      await user.click(screen.getByRole('button', { name: 'Sign Out' }));
      const confirm = (await screen.findByText('Sign Out?')).closest('.sign-out-confirm') as HTMLElement;
      await user.click(within(confirm).getByRole('button', { name: /^sign out$/i }));
    };
    await press();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fail();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(words);
    await press();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(r.session.signOut).toHaveBeenCalledTimes(2);
  });
});
