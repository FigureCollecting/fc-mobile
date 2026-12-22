// OIDC code + PKCE login, tokens per sub in IndexedDB, single-flight refresh across tabs,
// the device key and its enrolment. A token or network failure never navigates and never
// removes data: it only moves `status` to 'offline' or 'reauth-required'. A local store this
// page's code cannot use (a newer build upgraded it) moves it to 'reload-required'.
import type { ReadonlySignal } from '@preact/signals';
import type { LocalDb } from '../storage/localDb';
import { ServerClock } from './clock';
import { postLogoutUriFor, redirectUriFor, type OidcConfig } from './config';
import { generateDeviceKey, type DeviceKeyRecord } from './deviceKey';
import { createDpopFetch, ENROL_PATH, type DpopCredentials, type DpopFetch } from './dpopFetch';
import { AuthRequiredError, EnrolmentError, LoginError, NetworkError, ReloadRequiredError } from './errors';
import { defaultLocks, type LockManagerLike } from './locks';
import {
  authorizeUrl,
  exchangeCode,
  idTokenClaims,
  namesAccount,
  refreshGrant,
  sameIdentity,
  signOutUrl,
  TOKEN_TIMEOUT_MS,
  TokenError,
  type TokenResponse,
} from './oidc';
import { createPkcePair, randomToken } from './pkce';
import { applyAccountCachePolicy, holdLeftImages } from '../media/accountImages';
import { moveAccountEpoch, readAccountEpoch, type AccountMove } from '../local/accountWrites';
import { StatusGate, type AuthStatus, type Ticket } from './statusGate';
import { AuthStore, type TokenRecord } from './store';
import { clearTraces } from '../report/traces';

export type { AuthStatus } from './statusGate';

export interface AuthSessionDeps {
  /** The open local store, asked for on every use: its owner reopens it once its connection is lost. */
  db: () => Promise<LocalDb>;
  config: OidcConfig;
  /** The page origin: redirect_uri, post-logout URI and every DPoP htu derive from it. */
  origin: string;
  fetch: typeof fetch;
  /** A full-page navigation (the IdP legs). */
  navigate: (url: string) => void;
  locks?: LockManagerLike;
  now?: () => number;
  deviceLabel?: string;
  /** Token endpoint and enrolment calls; a request that never answers counts as offline. */
  timeoutMs?: number;
  /** SHOWC-U6a: the device's image caches and IndexedDB, holding one account's images at a time. */
  caches?: CacheStorage;
  indexedDB?: IDBFactory;
  /** SHOWC-U6a: the device's localStorage, where the account's recent searches are. */
  localStorage?: Storage;
  /** SHOWC-U6a F1: tells every other page of the app that the account changed here (a sign-out, a sign-in): they reload. */
  announce?: () => void;
}

const PENDING_TTL_MS = 10 * 60_000;
/** Refresh this close to expiry rather than spend a round trip on a 401. */
const EXPIRY_MARGIN_MS = 5_000;
const DEFAULT_EXPIRES_IN_S = 300;
/** The longest a sign-out waits for the renewal its hint may need. */
const SIGN_OUT_RENEW_MS = 5_000;

/** Only a same-origin path, so /callback can never be turned into an open redirect. */
const safeReturnTo = (target: string): string => (/^\/(?![/\\])/.test(target) ? target : '/');

// Every status write goes through the gate with the ticket its public operation took first,
// so a newer build taking the store mid-operation is never overwritten by what that operation
// worked out before it (sessionStatusWrites.test.ts holds this file to that).
export class AuthSession implements DpopCredentials {
  private readonly gate = new StatusGate();
  readonly status: ReadonlySignal<AuthStatus> = this.gate.status;
  readonly clock: ServerClock;
  readonly config: OidcConfig;
  readonly fetch: DpopFetch;
  private readonly deps: AuthSessionDeps;
  private readonly now: () => number;
  private readonly locks: LockManagerLike;
  private readonly timeoutMs: number;
  private currentSub: string | undefined;
  private started: Promise<AuthStatus> | undefined;
  private readonly enrolling = new Map<string, Promise<DeviceKeyRecord>>();
  private epoch: string | null;
  /** Whether this page was signed in when it noted the epoch. */
  private notedSignedIn = false;
  /** ACCT-SWITCH: the sign-out under way in this page, if any. */
  private signingOut: Promise<void> | undefined;

