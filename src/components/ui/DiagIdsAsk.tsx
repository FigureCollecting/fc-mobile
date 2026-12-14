import { useState } from 'preact/hooks';
import { DIAG_IDS_TEXT, answerDiagIdsAsk, diagIdsAskDue } from '../../auth/diagIds';
import { Style } from '../../styles/Style';

/**
 * The one-line Diagnostic ids ask (LG-M1), no pop-up: shown only where the region default is off and this device has
 * made no choice (diagIdsAskDue). "Turn on" stores on and "No thanks" stores off, as the switch does; once a choice is stored the ask is not shown again.
 * `onAnswer` lets the page around it show what now applies. Read again at each render, so a choice made another
 * way (the Settings switch) ends it too: `on` is what that page shows, passed so a change re-renders this one
 * (@preact/signals skips a child whose props did not change).
 */
export function DiagIdsAsk({ onAnswer }: { on?: boolean; onAnswer?: () => void }) {
  const [answered, setAnswered] = useState(false);
  if (answered || !diagIdsAskDue()) return null;

  const answer = (yes: boolean) => {
    answerDiagIdsAsk(yes);
    setAnswered(true);
    onAnswer?.();
  };

  return (
    <div class="diag-ask" role="group" aria-labelledby="diag-ask-text">
      <span class="diag-ask__text" id="diag-ask-text">
        {DIAG_IDS_TEXT.ask}
      </span>
      <span class="diag-ask__actions">
        <button class="diag-ask__btn diag-ask__btn--yes" type="button" onClick={() => answer(true)}>
          {DIAG_IDS_TEXT.askYes}
        </button>
        <button class="diag-ask__btn" type="button" onClick={() => answer(false)}>
          {DIAG_IDS_TEXT.askNo}
        </button>
      </span>
      <Style css={styles} />
    </div>
  );
}

const styles = `
  .diag-ask {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3);
    font-size: var(--font-sm);
    color: var(--text-secondary);
    text-align: center;
  }
  .diag-ask__actions {
    display: inline-flex;
    gap: var(--space-2);
  }
  .diag-ask__btn {
    min-height: var(--touch-min);
    padding: var(--space-2) var(--space-3);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    background: transparent;
    color: var(--text-primary);
    font: inherit;
    cursor: pointer;
  }
  .diag-ask__btn--yes {
    background: var(--brand-500);
    border-color: transparent;
    color: white;
  }
`;
