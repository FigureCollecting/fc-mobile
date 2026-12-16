import { Style } from '../../styles/Style';

/** IMPORT-FILL U6a: an imported MFC row the catalogue has no card for yet; it becomes the real figure by itself. */
export const QUEUED_TEXT = 'Queued for lookup on MFC';
/** The same on the figure's own page, where there is room to say what happens next. */
export const QUEUED_DETAIL = 'Queued for lookup on MFC; details fill in when it arrives.';

/** How many figures wait for their lookup: the import summary and Profile. */
export const queuedCount = (n: number): string => `${n} queued for lookup on MFC`;

export function QueuedBadge({ id }: { id?: string }) {
  return (
    <span id={id} class="queued-badge">
      {QUEUED_TEXT}
      <Style css={`
        .queued-badge {
          display: inline-block;
          max-width: 100%;
          padding: 1px 6px;
          border-radius: 8px;
          font-size: var(--font-2xs);
          line-height: 1.2;
          font-weight: 600;
          background: var(--brand-600);
          color: #fff;
        }
      `} />
    </span>
  );
}
