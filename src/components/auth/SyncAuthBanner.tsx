import type { ReadonlySignal } from '@preact/signals';
import { useLocation } from 'wouter';
import type { AuthStatus } from '../../auth/session';
import { Style } from '../../styles/Style';

export interface SyncAuthBannerProps {
  session: { status: ReadonlySignal<AuthStatus>; signIn(returnTo?: string): Promise<void> };
  /** Reload the page into the newest build. */
  reload: () => void;
}

// In-place prompt: an auth problem never navigates away from what the user is looking at.
// A sign-in that cannot start (a store this build cannot open) has already moved the status,
// which this banner shows, so its rejection needs no handling beyond being caught.
export function SyncAuthBanner({ session, reload }: SyncAuthBannerProps) {
  const [location] = useLocation();
  const status = session.status.value;
  if (status !== 'signed-out' && status !== 'unconfirmed' && status !== 'reauth-required' && status !== 'reload-required') return null;

  return (
    <div class="sync-auth-banner" role="status" aria-live="polite">
      <span>
        {status === 'reload-required'
          ? 'This page needs a reload to keep syncing. Your changes are kept on this device.'
          : status === 'reauth-required'
            ? 'Sign in to sync. Your changes are kept on this device until then.'
            : status === 'unconfirmed'
              ? "We can't check your sign-in right now. Your changes are kept on this device, and the app keeps trying."
              : 'Sign in to sync your collection.'}
      </span>
      {/* unconfirmed: still signed in, and the app asks again by itself */}
      {status === 'unconfirmed' ? null : status === 'reload-required' ? (
        <button type="button" class="sync-auth-banner__button" onClick={reload}>
          Reload
        </button>
      ) : (
        <button type="button" class="sync-auth-banner__button" onClick={() => void session.signIn(location).catch(() => undefined)}>
          Sign in
        </button>
      )}

      <Style css={`
        .sync-auth-banner {
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 12px;
          padding: 8px 16px;
          background: var(--brand-600, #0552b5);
          color: #fff;
          font-size: 13px;
          font-weight: 500;
          flex-shrink: 0;
        }
        .sync-auth-banner__button {
          flex-shrink: 0;
          white-space: nowrap;
          padding: 4px 12px;
          border-radius: 999px;
          border: 1px solid currentColor;
          background: transparent;
          color: inherit;
          font: inherit;
        }
      `} />
    </div>
  );
}
