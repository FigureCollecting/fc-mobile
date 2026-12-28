import { afterEach, describe, expect, it, vi } from 'vitest';
import { askPictureSizes, PICTURE_SIZES_KEY, pictureSizes, rememberedPictureSizes, signOutEverywhereOffered, watchPictureSizes } from '../serverFeatures';

const json = (body: string, status = 200): Response => new Response(body, { status, headers: { 'content-type': 'application/json' } });

afterEach(() => vi.useRealTimers());

describe('signOutEverywhereOffered', () => {
  it('asks the web server of the app, past every cache', async () => {
    const fetchFn = vi.fn(async () => json('{"signOutEverywhere":true}'));
    expect(await signOutEverywhereOffered(fetchFn)).toBe(true);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn).toHaveBeenCalledWith('/features.json', expect.objectContaining({ cache: 'no-store', redirect: 'error' }));
  });

  it.each([
    ['says no', () => json('{"signOutEverywhere":false}')],
    ['does not name it', () => json('{}')],
    ['says it in another way', () => json('{"signOutEverywhere":"true"}')],
    ['says 1', () => json('{"signOutEverywhere":1}')],
    ['is null', () => json('null')],
    ['is the app page, as a server without the file may answer', () => new Response('<!doctype html><title>x</title>', { status: 200 })],
    ['is missing', () => json('{"signOutEverywhere":true}', 404)],
    ['is an error', () => json('{"signOutEverywhere":true}', 503)],
  ])('is off when the answer %s', async (_, answer) => {
    expect(await signOutEverywhereOffered(async () => answer())).toBe(false);
  });

  it('is off with no connection', async () => {
    expect(await signOutEverywhereOffered(() => Promise.reject(new TypeError('Failed to fetch')))).toBe(false);
  });

  it('is off when no answer comes within 3 seconds', async () => {
    vi.useFakeTimers();
    const asked = signOutEverywhereOffered(() => new Promise(() => undefined));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await asked).toBe(false);
  });

  it('is off when the answer starts but does not end within 3 seconds', async () => {
    vi.useFakeTimers();
    const asked = signOutEverywhereOffered(async () => new Response(new ReadableStream(), { status: 200 }));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await asked).toBe(false);
  });
});

describe('pictureSizes: whether photos may be asked for by size', () => {
  const says = (body: string, status = 200) => async () => json(body, status);
  afterEach(() => {
    pictureSizes.value = false;
    localStorage.clear();
  });

  it('is off until the server says yes, and a yes is remembered for the next start', async () => {
    expect(rememberedPictureSizes()).toBe(false);
    await askPictureSizes(says('{"signOutEverywhere":false,"pictureSizes":true}'));
    expect(pictureSizes.value).toBe(true);
    expect(rememberedPictureSizes()).toBe(true);
  });

  it.each([
    ['says no', '{"signOutEverywhere":true,"pictureSizes":false}'],
    ['is an older server\'s, which does not name it', '{"signOutEverywhere":true}'],
    ['says it in another way', '{"pictureSizes":"true"}'],
    ['says 1', '{"pictureSizes":1}'],
  ])('is off, and forgotten, when the answer %s', async (_, body) => {
    await askPictureSizes(says('{"pictureSizes":true}'));
    await askPictureSizes(says(body));
    expect(pictureSizes.value).toBe(false);
    expect(rememberedPictureSizes()).toBe(false);
  });

  it.each([
    ['no connection', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['an error', says('{"pictureSizes":false}', 503)],
    ['the app page', async () => new Response('<!doctype html><title>x</title>', { status: 200 })],
    ['null', says('null')],
    ['a list', says('[]')],
  ])('no clear answer (%s) changes nothing: offline the sizes on the phone are still found', async (_, fetchFn) => {
    await askPictureSizes(fetchFn);
    expect(pictureSizes.value).toBe(false);
    await askPictureSizes(says('{"pictureSizes":true}'));
    await askPictureSizes(fetchFn);
    expect(pictureSizes.value).toBe(true);
    expect(rememberedPictureSizes()).toBe(true);
  });

  it('an answer that comes after a later one\'s changes nothing', async () => {
    let answerFirst!: (r: Response) => void;
    const first = askPictureSizes(() => new Promise((r) => (answerFirst = r)));
    await askPictureSizes(says('{"pictureSizes":false}'));
    answerFirst(json('{"pictureSizes":true}'));
    await first;
    expect(pictureSizes.value).toBe(false);
  });

  it('a device that keeps nothing still takes the answer', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('no', 'SecurityError');
    });
    try {
      await askPictureSizes(says('{"pictureSizes":true}'));
      expect(pictureSizes.value).toBe(true);
      expect(rememberedPictureSizes()).toBe(false);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('starts from what was remembered, and is asked as the app opens and each time the person comes back', async () => {
    localStorage.setItem(PICTURE_SIZES_KEY, '1');
    const fetchFn = vi.fn(says('{"pictureSizes":true}'));
    const stop = watchPictureSizes(fetchFn);
    expect(pictureSizes.value).toBe(true);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(fetchFn).toHaveBeenCalledTimes(2);
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(fetchFn).toHaveBeenCalledTimes(2);
    hidden.mockRestore();
    stop();
    document.dispatchEvent(new Event('visibilitychange'));
    expect(fetchFn).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(rememberedPictureSizes()).toBe(true));
  });
});
