// LOAD-BOLT: a sync tells how many of its figures are done: a figure is done once its list was read in this sync and each file
// it shows (photo and mask, of the chosen photo and the primary) is here, answered 404, or was given up. Never back, never
// more often than DONE_TOLD_EVERY_MS, and once more when it is over.
import { create, type MessageInitShape } from '@bufbuild/protobuf';
import { ProductImageSchema, type ProductImage } from '@figurecollecting/fc-api-contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeCaches } from '../../test/fakeCaches';
import { DONE_TOLD_EVERY_MS, KEPT_SYNC_STEP_MS, fillKeptImages, syncKeptImages, type ListsReader } from '../keptImages';
import '../../local/accountWrites';

const D = 'https://images.figurecollecting.com/d';
/** File n's address: its number, as 64 hex digits. */
const url = (n: number) => `${D}/${n.toString(16).padStart(64, '0')}`;
const img = (n: number, over: MessageInitShape<typeof ProductImageSchema> = {}): ProductImage =>
  create(ProductImageSchema, { derivativeId: url(n).slice(-64), role: 'gallery', primary: true, url: url(n), width: 600, height: 800, ...over });
/** Figure i's list: photo 2i, mask 2i + 1. */
const masked = (i: number) => [img(2 * i, { mask: { maskId: url(2 * i + 1).slice(-64), contentType: 'image/png', url: url(2 * i + 1) } })];
const heads = (n: number) => Array.from({ length: n }, (_, i) => `h${i}`);
const figureOf = (head: string) => Number(head.slice(1));
const all = async (asked: readonly string[]): Promise<Map<string, ProductImage[]>> => new Map(asked.map((h) => [h, masked(figureOf(h))]));

type Answer = 'ok' | 'absent' | 'refused' | 'stalls';
/** The device, each file answered as `answer` says (ok unless told). */
function device(answer: (n: number) => Answer = () => 'ok') {
  const storage = fakeCaches(async (request) => {
    const what = answer(Number.parseInt(request.url.slice(-64), 16));
    if (what === 'stalls') await new Promise((_, rej) => request.signal.addEventListener('abort', () => rej(request.signal.reason)));
    return what === 'ok' ? new Response('img') : new Response(null, { status: what === 'absent' ? 404 : 503 });
  });
  vi.stubGlobal('fetch', storage.fetch);
  return storage;
}
const telling = () => {
  const told: { done: number; at: number }[] = [];
  return { told, onDone: (done: number) => void told.push({ done, at: Date.now() }) };
};
const last = (told: { done: number }[]) => told.at(-1)?.done;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
/** The sync run to its end, the clock moved with it. */
async function toEnd<T>(sync: Promise<T>, ms = 0): Promise<T> {
  let over = false;
  const watched = sync.finally(() => (over = true));
  watched.catch(() => undefined);
  if (ms > 0) await vi.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 2000 && !over; i++) await vi.advanceTimersByTimeAsync(10);
  return watched;
}

