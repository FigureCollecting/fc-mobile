// LOAD-BOLT: how far the collection's pictures are, for the bolt beside the collection's title (PictureLoadBolt). A run is one
// image sync (useCollectionImages); its number is the figures done of the figures kept, so it is known from the start and
// needs no second scale. The bolt stands from PICTURES_SHOW_AFTER_MS after the loading began (a fast link never flashes it)
// until the run is over AND the wall has laid its pictures out, however long the pictures take; while they load it goes only
// when the app is offline or the server out of reach (PictureLoadBolt), or when the case view closes. Once the run is over,
// the wall is waited for at most WALL_PATIENCE_MS after its last word.
//
// Runs replace one another (a photo chosen, a figure added, the kept figures growing page by page on a first load). Each
// holds its own token, so the end of one that was replaced ends nothing; the share shown never goes back from one to the
// next, but while the catalogue loads, when the number of figures itself is still growing. While the catalogue loads the bolt
// stands with or without a run, never full, so no moment of a first load is without a sign. Its clock is its own, not the
// catalogue bar's, which forgets when a load began as soon as the catalogue is in.
import { signal } from '@preact/signals';

/** How long a loading must last before it is shown. */
export const PICTURES_SHOW_AFTER_MS = 600;
/** Everything over for this long: a run that replaces the last one, and the wall's own word, come within it. */
export const PICTURES_SETTLE_MS = 500;
/** The catalogue in, with cards, and no pictures' run begun: how long one is waited for (a slow device reads a large collection first). */
export const PICTURES_HOLD_MS = 3000;
/** The run over and nothing new from the wall for this long: it is not waited for (a mask that stalls is read again for ever). */
export const WALL_PATIENCE_MS = 10_000;
/** How long the end is drawn: a brightening (complete), and the fade. */
export const PICTURES_BYE_MS = 1100;
/** The most that is shown while it loads: full means done, every figure's pictures in and the wall laid out by them (`complete`). */
export const NEARLY = 0.96;

/**
 * All but `loading` are the end being drawn, PICTURES_BYE_MS long: `complete`; `partial` (pictures left unfetched: refused or
 * given up, not those that do not exist, 404); `failed`; `stopped` (its case view gone, nothing to load, or another tab loads).
 */
export interface PicturesShown {
  /** Figures done, 0 to 1. */
  readonly share: number;
  readonly phase: 'loading' | 'complete' | 'partial' | 'failed' | 'stopped';
  /** Pictures load, not the catalogue alone. */
  readonly pictures: boolean;
}

/** What is shown; null: nothing. */
export const picturesShown = signal<PicturesShown | null>(null);

type Ended = 'done' | 'partial' | 'failed' | 'stopped';
interface Run {
  readonly total: number;
  readonly began: number;
  /** The share the run it replaced had shown. */
  readonly floor: number;
  done: number;
  ended: Ended | null;
}
let run: Run | null = null;
let catalogueLoads = false;
/** Whether the catalogue's last load brought cards: an empty collection's brings none, and no pictures follow it. */
let cardsCame = false;
let wallWaits = false;
let showing: ReturnType<typeof setTimeout> | undefined;
let settling: ReturnType<typeof setTimeout> | undefined;
let patience: ReturnType<typeof setTimeout> | undefined;
let bye: ReturnType<typeof setTimeout> | undefined;

/** Whether the run is on the screen (not one whose end is being drawn). */
const standing = (): boolean => run !== null && picturesShown.peek()?.phase === 'loading';

function draw(next: PicturesShown): void {
  const now = picturesShown.peek();
  if (now?.share !== next.share || now.phase !== next.phase || now.pictures !== next.pictures) picturesShown.value = next;
}

const shareOf = (r: Run): number => Math.min(NEARLY, Math.max(r.floor, r.total === 0 ? 0 : r.done / r.total));

const drawRun = (r: Run) => draw({ share: shareOf(r), phase: 'loading', pictures: r.total > 0 });

/** Shown once the loading has lasted its delay, unless it is over by then. */
function showLater(r: Run): void {
  clearTimeout(showing);
  showing = setTimeout(() => {
    if (r.ended !== null && !catalogueLoads) return;
    clearTimeout(bye);
    drawRun(r);
  }, Math.max(0, r.began + PICTURES_SHOW_AFTER_MS - Date.now()));
}

function finish(): void {
  const over = run!;
  const was = picturesShown.peek();
  const stood = standing();
  forget();
  if (!stood) return;
  const phase = over.ended !== 'done' ? over.ended! : over.total === 0 ? 'stopped' : over.done >= over.total ? 'complete' : 'partial';
  draw({ ...was!, phase, share: phase === 'complete' ? 1 : was!.share });
  bye = setTimeout(() => (picturesShown.value = null), PICTURES_BYE_MS);
}

