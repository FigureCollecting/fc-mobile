import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { createPortal } from 'preact/compat';
import { motion } from 'framer-motion';
import type { Figure } from '@figurecollecting/fc-shared';
import { Style } from '../../styles/Style';
import { useBackToClose } from '../../hooks/useBackToClose';
import { useBrokenImages } from '../../hooks/useBrokenImages';
import { useRetryOnReturn } from '../../hooks/useRetryOnReturn';
import { useProductPhotos } from '../../hooks/useProductPhotos';
import { useTilePlaces } from '../../hooks/useTilePlaces';
import type { LocalFigure } from '../../local/figures';
import { pictureSizes } from '../../config/serverFeatures';
import { sizeFor, TILE_PX, type SizedPicture } from '../../media/sizes';
import type { CachedImage } from '../../media/keptImages';
import { keepUsableOnly, readUsableOnly } from '../../stores/usablePhotos';
import { setPhotoChoice, signedInSub, usePhotoChoices } from '../../media/photoChoice';
import { FIXTURE_SUB, getFixturePhotos, isFixtureMode } from '../../dev-fixtures/fixtures';
import { useSheetDrag } from '../ui/useSheetDrag';

/**
 * GALLERY-1 (Ross 10-18): the figure card's Photos tab. Every photo of the figure, the one in use marked; a tap picks one and
 * "Use for me" keeps the pick for this user on the account (media/photoChoice.ts), where Info and the case take it up.
 * Picking the default again forgets the choice. The pick applies to every copy: the case cannot show each copy yet (COPY1),
 * so there is no "this one" to offer.
 *
 * PHOTO-USABLE: a photo with a cut-out has a frame and a mark, and "Use for me" is offered on those only; a switch lists only
 * those. One without may be looked at, and one chosen before stays chosen: the case draws it as the photo itself.
 *
 * PHOTOS-FIND-1 (Ross 10-31: "our gallery card is slideable and they can inspect the tapped image behind by using the slider"):
 * the photo picked is handed to the host (onAim), whose large picture behind the sheet shows it until the sheet closes; the
 * sheet slides down to a strip of its photos, the picture in view, and back up (its handle, a drag, a key); Next and Previous,
 * and a swipe on the picture behind, step through the photos. A drag never closes it: the X, Back, Esc and Use for me do, and a
 * tap on the picture while the sheet is all up.
 *
 * Portaled above the Info viewer's own layers (which stand over PhotoSwipe).
 */
interface PhotosSheetProps {
  figure: Figure;
  open: boolean;
  onClose: () => void;
  /** The photo picked in the sheet, for the host's large picture behind it; undefined once the sheet closes. */
  onAim?: (photo: SizedPicture | undefined) => void;
  /** PHOTOS-ZOOM U2: set while the sheet is open to step its photos (1 the next, -1 the previous), for the host's swipe; null once closed. */
  stepper?: { current: ((by: 1 | -1) => void) | null };
  /** PHOTOS-FIT U3: how much of the screen's bottom the strip covers (px, rounded up), for the host to fit its picture above; 0 once closed. */
  onCover?: (px: number) => void;
}

/** The sheet's two detents: all of it up, or down to its handle, its head and a strip of its photos. */
const ALL = 0;
const PEEK = 1;
/** Room kept under the strip at the peek. */
const PEEK_GAP_PX = 12;
/** DESK1: the only colour a tile takes into its style: "#rrggbb" (catalog.proto dominant_color), whatever a kept record holds. */
const TILE_COLOUR = /^#[0-9a-f]{6}$/;
/** A move on the picture behind this far across, and more across than down, steps to the next or previous photo. */
const SWIPE_PX = 40;

/** PHOTO-USABLE: a photo the case can stand as the figure alone. The list says so of each, and gives no reason where there is none. */
const hasCutOut = (photo: CachedImage) => photo.maskUrl !== undefined;

/** PHOTO-USABLE: every text that stands beside Previous and Next in turn, in its look and as its lines break where room is short. */
const SLOT_WORDS = [
  ['photos-sheet__use', 'Use for me'],
  ['photos-sheet__use', 'Back to\ndefault'],
  ['photos-sheet__why', 'No cut-out:\nview only'],
  ['photos-sheet__why', 'In use,\nno cut-out'],
] as const;

