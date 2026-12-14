// LGMOB-2: the page's error reports, started once from main.tsx. In a build without VITE_ERROR_REPORTS it does
// nothing at all: no session, no listener, no sender. With it: the window listeners at once, then, once the auth
// chunk has loaded (it stays a lazy chunk, as OidcSession loads it), the capture sink on the page's session and
// local store, and the sender on the coordinator transport, which drains at start, on online, after a new draft and
// each time the session turns signed-in. A failure before the session is there is drafted once it is. No UI: U3b's
// sheet and Settings switch drive consent.
import { effect } from '@preact/signals';
import { createClient } from '@connectrpc/connect';
import { ReportService } from '@figurecollecting/fc-api-contract';
import type { AuthSession } from '../auth/session';
import { createCoordinatorTransport } from '../api/transport';
import { errorReportsEnabled } from '../config/features';
import { configureReportCapture, installWindowCapture } from './capture';
import { createReportSender, type ReportSender } from './sender';

export function startErrorReports(win: Window): () => void {
  if (!errorReportsEnabled()) return () => {};
  let session: AuthSession | undefined;
  let sender: ReportSender | undefined;
  let stopEffect: (() => void) | undefined;
  let done = false;
  const ready = import('../auth').then(({ getAuthSession }) => (session = getAuthSession()));
  configureReportCapture({
    db: () => ready.then((s) => s.localDb()),
    sub: () => session?.sub(),
    onDraft: () => void sender?.drain(),
    storage: win.localStorage,
  });
  const stopWindow = installWindowCapture(win);
  void ready.then(
    (s) => {
      if (done) return;
      const client = createClient(ReportService, createCoordinatorTransport(s.fetch));
      sender = createReportSender({
        db: () => s.localDb(),
        submit: (request, options) => client.submit(request, options),
        sub: () => (s.status.peek() === 'signed-in' ? s.sub() : undefined),
        window: win,
      });
      stopEffect = effect(() => {
        if (s.status.value === 'signed-in') void sender?.drain();
      });
      sender.start();
    },
    () => undefined,
  );
  return () => {
    if (done) return;
    done = true;
    stopEffect?.();
    stopWindow();
    sender?.stop();
  };
}
