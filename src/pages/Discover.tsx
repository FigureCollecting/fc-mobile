// The Search page (WK-15, WK-17; ADD-SEARCH U1): ONE field finds a figure in the user's collection
// (on the device, offline too) and in the catalog. classifyQuery reads what the text asks for: a
// barcode or an MFC item link/id is looked up exactly (GetProducts), anything else is searched
// (SearchProducts). A pasted link is only parsed, never fetched. A catalog row opens a preview
// sheet with Owned / Ordered / Wished (SEARCH-TAP a: `pick` is the one place a row's tap is
// decided, so b, a one-tap add, is a change there).
import { useState, useCallback, useEffect, useLayoutEffect, useRef, useMemo } from 'preact/hooks';
import { createPortal } from 'preact/compat';
import { useLocation } from 'wouter';
import type { CollectionStatus } from '@figurecollecting/fc-shared';
import type { CardText, ProductCard } from '@figurecollecting/fc-api-contract';
import { SlimHeader } from '../components/layout/SlimHeader';
import { BottomSheet } from '../components/ui/BottomSheet';
import { SETTLE_MS } from '../components/ui/sheetDrag';
import { useSearch } from '../hooks/useSearch';
import { useCatalogSearch } from '../hooks/useCatalogSearch';
import { SyncBadge } from '../components/sync/SyncBadge';
import { useCollection } from '../hooks/useCollection';
import { useCopyActions } from '../hooks/useFigureMutations';
import { useExactMatch, type ExactView, type Identifier } from '../hooks/useExactMatch';
import { useSearchThumbs, type SearchThumb as Thumb } from '../hooks/useSearchThumbs';
import { SearchThumb, searchThumbCss } from '../components/ui/SearchThumb';
import { localSession, requireSession } from '../local/session';
import { classifyQuery } from '../search/classifyQuery';
import { createPrefill } from '../search/createPrefill';
import { CreateEntrySheet, type CreateStart } from '../components/search/CreateEntrySheet';
import type { LabelledFigureInput } from '../storage/userStore';
import { takeFindFocus } from '../stores/add';
import { useAuthPhase } from '../local/useLocal';
import { isFixtureMode } from '../dev-fixtures/fixtures';
import type { LocalFigure } from '../local/figures';
import { cardName } from '../local/cardName';
import { HeadlinePrice } from '../components/display/HeadlinePrice';
import { usePriceClock } from '../hooks/usePriceClock';
import { readHeadline, shownHeadline } from '../prices/headline';
import { headlineLabel } from '../prices/priceText';
import { TAB_LABEL } from '../components/collection/holdings';
import { showToast } from '../stores/toast';
import { Style } from '../styles/Style';

/** Highlight matching text within a string */
function HighlightMatch({ text, query }: { text: string; query: string }) {
  if (!query.trim()) return <>{text}</>;

  const idx = text.toLowerCase().indexOf(query.toLowerCase());
  if (idx === -1) return <>{text}</>;

  return (
    <>
      {text.slice(0, idx)}
      <mark class="suggestion-highlight">{text.slice(idx, idx + query.length)}</mark>
      {text.slice(idx + query.length)}
    </>
  );
}

interface SuggestionGroup {
  label: string;
  items: { id: string; text: string; type: 'recent' | 'manufacturer' | 'collection' }[];
}

const ADD_KINDS: CollectionStatus[] = ['owned', 'ordered', 'wished'];

/** "Owned ×2 · Wished": what the user holds of a figure, every kind. */
function heldSummary(figures: LocalFigure[], headId: string): string {
  return figures
    .filter((f) => f.local.headId === headId)
    .map((f) => `${TAB_LABEL[f.local.kind]} ×${f.quantity ?? 1}`)
    .join(' · ');
}

/** A card's field as shown: absent (no value, or withheld from this caller) stays absent. */
const shown = (t: CardText | undefined): string | undefined => (t?.value ? t.value : undefined);


