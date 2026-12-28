import { afterEach, describe, expect, it, vi } from 'vitest';
import { signOutEverywhereOffered } from '../serverFeatures';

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