  constructor(deps: AuthSessionDeps) {
    this.deps = deps;
    this.config = deps.config;
    this.now = deps.now ?? Date.now;
    this.locks = deps.locks ?? defaultLocks();
    this.timeoutMs = deps.timeoutMs ?? TOKEN_TIMEOUT_MS;
    this.epoch = readAccountEpoch(deps.localStorage);
    this.clock = new ServerClock(this.now);
    this.fetch = createDpopFetch({ credentials: this, clock: this.clock, fetch: deps.fetch, origin: deps.origin, now: this.now });
  }

  sub(): string | undefined {
    return this.currentSub;
  }

  /** The local store this session keeps its rows in, for the sync engine; reopened once the browser closes it. */
  localDb(): Promise<LocalDb> {
    return this.deps.db();
  }

  start(): Promise<AuthStatus> {
    this.started ??= (async () => {
      const ticket = this.gate.ticket();
      const store = await this.store();
      const sub = await store.getCurrentSub();
      const tokens = sub === undefined ? undefined : await store.getTokens(sub);
      if (sub === undefined || tokens === undefined) {
        // What an earlier build's sign-out left, or one whose clear failed or was cut off, goes before the page shows
        // anything; a phone recorded as nobody's keeps what it holds.
        await this.imagesFor(store, null).catch(() => undefined);
        return this.gate.settle(ticket, 'signed-out');
      }
      // Images an earlier build kept carry no owner: forgotten before the page shows anything as signed in. A clear that
      // fails never locks the account out: the page does without the kept images, and the next start tries again.
      await this.imagesFor(store, sub).catch(() => holdLeftImages(this.deps.caches));
      this.currentSub = sub;
      const usable = tokens.reauth !== true && (tokens.refreshToken !== undefined || !this.expiring(tokens));
      return this.gate.settle(ticket, usable ? 'signed-in' : 'reauth-required');
    })().catch((err: unknown) => {
      // Shared while pending; a failed start is not kept, so the next call retries it.
      this.started = undefined;
      throw err;
    });
    return this.started;
  }

  /**
   * start() for the page's boot: never rejects. A store that will not open leaves the page
   * 'reload-required' instead of 'loading' with an unhandled rejection; the next call retries it.
   */
  async boot(): Promise<AuthStatus> {
    const ticket = this.gate.ticket();
    try {
      return await this.start();
    } catch {
      return this.gate.settle(ticket, 'reload-required');
    }
  }

  /**
   * A newer build is taking the local store (its owner heard the versionchange): this page's
   * code cannot use it. The next call re-reads the store, so the status follows it if it clears.
   */
  reloadRequired(): void {
    this.started = undefined;
    this.gate.reloadRequired();
  }

  /**
   * ACCT-SWITCH: refused (no navigation) while this page signs out, checked as it is asked and again right before it
   * navigates. The later of two navigations wins, so an authorize asked inside the sign-out would replace the end-session
   * while the IdP still holds the last account's session, and could sign the next person in as that account.
   */
  async signIn(returnTo = '/', loginHint?: string): Promise<void> {
    if (this.signingOut !== undefined) return;
    const { verifier, challenge } = await createPkcePair();
    const state = randomToken();
    const nonce = randomToken();
    const redirectUri = redirectUriFor(this.deps.origin);
    const store = await this.store();
    await store.putPending({ state, verifier, nonce, redirectUri, returnTo: safeReturnTo(returnTo), createdAt: this.now() });
    if (this.signingOut !== undefined) return;
    this.deps.navigate(
      authorizeUrl(this.config, { redirectUri, state, challenge, nonce, ...(loginHint === undefined ? {} : { loginHint }) }),
    );
  }