/** "Good Smile Company · 1/7 · 2026-03": a catalog card's maker, scale and release, each only when present. */
const cardMeta = (card: ProductCard): string => [shown(card.manufacturer), shown(card.scale), shown(card.releaseYm)].filter(Boolean).join(' · ');

/** B1: how long after opening the add buttons ignore a press: past the sheet's open (SETTLE_MS) and a double tap's gap. */
const ADD_ARM_MS = Math.max(350, SETTLE_MS + 110);

/** The figure the add sheet is open for; a catalog figure brings its card, kept so the copy shows offline at once. */
interface Adding {
  headId: string;
  name: string;
  card?: ProductCard;
}

/**
 * Add one copy of a figure to a tab: a local write, offline too. For a catalog figure it is the preview (SEARCH-TAP a):
 * photo, maker · scale · release and what the user holds. One add per opening: a double tap adds once.
 * B1: the sheet opens with Add to Owned under the finger that tapped the row, so a press that began before ADD_ARM_MS
 * after opening (the second tap of a double tap) adds nothing; data-armed says when its buttons take taps.
 */
function AddSheet({ adding, thumb, holding, onAdd, onClose }: { adding: Adding | null; thumb: Thumb | undefined; holding: string; onAdd: (a: Adding, kind: CollectionStatus) => void; onClose: () => void }) {
  const added = useRef<Adding | null>(null);
  const openedAt = useRef(0);
  const pressedAt = useRef<number | null>(null);
  const [armed, setArmed] = useState(false);
  useLayoutEffect(() => {
    setArmed(false);
    pressedAt.current = null;
    if (adding === null) return;
    openedAt.current = performance.now();
    const timer = setTimeout(() => setArmed(true), ADD_ARM_MS);
    return () => clearTimeout(timer);
  }, [adding]);
  const meta = adding?.card === undefined ? '' : cardMeta(adding.card);
  // Portaled: the route's container has will-change: transform (AnimatedRoutes), which would make the sheet's
  // position: fixed relative to the page, below its fold on a long list of results, instead of the window.
  return createPortal(
    <BottomSheet open={adding !== null} onClose={onClose} snapPoint="half">
      {adding !== null && (
        <div class="add-sheet" role="group" aria-label={`Add ${adding.name}`} data-armed={armed ? 'true' : 'false'}>
          <div class="add-sheet__figure">
            {adding.card !== undefined && <SearchThumb thumb={thumb} />}
            <div class="discover-results__text">
              <h2 class="add-sheet__title">{`Add ${adding.name}`}</h2>
              {meta !== '' && <span class="discover-results__meta">{meta}</span>}
              {holding !== '' && <span class="discover-results__held">{`In your collection: ${holding}`}</span>}
            </div>
          </div>
          {ADD_KINDS.map((kind) => (
            <button
              key={kind}
              type="button"
              class="add-sheet__kind"
              onPointerDown={() => {
                pressedAt.current = performance.now();
              }}
              onClick={() => {
                // The press's own start decides (a keyboard press has none: the click's time).
                const at = pressedAt.current ?? performance.now();
                pressedAt.current = null;
                if (at - openedAt.current < ADD_ARM_MS) return;
                if (added.current === adding) return;
                added.current = adding;
                onAdd(adding, kind);
              }}
            >
              {`Add to ${TAB_LABEL[kind]}`}
            </button>
          ))}
        </div>
      )}
    </BottomSheet>,
    document.body,
  );
}

