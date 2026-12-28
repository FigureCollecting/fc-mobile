// LOAD-BOLT: how far the collection's pictures are, from the start of the loading until every one is in and on the wall: one
// share that never goes back, shown after PICTURES_SHOW_AFTER_MS (a fast link never flashes it), over runs that replace one
// another, and gone in any case once nothing moves any more.
import { effect } from '@preact/signals';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  NEARLY,
  PICTURES_BYE_MS,
  PICTURES_HOLD_MS,
  PICTURES_SETTLE_MS,
  PICTURES_SHOW_AFTER_MS,
  WALL_PATIENCE_MS,
  __resetPicturesLoading,
  beginPictures,
  closePictures,
  picturesShown,
  setCatalogueLoads,
  setWallWaiting,
  whileLoading,
  type PicturesShown,
} from '../imageLoading';

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const share = () => picturesShown.value?.share;
const phase = () => picturesShown.value?.phase;
/** Every state shown, in order. */
let steps: (PicturesShown | null)[];
let stop: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  __resetPicturesLoading();
  steps = [];
  stop = effect(() => void steps.push(picturesShown.value));
});
afterEach(() => {
  stop();
  __resetPicturesLoading();
  vi.useRealTimers();
});

describe('one run', () => {
  it('is shown once it has lasted the delay, follows the figures done, and ends full', async () => {
    const run = beginPictures(10);
    run.done(2);
    await wait(PICTURES_SHOW_AFTER_MS - 1);
    expect(picturesShown.value).toBeNull();
    await wait(1);
    expect(picturesShown.value).toEqual({ share: 0.2, phase: 'loading', pictures: true });
    run.done(7);
    expect(share()).toBe(0.7);
    run.done(10);
    run.end('done');
    await wait(PICTURES_SETTLE_MS);
    expect(picturesShown.value).toEqual({ share: 1, phase: 'complete', pictures: true });
    await wait(PICTURES_BYE_MS);
    expect(picturesShown.value).toBeNull();
  });

  it('shorter than the delay is never shown, even when the wall still waits after it', async () => {
    setWallWaiting(true);
    const run = beginPictures(10);
    run.done(10);
    await wait(PICTURES_SHOW_AFTER_MS - 1);
    run.end('done');
    await wait(WALL_PATIENCE_MS * 2);
    expect(steps).toEqual([null]);
  });

  it('never goes back, and draws nothing anew when nothing changed', async () => {
    const run = beginPictures(10);
    await wait(PICTURES_SHOW_AFTER_MS);
    for (const n of [3, 3, 2, 5, 4]) run.done(n);
    expect(steps.map((s) => s?.share)).toEqual([undefined, 0, 0.3, 0.5]);
  });

  it('that failed goes without having been full; one that gave the rest up (a dead link) too', async () => {
    const run = beginPictures(10);
    await wait(PICTURES_SHOW_AFTER_MS);
    run.done(4);
    run.end('failed');
    await wait(PICTURES_SETTLE_MS);
    expect(picturesShown.value).toEqual({ share: 0.4, phase: 'failed', pictures: true });
    await wait(PICTURES_BYE_MS);
    const second = beginPictures(10);
    await wait(PICTURES_SHOW_AFTER_MS);
    second.done(9);
    second.end('done');
    await wait(PICTURES_SETTLE_MS);
    expect(picturesShown.value).toEqual({ share: 0.9, phase: 'partial', pictures: true });
  });

  it('that left pictures unfetched is not full, though every figure is done; it waits for the wall as any other', async () => {
    const run = beginPictures(4);
    await wait(PICTURES_SHOW_AFTER_MS);
    run.done(4);
    setWallWaiting(true);
    run.end('partial');
    await wait(PICTURES_SETTLE_MS * 2);
    expect(phase()).toBe('loading');
    setWallWaiting(false);
    await wait(PICTURES_SETTLE_MS);
    expect(picturesShown.value).toEqual({ share: NEARLY, phase: 'partial', pictures: true });
  });
});

