// The coordinator's Connect-Web transport: same origin under /api, every call
// through the DPoP fetch (proof, nonce retry, one refresh). Auth and network
// failures, a local store only a reload can use, and an enrolment the coordinator
// could not answer, reach callers as Connect codes they can branch on.
import { Code, ConnectError, type Transport } from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-web';
import { AuthRequiredError, EnrolmentError, NetworkError, ReloadRequiredError, SignInUnconfirmedError } from '../auth/errors';
import type { DpopFetch } from '../auth/dpopFetch';
import { traceInterceptor } from '../auth/trace';
import { errorReportsEnabled } from '../config/features';
import { reportInterceptor } from '../report/capture';
import { networkHint } from '../net/reachHints';

export const COORDINATOR_BASE_URL = '/api';

/** The JSON options every request body is written with (Connect's defaults); "See what is sent" writes with them too. */
export const COORDINATOR_JSON_OPTIONS = Object.freeze({});

function toConnectError(err: unknown): unknown {
  if (err instanceof ConnectError || (err as { name?: unknown } | null)?.name === 'AbortError') return err;
  if (err instanceof AuthRequiredError) return new ConnectError(err.message, Code.Unauthenticated, undefined, undefined, err);
  if (err instanceof ReloadRequiredError) return new ConnectError(err.message, Code.FailedPrecondition, undefined, undefined, err);
  // SignInUnconfirmedError: "not now" to the screens; sync tells it apart by its cause (sync/classify.ts)
  if (err instanceof NetworkError || err instanceof SignInUnconfirmedError || (err instanceof EnrolmentError && err.status >= 500)) {
    return new ConnectError(err.message, Code.Unavailable, undefined, undefined, err);
  }
  return ConnectError.from(err);
}

export function createCoordinatorTransport(dpopFetch: DpopFetch): Transport {
  return createConnectTransport({
    baseUrl: COORDINATOR_BASE_URL,
    jsonOptions: COORDINATOR_JSON_OPTIONS,
    // LGMOB-2: outermost, so it sees the failure the caller sees; only in a build with error reports
    interceptors: errorReportsEnabled() ? [reportInterceptor(), traceInterceptor()] : [traceInterceptor()],
    fetch: async (input, init) => {
      let res: Response;
      try {
        res = await dpopFetch(String(input), init);
      } catch (err) {
        throw toConnectError(err);
      }
      // OFFLINE-O7: an answer, whatever it says, means the network is there: the sync engine probes on it while unreachable
      networkHint();
      return res;
    },
  });
}