describe('syncKeptImages, onDone: how a figure gets done', () => {
  it('once its photo and its mask are both here, not after the first', async () => {
    let release!: () => void;
    const held = new Promise<void>((res) => (release = res));
    const storage = fakeCaches(async (request) => {
      if (request.url === url(1)) await held;
      return new Response('img');
    });
    vi.stubGlobal('fetch', storage.fetch);
    const { told, onDone } = telling();
    const sync = syncKeptImages(heads(2), all, { storage, onDone });
    await vi.advanceTimersByTimeAsync(DONE_TOLD_EVERY_MS * 4);
    // figure 1's two files, and figure 0's photo without its mask
    expect(last(told)).toBe(1);
    release();
    await toEnd(sync);
    expect(last(told)).toBe(2);
  });

  it.each<[string, (n: number) => Answer, number]>([
    ['half of the files answer 404', (n) => (n % 4 < 2 ? 'absent' : 'ok'), 0],
    ['one is refused', (n) => (n === 3 ? 'refused' : 'ok'), 0],
    ['one stalls and is given up', (n) => (n === 3 ? 'stalls' : 'ok'), KEPT_SYNC_STEP_MS],
  ])('%s: each counts, and all are done', async (_name, answer, ms) => {
    const { told, onDone } = telling();
    await toEnd(syncKeptImages(heads(8), all, { storage: device(answer), onDone }), ms);
    expect(last(told)).toBe(8);
  });

  it('a file known absent a moment ago, and one held back after a refusal, count too', async () => {
    const storage = device((n) => (n === 0 ? 'absent' : n === 2 ? 'refused' : 'ok'));
    await toEnd(syncKeptImages(heads(3), all, { storage, backOff: true }));
    const { told, onDone } = telling();
    const asked = storage.added.length;
    await toEnd(syncKeptImages(heads(3), all, { storage, backOff: true, onDone }));
    expect(storage.added.length, 'neither was asked for again').toBe(asked);
    expect(last(told)).toBe(3);
  });

  it('everything here already: from the lists as they are read, a batch at a time', async () => {
    const storage = device();
    await toEnd(syncKeptImages(heads(6), all, { storage }));
    let release!: () => void;
    const held = new Promise<void>((res) => (release = res));
    const { told, onDone } = telling();
    const inTwo: ListsReader = async (asked, onBatch) => {
      const lists = await all(asked);
      const batch = (from: number, to: number) => new Map([...lists].slice(from, to));
      onBatch?.(batch(0, 4));
      await held;
      onBatch?.(batch(4, 6));
      return lists;
    };
    const sync = syncKeptImages(heads(6), inTwo, { storage, onDone });
    await vi.advanceTimersByTimeAsync(DONE_TOLD_EVERY_MS);
    expect(last(told)).toBe(4);
    release();
    await toEnd(sync);
    expect(last(told)).toBe(6);
  });

  it('figures with no image at all, with a new list in an early batch, and with a list that changed: every one, once', async () => {
    const storage = device();
    await toEnd(syncKeptImages(['h0', 'h1'], all, { storage }));
    const { told, onDone } = telling();
    // h0 as kept, h1 with another photo than kept, h2 with none, h3 new
    const lists = new Map([['h0', masked(0)], ['h1', masked(9)], ['h2', []], ['h3', masked(3)]]);
    const batched: ListsReader = async (_asked, onBatch) => {
      onBatch?.(lists);
      return lists;
    };
    await toEnd(syncKeptImages([...lists.keys()], batched, { storage, onDone }));
    expect(last(told)).toBe(4);
    const counts = told.map((t) => t.done);
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
  });

  it('a figure whose chosen photo is not its primary is done with the files of both', async () => {
    const storage = device((n) => (n === 1 ? 'stalls' : 'ok'));
    const { told, onDone } = telling();
    const two: ListsReader = async () => new Map([['h0', [img(0), img(1, { primary: false })]]]);
    const sync = syncKeptImages(['h0'], two, { storage, choices: new Map([['h0', url(1)]]), onDone });
    await vi.advanceTimersByTimeAsync(DONE_TOLD_EVERY_MS * 4);
    expect(last(told) ?? 0).toBe(0);
    await toEnd(sync, KEPT_SYNC_STEP_MS);
    expect(last(told)).toBe(1);
  });
});

describe('syncKeptImages, onDone: how it tells', () => {
  it('1,200 figures: at most four times a second, never back, the last word all of them', async () => {
    // a slow link: each file takes a while
    const storage = fakeCaches(async () => {
      await new Promise((res) => setTimeout(res, 40));
      return new Response('img');
    });
    vi.stubGlobal('fetch', storage.fetch);
    const { told, onDone } = telling();
    const sync = syncKeptImages(heads(1200), all, { storage, onDone });
    await toEnd(sync);
    expect(last(told)).toBe(1200);
    expect(told.length).toBeGreaterThan(4);
    // the last word comes with the end, whenever that is
    for (let i = 1; i < told.length - 1; i++) expect(told[i]!.at - told[i - 1]!.at).toBeGreaterThanOrEqual(DONE_TOLD_EVERY_MS);
    for (let i = 1; i < told.length; i++) expect(told[i]!.done).toBeGreaterThan(told[i - 1]!.done);
  });

  it('a sync that fails, or is stopped, tells nothing more after its end', async () => {
    const storage = device();
    const failing = telling();
    await expect(toEnd(syncKeptImages(heads(3), async () => { throw new Error('no lists'); }, { storage, onDone: failing.onDone }))).rejects.toThrow('no lists');
    const stopped = telling();
    const stop = new AbortController();
    const slow = device((n) => (n < 2 ? 'ok' : 'stalls'));
    const sync = syncKeptImages(heads(3), all, { storage: slow, onDone: stopped.onDone, signal: stop.signal });
    await vi.advanceTimersByTimeAsync(DONE_TOLD_EVERY_MS / 2);
    stop.abort();
    await toEnd(sync).catch(() => undefined);
    const told = stopped.told.length;
    await vi.advanceTimersByTimeAsync(DONE_TOLD_EVERY_MS * 4);
    expect(failing.told).toEqual([]);
    expect(stopped.told).toHaveLength(told);
    // the files the stop cut off are not done
    expect(last(stopped.told) ?? 0).toBeLessThanOrEqual(1);
  });

  it('a listener that throws stops nothing: the sync keeps every picture and ends as it would', async () => {
    const storage = device();
    const onDone = vi.fn(() => {
      throw new Error('the listener failed');
    });
    expect(await toEnd(syncKeptImages(heads(3), all, { storage, onDone }))).toMatchObject({ added: 6, failed: 0 });
    expect(onDone).toHaveBeenCalled();
  });

  it('is the sync\'s alone: a fill takes no onDone and works as before', async () => {
    const storage = device((n) => (n === 0 ? 'refused' : 'ok'));
    await toEnd(syncKeptImages(heads(1), all, { storage }));
    vi.stubGlobal('fetch', device().fetch);
    expect(await toEnd(Promise.resolve(fillKeptImages(heads(1), { storage })))).toMatchObject({ added: 1, failed: 0 });
  });
});