describe('the wall', () => {
  it('full means done: every figure in, it stays short of full until the wall has laid them out too, and never goes back', async () => {
    const run = beginPictures(2);
    await wait(PICTURES_SHOW_AFTER_MS);
    run.done(2);
    // the last picture is in before the wall has said a word of it
    expect(picturesShown.value).toEqual({ share: NEARLY, phase: 'loading', pictures: true });
    run.end('done');
    setWallWaiting(true);
    await wait(PICTURES_SETTLE_MS * 2);
    expect(picturesShown.value).toEqual({ share: NEARLY, phase: 'loading', pictures: true });
    setWallWaiting(false);
    await wait(PICTURES_SETTLE_MS);
    expect(picturesShown.value).toEqual({ share: 1, phase: 'complete', pictures: true });
    expect(steps.map((s) => s?.share)).toEqual([undefined, 0, NEARLY, 1]);
  });

  it('is waited for: the end comes once it waits no more', async () => {
    const run = beginPictures(2);
    await wait(PICTURES_SHOW_AFTER_MS);
    run.done(2);
    setWallWaiting(true);
    run.end('done');
    await wait(WALL_PATIENCE_MS - 100);
    expect(phase()).toBe('loading');
    setWallWaiting(false);
    await wait(PICTURES_SETTLE_MS);
    expect(phase()).toBe('complete');
  });

  it('is waited for at most WALL_PATIENCE_MS with nothing new, each word from it starting that time again', async () => {
    const run = beginPictures(2);
    await wait(PICTURES_SHOW_AFTER_MS);
    run.done(2);
    run.end('done');
    setWallWaiting(true);
    await wait(WALL_PATIENCE_MS - 1);
    setWallWaiting(true);
    await wait(WALL_PATIENCE_MS - 1);
    expect(phase()).toBe('loading');
    await wait(1);
    expect(phase()).toBe('complete');
  });

  it('is not waited for by a run that failed', async () => {
    const run = beginPictures(2);
    await wait(PICTURES_SHOW_AFTER_MS);
    setWallWaiting(true);
    run.end('failed');
    await wait(PICTURES_SETTLE_MS);
    expect(phase()).toBe('failed');
  });
});

describe('runs that replace one another', () => {
  it('neither blink nor go back, whichever end comes first; the end of the one replaced ends nothing', async () => {
    const first = beginPictures(10);
    await wait(PICTURES_SHOW_AFTER_MS);
    first.done(6);
    // the first stopped, the second begun a moment later
    first.end('stopped');
    await wait(PICTURES_SETTLE_MS - 1);
    const second = beginPictures(12);
    first.done(10);
    first.end('done');
    second.done(3);
    await wait(PICTURES_SETTLE_MS * 2);
    expect(picturesShown.value).toEqual({ share: 0.6, phase: 'loading', pictures: true });
    second.done(12);
    // begun before the one it replaces ended, though that one had all its figures done
    const third = beginPictures(12);
    expect(share()).toBe(NEARLY);
    second.end('stopped');
    await wait(PICTURES_SETTLE_MS * 2);
    expect(phase()).toBe('loading');
    third.done(12);
    third.end('done');
    await wait(PICTURES_SETTLE_MS);
    expect(phase()).toBe('complete');
    expect(steps.slice(1).every((s) => s !== null)).toBe(true);
  });

  it('one replaced before it was shown keeps its clock; one that ended before it was shown does not', async () => {
    beginPictures(10).end('stopped');
    await wait(PICTURES_SETTLE_MS - 1);
    const second = beginPictures(10);
    await wait(PICTURES_SHOW_AFTER_MS - PICTURES_SETTLE_MS + 1);
    expect(phase()).toBe('loading');
    second.end('stopped');
    await wait(PICTURES_SETTLE_MS + PICTURES_BYE_MS);
    expect(picturesShown.value).toBeNull();

    beginPictures(10).end('done');
    await wait(PICTURES_SETTLE_MS - 1);
    beginPictures(10);
    await wait(PICTURES_SHOW_AFTER_MS - 1);
    expect(picturesShown.value).toBeNull();
    await wait(1);
    expect(phase()).toBe('loading');
  });

  it('one stopped with none after it goes (its case view closed)', async () => {
    const run = beginPictures(10);
    await wait(PICTURES_SHOW_AFTER_MS);
    run.end('stopped');
    await wait(PICTURES_SETTLE_MS);
    expect(phase()).toBe('stopped');
    await wait(PICTURES_BYE_MS);
    expect(picturesShown.value).toBeNull();
  });

  it('one that begins while the last goes is shown after its own delay, and the last going takes nothing of it', async () => {
    const run = beginPictures(1);
    await wait(PICTURES_SHOW_AFTER_MS);
    run.done(1);
    run.end('done');
    await wait(PICTURES_SETTLE_MS);
    beginPictures(4);
    await wait(PICTURES_SHOW_AFTER_MS);
    expect(picturesShown.value).toEqual({ share: 0, phase: 'loading', pictures: true });
    await wait(PICTURES_BYE_MS);
    expect(phase()).toBe('loading');
  });
});

