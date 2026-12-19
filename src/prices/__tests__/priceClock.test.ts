// HL-APP B2 (challenger r1): the time prices are judged by never goes back. A device clock set back, offline, with the page
// open or after a reload, never brings an expired price back; the next Status from the server still corrects it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const KEY = 'fc-price-time';

/** A fresh copy of the module: what a reload of the page starts from (local storage stays). */
const reload = async () => {
  vi.resetModules();
  return (await import('../priceClock')).priceNow;
};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('priceNow', () => {
  it('is the device clock while nothing says otherwise', async () => {
    const priceNow = await reload();
    expect(priceNow()).toBe(NOW);
    vi.advanceTimersByTime(HOUR);
    expect(priceNow()).toBe(NOW + HOUR);
  });

  it('a device clock behind the server: the server\'s time; one ahead of it: the device\'s, never less', async () => {
    const priceNow = await reload();
    expect(priceNow({ offset: 2 * HOUR, status: 1 })).toBe(NOW + 2 * HOUR);
    const again = await reload();
    localStorage.clear();
    expect(again({ offset: -2 * HOUR, status: 1 })).toBe(NOW);
  });

  it.each([
    ['an hour', HOUR],
    ['30 days', 30 * DAY],
  ])('page open, offline: the clock set back %s never goes back, and time still passes', async (_name, back) => {
    const priceNow = await reload();
    expect(priceNow()).toBe(NOW);
    vi.advanceTimersByTime(HOUR);
    expect(priceNow()).toBe(NOW + HOUR);
    vi.setSystemTime(NOW + HOUR - back);
    expect(priceNow()).toBe(NOW + HOUR);
    vi.advanceTimersByTime(HOUR);
    expect(priceNow()).toBe(NOW + 2 * HOUR);
  });

  it.each([
    ['an hour', HOUR],
    ['30 days', 30 * DAY],
  ])('a reload, offline, with the clock set back %s: the latest time seen holds', async (_name, back) => {
    const first = await reload();
    vi.advanceTimersByTime(2 * HOUR);
    expect(first()).toBe(NOW + 2 * HOUR);
    vi.setSystemTime(NOW + 2 * HOUR - back);
    const after = await reload();
    expect(after()).toBe(NOW + 2 * HOUR);
    // and it moves on from there, with no Status
    vi.advanceTimersByTime(HOUR);
    expect(after()).toBe(NOW + 3 * HOUR);
  });

  it('the same Status again (a reload) is no correction: the clock set back does not lower the mark', async () => {
    const first = await reload();
    expect(first({ offset: 0, status: 5 })).toBe(NOW);
    vi.advanceTimersByTime(DAY);
    expect(first({ offset: 0, status: 5 })).toBe(NOW + DAY);
    vi.setSystemTime(NOW);
    const after = await reload();
    expect(after({ offset: 0, status: 5 })).toBe(NOW + DAY);
  });

  it('online, the next Status corrects a mark a clock once ahead left too high', async () => {
    const priceNow = await reload();
    vi.setSystemTime(NOW + 30 * DAY);
    expect(priceNow({ offset: 0, status: 1 })).toBe(NOW + 30 * DAY);
    // the device clock is put right; the next Status says what the server's time is
    vi.setSystemTime(NOW);
    expect(priceNow({ offset: 0, status: 1 })).toBe(NOW + 30 * DAY);
    expect(priceNow({ offset: 0, status: 2 })).toBe(NOW);
    const after = await reload();
    expect(after({ offset: 0, status: 2 })).toBe(NOW);
  });

  it('keeps the mark on the device: a time, nothing of an account', async () => {
    const priceNow = await reload();
    priceNow({ offset: 0, status: 7 });
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ time: NOW });
  });

  it('A1: a reload into a second account (its own older Status, offset 0), clock set back 30 days, offline: the latest time holds', async () => {
    const first = await reload();
    expect(first({ offset: 0, status: NOW - 60_000 })).toBe(NOW);
    vi.advanceTimersByTime(HOUR);
    expect(first({ offset: 0, status: NOW - 60_000 })).toBe(NOW + HOUR);
    vi.setSystemTime(NOW + HOUR - 30 * DAY);
    const other = await reload();
    expect(other({ offset: 0, status: NOW - 7 * DAY })).toBe(NOW + HOUR);
  });

  it('A1b: another tab (another account) writing the shared mark never moves this page', async () => {
    const priceNow = await reload();
    expect(priceNow({ offset: 0, status: NOW - 60_000 })).toBe(NOW);
    vi.advanceTimersByTime(HOUR);
    expect(priceNow({ offset: 0, status: NOW - 60_000 })).toBe(NOW + HOUR);
    localStorage.setItem(KEY, JSON.stringify({ time: NOW - 30 * DAY }));
    vi.setSystemTime(NOW + HOUR - DAY);
    expect(priceNow({ offset: 0, status: NOW - 60_000 })).toBe(NOW + HOUR);
  });

  it('A2: storage refusing writes, with a Status, clock set back a day: never back while the page is open', async () => {
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    const priceNow = await reload();
    expect(priceNow({ offset: 0, status: NOW - 60_000 })).toBe(NOW);
    vi.advanceTimersByTime(HOUR);
    expect(priceNow({ offset: 0, status: NOW - 60_000 })).toBe(NOW + HOUR);
    vi.setSystemTime(NOW + HOUR - DAY);
    expect(priceNow({ offset: 0, status: NOW - 60_000 })).toBe(NOW + HOUR);
    // getItem refused too
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    vi.setSystemTime(NOW + HOUR - 2 * DAY);
    expect(priceNow({ offset: 0, status: NOW - 60_000 })).toBe(NOW + HOUR);
    set.mockRestore();
    get.mockRestore();
  });

  it('R14: a new Status puts the SERVER\'s time in (device clock plus its offset), so a clock set back afterwards keeps it', async () => {
    const priceNow = await reload();
    expect(priceNow({ offset: 0, status: 1 })).toBe(NOW);
    // the device is two hours behind the server, found by the next Status
    expect(priceNow({ offset: 2 * HOUR, status: 2 })).toBe(NOW + 2 * HOUR);
    vi.setSystemTime(NOW - DAY);
    expect(priceNow({ offset: 2 * HOUR, status: 2 })).toBe(NOW + 2 * HOUR);
    // and it moves on from the server's time, not from the device's
    vi.advanceTimersByTime(HOUR);
    expect(priceNow({ offset: 2 * HOUR, status: 2 })).toBe(NOW + 3 * HOUR);
  });

  it('a device clock ahead of the server that then jumps a day forward: the device\'s time, never less (early, never late)', async () => {
    const priceNow = await reload();
    expect(priceNow({ offset: -2 * HOUR, status: 1 })).toBe(NOW);
    vi.setSystemTime(NOW + DAY);
    expect(priceNow({ offset: -2 * HOUR, status: 1 })).toBe(NOW + DAY);
  });

  it('writes the mark only when the time moved on, not on every call', async () => {
    const priceNow = await reload();
    priceNow();
    const set = vi.spyOn(Storage.prototype, 'setItem');
    priceNow();
    priceNow();
    expect(set).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    priceNow();
    expect(set).toHaveBeenCalledTimes(1);
    set.mockRestore();
  });

  it('a mark it cannot read, or storage that refuses it, is no mark: the device clock and the page\'s own floor', async () => {
    localStorage.setItem(KEY, '{not json');
    const priceNow = await reload();
    expect(priceNow()).toBe(NOW);
    localStorage.setItem(KEY, JSON.stringify({ time: 'soon' }));
    expect((await reload())()).toBe(NOW);
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    const full = await reload();
    vi.advanceTimersByTime(HOUR);
    expect(full()).toBe(NOW + HOUR);
    vi.setSystemTime(NOW);
    expect(full()).toBe(NOW + HOUR);
    set.mockRestore();
  });

  it('storage that refuses it: a clock jumped a day ahead and back still never goes back while the page is open', async () => {
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    const priceNow = await reload();
    expect(priceNow()).toBe(NOW);
    vi.setSystemTime(NOW + DAY);
    expect(priceNow()).toBe(NOW + DAY);
    vi.setSystemTime(NOW);
    expect(priceNow()).toBe(NOW + DAY);
    set.mockRestore();
  });
});
