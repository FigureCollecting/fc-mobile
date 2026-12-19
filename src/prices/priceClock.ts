// HL-APP B2 (challenger r1): the time a price's fresh_until is judged by. It never goes back: a device clock set back,
// offline, with the page open or after a reload, never brings an expired price back. It is the largest of
//  - the device clock, put forward by the server's offset when the device is behind (the last Status);
//  - this page's monotonic floor: the time it started from, plus the monotonic time since (performance.now, which a clock
//    change does not move: what the Hlc's own floor rests on);
//  - the latest time seen on this device, kept in local storage across reloads.
// Only a new Status (another status_at) can lower it: the server's time is the one to trust, so a mark a clock once ahead
// left too high is put right online. The mark is a time, kept per device; nothing of an account is in it.

/** Where the latest time seen is kept, with the Status it was last corrected by. */
const KEY = 'fc-price-time';

/** The server's word on the time, from the last Status: its offset to this device's clock, and which Status it was. */
export interface ServerClock {
  offset: number;
  status: number | undefined;
}

interface Mark {
  time: number;
  status?: number;
}

function readMark(): Mark | undefined {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Mark> | null;
    if (raw === null || typeof raw.time !== 'number' || !Number.isFinite(raw.time)) return undefined;
    return typeof raw.status === 'number' ? { time: raw.time, status: raw.status } : { time: raw.time };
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

/** This page's start: the time it began from and the monotonic time then. Reset by a new Status. */
let anchor: { time: number; mono: number } | undefined;
/** The latest time this page has given, whatever storage did with it. */
let latest = -Infinity;

/** A fresh page: what a reload starts from (the mark on the device stays). For tests; a page never needs it. */
export function resetPriceClock(): void {
  anchor = undefined;
  latest = -Infinity;
}

/** The time prices are judged by now (ms). */
export function priceNow(server?: ServerClock): number {
  const wall = Date.now();
  const mono = performance.now();
  let mark = readMark();
  if (server !== undefined && server.status !== undefined && server.status !== mark?.status) {
    // a new Status: the server's time now, up or down, is where everything starts again
    const time = wall + server.offset;
    anchor = { time, mono };
    latest = time;
    mark = { time, status: server.status };
    writeMark(mark);
  }
  // a page starts from the mark the device keeps (a reload with the clock set back), and moves on with monotonic time
  anchor ??= { time: Math.max(wall, mark?.time ?? -Infinity), mono };
  const now = Math.max(wall + Math.max(0, server?.offset ?? 0), anchor.time + (mono - anchor.mono), latest);
  latest = now;
  if (now !== mark?.time) writeMark(mark?.status === undefined ? { time: now } : { time: now, status: mark.status });
  return now;
}