describe('while the catalogue loads', () => {
  it('it stands empty from the delay on, before any run, never full, and goes on without a gap into the pictures', async () => {
    setCatalogueLoads(true);
    await wait(PICTURES_SHOW_AFTER_MS);
    expect(picturesShown.value).toEqual({ share: 0, phase: 'loading', pictures: false });
    // the kept figures grow page by page, each growth a run of its own, begun anew
    const small = beginPictures(5);
    small.done(5);
    expect(share()).toBe(NEARLY);
    small.end('done');
    await wait(WALL_PATIENCE_MS * 3);
    expect(phase()).toBe('loading');
    const large = beginPictures(50);
    expect(share()).toBe(0);
    large.done(5);
    setCatalogueLoads(false);
    expect(picturesShown.value).toEqual({ share: 0.1, phase: 'loading', pictures: true });
    large.done(50);
    expect(share()).toBe(NEARLY);
    large.end('done');
    await wait(PICTURES_SETTLE_MS);
    expect(phase()).toBe('complete');
    expect(steps.slice(1).every((s) => s !== null)).toBe(true);
  });

  it('its cards in, it holds for the pictures\' first run, which on a slow device begins a while later: no gap', async () => {
    setCatalogueLoads(true);
    beginPictures(0).end('done');
    setCatalogueLoads(true, true);
    await wait(PICTURES_SHOW_AFTER_MS);
    setCatalogueLoads(false);
    // the wall's word on the figures it has does not make the wait longer
    await wait(PICTURES_HOLD_MS / 2);
    setWallWaiting(true);
    await wait(PICTURES_HOLD_MS / 2 - 1);
    expect(picturesShown.value).toEqual({ share: 0, phase: 'loading', pictures: false });
    beginPictures(8);
    await wait(PICTURES_HOLD_MS * 2);
    expect(picturesShown.value).toEqual({ share: 0, phase: 'loading', pictures: true });
    expect(steps.slice(1).every((s) => s !== null)).toBe(true);
  });

  it('its cards in and no pictures to load after it, it goes once the hold is over, without having been full', async () => {
    setCatalogueLoads(true, true);
    await wait(PICTURES_SHOW_AFTER_MS);
    setCatalogueLoads(false);
    await wait(PICTURES_HOLD_MS - 1);
    expect(phase()).toBe('loading');
    await wait(1);
    expect(picturesShown.value).toEqual({ share: 0, phase: 'stopped', pictures: false });
  });

  it('an empty collection (no card came) is not waited for, whatever an earlier load brought', async () => {
    setCatalogueLoads(true, true);
    setCatalogueLoads(false);
    await wait(PICTURES_HOLD_MS);
    setCatalogueLoads(true);
    beginPictures(0).end('done');
    await wait(PICTURES_SHOW_AFTER_MS);
    setCatalogueLoads(false);
    await wait(PICTURES_SETTLE_MS);
    expect(picturesShown.value).toEqual({ share: 0, phase: 'stopped', pictures: false });
  });

  it('the page closed: the hold ends at once, and nothing of it is left; a run under way ends by its own', async () => {
    setCatalogueLoads(true, true);
    await wait(PICTURES_SHOW_AFTER_MS);
    setCatalogueLoads(false);
    closePictures();
    expect(picturesShown.value).toBeNull();
    setCatalogueLoads(true, true);
    const run = beginPictures(3);
    await wait(PICTURES_SHOW_AFTER_MS);
    closePictures();
    expect(phase()).toBe('loading');
    run.end('stopped');
    await wait(PICTURES_SETTLE_MS);
    expect(phase()).toBe('stopped');
  });

  it('a catalogue load shorter than the delay shows nothing', async () => {
    setCatalogueLoads(true);
    await wait(PICTURES_SHOW_AFTER_MS - 1);
    setCatalogueLoads(false);
    await wait(WALL_PATIENCE_MS);
    expect(steps).toEqual([null]);
  });
});

describe('whileLoading: a run lasts as long as the work it is given', () => {
  const context = () => {
    const stopper = new AbortController();
    return { stopper, context: { signal: stopper.signal } };
  };

  it('begins only when told, and ends with the work: done, failed when it says so or throws', async () => {
    await whileLoading(async () => 1)(context().context);
    await wait(PICTURES_SHOW_AFTER_MS);
    expect(steps).toEqual([null]);
    for (const [how, ends] of [['done', 'complete'], ['partial', 'partial'], ['stopped', 'stopped'], ['failed', 'failed'], ['throws', 'failed']] as const) {
      const work = whileLoading(async (_: { signal: AbortSignal }, loading) => {
        loading.begin(1);
        await new Promise((res) => setTimeout(res, PICTURES_SHOW_AFTER_MS + 100));
        loading.done(1);
        if (how === 'throws') throw new Error('the work failed');
        if (how !== 'done') loading.ends(how);
        return how;
      })(context().context).catch((e: Error) => e.message);
      await wait(PICTURES_SHOW_AFTER_MS + 100);
      expect(await work).toBe(how === 'throws' ? 'the work failed' : how);
      expect(phase(), how).toBe('loading');
      await wait(PICTURES_SETTLE_MS);
      expect(phase(), how).toBe(ends);
      await wait(PICTURES_BYE_MS);
    }
  });

  it('is stopped at once when its signal aborts, though the work goes on', async () => {
    const { stopper, context: given } = context();
    void whileLoading(async (_: { signal: AbortSignal }, loading) => {
      loading.begin(1);
      await new Promise(() => undefined);
    })(given);
    await wait(PICTURES_SHOW_AFTER_MS);
    expect(phase()).toBe('loading');
    stopper.abort();
    await wait(PICTURES_SETTLE_MS);
    expect(phase()).toBe('stopped');
  });

  it('one already aborted when it would begin begins nothing', async () => {
    const { stopper, context: given } = context();
    stopper.abort();
    await whileLoading(async (_: { signal: AbortSignal }, loading) => loading.begin(1))(given);
    await wait(PICTURES_SHOW_AFTER_MS);
    expect(steps).toEqual([null]);
  });
});