  async completeSignIn(callbackUrl: string): Promise<{ sub: string; returnTo: string }> {
    const ticket = this.gate.ticket();
    await this.start();
    const params = new URL(callbackUrl).searchParams;
    const state = params.get('state');
    const pending = state === null ? undefined : await (await this.store()).takePending(state);
    // No login of ours: a spent or crafted link, so nothing it says is repeated on screen.
    if (pending === undefined) throw new LoginError('unknown_state');
    const back = pending.returnTo;
    const error = params.get('error');
    if (error !== null) throw new LoginError(error, params.get('error_description') ?? undefined, back);
    const code = params.get('code');
    if (code === null) throw new LoginError('invalid_request', 'the reply carried no code', back);
    if (this.now() - pending.createdAt > PENDING_TTL_MS) throw new LoginError('expired_state', undefined, back);

    let tokens: TokenResponse;
    try {
      tokens = await exchangeCode(
        this.config,
        this.deps.fetch,
        { code, verifier: pending.verifier, redirectUri: pending.redirectUri },
        this.timeoutMs,
      );
    } catch (err) {
      if (err instanceof TokenError) throw new LoginError(err.error, `token endpoint answered ${err.status}`, back, { cause: err });
      throw new LoginError('network', 'the sign-in service could not be reached', back, { cause: err });
    }
    let sub: string;
    try {
      const clock = this.clock.known ? { nowSeconds: this.nowSeconds() } : {};
      sub = idTokenClaims(this.config, tokens.id_token ?? '', { nonce: pending.nonce, ...clock }).sub;
    } catch (err) {
      throw new LoginError('invalid_id_token', (err as Error).message, back);
    }
    // A fresh handle: the browser may have closed the store during the exchange.
    const store = await this.store();
    // Another account's images go before this account is stored or current, so none of its calls finds them.
    try {
      await this.imagesFor(store, sub);
    } catch (err) {
      throw new LoginError('storage', "the last account's images could not be cleared", back, { cause: err });
    }
    await store.putTokens(this.record(sub, tokens));
    await store.setCurrentSub(sub);
    // LGMOB-2: a report of this account never names an id minted before its sign-in
    clearTraces();
    this.currentSub = sub;
    // ACCT-SWITCH: a page another account left in the back-forward cache reloads on its return (src/auth/restore.ts)
    this.moveEpoch('sign-in');
    this.gate.settle(ticket, 'signed-in');
    this.deps.announce?.();
    try {
      await this.deviceKey(false);
    } catch {
      // Offline or refused: enrolment is retried before the next coordinator call.
    }
    return { sub, returnTo: pending.returnTo };
  }

  /**
   * One sign-out at a time: a second Sign out while one runs leaves through it. Latched from its first statement until
   * the page leaves (signIn refuses meanwhile); one that fails releases it, so the page can try again.
   */
  async signOut(): Promise<void> {
    const ticket = this.gate.ticket();
    this.signingOut ??= this.leave(ticket).catch((err: unknown) => {
      this.signingOut = undefined;
      throw err;
    });
    return this.signingOut;
  }

  /**
   * The sign-out itself. The status shows no Sign in until the clear and the other pages' notice have run: it settles
   * signed out right before the sign-out navigation.
   */
  private async leave(ticket: Ticket): Promise<void> {
    await this.start();
    const store = await this.store();
    const sub = await store.getCurrentSub();
    let tokens: TokenRecord | undefined;
    if (sub !== undefined) {
      await this.locks.request(this.refreshLock(sub), async () => {
        tokens = await store.getTokens(sub);
        await store.deleteTokens(sub);
      });
    }
    await store.setCurrentSub(undefined);
    this.currentSub = undefined;
    // LGMOB-2: no trace id this page minted for the account may go in a later report
    clearTraces();
    // A clear that fails keeps the owner's record, so the next sign-in of another account clears first.
    await this.imagesFor(store, null).catch(() => undefined);
    this.moveEpoch('sign-out');
    // SHOWC-U6a F1: the other pages still showing this account reload, so they show and keep nothing more of it
    this.deps.announce?.();
    // The account is gone but the renewal below can take seconds: the screens wait, and read nothing of it meanwhile.
    this.gate.settle(ticket, 'loading');
    const target = await this.signOutTarget(tokens);
    this.gate.settle(ticket, 'signed-out');
    this.deps.navigate(target);
  }

  /**
   * The sign-in server's cancel address, then its end-session. An end-session endpoint the app may not leave for:
   * signed out here, and the page goes to the app's own landing page, so it still leaves (signIn stays refused till then).
   *
   * The server takes only a hint minted under its current issuer, and answers any other with an error page. A token set
   * without one (kept from before the server's move) is renewed for it first. When that fails, the sign-out goes without
   * hint and return address and ends on the server's own page; when the server cannot be reached, it ends in the app.
   */
  private async signOutTarget(tokens: TokenRecord | undefined): Promise<string> {
    const home = postLogoutUriFor(this.deps.origin);
    let hint = tokens?.idToken;
    if (tokens !== undefined && (hint === undefined || !namesAccount(this.config, hint, tokens.sub))) {
      hint = undefined;
      if (tokens.refreshToken !== undefined) {
        try {
          const timeoutMs = Math.min(this.timeoutMs, SIGN_OUT_RENEW_MS);
          const renewed = (await refreshGrant(this.config, this.deps.fetch, tokens.refreshToken, timeoutMs)).id_token;
          if (renewed !== undefined && namesAccount(this.config, renewed, tokens.sub)) hint = renewed;
        } catch (err) {
          if (err instanceof NetworkError) return home;
        }
      }
    }
    return signOutUrl(this.config, { postLogoutRedirectUri: home, ...(hint === undefined ? {} : { idTokenHint: hint }) }) ?? home;
  }