/** The strip's detent is at least this far below the top: laid out as the strip, the sheet may be no taller than the strip. */
const PEEK_MIN_PX = 2;

/**
 * translateY px of each detent: up, and down by all but its handle, its head and the first row of its photos. With a photo
 * there are always two: laid out as the strip (PHOTOS-PEEK-USE opens there) the sheet can be the strip and nothing more, and
 * the strip's detent then sits just below the top (inside the sheet's bottom padding), so a drag still tells up from down.
 */
function photosDetents(sheet: HTMLElement): number[] {
  const tile = sheet.querySelector('.photos-sheet__tile');
  const body = sheet.querySelector('.photos-sheet__body');
  if (!tile || !body) return [0];
  const shown = tile.getBoundingClientRect().bottom - sheet.getBoundingClientRect().top + body.scrollTop + PEEK_GAP_PX;
  return [0, Math.max(PEEK_MIN_PX, sheet.offsetHeight - shown)];
}

export function PhotosSheet({ figure, open, onClose, onAim, stepper, onCover }: PhotosSheetProps) {
  if (!open) return null;
  return createPortal(<Sheet figure={figure} onClose={onClose} onAim={onAim} stepper={stepper} onCover={onCover} />, document.body);
}

function Sheet({ figure, onClose, onAim, stepper, onCover }: Omit<PhotosSheetProps, 'open'>) {
  const local = (figure as Partial<LocalFigure>).local;
  const headId = local?.headId;
  // the fixtures (?fxphotos=1) have no session: their choices are kept for a user of their own
  const sub = signedInSub() ?? (isFixtureMode() && getFixturePhotos() ? FIXTURE_SUB : undefined);
  const photos = useProductPhotos(headId);
  const chosen = usePhotoChoices(sub).get(headId ?? '');
  const images = useBrokenImages();
  // DESK1: the photos drawn so far; one neither drawn nor failed is still loading
  const [loaded, setLoaded] = useState<ReadonlySet<string>>(() => new Set());
  // IMG-S1-D: whether tiles ask for a small copy, as the server stood when the sheet opened; a photo whose copy did not come
  // is asked for whole (the worker does that itself for a missing one: this is for a page without it, and for any other failure)
  const [bySize] = useState(pictureSizes.value);
  const whole = useBrokenImages();
  const tileOf = (photo: SizedPicture) => (bySize && !whole.broken(photo.url) ? sizeFor(photo, TILE_PX) : photo.url);
  const tileFailed = (photo: SizedPicture) => (tileOf(photo) === photo.url ? images : whole).failed(photo.url);
  const tryAgain = (url: string) => {
    whole.retry(url);
    images.retry(url);
  };
  useBackToClose(onClose);
  const [picked, pick] = useState<string | undefined>(undefined);
  const sheetRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  // PHOTOS-PEEK-USE (Ross 12-19): it opens at the strip, which leaves more of the picture to see; with no photo laid out yet
  // there is no strip to measure, so it rests all up (its note) and settles at the strip once, when the photos arrive
  const [detent, setDetent] = useState(PEEK);
  const wantsStrip = useRef(true);
  const settled = (i: number) => {
    if (i === PEEK) wantsStrip.current = false;
    setDetent(i);
  };
  // dragged by its handle and head, handed off from its body (sheetDrag.ts); it rests at the strip, never closes
  const { y, settleTo } = useSheetDrag({ open: true, sheetRef, contentRef: bodyRef, detents: photosDetents, initial: PEEK, onSettle: settled });
  const peek = detent === PEEK;
  const slide = () => {
    const to = peek ? ALL : PEEK;
    setDetent(to);
    settleTo(to);
  };

  const every = photos.data?.photos ?? [];
  // PHOTO-USABLE: the switch hides photos from the list only: what is in use and what is picked stay what they are
  const [onlyUsable, setOnlyUsable] = useState(readUsableOnly);
  const showOnlyUsable = (on: boolean) => {
    keepUsableOnly(on);
    setOnlyUsable(on);
    // the photo looked at is not in the shorter list: on to the first that is. Not as the sheet opens, which shows what is in use
    const first = every.find(hasCutOut);
    if (on && first !== undefined && aimed !== undefined && !hasCutOut(aimed)) aimAt(first);
    switched.current = true;
  };
  // the button pressed may be gone with what it did (the switch when there is none to show, "Show every photo" once they are):
  // the keyboard then goes on from what stands in its place
  const switched = useRef(false);
  const everyButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!switched.current) return;
    switched.current = false;
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    // the photo looked at, not the switch: with its photos back the sheet may settle at the strip, which has no switch
    (everyButton.current ?? (aimed && tiles.current.get(aimed.url)))?.focus();
  });
  const list = onlyUsable ? every.filter(hasCutOut) : every;
  // PHOTOS-FIND-1: the kept list after a failed ask is said to be that, not shown as if it were all of them
  const refreshFailed = photos.data?.refreshFailed === true;
  const byDefault = every.find((p) => p.primary) ?? every[0];
  // what is in use: the chosen photo while the list names it, else the default
  const inUse = every.find((p) => p.url === chosen) ?? byDefault;
  const aimed = every.find((p) => p.url === picked) ?? inUse;
  const copies = local?.copies?.length ?? 1;
  const tiled = !photos.isLoading && list.length > 0;
  // PHOTOS-FIT U3: the strip's cover, told to the host once the strip is laid out (and again on a resize there). Measured
  // here, after the strip renders, never in the settle callback: there the all-up grid's taller first tile still stands.
  // All up, the host keeps the strip's fit (the picture stands behind the dimmed sheet). Rounded up: the picture never under it.
  const coverRef = useRef(onCover);
  coverRef.current = onCover;
  useLayoutEffect(() => {
    if (!peek || !tiled) return;
    const tell = () => {
      const el = sheetRef.current;
      if (el && coverRef.current) coverRef.current(Math.ceil(el.offsetHeight - photosDetents(el)[PEEK]!));
    };
    tell();
    const again = () => requestAnimationFrame(tell);
    window.addEventListener('resize', again);
    // the sheet's own height changing at the strip (a pick brings or takes away the note under it) moves the strip: told again
    const sized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(tell);
    sized?.observe(sheetRef.current!);
    return () => {
      window.removeEventListener('resize', again);
      sized?.disconnect();
    };
  }, [peek, tiled]);
  useEffect(() => () => coverRef.current?.(0), []);
  // the photos laid out (the sheet's own opening settles first, where they were known): to the strip, once per opening
  useLayoutEffect(() => {
    if (tiled && wantsStrip.current) settleTo(PEEK);
    // settleTo reads the latest detents itself
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tiled]);
  // OFFLINE-O8: a tile that failed (offline) is tried again when the network is confirmed back, the sheet still open
  const returns = useRetryOnReturn(
    list.filter((p) => images.broken(p.url)).map((p) => p.url),
    tryAgain,
  );
  const drawn = (url: string) => {
    returns.drawn(url);
    setLoaded((s) => (s.has(url) ? s : new Set([...s, url])));
  };

  // the host's picture is the photo picked until the sheet closes; the picked photo's tile is scrolled into view
  const aimRef = useRef(onAim);
  aimRef.current = onAim;
  useEffect(() => () => aimRef.current?.(undefined), []);
  const aimAt = (photo: SizedPicture) => {
    const { url } = photo;
    // DESK1: a photo picked after its tile failed is tried again there: drawn, or said to have failed again
    if (images.broken(url)) tryAgain(url);
    pick(url);
    onAim?.(photo);
  };
  const tiles = useRef(new Map<string, HTMLElement>());
  useEffect(() => {
    if (picked !== undefined) tiles.current.get(picked)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [picked]);
  // review S2: settled at the strip (or its photos laid out there), the photo pressed stands in view along it, at once and
  // along the strip alone (no smooth scroll, and nothing behind the sheet moves)
  useLayoutEffect(() => {
    const tile = peek && aimed !== undefined ? tiles.current.get(aimed.url) : undefined;
    const strip = tile?.parentElement;
    if (!tile || !strip) return;
    const t = tile.getBoundingClientRect();
    const s = strip.getBoundingClientRect();
    if (t.right > s.right) strip.scrollLeft += t.right - s.right;
    else if (t.left < s.left) strip.scrollLeft -= s.left - t.left;
    // only on settling at the strip, or its photos arriving there: a pick at the strip scrolls itself (above)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peek, tiled]);
  // TAP-FIRST: whole photos a few at a time, and none beside one that was tapped; small copies as the browser likes
  const isWhole = (photo: SizedPicture) => tileOf(photo) === photo.url;
  const hasPlace = useTilePlaces(
    list.map((photo) => ({ url: photo.url, whole: isWhole(photo), settled: loaded.has(photo.url) || images.broken(photo.url) })),
    picked,
    (url) => tiles.current.get(url),
    () => sheetRef.current,
  );
  const mayLoad = (photo: SizedPicture) => !isWhole(photo) || loaded.has(photo.url) || hasPlace(photo.url);
  const at = aimed === undefined ? -1 : list.indexOf(aimed);
  const step = (by: 1 | -1) => {
    const to = list[at + by];
    if (to !== undefined) aimAt(to);
  };
  // PHOTOS-ZOOM U2: at the strip the picture is the host's (it zooms there), and the host's swipe steps the photos through
  // here: only the sheet knows the photo picked and the one in use. Taken back when the sheet closes.
  const stepperRef = useRef(stepper);
  stepperRef.current = stepper;
  if (stepper) stepper.current = step;
  useEffect(
    () => () => {
      if (stepperRef.current) stepperRef.current.current = null;
    },
    [],
  );

  // all up, a swipe across the dimmed picture behind steps, and its click is no tap
  const swipeFrom = useRef<{ id: number; x: number; y: number } | null>(null);
  const swiped = useRef(false);
  const onBackdropUp = (e: PointerEvent) => {
    const from = swipeFrom.current;
    swipeFrom.current = null;
    if (from === null || from.id !== e.pointerId) return;
    const dx = e.clientX - from.x;
    if (Math.abs(dx) < SWIPE_PX || Math.abs(dx) <= Math.abs(e.clientY - from.y)) return;
    swiped.current = true;
    step(dx < 0 ? 1 : -1);
  };
  // at the strip, a sideways move along it is its own scroll, kept from the sheet's drag (an upright one still moves the sheet)
  const stripFrom = useRef<{ x: number; y: number } | null>(null);
  const keep = () => {
    if (sub === undefined || headId === undefined || aimed === undefined) return;
    setPhotoChoice(sub, headId, aimed === byDefault ? null : aimed.url);
    onClose();
  };

  return (
    <>
      {/* PHOTOS-ZOOM U2: only all up; at the strip nothing lies over the picture, which zooms and steps by its own gestures */}
      {!peek && (
        <div
          class="photos-sheet__backdrop"
          onPointerDown={(e) => {
            swiped.current = false;
            swipeFrom.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
          }}
          onPointerUp={onBackdropUp}
          onPointerCancel={() => {
            swipeFrom.current = null;
          }}
          onClick={() => {
            if (swiped.current) swiped.current = false;
            else onClose();
          }}
        />
      )}
      <motion.section class="photos-sheet" ref={sheetRef} style={{ y }} data-detent={peek ? 'peek' : 'all'} role="dialog" aria-label="Photos">
        <button class="photos-sheet__handle" type="button" aria-label={peek ? 'Show all photos' : 'Show the large picture'} aria-expanded={!peek} onClick={slide}>
          <span class="photos-sheet__grip" />
        </button>
        <header class="photos-sheet__head">
          <div class="photos-sheet__titles">
            <h2 class="photos-sheet__title">Photos</h2>
            {every.length > 0 && (
              <span class="photos-sheet__sub">
                <span class="photos-sheet__count">{list.length < every.length ? `${list.length} of ${every.length}` : every.length === 1 ? '1 photo' : `${every.length} photos`}</span>
                {copies > 1 && <span class="photos-sheet__scope">{`For all ${copies} copies`}</span>}
              </span>
            )}
          </div>
          {list.length > 1 && (
            <span class="photos-sheet__steps">
              <button type="button" class="photos-sheet__step" aria-label="Previous photo" disabled={at <= 0} onClick={() => step(-1)}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M15 18l-6-6 6-6" />
                </svg>
              </button>
              <button type="button" class="photos-sheet__step" aria-label="Next photo" disabled={at >= list.length - 1} onClick={() => step(1)}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M9 18l6-6-6-6" />
                </svg>
              </button>
            </span>
          )}
          {/* in the head, so the strip has it on screen (Ross 12-19: the one row had no Use button at all) */}
          {/* PHOTO-USABLE: only on a photo with a cut-out; on another the reason stands in its place. The default can always be taken back */}
          {/* One place, as wide as the widest text that may stand in it, whichever does: were it not, Previous and Next would move under
              the finger as the photos are stepped through, and the next tap land on this button */}
          {aimed !== undefined && (
            <span class="photos-sheet__slot">
              {SLOT_WORDS.map(([look, words]) => (
                <span key={words} class={`${look} photos-sheet__width`} aria-hidden="true" data-words={words} />
              ))}
              {hasCutOut(aimed) || (aimed === byDefault && aimed !== inUse) ? (
                <button type="button" class="photos-sheet__use" disabled={aimed === inUse || sub === undefined || headId === undefined} onClick={keep}>
                  {aimed === byDefault && aimed !== inUse ? 'Back to default' : 'Use for me'}
                </button>
              ) : (
                <span class="photos-sheet__why" role="status">
                  {aimed === inUse ? 'In use, ' : ''}
                  <span>{aimed === inUse ? 'no cut-out' : 'No cut-out:'}</span>
                  {aimed === inUse ? '' : ' view only'}
                </span>
              )}
            </span>
          )}
          <button type="button" class="photos-sheet__close" aria-label="Close photos" onClick={onClose}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
              <path d="M18 6L6 18" />
              <path d="M6 6l12 12" />
            </svg>
          </button>
        </header>

        <div class="photos-sheet__body" ref={bodyRef}>
        {photos.isLoading ? (
          <p class="photos-sheet__note" role="status">
            Loading photos
          </p>
        ) : every.length > 0 && list.length === 0 ? (
          <>
            <p class="photos-sheet__note">No photo of this figure has a cut-out.</p>
            <button key="every" ref={everyButton} type="button" class="photos-sheet__every" onClick={() => showOnlyUsable(false)}>
              Show every photo
            </button>
          </>
        ) : list.length === 0 ? (
          <p class="photos-sheet__note">{refreshFailed ? "No photos saved on this phone; couldn't refresh." : 'No photos of this figure yet.'}</p>
        ) : (
          <>
            {refreshFailed && <p class="photos-sheet__note">Showing photos saved on this phone; couldn't refresh.</p>}
            {!peek && (
              <button key="only" type="button" class="photos-sheet__only" role="switch" aria-checked={onlyUsable} onClick={() => showOnlyUsable(!onlyUsable)}>
                <span class="photos-sheet__only-track" aria-hidden="true" />
                Only photos with a cut-out
              </button>
            )}
            <div
              class="photos-sheet__grid"
              onTouchStart={(e) => {
                const t = e.touches[0];
                stripFrom.current = t === undefined ? null : { x: t.clientX, y: t.clientY };
              }}
              onTouchMove={(e) => {
                const from = stripFrom.current;
                const t = e.touches[0];
                if (peek && from !== null && t !== undefined && Math.abs(t.clientX - from.x) > Math.abs(t.clientY - from.y)) e.stopPropagation();
              }}
            >
              {list.map((photo, i) => {
                const label = `Photo ${i + 1} of ${list.length}${photo === byDefault ? ', the default' : ''}${photo === inUse ? ', in use' : ''}${hasCutOut(photo) ? ', with a cut-out' : ''}`;
                const selected = photo === aimed;
                // DESK1: loading (its photo's colour, when the coordinator sent one), loaded (the photo) or failed (said so)
                const state = images.broken(photo.url) ? 'failed' : loaded.has(photo.url) ? 'loaded' : 'loading';
                const colour = state === 'loading' && photo.dominantColor !== undefined && TILE_COLOUR.test(photo.dominantColor) ? photo.dominantColor : undefined;
                return (
                  <button
                    key={photo.url}
                    ref={(el: HTMLButtonElement | null) => {
                      if (el) tiles.current.set(photo.url, el);
                      else tiles.current.delete(photo.url);
                    }}
                    type="button"
                    class="photos-sheet__tile"
                    data-state={state}
                    data-cutout={hasCutOut(photo) ? '' : undefined}
                    style={colour === undefined ? undefined : { backgroundColor: colour }}
                    aria-label={state === 'failed' ? `${label}, couldn't load` : label}
                    aria-busy={state === 'loading' ? 'true' : undefined}
                    aria-pressed={selected}
                    onClick={() => aimAt(photo)}
                  >
                    {state === 'failed' ? (
                      <span class="photos-sheet__plate photos-sheet__failed" aria-hidden="true">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                          <rect x="3" y="5" width="18" height="14" rx="2" />
                          <path d="M4 4l16 16" />
                        </svg>
                        Couldn't load
                      </span>
                    ) : !mayLoad(photo) ? null : (
                      <img
                        ref={(el: HTMLImageElement | null) => {
                          // one the browser already has fires no load this listener hears
                          if (el !== null && el.complete && el.naturalWidth > 0) drawn(photo.url);
                        }}
                        src={tileOf(photo)}
                        alt=""
                        loading={isWhole(photo) ? 'eager' : 'lazy'}
                        crossOrigin="anonymous"
                        onLoad={() => drawn(photo.url)}
                        onError={() => tileFailed(photo)}
                      />
                    )}
                    {hasCutOut(photo) && (
                      <span class="photos-sheet__cutout" aria-hidden="true">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                          <circle cx="6" cy="6" r="3" />
                          <circle cx="6" cy="18" r="3" />
                          <path d="M20 4L8.1 15.9" />
                          <path d="M14.5 14.5L20 20" />
                          <path d="M8.1 8.1L12 12" />
                        </svg>
                      </span>
                    )}
                    {photo === inUse && <span class="photos-sheet__badge">In use</span>}
                  </button>
                );
              })}
            </div>
            {aimed !== undefined && <p class="photos-sheet__note">{`Cut-out: ${hasCutOut(aimed) ? 'yes' : 'none'}`}</p>}
          </>
        )}
        </div>
      </motion.section>

      <Style css={`
        .photos-sheet__backdrop {
          position: fixed;
          inset: 0;
          z-index: 100010;
          background: var(--overlay);
          /* a swipe across it steps through the photos: every finger is the page's */
          touch-action: none;
        }

        .photos-sheet {
          position: fixed;
          left: 0;
          right: 0;
          bottom: 0;
          z-index: 100011;
          display: flex;
          flex-direction: column;
          gap: var(--space-2);
          max-height: min(80dvh, 640px);
          padding: 0 var(--space-page) calc(var(--space-3) + var(--safe-area-bottom));
          background: var(--surface-secondary);
          border-radius: var(--radius-lg) var(--radius-lg) 0 0;
          box-shadow: var(--shadow-lg);
          /* the handle and the head are the sheet's to drag; its body scrolls */
          touch-action: none;
        }

        .photos-sheet__handle {
          flex-shrink: 0;
          display: flex;
          justify-content: center;
          width: 100%;
          padding: var(--space-2) 0 var(--space-1);
          cursor: grab;
        }

        .photos-sheet__grip {
          width: 32px;
          height: 4px;
          border-radius: var(--radius-full);
          background: var(--text-tertiary);
        }

        .photos-sheet__body {
          display: flex;
          flex-direction: column;
          gap: var(--space-2);
          min-height: 0;
          overflow-y: auto;
          touch-action: pan-y;
          overscroll-behavior-y: none;
        }

        .photos-sheet__steps {
          display: flex;
          align-self: center;
          margin-left: auto;
        }

        .photos-sheet__steps + .photos-sheet__close {
          margin-left: 0;
        }

        .photos-sheet__step {
          display: flex;
          align-items: center;
          justify-content: center;
          width: 44px;
          height: 44px;
          border-radius: var(--radius-full);
          color: var(--text-primary);
        }

        .photos-sheet__step:disabled {
          opacity: 0.35;
        }

        /* at the peek: one strip of the photos, along which the one picked is kept in view */
        .photos-sheet[data-detent='peek'] .photos-sheet__grid {
          grid-auto-flow: column;
          grid-template-columns: none;
          grid-auto-columns: 72px;
          overflow-x: auto;
          touch-action: pan-x;
          overscroll-behavior-x: contain;
        }

        /* what follows the strip (its notes) waits below the screen, never a cut line at its edge; Use for me is in the head */
        .photos-sheet[data-detent='peek'] .photos-sheet__grid ~ * {
          visibility: hidden;
        }

        .photos-sheet__head {
          display: flex;
          align-items: center;
          gap: var(--space-2);
        }

        .photos-sheet__title {
          margin: 0;
          font-size: var(--font-lg);
          font-weight: var(--font-weight-semibold);
          color: var(--text-primary);
        }

        /* the title over its count (and, for several copies, whom a pick is for): one row with the buttons, at any width */
        .photos-sheet__titles {
          display: flex;
          flex-direction: column;
          flex: 1 1 auto;
          min-width: 0;
        }

        .photos-sheet__sub {
          overflow: hidden;
          white-space: nowrap;
          text-overflow: ellipsis;
          font-size: var(--font-xs);
          color: var(--text-tertiary);
        }

        .photos-sheet__count + .photos-sheet__scope {
          margin-left: var(--space-2);
        }

        .photos-sheet__close {
          flex-shrink: 0;
          margin-left: auto;
          align-self: center;
          display: flex;
          align-items: center;
          justify-content: center;
          width: 36px;
          height: 36px;
          border-radius: var(--radius-full);
          color: var(--text-secondary);
        }

        .photos-sheet__grid {
          display: grid;
          grid-template-columns: repeat(auto-fill, minmax(92px, 1fr));
          gap: var(--space-2);
        }

        .photos-sheet__tile {
          position: relative;
          aspect-ratio: 3 / 4;
          overflow: hidden;
          padding: 0;
          border-radius: var(--radius-md);
          background: var(--surface-tertiary);
          outline: 2px solid transparent;
          outline-offset: -2px;
        }

        .photos-sheet__tile[aria-pressed='true'] {
          outline-color: var(--brand-400);
        }

        .photos-sheet__tile img {
          width: 100%;
          height: 100%;
          object-fit: contain;
        }

        .photos-sheet__plate {
          position: absolute;
          inset: 0;
          background: linear-gradient(180deg, var(--surface-tertiary), var(--surface-secondary));
        }

        /* DESK1: still loading: the photo's colour (inline) under a slow sheen, so the tile reads as on its way */
        .photos-sheet__tile[data-state='loading']::after {
          content: '';
          position: absolute;
          inset: 0;
          background: linear-gradient(100deg, transparent 30%, rgba(255, 255, 255, 0.14) 50%, transparent 70%);
          background-size: 250% 100%;
          animation: photos-sheet-loading 1.6s linear infinite;
          pointer-events: none;
        }

        @keyframes photos-sheet-loading {
          from { background-position: 125% 0; }
          to { background-position: -125% 0; }
        }

        @media (prefers-reduced-motion: reduce) {
          .photos-sheet__tile[data-state='loading']::after {
            animation: none;
          }
        }

        /* DESK1: could not load: a dashed edge, a struck-out picture and the words, unlike a tile still loading */
        .photos-sheet__failed {
          box-sizing: border-box;
          border: 2px dashed var(--text-tertiary);
          border-radius: inherit;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          gap: var(--space-1);
          padding: var(--space-1);
          background: var(--surface-tertiary);
          color: var(--text-secondary);
          font-size: var(--font-2xs);
          line-height: 1.2;
          text-align: center;
        }

        /* the plate covers the tile's own outline: a picked one that failed is edged as picked */
        .photos-sheet__tile[aria-pressed='true'] .photos-sheet__failed {
          border: 2px solid var(--brand-400);
        }

        .photos-sheet__badge {
          position: absolute;
          /* inside the frame of a photo with a cut-out */
          left: 8px;
          bottom: 8px;
          padding: 1px 6px;
          border-radius: var(--radius-full);
          background: color-mix(in srgb, var(--surface-primary) 80%, transparent);
          color: var(--text-primary);
          font-size: var(--font-2xs);
        }

        /* PHOTO-USABLE: the tile's outer edge, a line of the page's own colour inside it, so it shows on any photo */
        .photos-sheet__cutout::before {
          content: '';
          position: absolute;
          inset: 0;
          border: 3px solid var(--photo-cutout);
          border-radius: var(--radius-md);
          box-shadow: inset 0 0 0 1px var(--surface-primary);
        }

        /* the one looked at: its own edge just inside that frame */
        .photos-sheet__tile[data-cutout] {
          outline-width: 3px;
          outline-offset: -7px;
        }

        .photos-sheet {
          --photo-cutout: var(--accent-success);
        }

        .photos-sheet__cutout {
          position: absolute;
          inset: 0;
          pointer-events: none;
        }

        .photos-sheet__cutout svg {
          position: absolute;
          top: 3px;
          right: 3px;
          box-sizing: content-box;
          padding: 3px;
          border-radius: 0 calc(var(--radius-md) - 3px) 0 var(--radius-md);
          background: var(--surface-primary);
          color: var(--photo-cutout);
        }

        .photos-sheet__only {
          display: flex;
          align-items: center;
          align-self: flex-start;
          gap: var(--space-2);
          flex-shrink: 0;
          min-height: 44px;
          font-size: var(--font-sm);
          color: var(--text-primary);
        }

        /* the switch: a knob that moves, its track filled when it is on */
        .photos-sheet__only-track {
          position: relative;
          box-sizing: border-box;
          width: 40px;
          height: 24px;
          border: 2px solid var(--text-secondary);
          border-radius: var(--radius-full);
        }

        .photos-sheet__only-track::after {
          content: '';
          position: absolute;
          top: 3px;
          left: 3px;
          width: 14px;
          height: 14px;
          border-radius: var(--radius-full);
          background: var(--text-secondary);
        }

        .photos-sheet__only[aria-checked='true'] .photos-sheet__only-track {
          border-color: var(--photo-cutout);
          background: var(--photo-cutout);
        }

        .photos-sheet__only[aria-checked='true'] .photos-sheet__only-track::after {
          left: auto;
          right: 3px;
          background: var(--surface-primary);
        }

        .photos-sheet__every {
          align-self: flex-start;
          min-height: 44px;
          padding: 0 var(--space-4);
          border: 1px solid var(--text-secondary);
          border-radius: var(--radius-full);
          color: var(--text-primary);
        }

        /* its width is that of the texts it may hold (SLOT_WORDS), all laid here unseen; the one shown takes it and asks for none */
        .photos-sheet__slot {
          flex-shrink: 0;
          display: grid;
          align-items: center;
        }

        .photos-sheet__slot > * {
          grid-area: 1 / 1;
          box-sizing: border-box;
        }

        .photos-sheet__slot > :not(.photos-sheet__width) {
          width: 0;
          min-width: 100%;
        }

        .photos-sheet__slot > button {
          padding: 0 var(--space-1);
          line-height: 1.15;
          white-space: normal;
        }

        .photos-sheet__slot > .photos-sheet__width {
          visibility: hidden;
          height: 0;
          min-height: 0;
          overflow: hidden;
          white-space: pre;
        }

        .photos-sheet__width::before {
          content: attr(data-words);
        }

        /* in the place of "Use for me": two short lines at most, so the head keeps its one row */
        .photos-sheet__why {
          font-size: var(--font-xs);
          line-height: 1.25;
          color: var(--text-secondary);
        }

        .photos-sheet__why span {
          white-space: nowrap;
        }

        .photos-sheet__note {
          margin: 0;
          font-size: var(--font-xs);
          color: var(--text-secondary);
        }

        .photos-sheet__use {
          flex-shrink: 0;
          white-space: nowrap;
          min-height: 44px;
          padding: 0 var(--space-4);
          border-radius: var(--radius-full);
          background: var(--brand-500);
          color: #fff;
          font-weight: var(--font-weight-semibold);
        }

        .photos-sheet__use:disabled {
          opacity: 0.4;
        }
      `} />
    </>
  );
}
