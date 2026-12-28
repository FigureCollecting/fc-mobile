// LOAD-BOLT: the collection's image sync says how far it is (src/media/imageLoading.ts): from its start to its end, however it
// ends, and only a sync: nothing is said out of reach, nor by a fill.
import { effect } from '@preact/signals';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/preact';
import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { GetProductImagesResponseSchema } from '@figurecollecting/fc-api-contract';
import { FILL_AFTER_ORDER_MS, setFetchOrder, useCollectionImages } from '../useCollectionImages';
import { useOnlineStatus } from '../useOnlineStatus';
import { localRig, queryWrapper, type LocalRig } from '../../local/__tests__/localHarness';
import { seedFigures } from '../../local/__tests__/seedFigures';
import { localSession } from '../../local/session';
import { headOf } from '../../sync/__tests__/engineSupport';
import { fakeCaches, type FakeCaches } from '../../test/fakeCaches';
import { PICTURES_BYE_MS, PICTURES_SETTLE_MS, PICTURES_SHOW_AFTER_MS, __resetPicturesLoading, picturesShown, type PicturesShown } from '../../media/imageLoading';
import { DONE_TOLD_EVERY_MS } from '../../media/keptImages';
import { __resetPhotoChoices, setPhotoChoice } from '../../media/photoChoice';

const D = 'https://images.figurecollecting.com/d';
const url = (c: string) => `${D}/${c.repeat(64)}`;
const image = (c: string, primary = true) => ({ derivativeId: c.repeat(64), role: 'gallery', primary, url: url(c), width: 600, height: 800 });
/** Figure i's list: photos named by the letters given. */
const lists = (...letters: string[]) =>
  create(GetProductImagesResponseSchema, { products: letters.map((cs, i) => ({ headId: headOf(i), images: [...cs].map((c, k) => image(c, k === 0)) })) });
const pause = (ms: number) => act(() => new Promise<void>((res) => setTimeout(res, ms)));
const past = PICTURES_SHOW_AFTER_MS + 150;

let storage: FakeCaches;
/** Files held back until their letter is let go. */
let held: Map<string, () => void>;
/** What a file held back is answered once let go. */
let late = 200;
let steps: (PicturesShown | null)[];
let stop: () => void;

/** The device; a file whose letter is in `hold` is answered once let go. */
function device(hold: string, status = 200) {
  late = 200;
  held = new Map();
  const waits = new Map([...hold].map((c) => [url(c), new Promise<void>((res) => held.set(c, res))]));
  storage = fakeCaches(async (request) => {
    const wait = waits.get(request.url);
    await wait;
    if (wait !== undefined && late !== 200) return new Response('', { status: late });
    return status === 200 ? new Response('img') : new Response('', { status });
  });
  vi.stubGlobal('caches', storage);
  vi.stubGlobal('fetch', storage.fetch);
}
const collection = async (letters: string[]): Promise<LocalRig> => {
  const r = await localRig();
  r.clients.getProductImages.mockResolvedValue(lists(...letters));
  await seedFigures(r, letters.map((_, i) => ({ title: `F${i}` })));
  return r;
};

beforeEach(() => {
  __resetPicturesLoading();
  steps = [];
  stop = effect(() => void steps.push(picturesShown.value));
});
afterEach(() => {
  stop();
  __resetPicturesLoading();
  __resetPhotoChoices();
  vi.unstubAllGlobals();
  localSession.value = undefined;
  localStorage.clear();
  setFetchOrder([]);
});

