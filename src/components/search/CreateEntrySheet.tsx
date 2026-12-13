// ADD-SEARCH U2: "Create an entry", for a figure no store lists (a gifted prize figure, a resin). The form
// carries exactly the contract's label (name, maker, series, scale, edition), up to 10 links, a note and
// the status. Anything over a limit is shown and stops the form: it is never sent. Next shows the figures
// it may already be (useDuplicateGuard) before the save, and never holds the save back. Links are stored
// as typed and never fetched. CREATE-PRIVATE a: the entry is the user's own; there is no sharing here.
import { useRef, useState } from 'preact/hooks';
import { createPortal } from 'preact/compat';
import type { CollectionStatus } from '@figurecollecting/fc-shared';
import type { ProductCard } from '@figurecollecting/fc-api-contract';
import { BottomSheet } from '../ui/BottomSheet';
import { ENTRY_LIMITS, checkEntry, type EntryDraft, type EntryProblem } from '../../storage/labelledFigure';
import type { LabelledFigureInput } from '../../storage/userStore';
import { useDuplicateGuard } from '../../hooks/useDuplicateGuard';
import type { CatalogView } from '../../hooks/catalogSearch';
import type { LocalFigure } from '../../local/figures';
import { cardName } from '../../local/cardName';
import { TAB_LABEL } from '../collection/holdings';
import { Style } from '../../styles/Style';

const KINDS: CollectionStatus[] = ['owned', 'ordered', 'wished'];
const TEXT_FIELDS = [
  ['name', 'Name'],
  ['maker', 'Maker'],
  ['series', 'Series'],
  ['scale', 'Scale'],
  ['edition', 'Edition'],
] as const;

/** One opening of the form: what it starts with, and the id that makes a second submit of it a no-op. */
export interface CreateStart {
  draftId: string;
  prefill: EntryDraft;
}

interface CreateEntrySheetProps {
  start: CreateStart | null;
  onClose: () => void;
  /** The write; rejects when it failed (the form stays, to try again). */
  onSave: (input: LabelledFigureInput) => Promise<void>;
  onPickLocal: (figure: LocalFigure) => void;
  onPickCatalog: (card: ProductCard) => void;
}

/** What the guard says of the catalog; empty while it lists figures. */
function catalogNote(view: CatalogView, found: number): string {
  switch (view.kind) {
    case 'hidden':
      return 'The catalog cannot be checked offline.';
    case 'searching':
      return 'Checking the catalog…';
    case 'signin':
      return 'Sign in again to check the catalog.';
    case 'hits':
      return found === 0 ? 'Nothing in the catalog looks like it.' : '';
    default:
      return 'The catalog could not be checked.';
  }
}

const problemFor = (problems: EntryProblem[], field: keyof EntryDraft, index?: number) => problems.find((p) => p.field === field && p.index === index)?.message;

function Problem({ id, message }: { id: string; message: string | undefined }) {
  return message === undefined ? null : (
    <span id={id} class="create-entry__problem" role="alert">
      {message}
    </span>
  );
}

