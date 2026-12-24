// fetch with DPoP for every coordinator call, Connect or plain JSON alike. Per
// call: at most one retry for a nonce or clock correction and at most one
// refresh on invalid_token; after that the 401 goes back to the caller.
// What an answer about the sign-in leads to is the table in signInRules.ts; the calls its
// `wait` holds back wait here, unsent.
import type { ServerClock } from './clock';
import type { DeviceKeyRecord } from './deviceKey';
import { createDpopProof, dpopChallengeError } from './dpop';
import { NetworkError, SignInUnconfirmedError } from './errors';
import { TokenError } from './oidc';
import { attemptBody } from './originTraceGate';
import { ruleFor } from './signInRules';
import { addTraceHeader, dropTraceIfOff } from './trace';

export const ENROL_PATH = '/api/auth/devices';

/** A 401 whose Date moved the clock estimate this far was an iat rejection worth one retry. */
const CLOCK_RETRY_MS = 3_000;

/** How long calls wait after the 1st, 2nd, ... time in a row that a sign-in could not be checked; then the last. */
const HOLDS_MS = [0, 30_000, 60_000, 120_000, 240_000, 300_000] as const;
const LONGEST_HOLD_MS = 300_000;
const holdMs = (failures: number): number => HOLDS_MS[failures - 1] ?? LONGEST_HOLD_MS;

/** Each takes the account a pinned request was made for (`account`), and then refuses unless it is the signed-in one. */
export interface DpopCredentials {
  accessToken(account?: string): Promise<string>;
  /** The signing key, enrolled first unless this call is the enrolment. */
  deviceKey(enrolment: boolean, account?: string): Promise<DeviceKeyRecord>;
  refreshAfterReject(rejected: string, account?: string): Promise<string>;
  requireReauth(account?: string): Promise<void>;
  /** The sign-in of the token sent has ended. Returns the token held now if that is another one by then. */
  signInEnded(rejected: string, account?: string): Promise<string | undefined>;
  /** Whether the coordinator can check the sign-in: told each time it cannot, and once when it can again. */
  signInChecked(possible: boolean, account?: string): Promise<void>;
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
  /** The coordinator's last nonce, shared by every fetch made with the same box. */
  nonce?: { value?: string };
}

const isAbort = (err: unknown): boolean => (err as { name?: unknown } | null)?.name === 'AbortError';

/** The `error` of a JSON answer; the answer itself stays unread for the caller. */
async function bodyError(res: Response): Promise<unknown> {
  try {
    return ((await res.clone().json()) as { error?: unknown } | null)?.error;
  } catch {
    return undefined;
  }
}

/** Holds calls back while sign-ins cannot be checked, and lets one through at a time to ask again. */
class Hold {
  private failures = 0;
  private until = 0;
  private asking = false;
  private answered = false;
  private readonly now: () => number;

  constructor(now: () => number) {
    this.now = now;
  }

  /** The failures counted so far. A call names the count it began with (failed). */
  get round(): number {
    return this.failures;
  }

  /** Enter a call: refused while held, else the way to leave. The enrolment a call in it needs goes along with it. */
  enter(enrolment: boolean): () => void {
    const left = this.until - this.now();
    // a device clock set back must not make the wait longer than any wait is
    const held = left > 0 && left <= LONGEST_HOLD_MS;
    if (held && !(enrolment && this.asking)) throw new SignInUnconfirmedError();
    if (this.failures === 0 || this.asking) return () => undefined;
    this.asking = true;
    this.answered = false;
    this.until = this.now() + holdMs(this.failures + 1);
    return () => {
      this.asking = false;
      // nothing about the sign-in came of it (no network, say): the next call may ask
      if (!this.answered) this.until = 0;
    };
  }

  /** Calls that were on their way together meet one fault, not one each: only the first of a round counts. */
  failed(round: number): void {
    this.answered = true;
    if (round !== this.failures) return;
    this.failures += 1;
    this.until = this.now() + holdMs(this.failures);
  }

  /** True if there was anything to clear. */
  passed(): boolean {
    this.answered = true;
    const was = this.failures > 0;
    this.failures = 0;
    this.until = 0;
    return was;
  }
}

export function createDpopFetch(deps: DpopFetchDeps): DpopFetch {
  const nonce = deps.nonce ?? {};
  const hold = new Hold(deps.now);
  const appOrigin = new URL(deps.origin).origin;

  const send = async (input: string, init: DpopRequestInit, round: number): Promise<Response> => {
    const { enrolment = false, account, ...rest } = init;
    const url = new URL(input, deps.origin);
    const method = (rest.method ?? 'GET').toUpperCase();
    const htu = `${url.origin}${url.pathname}`;
    let accessToken = await deps.credentials.accessToken(account);
    const key = await deps.credentials.deviceKey(enrolment, account);
    let nonceRetried = false;
    let refreshed = false;
    let replaced = false;
    const from = enrolment ? 'new device key' : 'coordinator';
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
          ...(nonce.value === undefined ? {} : { nonce: nonce.value }),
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
      const next = res.headers.get('dpop-nonce');
      if (next !== null) nonce.value = next;
      if (res.status === 503 && ruleFor(from, 503, await bodyError(res)) === 'wait') {
        hold.failed(round);
        await deps.credentials.signInChecked(false, account);
        throw new SignInUnconfirmedError();
      }
      if (res.status !== 401) {
        if (res.status < 500 && hold.passed()) await deps.credentials.signInChecked(true, account);
        return res;
      }

      const error = dpopChallengeError(res.headers.get('www-authenticate'));
      const clockMoved = Math.abs(deps.clock.offsetMs() - offsetUsed) > CLOCK_RETRY_MS;
      if (!nonceRetried && (error === 'use_dpop_nonce' || (error === 'invalid_dpop_proof' && clockMoved))) {
        nonceRetried = true;
        continue;
      }
      // the challenge says invalid_token for both; the body tells an ended sign-in from a token that is no good
      const said = error === 'invalid_token' && (await bodyError(res)) === 'signin_ended' ? 'signin_ended' : error;
      const rule = ruleFor(from, 401, said);
      if (rule === 'two-tries') {
        const held = await deps.credentials.signInEnded(accessToken, account);
        if (held === undefined || replaced) return res;
        replaced = true;
        accessToken = held;
        continue;
      }
      if (rule === 'renew' && !refreshed) {
        refreshed = true;
        accessToken = await deps.credentials.refreshAfterReject(accessToken, account);
        continue;
      }
      if (rule === 'renew') await deps.credentials.requireReauth(account);
      return res;
    }
  };

  return async (input, init) => {
    const leave = hold.enter(init?.enrolment === true);
    const { round } = hold;
    try {
      return await send(input, init ?? {}, round);
    } catch (err) {
      if (err instanceof TokenError && ruleFor('sign-in server', err.status, err.error) === 'wait') hold.failed(round);
      throw err;
    } finally {
      leave();
    }
  };
}
