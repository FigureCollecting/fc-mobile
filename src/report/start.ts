// LGMOB-2: the page's error reports, started once from main.tsx. In a build without VITE_ERROR_REPORTS it does
// nothing at all: no session, no listener, no sender. With it: the window listeners at once, then, once the auth
// chunk has loaded (it stays a lazy chunk, as OidcSession loads it), the capture sink on the page's session and
// local store, and the sender on the coordinator transport, which drains at start, on online, after a new draft and
// each time the session turns signed-in (each held by the sender's pause and backoff). A failure before the session
// has started is held in memory until the session has read its stored account, then drafted as that account's (or
// as nobody's only if nobody is signed in); if the session cannot start, it is dropped. At most REPORT_DEFERRED_CAP
// wait at once. On a page that had not started the session yet (onboarding, fixture mode), a failure starts it early:
// that is the same shared start() the page runs at boot (it applies the account cache policy and sets the status),
// done once and only sooner, so nothing runs that the page would not run anyway. U3b: the consent controller
// (consent.ts) is published in reportConsent for the sheet (ReportPrompt) and the Settings switch; it reads the drafts
// again after each new draft and each change of the session's status.
import { effect } from '@preact/signals';
import { createClient } from '@connectrpc/connect';
import { ReportService } from '@figurecollecting/fc-api-contract';
import type { AuthSession } from '../auth/session';
import { createCoordinatorTransport } from '../api/transport';
import { errorReportsEnabled } from '../config/features';
import { configureReportCapture, installWindowCapture } from './capture';
import { createReportConsent, sessionAccounts, type ReportConsentController } from './consent';
import { reportConsent } from './consentState';
import { createReportSender, type ReportSender } from './sender';

export function startErrorReports(win: Window): () => void {
  if (!errorReportsEnabled()) return () => {};
  let sender: ReportSender | undefined;
  let consent: ReportConsentController | undefined;
  let stopEffect: (() => void) | undefined;
  let done = false;
  const ready: Promise<AuthSession> = import('../auth').then(({ getAuthSession }) => getAuthSession());
  configureReportCapture({
    db: () => ready.then((s) => s.localDb()),
    // the account once the session has read it (start() is shared with the page's boot; a failed one is retried)
    sub: () => ready.then(async (s) => {
      await s.start();
      return s.sub();
    }),
    onDraft: () => {
      void sender?.drain();
      void consent?.refresh();
    },
    storage: win.localStorage,
  });
  const stopWindow = installWindowCapture(win);
  void ready.then(
    (s) => {
      if (done) return;
      // ACCT-SWITCH: each Submit only with the credentials of the account it is sent for (src/auth/dpopFetch.ts account)
      const clientAs = (as: string) => createClient(ReportService, createCoordinatorTransport((input, init) => s.fetch(input, { ...init, account: as })));
      const { sub, account } = sessionAccounts(s);
      const made = createReportSender({
        db: () => s.localDb(),
        submit: (request, options, as) => clientAs(as).submit(request, options),
        sub,
        window: win,
        onOutcome: (id, outcome) => consent?.outcome(id, outcome),
      });
      sender = made;
      consent = createReportConsent({ db: () => s.localDb(), sub, account, drain: () => made.drain() });
      reportConsent.value = consent;
      stopEffect = effect(() => {
        if (s.status.value === 'signed-in') void made.drain();
        // a sign-in asks about its drafts (and nobody's); a sign-out takes the sheet and the switch away
        void consent?.refresh();
      });
      made.start();
    },
    () => undefined,
  );
  return () => {
    if (done) return;
    done = true;
    stopEffect?.();
    stopWindow();
    sender?.stop();
    consent?.stop();
    if (reportConsent.peek() === consent) reportConsent.value = undefined;
  };
}
