// LGMOB-2 U3b: the consent behind the sheet (ReportPrompt) and the Settings switch, in the reports' lazy chunk.
// It asks about one draft at a time: the oldest one the signed-in account (or nobody, made while signed out) has not
// answered and that its Always send does not already cover; nothing while nobody is signed in. Not now stores
// 'declined' (never sent, kept until it expires); Send stores 'tapped' BEFORE any send, so a reload or going offline
// keeps it, then asks the sender to drain and shows what that came to: sent with its number, not sent yet (offline,
// a backoff or a pause, which holds a tapped Send too: F-5), or not sent (the server refused it; deleted).
// The "Always send" box turns the account's Always on only with Send. The switch writes the signed-in account's
// choice (drafts.ts writePref, which tells the other pages; the sender aborts auto-sends in flight on an off). Nothing
// here throws or rejects into the app.
import { signal } from '@preact/signals';
import { toJsonString } from '@bufbuild/protobuf';
import { SubmitRequestSchema } from '@figurecollecting/fc-api-contract';
import { COORDINATOR_JSON_OPTIONS } from '../api/transport';
import type { AuthSession } from '../auth/session';
import type { LocalDb } from '../storage/localDb';
import type { ReportAsk, ReportConsent } from './consentState';
import { listDrafts, maySend, onPrefChange, readPref, REPORT_EXPIRY_MS, setConsent, writePref, type ReportDraft } from './drafts';
import { submitRequestOf, type Outcome } from './sender';

export interface ReportConsentDeps {
  db: () => Promise<LocalDb>;
  /** The signed-in account; undefined while nobody is. */
  sub: () => string | undefined;
  /** The account the session holds, also while offline or needing a new sign-in; undefined once signed out. A
   * shown Send result stays while it is the account that tapped Send. Defaults to sub. */
  account?: () => string | undefined;
  /** Runs the sender now (it waits out its pause or backoff). */
  drain: () => Promise<void>;
  now?: () => number;
}

export interface ReportConsentController extends ReportConsent {
  /** Reads the drafts and the account's choice again: after a new draft, a sign-in or out, a change of choice. */
  refresh(): Promise<void>;
  /** The sender's outcome for a draft (ReportSenderDeps.onOutcome). */
  outcome(id: string, outcome: Outcome): void;
  stop(): void;
}

/** The request body "See what is sent" shows: the bytes the transport writes for this draft now. */
export function requestText(draft: ReportDraft): string {
  return toJsonString(SubmitRequestSchema, submitRequestOf(draft), COORDINATOR_JSON_OPTIONS);
}

function shownAfter(outcome: Outcome | undefined): ReportAsk['state'] {
  if (outcome === 'sent') return 'sent';
  if (outcome === 'dropped' || outcome === 'limited') return 'not-sent';
  return 'waiting';
}

/**
 * The page's two views of its session: the signed-in account (sub) and the account it holds (account). ACCT-SWITCH:
 * neither names one once another page changed the device's account (session.current(), the check every account write
 * makes): the page then answers, sends and shows a result for nobody until the change's notice reloads it.
 */
export function sessionAccounts(s: Pick<AuthSession, 'status' | 'sub' | 'current'>): Required<Pick<ReportConsentDeps, 'sub' | 'account'>> {
  return {
    sub: () => (s.status.peek() === 'signed-in' && s.current() ? s.sub() : undefined),
    account: () => (s.status.peek() === 'signed-out' || !s.current() ? undefined : s.sub()),
  };
}

export function createReportConsent(deps: ReportConsentDeps): ReportConsentController {
  const now = deps.now ?? Date.now;
  const account = deps.account ?? deps.sub;
  const ask = signal<ReportAsk | undefined>(undefined);
  const always = signal<boolean | undefined>(undefined);
  /** The last outcome of each draft a Send was tapped for, until its result is shown. */
  const outcomes = new Map<string, Outcome>();
  /** The account a Send was tapped by, while its sending or result is shown. */
  let resultFor: string | undefined;
  let chain: Promise<void> = Promise.resolve();

  /** One at a time, in order; a failure is swallowed (nothing is asked rather than something wrong). */
  function serial(run: () => Promise<void>): Promise<void> {
    chain = chain.then(run).catch(() => undefined);
    return chain;
  }

  async function read(): Promise<void> {
    const sub = deps.sub();
    if (sub === undefined) {
      always.value = undefined;
      // nothing is asked; a Send result stays until a sign-out or another account (offline still shows it)
      const shown = ask.peek();
      if (shown !== undefined && (shown.state === 'ask' || account() !== resultFor)) ask.value = undefined;
      return;
    }
    const db = await deps.db();
    const pref = await readPref(db, sub);
    always.value = pref?.choice === 'always';
    const shown = ask.peek();
    // the result of a Send stays until it is closed, for the account that tapped it only
    if (shown !== undefined && shown.state !== 'ask' && resultFor === sub) return;
    const t = now();
    const next = (await listDrafts(db)).find(
      (d) => d.consent === null && (d.owner === sub || d.owner === null) && t - d.created_ms < REPORT_EXPIRY_MS && !maySend(d, pref, t),
    );
    ask.value = next === undefined ? undefined : { id: next.id, body: requestText(next), state: 'ask' };
  }

  const refresh = () => serial(read);

  const unlisten = onPrefChange((sub) => {
    if (sub === deps.sub()) void refresh();
  });

  async function answer(send: boolean, turnOnAlways = false): Promise<void> {
    const shown = ask.peek();
    if (shown === undefined || shown.state !== 'ask') return;
    try {
      const sub = deps.sub();
      const db = await deps.db();
      const draft = await db.get('report_drafts', shown.id);
      // gone (another page sent it, the account was cleared) or no longer this account's: not answered here
      if (sub === undefined || draft === undefined || (draft.owner !== null && draft.owner !== sub)) {
        ask.value = undefined;
        return refresh();
      }
      if (!send) {
        await setConsent(db, shown.id, 'declined');
        ask.value = undefined;
        return refresh();
      }
      // shown as sending first, so a refresh meanwhile (writePref tells this page too) leaves it
      outcomes.delete(shown.id);
      resultFor = sub;
      ask.value = { ...shown, state: 'sending' };
      if (turnOnAlways) await writePref(db, sub, 'always', now());
      await setConsent(db, shown.id, 'tapped');
      await deps.drain();
      const outcome = outcomes.get(shown.id);
      outcomes.delete(shown.id);
      if (ask.peek()?.id === shown.id) ask.value = { ...shown, state: shownAfter(outcome) };
    } catch {
      // closed mid-Send, the sheet may already ask about another draft: leave that
      if (ask.peek()?.id === shown.id) ask.value = undefined;
    }
  }

  return {
    ask,
    always,
    answer,
    refresh,
    close() {
      ask.value = undefined;
      void refresh();
    },
    async setAlways(on) {
      const sub = deps.sub();
      if (sub === undefined) return;
      try {
        await writePref(await deps.db(), sub, on ? 'always' : 'ask', now());
        always.value = on;
      } catch {
        return;
      }
      await refresh();
      if (on) await deps.drain();
    },
    outcome(id, outcome) {
      const shown = ask.peek();
      if (shown?.id !== id) return;
      if (shown.state === 'sending') outcomes.set(id, outcome);
      else if (shown.state === 'waiting' && outcome !== 'aborted') ask.value = { ...shown, state: shownAfter(outcome) };
    },
    stop() {
      unlisten();
    },
  };
}