  // ------------------------------------------------------------ DpopCredentials

  async accessToken(account?: string): Promise<string> {
    const ticket = this.gate.ticket();
    const sub = await this.requireSub(ticket, account);
    const tokens = await this.requireTokens(sub, ticket);
    return this.expiring(tokens) ? this.refresh(tokens.accessToken, ticket, account) : tokens.accessToken;
  }

  async refreshAfterReject(rejected: string, account?: string): Promise<string> {
    const ticket = this.gate.ticket();
    return this.refresh(rejected, ticket, account);
  }

  private async refresh(rejected: string, ticket: Ticket, account?: string): Promise<string> {
    const sub = await this.requireSub(ticket, account);
    return this.locks.request(this.refreshLock(sub), async () => {
      const tokens = await this.requireTokens(sub, ticket);
      // Another tab or call refreshed while this one waited for the lock.
      if (tokens.accessToken !== rejected && !this.expiring(tokens)) return tokens.accessToken;
      if (tokens.reauth === true || tokens.refreshToken === undefined) return this.reauth(tokens, ticket);
      let answer: TokenResponse;
      try {
        answer = await refreshGrant(this.config, this.deps.fetch, tokens.refreshToken, this.timeoutMs);
      } catch (err) {
        if (err instanceof TokenError && err.error === 'invalid_grant') return this.reauth(tokens, ticket);
        if (err instanceof NetworkError) this.gate.settle(ticket, 'offline');
        throw err;
      }
      // Stored first, through a fresh handle (the browser may have closed the store during the
      // request): the IdP has already retired the old refresh token.
      await (await this.store()).putTokens(this.record(sub, answer, tokens));
      if (answer.id_token !== undefined && !sameIdentity(this.config, answer.id_token, sub)) return this.reauth(tokens, ticket);
      this.gate.settle(ticket, 'signed-in');
      return answer.access_token;
    });
  }

  async requireReauth(account?: string): Promise<void> {
    const ticket = this.gate.ticket();
    const sub = await this.requireSub(ticket, account);
    await this.reauth(await this.requireTokens(sub, ticket), ticket).catch(() => undefined);
  }

  async deviceKey(enrolment: boolean, account?: string): Promise<DeviceKeyRecord> {
    const ticket = this.gate.ticket();
    const sub = await this.requireSub(ticket, account);
    const store = await this.store();
    const key = (await store.getDeviceKey(sub)) ?? (await store.addDeviceKey(await generateDeviceKey(sub, this.now())));
    if (enrolment || key.deviceId !== undefined) return key;
    let pending = this.enrolling.get(sub);
    if (pending === undefined) {
      pending = this.enrol(store, key).finally(() => this.enrolling.delete(sub));
      this.enrolling.set(sub, pending);
    }
    return pending;
  }

  // ------------------------------------------------------------ internals

  /**
   * SHOWC-U6a: the device's image caches now belong to `sub` (null: signed out, nobody's). The one call of the account
   * cache policy (src/media/accountImages.ts applyAccountCachePolicy); the owner is recorded only once it has run.
   */
  private async imagesFor(store: AuthStore, sub: string | null): Promise<void> {
    const prev = await store.getImagesOwner();
    try {
      await applyAccountCachePolicy(prev, sub, { caches: this.deps.caches, indexedDB: this.deps.indexedDB, localStorage: this.deps.localStorage, localDb: this.deps.db });
    } finally {
      // this page writes for the device's account from here: its own clear moved the epoch, if any did
      this.epoch = readAccountEpoch(this.deps.localStorage);
      this.notedSignedIn = sub !== null;
    }
    if (prev !== sub) await store.setImagesOwner(sub);
  }

  /**
   * SHOWC-U6a F1: whether this page may still write (src/local/accountWrites.ts). Not once another page cleared an account's
   * images since this one noted the epoch signed in, whatever its session says now (a token request turns a stale page's
   * sub undefined). A page that noted it signed out writes nothing of an account, and keeps writing its own.
   */
  current(): boolean {
    return !this.notedSignedIn || readAccountEpoch(this.deps.localStorage) === this.epoch;
  }

