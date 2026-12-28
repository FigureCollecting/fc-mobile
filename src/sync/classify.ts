// What a failed sync pass or call means for the app (moved here from engine.ts so the error reports, which the engine
// calls, can share the one gate without an import cycle). engine.ts re-exports both names.
import { Code, ConnectError } from '@connectrpc/connect';

/** unreachable: retry on the backoff; paused: wait for the session (sign in, reload); error: retry on the backoff. */
export type FailureKind = 'unreachable' | 'paused' | 'error';

const UNREACHABLE = new Set([Code.Unavailable, Code.DeadlineExceeded, Code.Canceled]);
const PAUSED = new Set([Code.Unauthenticated, Code.FailedPrecondition]);

export function classify(err: unknown): FailureKind {
  const name = (err as { name?: unknown } | null)?.name;
  // The server is in reach but cannot check the sign-in just now. It holds no status, so the engine tries again on its backoff.
  const cause = err instanceof ConnectError ? (err.cause as { name?: unknown } | null | undefined)?.name : name;
  if (cause === 'SignInUnconfirmedError') return 'paused';
  if (err instanceof ConnectError) {
    if (UNREACHABLE.has(err.code)) return 'unreachable';
    if (PAUSED.has(err.code)) return 'paused';
    return 'error';
  }
  if (name === 'TimeoutError' || name === 'AbortError' || name === 'NetworkError' || err instanceof TypeError) return 'unreachable';
  if (name === 'AuthRequiredError' || name === 'ReloadRequiredError' || name === 'VersionError') return 'paused';
  return 'error';
}