/** A catalog figure's row: its tap and its add button both open the preview. */
function CatalogRow({ card, thumb, holding, onPick }: { card: ProductCard; thumb: Thumb | undefined; holding: string; onPick: (card: ProductCard) => void }) {
  const meta = cardMeta(card);
  const name = cardName(card);
  // HL-APP: the line stays when the price runs out, so the rows below do not move under a finger
  const headline = useMemo(() => readHeadline(card.priceHeadline), [card]);
  const price = shownHeadline(headline, usePriceClock(headline === undefined ? [] : [headline.freshUntil]));
  return (
    <li class="discover-results__item">
      <button type="button" class="discover-results__open" aria-label={price === undefined ? name : `${name}, ${headlineLabel(price)}`} onClick={() => onPick(card)}>
        <SearchThumb thumb={thumb} />
        <span class="discover-results__text">
          <span class="discover-results__name">{name}</span>
          {meta !== '' && <span class="discover-results__meta">{meta}</span>}
          {headline !== undefined && <span class="discover-results__price">{price !== undefined && <HeadlinePrice price={price} />}</span>}
          {holding !== '' && <span class="discover-results__held">{`In your collection: ${holding}`}</span>}
        </span>
      </button>
      <button type="button" class="discover-results__add" onClick={() => onPick(card)}>
        Add to collection
      </button>
    </li>
  );
}

const UNAVAILABLE_NOTE = 'Catalog search is offline right now. Your collection still works.';
const OFFLINE_NOTE = 'Catalog search needs a connection. Your collection still works.';
const SIGNIN_NOTE = 'Sign in again to search the catalog.';

/** The note for an identifier the field could not answer with a card; null when there is none to show. */
function exactNote(view: ExactView): string | null {
  if (view.kind === 'none' || view.kind === 'found') return null;
  const barcode = view.id.kind === 'barcode';
  switch (view.kind) {
    case 'offline':
      return barcode ? 'Barcode lookup needs a connection.' : 'Looking up an MFC link needs a connection.';
    case 'looking':
      return barcode ? 'Looking up the barcode…' : 'Looking up the MFC link…';
    case 'notFound':
      return barcode ? 'No figure in the catalog carries this barcode.' : 'No figure in the catalog matches this MFC link.';
    case 'unavailable':
      return UNAVAILABLE_NOTE;
    case 'signin':
      return SIGNIN_NOTE;
    case 'failed':
      return 'Lookup failed.';
  }
}

function signIn() {
  void localSession.value?.signIn('/discover');
}

/** What a note offers: try again after a failure, or sign in again. */
function NoteAction({ kind, retry }: { kind: string; retry: () => void }) {
  if (kind === 'signin') {
    return (
      <button type="button" class="catalog__retry" onClick={signIn}>
        Sign in
      </button>
    );
  }
  if (kind === 'unavailable' || kind === 'failed') {
    return (
      <button type="button" class="catalog__retry" onClick={retry}>
        Try again
      </button>
    );
  }
  return null;
}