/** No run, and none of its timers. */
function forget(): void {
  run = null;
  for (const timer of [showing, settling, patience]) clearTimeout(timer);
}

/** Whether the loading is over now, or may be soon: what ends it is asked for again at each change. */
function weigh(): void {
  clearTimeout(settling);
  clearTimeout(patience);
  if (run === null || run.ended === null || catalogueLoads) return;
  if (run.total === 0) settling = setTimeout(finish, cardsCame ? PICTURES_HOLD_MS : PICTURES_SETTLE_MS);
  else if ((run.ended === 'done' || run.ended === 'partial') && wallWaits) patience = setTimeout(finish, WALL_PATIENCE_MS);
  else settling = setTimeout(finish, PICTURES_SETTLE_MS);
}

function take(total: number, ended: Ended | null): Run {
  const before = run;
  const stood = standing();
  // the same loading goes on: its clock with it. One that was over before it was shown is not this one's beginning
  const goesOn = before !== null && (stood || catalogueLoads || before.ended === null || before.ended === 'stopped');
  const next: Run = {
    total,
    ended,
    done: 0,
    began: goesOn ? before.began : Date.now(),
    floor: stood && !catalogueLoads ? shareOf(before!) : 0,
  };
  run = next;
  if (stood) drawRun(next);
  else showLater(next);
  weigh();
  return next;
}

/** One image sync, as long as it is the last begun: told how many of its figures are done, and how it ended. */
export interface PicturesRun {
  done(figures: number): void;
  end(how: Ended): void;
}

/** An image sync of `total` figures begins, in the place of any under way. */
export function beginPictures(total: number): PicturesRun {
  const mine = take(total, null);
  return {
    done(figures) {
      if (run !== mine) return;
      mine.done = Math.max(mine.done, figures);
      if (standing()) drawRun(mine);
    },
    end(how) {
      if (run !== mine || mine.ended !== null) return;
      mine.ended = how;
      weigh();
    },
  };
}

/** Whether the wall has something to lay out that it has not yet; each word of it, the same again too, is a sign of progress. */
export function setWallWaiting(waits: boolean): void {
  wallWaits = waits;
  // the hold for a first run is not the wall's to make longer
  if (run?.total !== 0) weigh();
}

/** Whether the catalogue loads (the pictures' number of figures still grows, and more of them may come), and `cards` of it. */
export function setCatalogueLoads(loads: boolean, cards = false): void {
  if (loads) cardsCame = cards || (catalogueLoads && cardsCame);
  if (loads === catalogueLoads) return;
  catalogueLoads = loads;
  if (loads && run === null) take(0, 'stopped');
  else if (run !== null) {
    if (standing()) drawRun(run);
    else if (loads) showLater(run);
    weigh();
  }
}

/** The page that shows it closed: no catalogue is heard of any more and no first run waited for; a run under way ends by its own. */
export function closePictures(): void {
  setCatalogueLoads(false);
  if (run?.total !== 0) return;
  forget();
  picturesShown.value = null;
}

/** A work's word on its own loading: `begin` once it is known to load, `ends` when it ends otherwise than done though it goes on. */
export interface Loading {
  begin(total: number): void;
  done(figures: number): void;
  ends(how: 'partial' | 'failed' | 'stopped'): void;
}

/** `work`, whose loading (once it begins one) ends with it, however it ends, or at once when its signal aborts. */
export function whileLoading<C extends { signal: AbortSignal }, T>(work: (context: C, loading: Loading) => Promise<T>): (context: C) => Promise<T> {
  return async (context) => {
    let mine: PicturesRun | undefined;
    let how: Ended = 'done';
    const stopped = () => mine?.end('stopped');
    try {
      return await work(context, {
        begin(total) {
          if (context.signal.aborted) return;
          mine = beginPictures(total);
          context.signal.addEventListener('abort', stopped, { once: true });
        },
        done: (figures) => mine?.done(figures),
        ends: (otherwise) => (how = otherwise),
      });
    } catch (error) {
      how = 'failed';
      throw error;
    } finally {
      context.signal.removeEventListener('abort', stopped);
      mine?.end(how);
    }
  };
}

/** Tests: nothing loads, nothing is shown. */
export function __resetPicturesLoading(): void {
  forget();
  clearTimeout(bye);
  catalogueLoads = cardsCame = wallWaits = false;
  picturesShown.value = null;
}