describe('the image sync says how far it is', () => {
  it('its figures done of the figures kept, full when the last is in, and then gone', async () => {
    device('b');
    await collection(['a', 'b', '', 'd']);
    renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
    await waitFor(() => expect(picturesShown.value).toEqual({ share: 0.75, phase: 'loading', pictures: true }), { timeout: 3000 });
    held.get('b')!();
    await waitFor(() => expect(picturesShown.value?.phase).toBe('complete'), { timeout: 3000 });
    expect(picturesShown.value!.share).toBe(1);
    await waitFor(() => expect(picturesShown.value).toBeNull(), { timeout: PICTURES_BYE_MS + 1000 });
  });

  it('a sync that fails is said to have failed; what was kept stands', async () => {
    device('');
    const r = await collection(['a']);
    let fail!: () => void;
    r.clients.getProductImages.mockImplementation(() => new Promise((_, rej) => (fail = () => rej(new ConnectError('gone', Code.Unavailable)))));
    renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
    await waitFor(() => expect(picturesShown.value).toEqual({ share: 0, phase: 'loading', pictures: true }), { timeout: 3000 });
    fail();
    await waitFor(() => expect(picturesShown.value?.phase).toBe('failed'), { timeout: 3000 });
  });

  it.each([[404, 'complete'], [503, 'partial']])('a file answered %i: the run ends %s, every figure done', async (status, ends) => {
    device('b');
    await collection(['a', 'b']);
    renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
    await waitFor(() => expect(picturesShown.value?.share).toBe(0.5), { timeout: 3000 });
    late = status;
    held.get('b')!();
    await waitFor(() => expect(picturesShown.value?.phase).toBe(ends), { timeout: 3000 });
  });

  it('another tab syncing past the wait: gone without a word of failure', async () => {
    device('');
    const r = await collection(['a']);
    let giveUp!: () => void;
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: { request: () => new Promise((_, rej) => (giveUp = () => rej(new DOMException('another document of the app is still syncing', 'TimeoutError')))) },
    });
    try {
      renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
      await waitFor(() => expect(picturesShown.value?.phase).toBe('loading'), { timeout: 3000 });
      giveUp();
      await waitFor(() => expect(picturesShown.value?.phase).toBe('stopped'), { timeout: 3000 });
      expect(r.clients.getProductImages).not.toHaveBeenCalled();
    } finally {
      delete (navigator as unknown as { locks?: unknown }).locks;
    }
  });

  it('a case view that goes away ends it', async () => {
    device('a');
    await collection(['a']);
    const { unmount } = renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
    await waitFor(() => expect(picturesShown.value?.phase).toBe('loading'), { timeout: 3000 });
    unmount();
    await waitFor(() => expect(picturesShown.value?.phase).toBe('stopped'), { timeout: PICTURES_SETTLE_MS + 1000 });
  });

  it.each(['a photo chosen', 'one more figure'])('%s while it runs: neither gone for a moment, nor back, nor left standing', async (what) => {
    device('c');
    const r = await collection(['af', 'b', 'c', 'd']);
    renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
    await waitFor(() => expect(picturesShown.value?.share).toBe(0.75), { timeout: 3000 });
    const from = steps.length - 1;
    const asked = r.clients.getProductImages.mock.calls.length;
    if (what === 'a photo chosen') act(() => setPhotoChoice('user-a', headOf(0), url('f')));
    else {
      r.clients.getProductImages.mockResolvedValue(lists('af', 'b', 'c', 'd', 'e'));
      await act(async () => void (await r.engine.write((store) => store.createCopy(headOf(4), 'owned'))));
    }
    await waitFor(() => expect(r.clients.getProductImages.mock.calls.length).toBeGreaterThan(asked), { timeout: 3000 });
    await pause(DONE_TOLD_EVERY_MS * 2 + PICTURES_SETTLE_MS);
    expect(picturesShown.value?.phase).toBe('loading');
    held.get('c')!();
    await waitFor(() => expect(picturesShown.value?.phase).toBe('complete'), { timeout: 3000 });
    const shown = steps.slice(from);
    expect(shown.every((s) => s !== null)).toBe(true);
    const shares = shown.map((s) => s!.share);
    expect(shares).toEqual([...shares].sort((a, b) => a - b));
    await waitFor(() => expect(picturesShown.value).toBeNull(), { timeout: PICTURES_BYE_MS + 1000 });
  });
});

describe('nothing is said', () => {
  it('offline, nor with the server out of reach', async () => {
    device('');
    renderHook(() => useOnlineStatus());
    act(() => void window.dispatchEvent(new Event('offline')));
    try {
      const r = await collection(['a']);
      renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
      await pause(past);
      expect(r.clients.getProductImages).not.toHaveBeenCalled();
    } finally {
      act(() => void window.dispatchEvent(new Event('online')));
    }
    expect(steps).toEqual([null]);
  });

  it('by a fill of what a sync left unfetched', async () => {
    device('', 503);
    await collection(['a']);
    renderHook(() => useCollectionImages(), { wrapper: queryWrapper() });
    await waitFor(() => expect(storage.added).toHaveLength(1));
    await pause(past + PICTURES_SETTLE_MS + PICTURES_BYE_MS);
    steps.length = 0;
    // the view moves: the fill asks again, and takes its time
    const slow = fakeCaches(() => new Promise(() => undefined));
    vi.stubGlobal('fetch', slow.fetch);
    act(() => setFetchOrder([headOf(0)]));
    await pause(FILL_AFTER_ORDER_MS + past);
    expect(slow.added, 'the fill is under way').toHaveLength(1);
    expect(steps).toEqual([]);
  });
});