function EntryForm({ start, onClose, onSave, onPickLocal, onPickCatalog }: CreateEntrySheetProps & { start: CreateStart }) {
  const [draft, setDraft] = useState<EntryDraft>(() => ({ ...start.prefill }));
  const [links, setLinks] = useState<string[]>(() => (start.prefill.links?.length ? [...start.prefill.links] : ['']));
  const [status, setStatus] = useState<CollectionStatus>('owned');
  const [step, setStep] = useState<'form' | 'guard'>('form');
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const guard = useDuplicateGuard(draft.name, draft.maker ?? '', step === 'guard');

  const checked = checkEntry({ ...draft, links });
  // "Give it a name" waits for a Next; a limit or a bad link shows as it is typed.
  const problems = checked.problems.filter((p) => tried || p.field !== 'name' || draft.name.trim() !== '');
  const set = (field: keyof EntryDraft) => (e: Event) => setDraft((d) => ({ ...d, [field]: (e.target as HTMLInputElement).value }));

  const save = () => {
    if (busy.current || checked.entry === undefined) return;
    busy.current = true;
    setSaving(true);
    const { label, links: refs, note } = checked.entry;
    onSave({ label, status, draftId: start.draftId, ...(refs.length > 0 && { refs: refs.map((l) => l.url) }), ...(note !== undefined && { note }) }).catch(() => {
      busy.current = false;
      setSaving(false);
    });
  };

  if (step === 'guard') {
    const note = catalogNote(guard.catalog, guard.cards.length);
    return (
      <div class="create-entry" role="group" aria-label="Is it one of these?">
        <h2 class="create-entry__title">Is it one of these?</h2>
        <h3 class="create-entry__label">In your collection</h3>
        {guard.local.length === 0 ? (
          <p class="create-entry__note">Nothing in your collection looks like it.</p>
        ) : (
          <ul class="create-entry__candidates">
            {guard.local.map((f) => (
              <li key={f._id}>
                <button type="button" class="create-entry__candidate" onClick={() => onPickLocal(f)}>
                  {f.name}
                </button>
              </li>
            ))}
          </ul>
        )}
        <h3 class="create-entry__label">In the catalog</h3>
        {guard.cards.length > 0 && (
          <ul class="create-entry__candidates">
            {guard.cards.map((c) => (
              <li key={c.headId}>
                <button type="button" class="create-entry__candidate" onClick={() => onPickCatalog(c)}>
                  {cardName(c)}
                </button>
              </li>
            ))}
          </ul>
        )}
        {note !== '' && (
          <p class="create-entry__note" role="status">
            {note}
          </p>
        )}
        <div class="create-entry__actions">
          <button type="button" class="create-entry__btn" onClick={() => setStep('form')}>
            Back
          </button>
          <button type="button" class="create-entry__btn create-entry__btn--primary" disabled={saving} onClick={save}>
            Save as a new figure
          </button>
        </div>
      </div>
    );
  }

  return (
    <form
      class="create-entry"
      aria-label="Create an entry"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (checked.entry !== undefined) setStep('guard');
      }}
    >
      <h2 class="create-entry__title">Create an entry</h2>
      <p class="create-entry__hint">For a figure no store lists. Only you see it.</p>
      {TEXT_FIELDS.map(([field, label]) => (
        <div key={field} class="create-entry__field">
          <span class="create-entry__label" aria-hidden="true">
            {field === 'name' ? label : `${label} (optional)`}
          </span>
          <input class="create-entry__input" aria-label={label} aria-invalid={problemFor(problems, field) !== undefined} value={draft[field] ?? ''} onInput={set(field)} />
          <Problem id={`create-${field}-problem`} message={problemFor(problems, field)} />
        </div>
      ))}
      <fieldset class="create-entry__field">
        <legend class="create-entry__label">Links (optional, kept and never opened for you)</legend>
        {links.map((link, i) => (
          <div key={i} class="create-entry__link">
            <input
              class="create-entry__input"
              type="url"
              inputMode="url"
              aria-label={`Link ${i + 1}`}
              aria-invalid={problemFor(problems, 'links', i) !== undefined}
              value={link}
              onInput={(e) => setLinks((ls) => ls.map((l, j) => (j === i ? (e.target as HTMLInputElement).value : l)))}
            />
            <button type="button" class="create-entry__remove" aria-label={`Remove link ${i + 1}`} onClick={() => setLinks((ls) => ls.filter((_, j) => j !== i))}>
              ×
            </button>
            <Problem id={`create-link-${i}-problem`} message={problemFor(problems, 'links', i)} />
          </div>
        ))}
        <button type="button" class="create-entry__add" disabled={links.length >= ENTRY_LIMITS.links} onClick={() => setLinks((ls) => [...ls, ''])}>
          Add a link
        </button>
        <Problem id="create-links-problem" message={problemFor(problems, 'links')} />
      </fieldset>
      <div class="create-entry__field">
        <span class="create-entry__label" aria-hidden="true">
          Note (optional)
        </span>
        <textarea class="create-entry__input" aria-label="Note" rows={2} value={draft.note ?? ''} onInput={set('note')} />
        <Problem id="create-note-problem" message={problemFor(problems, 'note')} />
      </div>
      <div class="create-entry__kinds" role="group" aria-label="Add to">
        {KINDS.map((kind) => (
          <button key={kind} type="button" class="create-entry__kind" aria-pressed={status === kind} onClick={() => setStatus(kind)}>
            {TAB_LABEL[kind]}
          </button>
        ))}
      </div>
      <div class="create-entry__actions">
        <button type="button" class="create-entry__btn" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" class="create-entry__btn create-entry__btn--primary">
          Next
        </button>
      </div>
    </form>
  );
}