  private async enrol(store: AuthStore, key: DeviceKeyRecord): Promise<DeviceKeyRecord> {
    const res = await this.fetch(`${this.deps.origin}${ENROL_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label: this.deps.deviceLabel ?? 'fc-mobile web' }),
      signal: AbortSignal.timeout(this.timeoutMs),
      enrolment: true,
      // ACCT-SWITCH: as the key's own account only, so another account's deviceId never lands on this key's record
      account: key.sub,
    });
    const body = (await res.json().catch(() => ({}))) as { deviceId?: unknown; enrolledAt?: unknown };
    if ((res.status !== 200 && res.status !== 201) || typeof body.deviceId !== 'string') throw new EnrolmentError(res.status);
    const next: DeviceKeyRecord = {
      ...key,
      deviceId: body.deviceId,
      ...(typeof body.enrolledAt === 'string' ? { enrolledAt: body.enrolledAt } : {}),
    };
    await store.putDeviceKey(next);
    return next;
  }

  /** The refresh token is dead: keep everything else, and wait for an interactive sign-in. */
  private async reauth(tokens: TokenRecord, ticket: Ticket): Promise<never> {
    const { refreshToken: _dropped, ...rest } = tokens;
    await (await this.store()).putTokens({ ...rest, reauth: true });
    this.gate.settle(ticket, 'reauth-required');
    throw new AuthRequiredError('reauth');
  }

  private record(sub: string, t: TokenResponse, previous?: TokenRecord): TokenRecord {
    const expiresIn = typeof t.expires_in === 'number' ? t.expires_in : DEFAULT_EXPIRES_IN_S;
    const refreshToken = t.refresh_token ?? previous?.refreshToken;
    const idToken = t.id_token ?? previous?.idToken;
    return {
      sub,
      accessToken: t.access_token,
      expiresAt: this.now() + expiresIn * 1000,
      scope: t.scope ?? previous?.scope ?? this.config.scope,
      ...(refreshToken === undefined ? {} : { refreshToken }),
      ...(idToken === undefined ? {} : { idToken }),
    };
  }

  /**
   * The device's account, read now. ACCT-SWITCH: a request made for `account` refuses any other, before this page's
   * view of its account moves (its tokens and key are then read by that account's key, so never another's).
   */
  private async requireSub(ticket: Ticket, account?: string): Promise<string> {
    await this.start();
    const sub = await (await this.store()).getCurrentSub();
    if (account !== undefined && sub !== account) throw new AuthRequiredError('account_changed');
    this.currentSub = sub;
    if (sub === undefined) {
      // ACCT-SWITCH: a sign-out under way settles it itself, once it has cleared
      if (this.signingOut === undefined) this.gate.settle(ticket, 'signed-out');
      throw new AuthRequiredError('signed_out');
    }
    return sub;
  }

  private async requireTokens(sub: string, ticket: Ticket): Promise<TokenRecord> {
    const tokens = await (await this.store()).getTokens(sub);
    if (tokens === undefined) {
      if (this.signingOut === undefined) this.gate.settle(ticket, 'signed-out');
      throw new AuthRequiredError('signed_out');
    }
    return tokens;
  }

  /**
   * ACCT-SWITCH: the account changed here: the device's epoch moves on, and this page notes it as its own (a restore
   * spares only a sign-in's move its reload, src/auth/restore.ts).
   */
  private moveEpoch(kind: AccountMove): void {
    moveAccountEpoch(this.deps.localStorage, kind);
    this.epoch = readAccountEpoch(this.deps.localStorage);
  }

  private expiring(tokens: TokenRecord): boolean {
    return tokens.expiresAt - this.now() <= EXPIRY_MARGIN_MS;
  }

  private nowSeconds(): number {
    return Math.floor(this.clock.serverNow() / 1000);
  }

  private refreshLock(sub: string): string {
    return `fc-auth-refresh:${sub}`;
  }

  /** A VersionError is a newer build's store: no retry of this code opens it, only a reload. */
  private async store(): Promise<AuthStore> {
    try {
      return new AuthStore(await this.deps.db());
    } catch (err) {
      if ((err as { name?: unknown } | null)?.name !== 'VersionError') throw err;
      this.reloadRequired();
      throw new ReloadRequiredError({ cause: err });
    }
  }
}
