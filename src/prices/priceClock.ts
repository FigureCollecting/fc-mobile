// HL-APP B2 (challenger r1): the time a price's fresh_until is judged by. It never goes back: a device clock set back,
// offline, with the page open or after a reload, never brings an expired price back. It is the largest of
//  - the device clock, put forward by the server's offset when the device is behind (the last Status);
//  - this page's monotonic floor: the time it started from, plus the monotonic time since (performance.now, which a clock
//    change does not move: what the Hlc's own floor rests on);
//  - the latest time seen on this device, kept in local storage across reloads.
// Only a Status new to this page (one that arrives while it is open) can lower it: the server's time is the one to trust,
// so a mark a clock once ahead left too high is put right online. The mark is a time, one per device, shared by every
// account and tab; nothing of an account is in it.

/** Where the latest time seen is kept. */
const KEY = 'fc-price-time';

/** The server's word on the time, from the last Status: its offset to this device's clock, and which Status it was. */
export interface ServerClock {
  offset: number;
  status: number | undefined;
}

interface Mark {
  time: number;
}

function readMark(): Mark | undefined {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Mark> | null;
    if (raw === null || typeof raw.time !== 'number' || !Number.isFinite(raw.time)) return undefined;
    return { time: raw.time };
  } catch {
    return undefined;
  }
}

function writeMark(mark: Mark): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(mark));
  } catch {
    // storage full or refused: the page's own floor still holds while it is open
  }
}

/** This page's start: the time it began from and the monotonic time then. Reset by a Status new to this page. */
let anchor: { time: number; mono: number } | undefined;
/** The latest time this page has given, whatever storage did with it. */
let latest = -Infinity;
/** The last Status (its status_at) this page has seen; the first one a page sees is where it starts, not news. */
let seen: number | undefined;
/** The time this page last wrote to the mark. */
let written: number | undefined;

/** A fresh page: what a reload starts from (the mark on the device stays). For tests; a page never needs it. */
export function resetPriceClock(): void {
  anchor = undefined;
  latest = -Infinity;
  seen = undefined;
  written = undefined;
}

function write(time: number): void {
  written = time;
  writeMark({ time });
}

/** The time prices are judged by now (ms). */
export function priceNow(server?: ServerClock): number {
  const wall = Date.now();
  const mono = performance.now();
  const status = server?.status;
  // A Status new to THIS page: one that arrived while it was open (sync). The one a page starts with may be an hour or a
  // week old, or another account's (a sign-in is a new page; another tab shares the mark), so it is never news. Only
  // news puts the server's time in, up or down: a mark a clock once ahead left too high is put right online.
  if (status !== undefined && seen !== undefined && status !== seen) {
    const time = wall + server!.offset;
    anchor = { time, mono };
    latest = time;
    write(time);
  }
  if (status !== undefined) seen = status;
  // a page starts from the mark the device keeps (a reload with the clock set back), read once: after that the mark can
  // only be raised by this page, never move its clock back (another tab writing it included)
  anchor ??= { time: Math.max(wall, readMark()?.time ?? -Infinity), mono };
  const now = Math.max(wall + Math.max(0, server?.offset ?? 0), anchor.time + (mono - anchor.mono), latest);
  latest = now;
  if (written === undefined || now > written) write(now);
  return now;
}
