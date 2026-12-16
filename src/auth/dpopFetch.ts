// fetch with DPoP for every coordinator call, Connect or plain JSON alike. Per
// call: at most one retry for a nonce or clock correction and at most one
// refresh on invalid_token; after that the 401 goes back to the caller.
import type { ServerClock } from './clock';
import type { DeviceKeyRecord } from './deviceKey';
import { createDpopProof, dpopChallengeError } from './dpop';
import { NetworkError } from './errors';
import { attemptBody } from './originTraceGate';
import { addTraceHeader, dropTraceIfOff } from './trace';

export const ENROL_PATH = '/api/auth/devices';

/** A 401 whose Date moved the clock estimate this far was an iat rejection worth one retry. */
const CLOCK_RETRY_MS = 3_000;

/** Each takes the account a pinned request was made for (`account`), and then refuses unless it is the signed-in one. */
export interface DpopCredentials {
  accessToken(account?: string): Promise<string>;
  /** The signing key, enrolled first unless this call is the enrolment. */
  deviceKey(enrolment: boolean, account?: string): Promise<DeviceKeyRecord>;
  refreshAfterReject(rejected: string, account?: string): Promise<string>;
  requireReauth(account?: string): Promise<void>;
}

export interface DpopRequestInit extends RequestInit {
  enrolment?: boolean;
  /**
   * ACCT-SWITCH: the account this request was made for (an error report it answered for). It goes only with that
   * account's token and key, each read at token time, and is refused (AuthRequiredError 'account_changed') once
   * another account is signed in on the device. Unset: the device's account at each read, as every sync call.
   */
  account?: string;
}

export type DpopFetch = (input: string, init?: DpopRequestInit) => Promise<Response>;

export interface DpopFetchDeps {
  credentials: DpopCredentials;
  clock: ServerClock;
  fetch: typeof fetch;
  origin: string;
  now: () => number;
}

const isAbort = (err: unknown): boolean => (err as { name?: unknown } | null)?.name === 'AbortError';

export function createDpopFetch(deps: DpopFetchDeps): DpopFetch {
  let nonce: string | undefined;
  const appOrigin = new URL(deps.origin).origin;

  return async (input, init = {}) => {
    const { enrolment = false, account, ...rest } = init;
    const url = new URL(input, deps.origin);
    const method = (rest.method ?? 'GET').toUpperCase();
    const htu = `${url.origin}${url.pathname}`;
    let accessToken = await deps.credentials.accessToken(account);
    const key = await deps.credentials.deviceKey(enrolment, account);
    let nonceRetried = false;
    let refreshed = false;
    // Built once per call: a nonce or refresh retry is the same request again, on the same trace
    // header, unless the Diagnostic ids switch went off meanwhile (checked after the last await).
    const base = new Headers(rest.headers);
    addTraceHeader(base, url, appOrigin);

    for (;;) {
      const offsetUsed = deps.clock.offsetMs();
      const headers = new Headers(base);
      headers.set('authorization', `DPoP ${accessToken}`);
      headers.set(
        'dpop',
        await createDpopProof(key, {
          method,
          htu,
          iat: Math.floor(deps.clock.serverNow() / 1000),
          accessToken,
          ...(nonce === undefined ? {} : { nonce }),
        }),
      );
      dropTraceIfOff(headers);
      // Likewise a Push's origin_trace ids, on every attempt (originTraceGate.ts).
      const body = attemptBody(url, rest.body);
      const sentAt = deps.now();
      let res: Response;
      try {
        // Never follow a redirect: the proof is bound to this URL, and a followed redirect would
        // carry it and the trace header to wherever the Location points.
        res = await deps.fetch(url.toString(), { ...rest, body, method, headers, redirect: 'error' });
      } catch (err) {
        if (isAbort(err)) throw err;
        throw new NetworkError(err);
      }
      deps.clock.observe(res.headers.get('date'), sentAt, deps.now());
      nonce = res.headers.get('dpop-nonce') ?? nonce;
      if (res.status !== 401) return res;

      const error = dpopChallengeError(res.headers.get('www-authenticate'));
      const clockMoved = Math.abs(deps.clock.offsetMs() - offsetUsed) > CLOCK_RETRY_MS;
      if (!nonceRetried && (error === 'use_dpop_nonce' || (error === 'invalid_dpop_proof' && clockMoved))) {
        nonceRetried = true;
        continue;
      }
      if (error === 'invalid_token' && !refreshed) {
        refreshed = true;
        accessToken = await deps.credentials.refreshAfterReject(accessToken, account);
        continue;
      }
      if (error === 'invalid_token') await deps.credentials.requireReauth(account);
      return res;
    }
  };
}
