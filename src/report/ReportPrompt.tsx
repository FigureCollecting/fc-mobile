import { useState } from 'preact/hooks';
import { BottomSheet } from '../components/ui/BottomSheet';
import { Style } from '../styles/Style';
import { REPORT_TEXT, reportConsent, type ReportAsk, type ReportConsent } from './consentState';

/**
 * LGMOB-2 U3b: the error-report sheet, over the app, for the draft consent.ts asks about: Send, Not now, an
 * "Always send" box that starts unchecked, and "See what is sent": the report's number and the request body exactly as
 * it will be sent (compact JSON, wrapped by CSS only). Closing it without an answer is Not now. After Send it says what
 * the send came to. A lazy chunk, drawn only in a build with error reports (app.tsx).
 */
export default function ReportPrompt() {
  const consent = reportConsent.value;
  const ask = consent?.ask.value;
  if (consent === undefined) return null;
  // closing while a Send runs hides it only: the Send is stored as tapped first, and goes on
  const close = () => (ask?.state === 'ask' ? void consent.answer(false) : consent.close());

  return (
    <BottomSheet open={ask !== undefined} onClose={close} snapPoint="fit">
      {ask !== undefined && (
        <div class="report-sheet" role="group" aria-labelledby="report-sheet-text">
          {ask.state === 'ask' || ask.state === 'sending' ? (
            // keyed by the draft: each one is asked about afresh, the box unchecked and the body folded
            <Asking key={ask.id} consent={consent} ask={ask} />
          ) : (
            <>
              <p class="report-sheet__text" id="report-sheet-text" aria-live="polite">
                {ask.state === 'sent' ? REPORT_TEXT.sent : ask.state === 'waiting' ? REPORT_TEXT.waiting : REPORT_TEXT.notSent}
              </p>
              <p class="report-sheet__number">{REPORT_TEXT.number(ask.id)}</p>
              {ask.state === 'waiting' && <p class="report-sheet__note">{REPORT_TEXT.pause}</p>}
              <div class="report-sheet__actions">
                <button class="report-sheet__btn" type="button" onClick={() => consent.close()}>
                  {REPORT_TEXT.close}
                </button>
              </div>
            </>
          )}
          <Style css={styles} />
        </div>
      )}
    </BottomSheet>
  );
}

function Asking({ consent, ask }: { consent: ReportConsent; ask: ReportAsk }) {
  const [always, setAlways] = useState(false);
  const [see, setSee] = useState(false);
  return (
    <>
      <p class="report-sheet__text" id="report-sheet-text">
        {REPORT_TEXT.ask}
      </p>
      <label class="report-sheet__always">
        <input type="checkbox" checked={always} onChange={(e) => setAlways(e.currentTarget.checked)} />
        <span>{REPORT_TEXT.always}</span>
      </label>
      <button class="report-sheet__see" type="button" aria-expanded={see} onClick={() => setSee(!see)}>
        {REPORT_TEXT.see}
      </button>
      {see && (
        <div class="report-sheet__sent">
          <p class="report-sheet__number">{REPORT_TEXT.number(ask.id)}</p>
          <pre class="report-sheet__body" data-testid="report-body">
            {ask.body}
          </pre>
        </div>
      )}
      <div class="report-sheet__actions">
        <button
          class="report-sheet__btn report-sheet__btn--send"
          type="button"
          disabled={ask.state === 'sending'}
          onClick={() => void consent.answer(true, always)}
        >
          {REPORT_TEXT.send}
        </button>
        <button class="report-sheet__btn" type="button" disabled={ask.state === 'sending'} onClick={() => void consent.answer(false)}>
          {REPORT_TEXT.notNow}
        </button>
      </div>
    </>
  );
}

const styles = `
  .report-sheet {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    color: var(--text-primary);
    font-size: var(--font-base);
  }
  .report-sheet__text {
    margin: 0;
    font-weight: var(--font-weight-semibold);
  }
  .report-sheet__number,
  .report-sheet__note {
    margin: 0;
    font-size: var(--font-sm);
    color: var(--text-secondary);
  }
  .report-sheet__always {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-height: var(--touch-min);
    font-size: var(--font-sm);
    color: var(--text-secondary);
  }
  .report-sheet__always input {
    flex: none;
    width: 20px;
    height: 20px;
    margin: 0;
    accent-color: var(--brand-500);
  }
  .report-sheet__see {
    align-self: flex-start;
    min-height: var(--touch-min);
    padding: 0;
    border: none;
    background: none;
    color: var(--brand-500);
    font: inherit;
    font-size: var(--font-sm);
    text-decoration: underline;
    cursor: pointer;
  }
  .report-sheet__sent {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }
  /* the body as sent, one line of JSON: wrapped here only, never re-formatted */
  .report-sheet__body {
    margin: 0;
    padding: var(--space-2);
    border-radius: var(--radius-md);
    background: var(--surface-primary);
    font-size: var(--font-xs);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    word-break: break-all;
  }
  .report-sheet__actions {
    display: flex;
    gap: var(--space-2);
  }
  .report-sheet__btn {
    flex: 1;
    min-height: var(--touch-min);
    padding: var(--space-2) var(--space-3);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    background: transparent;
    color: var(--text-primary);
    font: inherit;
    cursor: pointer;
  }
  .report-sheet__btn--send {
    background: var(--brand-500);
    border-color: transparent;
    color: white;
  }
`;
