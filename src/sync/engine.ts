// The client sync engine (WK-13): hydrate, drain, reachability.
//
// One pass, in the order sync.proto rule 6 asks for (push before pull):
//   1. a Status probe bounded at 3 s: the reachability test (never navigator.onLine) and the clock
//      sample the store anchors its HLC to, taken at the midpoint of the round trip;
//   2. drain: frozen Push batches of at most 100 events, each under one client_id the store keeps,
//      so a batch whose answer was lost goes again byte for byte and is answered DUPLICATE (while the
//      Diagnostic ids switch is off it goes without its origin_trace ids, which replay identity leaves out);
//   3. pull: Delta from the stored cursor in pages of 500 until has_more is false, applying a server
//      transaction only once the event carrying its commit_cursor has arrived (rule 7), and parking
//      the cursor at that commit. An unreadable cursor (INVALID_ARGUMENT) replays from '' onto an
//      empty replica, the outbox untouched;
//   4. GetProducts, in batches of 200, for the figures the user holds (occ/*/head and uf/* rows)
//      that have no card, a card older than 24 h, or a card stored under an older CARD_SCHEMA_VERSION.
//      A pull-to-refresh (refreshCards) makes every card due, at most once per FORCE_REFRESH_MIN_MS.
// Passes run one at a time on: start, online, offline (so the status reads unreachable at once),
// visibilitychange to visible, pageshow, 1 s after a local write, a full-jitter backoff (cap 2 s
// doubling to 5 min) while the page is visible, and, when pollMs is set, every pollMs while the page
// is visible and in sync (an idle session hears other devices' edits).
// A local write commits to the store (facets and outbox, one IndexedDB transaction) before any
// network and never waits for it; the outbox is the store's, so a restart replays it.
// While the session needs a sign-in or a reload, nothing goes out and nothing is lost: edits stay
// in the outbox. The engine reads facet rows only through the store's index fields (family,
// head_id), never parsing a key, and never writes the auth status.
import { signal, type ReadonlySignal } from '@preact/signals';
import { Code, ConnectError, createContextValues, type CallOptions, type Client } from '@connectrpc/connect';
import {
  isCanonicalVersion,
  type CatalogService,
  type HlcClock,
  type SyncEvent,
  type SyncService,
} from '@figurecollecting/fc-api-contract';
import { diagIdsClearDone, diagIdsClearPending } from '../auth/diagIds';
import { originTracesMayLeave, withoutOriginTraces } from '../auth/originTraceGate';
import { kActionTrace, newTraceId } from '../auth/trace';
import type { LocalDb } from '../storage/localDb';
import { clearOriginTraces } from '../storage/originTraces';
import { CARD_SCHEMA_VERSION } from '../storage/records';
import type { OutboxEntry } from '../storage/records';
import { isHeld, type UserStore } from '../storage/userStore';

export const DELTA_PAGE = 500;
export const PRODUCT_BATCH = 200;
export const PUSH_BATCH = 100;
export const PROBE_TIMEOUT_MS = 3_000;
/** Any other call that has not answered by then counts as unreachable; its batch is retried as sent. */
export const CALL_TIMEOUT_MS = 30_000;
export const PRODUCT_TTL_MS = 24 * 60 * 60 * 1000;
/**
 * How long a labelled head (uf/label: a figure no store lists) the catalogue answered `unresolved` is left alone
 * (GK2-IMPORT-2): asking every pass finds nothing new. Long, since such a head rarely gains a product; a pull-to-refresh
 * asks anyway. An unlabelled head the catalogue does not know is never remembered (see hydrateProducts).
 */
