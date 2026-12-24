const AUTH_REQUIRED_MESSAGE = {
  signed_out: 'sign in to sync',
  reauth: 'the session needs signing in again',
  account_changed: 'the account this request was made for is no longer signed in here',
} as const;

/**
 * No usable session: signed out, or the refresh token is gone (only an interactive sign-in helps), or (ACCT-SWITCH) a
 * request made for one account found another signed in at token time.
 */
export class AuthRequiredError extends Error {
  readonly reason: 'signed_out' | 'reauth' | 'account_changed';

  constructor(reason: 'signed_out' | 'reauth' | 'account_changed') {
    super(AUTH_REQUIRED_MESSAGE[reason]);
    this.name = 'AuthRequiredError';
    this.reason = reason;
  }
}

/**
 * This page's code cannot use the local store: a newer build upgraded it, or it would not open
 * at boot. Nothing in the store was touched; a reload (into the newest build) continues.
 */
export class ReloadRequiredError extends Error {
  constructor(options?: ErrorOptions) {
    super('this page needs a reload', options);
    this.name = 'ReloadRequiredError';
  }
}

/** The request never got an answer (offline, DNS, connection reset). Nothing about the session changed. */
export class NetworkError extends Error {
  constructor(cause: unknown) {
    super('network unreachable', { cause });
    this.name = 'NetworkError';
  }
}

/**
 * Nobody can tell right now whether the sign-in is still good: the coordinator said so, or a call was held back because
 * it did a moment ago. Nothing about the session changed; the app tries again by itself (src/auth/dpopFetch.ts).
 */
export class SignInUnconfirmedError extends Error {
  constructor() {
    super('the sign-in cannot be checked right now');
    this.name = 'SignInUnconfirmedError';
  }
}

/**
 * The /callback leg failed; `code` is the OAuth error or one of ours. `returnTo` is set only
 * when the reply matched a login this device started (a safe same-origin path).
 */
export class LoginError extends Error {
  readonly code: string;
  readonly returnTo: string | undefined;

  constructor(code: string, detail?: string, returnTo?: string, options?: ErrorOptions) {
    super(detail === undefined ? code : `${code}: ${detail}`, options);
    this.name = 'LoginError';
    this.code = code;
    this.returnTo = returnTo;
  }
}

/** POST /api/auth/devices answered with something other than 200/201. */
export class EnrolmentError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`device enrolment refused (${status})`);
    this.name = 'EnrolmentError';
    this.status = status;
  }
}