export function CreateEntrySheet(props: CreateEntrySheetProps) {
  // Portaled, as the add preview is: the route's container would make the sheet's position fixed to the page.
  return createPortal(
    <BottomSheet open={props.start !== null} onClose={props.onClose} snapPoint="full">
      {props.start !== null && <EntryForm key={props.start.draftId} {...props} start={props.start} />}
      <Style css={`
        .create-entry {
          display: flex;
          flex-direction: column;
          gap: var(--space-2);
          padding: var(--space-4) var(--space-page);
        }
        .create-entry__title {
          font-size: var(--font-lg);
          font-weight: 700;
        }
        .create-entry__hint,
        .create-entry__note {
          font-size: var(--font-sm);
          color: var(--text-secondary);
        }
        .create-entry__field {
          display: flex;
          flex-direction: column;
          gap: var(--space-1);
          border: none;
          padding: 0;
          margin: 0;
        }
        .create-entry__label {
          font-size: var(--font-xs);
          font-weight: var(--font-weight-semibold);
          color: var(--text-tertiary);
        }
        .create-entry__input {
          min-height: var(--touch-min);
          padding: var(--space-2);
          border: 1px solid var(--border-subtle);
          border-radius: var(--radius-md);
          background: var(--surface-secondary);
          color: var(--text-primary);
          font-size: var(--font-input);
          flex: 1;
          min-width: 0;
        }
        .create-entry__input[aria-invalid='true'] {
          border-color: var(--color-error, #d33);
        }
        .create-entry__problem {
          font-size: var(--font-xs);
          color: var(--color-error, #d33);
          flex-basis: 100%;
        }
        .create-entry__link {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: var(--space-1);
        }
        .create-entry__remove {
          width: 36px;
          height: 36px;
          color: var(--text-tertiary);
        }
        .create-entry__kinds,
        .create-entry__actions {
          display: flex;
          gap: var(--space-2);
        }
        .create-entry__kind,
        .create-entry__btn,
        .create-entry__add,
        .create-entry__candidate {
          min-height: 40px;
          padding: 0 var(--space-3);
          border-radius: var(--radius-full);
          background: var(--surface-secondary);
          font-size: var(--font-sm);
        }
        .create-entry__kind {
          flex: 1;
        }
        .create-entry__kind[aria-pressed='true'],
        .create-entry__btn--primary {
          background: var(--brand-500);
          color: white;
        }
        .create-entry__btn {
          flex: 1;
        }
        .create-entry__add {
          align-self: flex-start;
        }
        .create-entry__add:disabled,
        .create-entry__btn:disabled {
          opacity: 0.5;
        }
        .create-entry__candidates {
          list-style: none;
          margin: 0;
          padding: 0;
          display: flex;
          flex-direction: column;
          gap: var(--space-1);
        }
        .create-entry__candidate {
          width: 100%;
          text-align: left;
          border-radius: var(--radius-md);
        }
      `} />
    </BottomSheet>,
    document.body,
  );
}