export const UNRESOLVED_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** CARD-REFRESH-1: a pull-to-refresh refetches every card at most this often; a pull inside it is a plain sync. */
export const FORCE_REFRESH_MIN_MS = 5 * 60 * 1000;
export const WRITE_DELAY_MS = 1_000;
/** OFFLINE-BANNER-1: how long a cold launch waits to retry its first failed probe (the backoff is for the next failures). */
export const COLD_RETRY_MS = 1_500;
export const BACKOFF_MIN_MS = 2_000;
export const BACKOFF_MAX_MS = 5 * 60 * 1000;
/** Push rounds in one pass, a guard against a store that never empties. */
const MAX_ROUNDS = 10_000;
/** Delta pages in one walk (5 M events), a guard against a feed that never ends; the next pass resumes from the commit. */
const MAX_DELTA_PAGES = 10_000;
/** GetProducts pages for one batch of 200 refs, a guard against a token that never ends. */
const MAX_PRODUCT_PAGES = 1_000;

export type SyncCalls = Pick<Client<typeof SyncService>, 'status' | 'delta' | 'push'>;
export type CatalogCalls = Pick<Client<typeof CatalogService>, 'getProducts'>;
/** hide: the page is hiding with a held preference queued; that pass flushes it (PREF_HOLD_MS). */
export type SyncTrigger = 'start' | 'online' | 'offline' | 'visible' | 'pageshow' | 'write' | 'retry' | 'poll' | 'auth' | 'manual' | 'hide';
/** connecting: the first probe of a launch failed and its one short retry is pending (OFFLINE-BANNER-1); not yet unreachable. */
export type Reachability = 'unknown' | 'connecting' | 'reachable' | 'unreachable';
/** unreachable: retry on the backoff; paused: wait for the session (sign in, reload); error: retry on the backoff. */
export type FailureKind = 'unreachable' | 'paused' | 'error';

export interface RejectedEdit {
  id: number;
  facet_key: string;
  reason: string;
}

/**
 * LOADBAR (Ross 11-03): what of the catalogue a pass is loading, for the app to show while it loads on a weak link: the
 * pull's pages walked so far (how many are to come is not known), then the cards fetched of those due.
 */
export type CatalogueLoading = { step: 'pull'; pages: number } | { step: 'cards'; done: number; total: number };

export interface SyncState {
  reachability: Reachability;
  phase: 'idle' | 'syncing' | 'paused';
  /** Changes not yet answered by the server (pending, in flight, or owed a re-mint), one per intent. */
  pending: number;
  /** REJECTED edits the server would not take and the user has not dismissed. */
  rejected: RejectedEdit[];
  /** Facets whose value from this device another device replaced. */
  overwritten: number;
  lastSyncedAt: number | null;
  lastError: string | null;
  /**
   * LOADBAR: set while a pass loads the catalogue: a first load or a replay (the pull from no cursor), a pull past its
   * first page, the cards due. Null otherwise: a pass that pulls one page and has no card due loads nothing to show, and
   * every pass ends with it null, however it ends.
   */
  loading: CatalogueLoading | null;
}

interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
}

export interface SyncEngineDeps {
  /** The signed-in user's store; asked for on every pass, so a new connection or user is picked up. */
  store: () => Promise<UserStore>;
  /** This device's local database, every account's rows, signed in or not: the Diagnostic ids clear reaches it here. */
  localDb?: () => Promise<LocalDb>;
  sync: SyncCalls;
  catalog: CatalogCalls;
  /** True while the session cannot sync (sign in to sync, reload required): nothing goes out. */
  blocked?: () => boolean;
  clock?: HlcClock;
  timers?: Timers;
  random?: () => number;
  /** AbortSignal.timeout by default. */
  timeoutSignal?: (ms: number) => AbortSignal;
  /** Where online, offline and pageshow fire; none in tests that drive trigger() by hand. */
  window?: EventTarget;
  /** Pull every pollMs while the page is visible and the last pass succeeded; none when unset. */
  pollMs?: number;
  /**
   * A cold launch's first failed probe reads 'connecting' and is retried once after COLD_RETRY_MS before the engine
   * says 'unreachable' (OFFLINE-BANNER-1: the radio, DNS and TLS are still warming). The app sets it; the engine
   * tests that fail the first probe by hand leave it off.
   */
  coldRetry?: boolean;
  document?: EventTarget & { visibilityState: DocumentVisibilityState };
  /**
   * Runs after every complete pull (Delta to has_more false, or the replay that replaced the replica), never after one cut
   * off: SC-MOBILE-PREFS PR-4's one-time push (src/local/legacyPush.ts). When it queued anything, the pass pushes again,
   * then runs it once more (the push answered, it removes what it carried).
   */
  afterPull?: (store: UserStore) => Promise<boolean>;
}

class ProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProtocolError';
  }
}

/** Full jitter: uniform in [0, min(5 min, 2 s * 2^attempt)). */
export function backoffDelay(attempt: number, random: () => number): number {
  const cap = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** Math.min(attempt, 30));
  return Math.floor(random() * cap);
}

const UNREACHABLE = new Set([Code.Unavailable, Code.DeadlineExceeded, Code.Canceled]);
const PAUSED = new Set([Code.Unauthenticated, Code.FailedPrecondition]);

export function classify(err: unknown): FailureKind {
  const name = (err as { name?: unknown } | null)?.name;
  if (err instanceof ConnectError) {
    if (UNREACHABLE.has(err.code)) return 'unreachable';
    if (PAUSED.has(err.code)) return 'paused';
    return 'error';
  }
  if (name === 'TimeoutError' || name === 'AbortError' || name === 'NetworkError' || err instanceof TypeError) return 'unreachable';
  if (name === 'AuthRequiredError' || name === 'ReloadRequiredError' || name === 'VersionError') return 'paused';
  return 'error';
}

/** A thrown value's class name alone, never its message: safe to log. */
const errorName = (err: unknown): string => {
  const name: unknown = Object(err).name;
  return typeof name === 'string' ? name : 'unknown';
};

// A DOMException is not always an Error (jsdom, some engines): read any message it carries.
const message = (err: unknown): string => {
  const text = (err as { message?: unknown } | null)?.message;
  return typeof text === 'string' ? text : String(err);
};

/** The call, and a rejection when its signal aborts even if the call ignores it. */
function bounded<T>(signal: AbortSignal, call: (signal: AbortSignal) => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = (): void => reject(signal.reason);
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort, { once: true });
    call(signal).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

const systemClock: HlcClock = { wallMs: () => Date.now(), monoMs: () => performance.now() };
const systemTimers: Timers = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id as ReturnType<typeof globalThis.setTimeout>),
};