export function Discover() {
  const { query, updateQuery, figures: hits, isLoading, hasSearched, saveRecentSearch, getRecentSearches, clearRecentSearches } = useSearch();
  const [, setLocation] = useLocation();
  // SHOWC-U6a: the session's start may clear another account's recent searches, so none is read before it has settled.
  const phase = useAuthPhase();
  const started = phase !== 'loading' || isFixtureMode();
  const [recentSearches, setRecentSearches] = useState<string[]>(() => (started ? getRecentSearches() : []));
  useLayoutEffect(() => {
    if (started) setRecentSearches(getRecentSearches());
  }, [started, getRecentSearches]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [adding, setAdding] = useState<Adding | null>(null);
  const [creating, setCreating] = useState<CreateStart | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const actions = useCopyActions();
  // What the field asks for: an identifier is looked up exactly, text is searched; a link it cannot look up is neither.
  const intent = useMemo(() => classifyQuery(query)[0], [query]);
  const identifier: Identifier | null = intent?.kind === 'barcode' || intent?.kind === 'mfc' ? intent : null;
  const catalog = useCatalogSearch(intent?.kind === 'text' ? query : '');
  const exact = useExactMatch(identifier);

  // ADD-SEARCH: "Find or add a figure" in the Add sheet brought the user here: the field is ready to type in.
  useEffect(() => {
    if (takeFindFocus()) inputRef.current?.focus();
  }, []);

  // The whole collection, every kind, for suggestions and what each hit or barcode result holds.
  const { data: collectionData } = useCollection();
  const { data: formerData } = useCollection({ status: 'former' });
  const held = useMemo(() => [...(collectionData?.data ?? []), ...(formerData?.data ?? [])], [collectionData, formerData]);

  const suggestions = useMemo((): SuggestionGroup[] => {
    const groups: SuggestionGroup[] = [];
    const q = query.toLowerCase().trim();
    const recents = recentSearches
      .filter((s) => !q || s.toLowerCase().includes(q))
      .slice(0, 3)
      .map((s) => ({ id: `recent-${s}`, text: s, type: 'recent' as const }));
    if (recents.length > 0) groups.push({ label: 'Recent', items: recents });
    const makers = new Map<string, number>();
    for (const f of held) if (f.manufacturer) makers.set(f.manufacturer, (makers.get(f.manufacturer) ?? 0) + 1);
    const mfrs = [...makers.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([m]) => m)
      .filter((m) => !q || m.toLowerCase().includes(q))
      .slice(0, 4)
      .map((m) => ({ id: `mfr-${m}`, text: m, type: 'manufacturer' as const }));
    if (mfrs.length > 0) groups.push({ label: 'Manufacturers', items: mfrs });
    return groups;
  }, [query, recentSearches, held]);

  const handleInput = useCallback(
    (e: Event) => {
      const value = (e.target as HTMLInputElement).value;
      updateQuery(value);
      setShowSuggestions(value.length > 0 || recentSearches.length > 0);
    },
    [updateQuery, recentSearches],
  );

  const handleSubmit = useCallback(
    (e: Event) => {
      e.preventDefault();
      // Go puts the keyboard away and leaves the hits in view
      inputRef.current?.blur();
      if (query.trim()) {
        saveRecentSearch(query.trim());
        setRecentSearches(getRecentSearches());
        setShowSuggestions(false);
      }
    },
    [query, saveRecentSearch, getRecentSearches],
  );

  const handleSuggestionClick = useCallback(
    (text: string) => {
      updateQuery(text);
      if (inputRef.current) inputRef.current.value = text;
      saveRecentSearch(text);
      setRecentSearches(getRecentSearches());
      setShowSuggestions(false);
    },
    [updateQuery, saveRecentSearch, getRecentSearches],
  );

  const openFigure = useCallback(
    (f: LocalFigure) => {
      if (query.trim()) saveRecentSearch(query.trim());
      setLocation(`/figure/${f.local.headId}`);
    },
    [query, saveRecentSearch, setLocation],
  );

  const addCopy = useCallback(
    ({ headId, card }: Adding, kind: CollectionStatus) => {
      setAdding(null);
      const added = card === undefined ? actions.addToCollection(headId, kind) : requireSession().engine.write(async (store) => {
        // Keep the card the lookup fetched, so the new copy shows its facts offline at once.
        await store.putProducts([card]);
        return store.createCopy(card.headId, kind);
      });
      void added.then(
        () => showToast(`Added to ${TAB_LABEL[kind]}`, 'success'),
        (err: unknown) => showToast(`Could not add: ${(err as Error).message}`, 'error'),
      );
    },
    [actions],
  );

  // SEARCH-TAP a: a catalog row's tap opens its preview. (b would add to Owned here, with an undo toast.)
  const pick = useCallback((card: ProductCard) => setAdding({ headId: card.headId, name: cardName(card), card }), []);

  // ADD-SEARCH U2: a figure no store lists, made from the form in one local write (offline too).
  const createEntry = useCallback(async (input: LabelledFigureInput) => {
    let created: boolean;
    try {
      ({ created } = await requireSession().engine.write((store) => store.createLabelledFigure(input)));
    } catch (err) {
      // The member reads a sentence; the log keeps the kind of failure, never what was typed.
      const e = err as Error & { code?: string };
      console.warn(`[add-search] create failed: ${[e.name, e.code].filter(Boolean).join(' ')}`);
      showToast('Could not add the figure. Try again.', 'error');
      throw err;
    }
    setCreating(null);
    // "Added" only when this save wrote the figure (a re-run of a form already saved writes nothing).
    if (created) showToast(`Added to ${TAB_LABEL[input.status]}`, 'success');
  }, []);

  // The catalog's hits below the local ones, without a figure the local hits already list: any head
  // a local hit answers for, so a merged-away head and its survivor both count. A search card's
  // requested_as is always empty (a search request names no refs), so only its head_id is read.
  const catalogHits = useMemo(() => {
    if (catalog.view.kind !== 'hits') return [];
    const listed = new Set(hits.flatMap((f) => f.local.heads));
    return catalog.view.hits.filter((c) => !listed.has(c.headId));
  }, [catalog.view, hits]);

  const showResults = hasSearched && hits.length > 0;
  // SEARCH-THUMB-1: each row's figure as the photo the app shows for it; a search's rows ask the coordinator once, not once a row
  const localThumbs = useSearchThumbs(showResults ? hits.map((f) => f.local.headId) : []);
  const exactCards = exact.view.kind === 'found' ? exact.view.cards : [];
  const catalogThumbs = useSearchThumbs([...exactCards, ...catalogHits].map((c) => c.headId));
  const showEmpty = hasSearched && !isLoading && hits.length === 0;
  const hasSuggestions = showSuggestions && suggestions.length > 0 && !showResults;
  const note = exactNote(exact.view);
  // S1: a name the catalog would be asked for, while offline or the server cannot be reached: never silent. (Signed out
  // the catalog is not offered, and the app asks for a sign-in.)
  const catalogOffline = intent?.kind === 'text' && phase === 'signed-in' && catalog.view.kind === 'hidden' && catalog.view.reason === 'offline';

  return (
    <div class="page-discover">
      <SlimHeader context={<span>{showResults ? `Search (${hits.length})` : 'Search'}</span>} />

      <form class="page-discover__search" onSubmit={handleSubmit}>
        <div class="page-discover__search-input">
          <svg class="page-discover__search-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--text-tertiary)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="11" cy="11" r="7" />
            <path d="M21 21l-4.35-4.35" />
          </svg>
          <input
            ref={inputRef}
            type="search"
            placeholder="Name, character, maker, barcode or MFC link"
            class="page-discover__input"
            value={query}
            onInput={handleInput}
            onFocus={() => setShowSuggestions(true)}
          />
          {query && (
            <button
              class="page-discover__clear-btn"
              type="button"
              onClick={() => {
                updateQuery('');
                if (inputRef.current) inputRef.current.value = '';
                setShowSuggestions(false);
              }}
              aria-label="Clear search"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--text-tertiary)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="12" cy="12" r="10" />
                <path d="M15 9l-6 6" />
                <path d="M9 9l6 6" />
              </svg>
            </button>
          )}
        </div>
      </form>

      <div class="page-discover__content">
        {exactCards.length > 0 && (
          <section class="catalog" aria-label="Exact match">
            <h2 class="catalog__title">Exact match</h2>
            <ul class="discover-results" aria-label="Exact match results">
              {exactCards.map((card) => (
                <CatalogRow key={card.headId} card={card} thumb={catalogThumbs.get(card.headId)} holding={heldSummary(held, card.headId)} onPick={pick} />
              ))}
            </ul>
          </section>
        )}
        {note !== null && (
          <p class="catalog__note" role="status">
            {note} <NoteAction kind={exact.view.kind} retry={exact.retry} />
          </p>
        )}
        {intent?.kind === 'url' && <p class="catalog__note">Only an MFC item link can be looked up. Search by name instead.</p>}
        {catalogOffline && (
          <p class="catalog__note" role="status">
            {OFFLINE_NOTE}
          </p>
        )}

        {hasSuggestions && (
          <div class="discover-suggestions">
            {suggestions.map((group) => (
              <div key={group.label} class="discover-suggestions__group">
                <div class="discover-suggestions__header">
                  <span class="discover-suggestions__label">{group.label}</span>
                  {group.label === 'Recent' && (
                    <button
                      class="discover-suggestions__clear"
                      type="button"
                      onClick={() => {
                        clearRecentSearches();
                        setRecentSearches([]);
                      }}
                    >
                      Clear
                    </button>
                  )}
                </div>
                {group.items.map((item) => (
                  <button key={item.id} class="discover-suggestions__item" type="button" onClick={() => handleSuggestionClick(item.text)}>
                    <span class="discover-suggestions__text">
                      <HighlightMatch text={item.text} query={query} />
                    </span>
                  </button>
                ))}
              </div>
            ))}
          </div>
        )}

        {showResults && (
          <ul class="discover-results" aria-label="Search results">
            {hits.map((f) => (
              <li key={f._id} class="discover-results__item">
                <button type="button" class="discover-results__open" aria-label={f.name} onClick={() => openFigure(f)}>
                  <SearchThumb thumb={localThumbs.get(f.local.headId)} />
                  <span class="discover-results__text">
                    <span class="discover-results__name">{f.name}</span>
                    <span class="discover-results__meta">{[f.manufacturer, heldSummary(held, f.local.headId)].filter(Boolean).join(' · ')}</span>
                  </span>
                </button>
                <SyncBadge sync={f.local.sync} asOf={f.local.asOf} id={`search-sync-${f._id}`} />
                <button type="button" class="discover-results__add" onClick={() => setAdding({ headId: f.local.headId, name: f.name })}>
                  Add to collection
                </button>
              </li>
            ))}
          </ul>
        )}

        {showEmpty && (
          <div class="page-discover__empty">
            <p>No figure in your collection matches.</p>
          </div>
        )}

        {catalog.view.kind !== 'hidden' && (
          <section class="catalog" aria-label="In the catalog">
            <h2 class="catalog__title">In the catalog</h2>
            {catalog.view.kind === 'searching' && (
              <p class="catalog__note" role="status" aria-label="Searching the catalog">
                Searching the catalog…
              </p>
            )}
            {catalog.view.kind === 'failed' && (
              <p class="catalog__note">
                Catalog search failed.{' '}
                <button type="button" class="catalog__retry" onClick={catalog.retry}>
                  Try again
                </button>
              </p>
            )}
            {(catalog.view.kind === 'unavailable' || catalog.view.kind === 'signin') && (
              <p class="catalog__note" role="status">
                {catalog.view.kind === 'unavailable' ? UNAVAILABLE_NOTE : SIGNIN_NOTE} <NoteAction kind={catalog.view.kind} retry={catalog.retry} />
              </p>
            )}
            {catalog.view.kind === 'hits' && catalogHits.length === 0 && !catalog.view.more && <p class="catalog__note">Nothing else in the catalog matches.</p>}
            {catalogHits.length > 0 && (
              <ul class="discover-results" aria-label="Catalog results">
                {catalogHits.map((card) => (
                  <CatalogRow key={card.headId} card={card} thumb={catalogThumbs.get(card.headId)} holding={heldSummary(held, card.headId)} onPick={pick} />
                ))}
              </ul>
            )}
            {catalog.view.kind === 'hits' && catalog.view.moreFailed && <p class="catalog__note">Could not load more.</p>}
            {catalog.view.kind === 'hits' && catalog.view.more && (
              <button type="button" class="catalog__more" disabled={catalog.view.loadingMore} onClick={catalog.more}>
                More results
              </button>
            )}
          </section>
        )}

        {intent !== undefined && (
          <button type="button" class="page-discover__create" onClick={() => setCreating({ draftId: crypto.randomUUID(), prefill: createPrefill(query) })}>
            Not in the list? Create an entry
          </button>
        )}

        {!hasSearched && !hasSuggestions && query.trim() === '' && (
          <div class="page-discover__default">
            <p class="page-discover__placeholder">Find a figure in your collection or the catalog by its name, character, maker, barcode or MFC link.</p>
          </div>
        )}
      </div>

      <AddSheet
        adding={adding}
        thumb={adding === null ? undefined : (catalogThumbs.get(adding.headId) ?? localThumbs.get(adding.headId))}
        holding={adding === null ? '' : heldSummary(held, adding.headId)}
        onAdd={addCopy}
        onClose={() => setAdding(null)}
      />

      <CreateEntrySheet
        start={creating}
        onClose={() => setCreating(null)}
        onSave={createEntry}
        onPickLocal={(f) => {
          setCreating(null);
          openFigure(f);
        }}
        onPickCatalog={(card) => {
          setCreating(null);
          pick(card);
        }}
      />

      <Style css={`
        .discover-results {
          list-style: none;
          margin: 0;
          padding: 0 var(--space-page);
        }
        .discover-results__item {
          display: flex;
          align-items: center;
          gap: var(--space-2);
          padding: var(--space-2) 0;
          border-bottom: 1px solid var(--border-subtle);
        }
        .discover-results__open {
          flex: 1;
          min-width: 0;
          min-height: 44px;
          display: flex;
          align-items: center;
          gap: var(--space-2);
          text-align: left;
        }
        .discover-results__text {
          flex: 1;
          min-width: 0;
          display: flex;
          flex-direction: column;
          align-items: flex-start;
        }
        ${searchThumbCss}
        .discover-results__name {
          font-weight: 600;
          color: var(--text-primary);
        }
        .discover-results__meta {
          font-size: var(--font-xs);
          color: var(--text-tertiary);
        }
        .discover-results__price {
          min-height: 1.5em;
          font-size: var(--font-xs);
          line-height: 1.5;
          color: var(--text-primary);
          font-variant-numeric: tabular-nums;
        }
        .discover-results__held {
          font-size: var(--font-xs);
          color: var(--text-secondary);
        }
        .catalog {
          margin-top: var(--space-3);
        }
        .catalog__title {
          padding: 0 var(--space-page);
          font-size: var(--font-2xs);
          font-weight: var(--font-weight-semibold);
          color: var(--text-tertiary);
          text-transform: uppercase;
          letter-spacing: 0.03em;
        }
        .catalog__note {
          padding: var(--space-2) var(--space-page);
          font-size: var(--font-sm);
          color: var(--text-secondary);
        }
        .catalog__retry {
          color: var(--brand-400);
        }
        .catalog__more {
          display: block;
          margin: var(--space-2) auto 0;
        }
        .catalog__more:disabled {
          opacity: 0.5;
        }
        .page-discover__create {
          display: block;
          margin: var(--space-3) auto 0;
          min-height: 40px;
          padding: 0 var(--space-3);
          color: var(--brand-400);
          font-size: var(--font-sm);
        }
        .discover-results__add,
        .catalog__more,
        .add-sheet__kind {
          min-height: 40px;
          padding: 0 var(--space-3);
          border-radius: var(--radius-full);
          background: var(--surface-secondary);
          font-size: var(--font-sm);
          white-space: nowrap;
        }
        .add-sheet {
          display: flex;
          flex-direction: column;
          gap: var(--space-2);
          padding: var(--space-4) var(--space-page);
        }
        .add-sheet__title {
          font-size: var(--font-lg);
          font-weight: 700;
        }
        .add-sheet__figure {
          display: flex;
          align-items: center;
          gap: var(--space-2);
        }

        .page-discover__search {
          padding: 0 var(--space-page) var(--space-2);
        }

        .page-discover__search-input {
          display: flex;
          align-items: center;
          gap: var(--space-2);
          background: var(--surface-secondary);
          border: 1px solid var(--border-subtle);
          border-radius: var(--radius-lg);
          padding: 0 var(--space-3);
          min-height: var(--touch-min);
          transition: border-color var(--transition-fast);
        }

        .page-discover__search-input:focus-within {
          border-color: var(--brand-500);
        }

        .page-discover__search-icon {
          flex-shrink: 0;
        }

        .page-discover__input {
          flex: 1;
          background: none;
          border: none;
          padding: var(--space-2) 0;
          color: var(--text-primary);
          font-size: var(--font-input);
        }

        .page-discover__input::placeholder {
          color: var(--text-tertiary);
        }

        .page-discover__input:focus {
          outline: none;
          border: none;
        }

        .page-discover__clear-btn {
          display: flex;
          align-items: center;
          justify-content: center;
          width: 28px;
          height: 28px;
          flex-shrink: 0;
        }

        .page-discover__content {
          padding-bottom: var(--space-3);
        }

        /* Smart suggestions */
        .discover-suggestions {
          padding: 0 var(--space-page);
          animation: suggestions-in 200ms ease both;
        }

        @keyframes suggestions-in {
          from { opacity: 0; transform: translateY(-4px); }
          to { opacity: 1; transform: translateY(0); }
        }

        .discover-suggestions__group {
          margin-bottom: var(--space-2);
        }

        .discover-suggestions__header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          margin-bottom: var(--space-1);
        }

        .discover-suggestions__label {
          font-size: var(--font-2xs);
          font-weight: var(--font-weight-semibold);
          color: var(--text-tertiary);
          text-transform: uppercase;
          letter-spacing: 0.03em;
        }

        .discover-suggestions__clear {
          font-size: var(--font-2xs);
          color: var(--brand-400);
          padding: var(--space-1) var(--space-2);
        }

        .discover-suggestions__item {
          display: flex;
          align-items: center;
          gap: var(--space-2);
          width: 100%;
          min-height: 36px;
          padding: var(--space-1) var(--space-2);
          border-radius: var(--radius-md);
          text-align: left;
          transition: background var(--transition-fast);
        }

        .discover-suggestions__item:active {
          background: var(--surface-secondary);
        }

        .discover-suggestions__icon {
          flex-shrink: 0;
          display: flex;
          align-items: center;
          color: var(--text-tertiary);
        }

        .discover-suggestions__text {
          font-size: var(--font-sm);
          color: var(--text-primary);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }

        .suggestion-highlight {
          background: rgba(9, 103, 210, 0.2);
          color: var(--brand-400);
          border-radius: 2px;
          padding: 0 1px;
        }

        /* Results — flush edge-to-edge like Collection's Display B */
        .page-discover__results {
          padding: 0 0 var(--space-2);
        }

        /* Loading skeleton */
        .discover-skeleton {
          display: flex;
          flex-direction: column;
          gap: 2px;
          padding: 0 var(--space-page);
        }

        .discover-skeleton__row {
          display: flex;
          gap: 2px;
          height: 96px;
        }

        .discover-skeleton__tile {
          height: 100%;
          border-radius: var(--radius-sm);
          background: var(--surface-tertiary);
          animation: discover-skeleton-pulse 1.5s ease-in-out infinite;
        }

        @keyframes discover-skeleton-pulse {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.55; }
        }

        /* Empty state */
        .page-discover__empty {
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: var(--space-2);
          padding: var(--space-8) var(--space-page);
          color: var(--text-secondary);
          font-size: var(--font-sm);
        }

        .page-discover__empty-hint {
          color: var(--text-tertiary);
          font-size: var(--font-xs);
        }

        /* Default */
        .page-discover__default {
          padding: var(--space-6) var(--space-page);
        }

        .page-discover__placeholder {
          text-align: center;
          color: var(--text-secondary);
          font-size: var(--font-sm);
        }
      `} />
    </div>
  );
}
