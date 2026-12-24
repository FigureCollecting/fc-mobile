// What a server says about the sign-in, and what the app does: the one table for it. dpopFetch.ts and session.ts act on it.

export type SignInAnswerFrom = 'coordinator' | 'new device key' | 'sign-in server';

/**
 * renew: once, and send the call again.
 * two-tries: wait for the person to press "Sign in"; then one silent sign-in and, if that brings the ended one back, one full one.
 * full-sign-in: the same without the silent try. Nothing on the device is deleted: the sign-in itself has not ended.
 * wait: still signed in; the calls that follow are held back, for longer each time, and one goes out to ask again.
 */
export type SignInAction = 'renew' | 'two-tries' | 'full-sign-in' | 'wait';

interface SignInRule {
  from: readonly SignInAnswerFrom[];
  status: number | '4xx' | '5xx';
  /** The `error` of the answer; absent: whatever it says. */
  error?: string;
  does: SignInAction;
}

export const SIGN_IN_RULES: readonly SignInRule[] = [
  { from: ['coordinator', 'new device key'], status: 401, error: 'invalid_token', does: 'renew' },
  { from: ['coordinator'], status: 401, error: 'signin_ended', does: 'two-tries' },
  // A new key is taken only shortly after the sign-in, whose time neither a renewal nor a silent sign-in moves.
  { from: ['new device key'], status: 401, error: 'signin_ended', does: 'full-sign-in' },
  { from: ['coordinator', 'new device key'], status: 503, error: 'signin_unconfirmed', does: 'wait' },
  { from: ['sign-in server'], status: '4xx', error: 'invalid_grant', does: 'two-tries' },
  { from: ['sign-in server'], status: '5xx', does: 'wait' },
];

/** undefined: the answer says nothing about the sign-in, and goes to the caller as it is. */
export function ruleFor(from: SignInAnswerFrom, status: number, error: unknown): SignInAction | undefined {
  const matches = (r: SignInRule): boolean =>
    r.from.includes(from) &&
    (r.status === status || r.status === `${Math.floor(status / 100)}xx`) &&
    (r.error === undefined || r.error === error);
  return SIGN_IN_RULES.find(matches)?.does;
}