export class SyncEngine {
  private readonly deps: SyncEngineDeps;
  private readonly clock: HlcClock;
  private readonly timers: Timers;
  private readonly random: () => number;
  private readonly timeoutSignal: (ms: number) => AbortSignal;
  readonly #state = signal<SyncState>({
    reachability: 'unknown',
    phase: 'idle',
    pending: 0,
    rejected: [],
    overwritten: 0,
    lastSyncedAt: null,
    lastError: null,
    loading: null,
  });
  readonly state: ReadonlySignal<SyncState> = this.#state;
  readonly #changes = signal(0);
  /** Moves whenever what the local store shows may have changed: a pass, a write, a dismissal. */
  readonly changes: ReadonlySignal<number> = this.#changes;
  private running: Promise<void> | undefined;
  private again = false;
  /** CARD-REFRESH-1: when a pull-to-refresh last forced the cards (the rate limit), and, while one is owed, when it was asked for. */
  private forcedAt: number | undefined;
  private cardsSince: number | undefined;
  private attempt = 0;
  /** OFFLINE-BANNER-1: the server has answered a probe this session; the one cold retry is spent; the retry scheduled next is that one. */
  private reached = false;
  private coldSpent = false;
  private coldRetryNext = false;
  private retryTimer: unknown;
  private writeTimer: unknown;
  /** The pass due when the oldest held preference edit reaches PREF_HOLD_MS. */
  private holdTimer: unknown;
  /** The next pass sends held preference edits at once (a page hide). */
  private flushNext = false;
  private started = false;
  private stopped = false;
  /** The pass's random trace id: its Status, Push, Delta and GetProducts calls share it, each on its own span. */
  private passTrace: string | undefined;
  private clearFailureSaid = false;

  constructor(deps: SyncEngineDeps) {
    this.deps = deps;
    this.clock = deps.clock ?? systemClock;
    this.timers = deps.timers ?? systemTimers;
    this.random = deps.random ?? Math.random;
    this.timeoutSignal = deps.timeoutSignal ?? ((ms) => AbortSignal.timeout(ms));
  }

  // ------------------------------------------------------------ triggers

  /** Listen for the triggers and run the first pass. */
  start(): void {
    if (this.started || this.stopped) return;
    this.started = true;
    this.deps.window?.addEventListener('online', this.onOnline);
    this.deps.window?.addEventListener('offline', this.onOffline);
    this.deps.window?.addEventListener('pageshow', this.onPageShow);
    this.deps.window?.addEventListener('pagehide', this.onPageHide);
    this.deps.document?.addEventListener('visibilitychange', this.onVisibility);
    // An off whose clear never committed (Settings before this engine was published, the app closed mid-clear,
    // a failed write) is completed at every start, signed in or not, and before every drain (below), whatever
    // the switch says by then: its marker stays until a clear commits.
    if (!originTracesMayLeave()) void this.clearOriginTraces().catch(() => undefined);
    void this.trigger('start');
  }

  stop(): void {
    this.stopped = true;
    this.deps.window?.removeEventListener('online', this.onOnline);
    this.deps.window?.removeEventListener('offline', this.onOffline);
    this.deps.window?.removeEventListener('pageshow', this.onPageShow);
    this.deps.window?.removeEventListener('pagehide', this.onPageHide);
    this.deps.document?.removeEventListener('visibilitychange', this.onVisibility);
    this.clearRetry();
    this.timers.clearTimeout(this.writeTimer);
    this.timers.clearTimeout(this.holdTimer);
  }

  private readonly onOnline = (): void => void this.trigger('online');
  private readonly onOffline = (): void => void this.trigger('offline');
  private readonly onPageShow = (): void => void this.trigger('pageshow');
  private readonly onPageHide = (): void => void this.flushHeld();
  private readonly onVisibility = (): void => {
    if (this.visible()) void this.trigger('visible');
    else {
      this.clearRetry();
      void this.flushHeld();
    }
  };

  // The page may not come back: a held preference edit goes now. Nothing held, no pass.
  private async flushHeld(): Promise<void> {
    try {
      if (!(await (await this.deps.store()).holdsHeld())) return;
    } catch {
      return; // no store (signed out, closed): nothing of this user's to send
    }
    this.flushNext = true;
    await this.trigger('hide');
  }

  /** Run a pass now; one already running takes one more pass after it. Resolves when the passes end. */
  trigger(reason: SyncTrigger): Promise<void> {
    if (this.stopped) return Promise.resolve();
    // the browser itself says there is no network: that is no cold launch to wait out
    if (reason === 'offline') this.coldSpent = true;
    this.clearRetry();
    if (this.running !== undefined) {
      this.again = true;
      return this.running;
    }
    this.set({ phase: 'syncing' });
    this.running = this.loop().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  /**
   * Pull-to-refresh (CARD-REFRESH-1): a pass that refetches the card of every figure held, whatever its age, not only
   * those past the 24 h TTL. At most once per FORCE_REFRESH_MIN_MS: a pull inside that is a plain pass. A pass the
   * network cuts short leaves the rest owed, and the retry fetches only the cards not fetched since the pull.
   */
  refreshCards(): Promise<void> {
    const now = this.clock.wallMs();
    if (this.forcedAt === undefined || now - this.forcedAt >= FORCE_REFRESH_MIN_MS) {
      this.forcedAt = now;
      this.cardsSince = now;
    }
    return this.trigger('manual');
  }

  /** A local write happened: show it as pending now, sync 1 s later (once for a burst). */
  notifyWrite(): void {
    this.timers.clearTimeout(this.writeTimer);
    this.writeTimer = this.timers.setTimeout(() => void this.trigger('write'), WRITE_DELAY_MS);
  }

  /**
   * Make a local edit through the store, then schedule its sync. One call is one user action: every edit
   * it mints, in every group, carries one fresh random origin_trace (the store stamps it while diagIdsOn()).
   */
  async write<T>(fn: (store: UserStore) => Promise<T>): Promise<T> {
    const store = await this.deps.store();
    const out = await fn(store.withAction(newTraceId()));
    this.notifyWrite();
    await this.refresh(store);
    this.changed();
    return out;
  }

  /**
   * The Diagnostic ids switch went off: every outbox row on this device, of any account and in any state, a frozen
   * batch included, drops its origin_trace (storage/originTraces.ts). Needs no signed-in user or enrolled store.
   * Once the clear has committed, the off it was owed for is done (its marker goes); a newer off keeps its own.
   */
  async clearOriginTraces(): Promise<void> {
    if (this.deps.localDb === undefined) throw new Error('no local database to clear diagnostic ids from');
    const mark = diagIdsClearPending();
    try {
      await clearOriginTraces(await this.deps.localDb());
    } catch (err) {
      // Not silent, and said once: the marker stays and no id goes out until a clear commits.
      if (!this.clearFailureSaid) {
        this.clearFailureSaid = true;
        console.warn(`[sync] the diagnostic ids clear failed (${errorName(err)}); no diagnostic id is sent until it succeeds`);
      }
      throw err;
    }
    if (mark !== undefined) diagIdsClearDone(mark);
  }

  /** Read through the signed-in user's store. */
  async read<T>(fn: (store: UserStore) => Promise<T>): Promise<T> {
    return fn(await this.deps.store());
  }

  /** The user has read the REJECTED edits shown; they stay in the store, marked seen. */
  async dismissRejected(): Promise<void> {
    const store = await this.deps.store();
    await store.dismissRejected(this.#state.peek().rejected.map((r) => r.id));
    await this.refresh(store);
    this.changed();
  }

  private changed(): void {
    this.#changes.value += 1;
  }

  private visible(): boolean {
    return this.deps.document === undefined || this.deps.document.visibilityState === 'visible';
  }

  private clearRetry(): void {
    if (this.retryTimer === undefined) return;
    this.timers.clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
  }

  private set(patch: Partial<SyncState>): void {
    this.#state.value = { ...this.#state.peek(), ...patch };
  }

  // ------------------------------------------------------------ one pass

  private async loop(): Promise<void> {
    let outcome: 'ok' | FailureKind;
    // A trigger during a pass gets one more pass whatever this one came to: a sign-in that lands
    // while boot still held sync, or 'online' during a pass that found the network down.
    do {
      this.again = false;
      outcome = await this.pass();
    } while (this.again && !this.stopped);
    // Only the session holds sync. A refusal it did not turn into a held status (a proof the
    // browser replayed on its own and the server refused as a replay) is retried like any failure.
    if (outcome === 'paused' && this.deps.blocked?.() !== true) outcome = 'error';
    this.set({ phase: outcome === 'paused' ? 'paused' : 'idle' });
    if (outcome === 'ok') {
      this.attempt = 0;
      this.schedulePoll();
    } else if (outcome !== 'paused') this.scheduleRetry();
  }

  // The next pull of an idle session; any trigger before it clears it, as it clears a retry.
  private schedulePoll(): void {
    const { pollMs } = this.deps;
    if (pollMs === undefined || this.stopped || !this.visible()) return;
    this.retryTimer = this.timers.setTimeout(() => {
      this.retryTimer = undefined;
      void this.trigger('poll');
    }, pollMs);
  }

  // One pass when the oldest held preference edit is due; a later hold replaces an earlier timer.
  private scheduleHold(until: number): void {
    this.timers.clearTimeout(this.holdTimer);
    this.holdTimer = this.timers.setTimeout(() => {
      this.holdTimer = undefined;
      void this.trigger('write');
    }, Math.max(0, until - this.clock.wallMs()));
  }

  private scheduleRetry(): void {
    // the retry after a cold launch's first failure is the short one, and does not count toward the backoff
    const cold = this.coldRetryNext;
    this.coldRetryNext = false;
    if (this.stopped || !this.visible()) return;
    const delay = cold ? COLD_RETRY_MS : backoffDelay(this.attempt, this.random);
    if (!cold) this.attempt += 1;
    this.retryTimer = this.timers.setTimeout(() => {
      this.retryTimer = undefined;
      void this.trigger('retry');
    }, delay);
  }

  private async pass(): Promise<'ok' | FailureKind> {
    if (this.deps.blocked?.() === true) {
      // Nothing goes out, but what waits is still shown (after a reload into 'sign in to sync').
      await this.deps
        .store()
        .then((store) => this.refresh(store))
        .catch(() => undefined);
      this.changed();
      return 'paused';
    }
    let store: UserStore | undefined;
    this.passTrace = newTraceId();
    // Taken by this pass: a pass that fails before its drain leaves the held edits to the hold timer or the next hide.
    const flush = this.flushNext;
    this.flushNext = false;
    try {
      store = await this.deps.store();
      // What waits is counted before the probe: a boot into a dead network shows it at once.
      await this.refresh(store);
      await this.probe(store);
      await this.drain(store, flush);
      await this.pull(store);
      const after = this.deps.afterPull;
      if (after !== undefined && (await after(store))) {
        await this.drain(store, flush);
        await after(store);
      }
      await this.hydrateProducts(store);
      this.set({ lastSyncedAt: this.clock.wallMs(), lastError: null });
      return 'ok';
    } catch (err) {
      const kind = classify(err);
      if (kind === 'error') console.warn('[sync] pass failed:', message(err));
      // OFFLINE-BANNER-1: a launch's first failed probe is 'connecting', and gets one short retry before 'unreachable'
      const cold = kind === 'unreachable' && this.deps.coldRetry === true && !this.reached && !this.coldSpent;
      if (cold) {
        this.coldSpent = true;
        this.coldRetryNext = true;
      }
      this.set({ lastError: message(err), ...(kind === 'unreachable' ? { reachability: cold ? ('connecting' as const) : ('unreachable' as const) } : {}) });
      return kind;
    } finally {
      this.set({ loading: null });
      if (store !== undefined) await this.refresh(store).catch(() => undefined);
      this.changed();
    }
  }

  // The Status probe: reachability, and the HLC's clock sample with its round trip clamped
  // into [0, the probe's bound] (a monotonic glitch or a stalled tab must not skew the offset).
  private async probe(store: UserStore): Promise<void> {
    const sent = this.clock.monoMs();
    const status = await bounded(this.timeoutSignal(PROBE_TIMEOUT_MS), (signal) => this.deps.sync.status({}, this.options(signal)));
    const rtt = Math.min(Math.max(this.clock.monoMs() - sent, 0), PROBE_TIMEOUT_MS);
    if (!isCanonicalVersion(status.serverNowIso)) throw new ProtocolError(`unreadable server_now_iso: ${JSON.stringify(status.serverNowIso)}`);
    this.reached = true;
    this.set({ reachability: 'reachable' });
    await store.onStatus(status, rtt);
  }

  private call<T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    return bounded(this.timeoutSignal(CALL_TIMEOUT_MS), fn);
  }

  private options(signal: AbortSignal): CallOptions {
    return { signal, contextValues: createContextValues().set(kActionTrace, this.passTrace) };
  }

  private async drain(store: UserStore, flush = false): Promise<void> {
    // While off, or while an off's clear is owed, the idempotent clear runs first. If it fails the drain goes on,
    // and no Push below carries an id: one may still be on a row from before the off.
    const cleared = originTracesMayLeave() || (await this.clearOriginTraces().then(() => true, () => false));
    const strip = () => !cleared || !originTracesMayLeave();
    let probed = false;
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const next = await store.nextBatch(PUSH_BATCH, { flush });
      if (next.kind === 'empty') return;
      if (next.kind === 'held') {
        this.scheduleHold(next.until);
        return;
      }
      if (next.kind === 'status_required') {
        if (probed) throw new ProtocolError('the store keeps asking for a Status');
        await this.probe(store);
        probed = true;
        continue;
      }
      probed = false;
      // Read again at the send: an off after the batch was frozen still sends no id, and the batch without them
      // is the same batch to the coordinator (C3 leaves origin_trace out of replay identity).
      const answer = await this.call((signal) =>
        this.deps.sync.push(strip() ? withoutOriginTraces(next.batch.request) : next.batch.request, this.options(signal)),
      );
      await store.recordPush(next.batch.clientId, answer);
      // A REJECTED edit owes a fresh Status before the next mint (rule 5); a version_future one is re-minted by it.
      if ((await store.getMeta()).rejected_past !== null) {
        await this.probe(store);
        probed = true;
      }
    }
  }

  private async pull(store: UserStore): Promise<void> {
    const { cursor, replay_owed: replayOwed } = await store.getMeta();
    // SC-MOBILE-PREFS B2: erased recents (a sign-out) owe the account a replay: the cursor is already past its list.
    if (replayOwed !== true) {
      try {
        await this.walk(cursor, (events, commit) => store.apply(events, { cursor: commit }).then(() => undefined));
        return;
      } catch (err) {
        if (!(err instanceof ConnectError) || err.code !== Code.InvalidArgument) throw err;
      }
    }
    // The cursor is unreadable here (a restored server), or a replay is owed: replay the whole feed onto an empty replica.
    const all: SyncEvent[] = [];
    let last = '';
    await this.walk('', async (events, commit) => {
      all.push(...events);
      last = commit;
    });
    await store.replaceReplica(all, last);
  }

  // Delta from `from` until has_more is false. Each page's complete transactions go to `take` with
  // the commit_cursor of the last; events after it stay staged and are fetched again next time.
  private async walk(from: string, take: (events: SyncEvent[], commit: string) => Promise<void>): Promise<void> {
    let cursor = from;
    let staged: SyncEvent[] = [];
    const sent = new Set<string>();
    for (;;) {
      if (sent.size === MAX_DELTA_PAGES) throw new ProtocolError(`Delta still has_more after ${MAX_DELTA_PAGES} pages`);
      if (from === '' || sent.size > 0) this.set({ loading: { step: 'pull', pages: sent.size } });
      sent.add(cursor);
      const page = await this.call((signal) => this.deps.sync.delta({ cursor, limit: DELTA_PAGE }, this.options(signal)));
      const complete: SyncEvent[] = [];
      let commit: string | undefined;
      for (const event of page.events) {
        staged.push(event);
        if (event.commitCursor !== '') {
          complete.push(...staged);
          staged = [];
          commit = event.commitCursor;
        }
      }
      if (commit !== undefined) await take(complete, commit);
      if (!page.hasMore) return;
      if (sent.has(page.nextCursor)) throw new ProtocolError(`Delta has_more on an already walked next_cursor ${JSON.stringify(page.nextCursor)}`);
      cursor = page.nextCursor;
    }
  }

  private async hydrateProducts(store: UserStore): Promise<void> {
    const heads = new Set<string>();
    // heads under a live uf/label: minted by the writer for a figure the catalogue is expected not to know
    const labelled = new Set<string>();
    for (const rec of await store.listFacets()) {
      if (rec.head_id !== undefined && (rec.family === 'occ/head' || rec.family?.startsWith('uf/') === true)) heads.add(rec.head_id);
      if (rec.head_id !== undefined && rec.family === 'uf/label' && rec.value?.op === 'upsert') labelled.add(rec.head_id);
    }
    const fetched = new Map<string, number>();
    for (const p of await store.listProducts()) {
      // a card stored under an older card schema is as good as none: due now, whatever its age (CARD-REFRESH-1)
      if ((p.card_schema ?? 1) < CARD_SCHEMA_VERSION) continue;
      const ids = [p.head_id, ...p.card.requestedAs.flatMap((r) => (r.ref.case === 'headId' ? [r.ref.value] : []))];
      for (const id of ids) fetched.set(id, Math.max(fetched.get(id) ?? -Infinity, p.fetched_at));
    }
    const now = this.clock.wallMs();
    // due: past the TTL; or, after a pull-to-refresh, fetched before it (cards fetched since it are done)
    const since = this.cardsSince;
    const fresh = (at: number, ttl: number) => (since === undefined ? now - at < ttl : at >= since);
    const remembered = (await store.getMeta()).unresolved ?? {};
    // a head with a card is fresh by the card's age; one without is fresh while the catalogue's "no product" is recent
    const isFresh = (h: string): boolean => {
      const card = fetched.get(h);
      return card !== undefined ? fresh(card, PRODUCT_TTL_MS) : fresh(remembered[h] ?? -Infinity, UNRESOLVED_TTL_MS);
    };
    const due = [...heads].filter((h) => !isFresh(h)).sort();
    const answeredUnresolved = new Set<string>();
    for (let i = 0; i < due.length; i += PRODUCT_BATCH) {
      this.set({ loading: { step: 'cards', done: i, total: due.length } });
      const refs = due.slice(i, i + PRODUCT_BATCH).map((value) => ({ ref: { case: 'headId' as const, value } }));
      let pageToken = '';
      const sent = new Set<string>();
      do {
        if (sent.size === MAX_PRODUCT_PAGES) throw new ProtocolError(`GetProducts still paging after ${MAX_PRODUCT_PAGES} pages`);
        sent.add(pageToken);
        const page = await this.call((signal) => this.deps.catalog.getProducts({ refs, pageToken }, this.options(signal)));
        await store.putProducts(page.products);
        for (const u of page.unresolved) if (u.ref.case === 'headId') answeredUnresolved.add(u.ref.value);
        pageToken = page.nextPageToken;
        if (pageToken !== '' && sent.has(pageToken)) throw new ProtocolError(`GetProducts repeated next_page_token ${JSON.stringify(pageToken)}`);
      } while (pageToken !== '');
    }
    // What the catalogue has no product for is remembered only for a labelled head, which is expected not to be there. Any
    // other head may be a real product whose card is not served yet: it is asked again every pass, so its card lands at once.
    // A head no longer labelled is forgotten: one write, after the cards.
    const unknown = [...answeredUnresolved].filter((h) => labelled.has(h));
    if (unknown.length > 0 || Object.keys(remembered).some((h) => !labelled.has(h))) await store.rememberUnresolved(unknown, labelled);
    // every card asked for is in: the pull is served, unless a newer one came in meanwhile
    if (this.cardsSince === since) this.cardsSince = undefined;
  }

  // ------------------------------------------------------------ what the UI shows

  private async refresh(store: UserStore): Promise<void> {
    const outbox = await store.listOutbox();
    const facets = await store.listFacets();
    const now = this.clock.wallMs();
    // A held preference edit (a search, a look change) is not yet waiting: it goes by design within PREF_HOLD_MS.
    const waiting = (e: OutboxEntry) => (e.state === 'PENDING' && !isHeld(e, now)) || e.state === 'IN_FLIGHT' || e.remint === 'awaiting';
    this.set({
      // One change the user made is one intent (its group), however many facets it wrote.
      pending: new Set(outbox.filter(waiting).map((e) => e.group ?? e.id)).size,
      rejected: outbox
        .filter((e) => e.state === 'REJECTED' && e.remint === undefined && e.dismissed !== true)
        .map((e) => ({ id: e.id!, facet_key: e.facet_key, reason: e.reason ?? '' })),
      overwritten: facets.filter((f) => f.overwritten !== null).length,
    });
  }
}
