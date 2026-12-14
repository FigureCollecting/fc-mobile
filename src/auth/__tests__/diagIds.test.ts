import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inDiagIdsBuild, stubTimeZone } from '../../test/diagIdsBuild';

// LGMOB: these tests run as a build with diagnostic ids (VITE_DIAG_IDS=true), on a phone set to America/Chicago.
inDiagIdsBuild();

type DiagIds = typeof import('../diagIds');

// The module holds the session's unsaved choice, so each test starts from a fresh copy of it.
let m: DiagIds;
beforeEach(async () => {
  vi.resetModules();
  m = await import('../diagIds');
});

afterEach(() => {
  vi.restoreAllMocks();
});

const refuse = (method: 'getItem' | 'setItem' | 'removeItem') =>
  vi.spyOn(Storage.prototype, method).mockImplementation(() => {
    throw new DOMException('The operation is insecure.', 'SecurityError');
  });

describe('the Diagnostic ids choice, kept per device', () => {
  it("stores under 'fc-diag-ids', and the default is on", () => {
    expect(m.DIAG_IDS_KEY).toBe('fc-diag-ids');
    expect(m.diagIdsDefault()).toBe(true);
  });

  it("reads absent as the default (on) and 'off' as off", () => {
    expect(localStorage.getItem('fc-diag-ids')).toBeNull();
    expect(m.diagIdsOn()).toBe(true);
    localStorage.setItem('fc-diag-ids', 'off');
    expect(m.diagIdsOn()).toBe(false);
  });

  it("reads 'on' as on, and a value it never writes as the default", () => {
    localStorage.setItem('fc-diag-ids', 'on');
    expect(m.diagIdsOn()).toBe(true);
    localStorage.setItem('fc-diag-ids', 'false');
    expect(m.diagIdsOn()).toBe(m.diagIdsDefault());
  });

  it("stores every choice, so it outlives a change of default: off writes 'off', on writes 'on'", () => {
    m.setDiagIds(false);
    expect(localStorage.getItem('fc-diag-ids')).toBe('off');
    expect(m.diagIdsOn()).toBe(false);
    m.setDiagIds(true);
    expect(localStorage.getItem('fc-diag-ids')).toBe('on');
    expect(m.diagIdsOn()).toBe(true);
    expect(m.diagIdsSaved()).toBe(true);
  });

  it('reads storage on every call, so a change another tab makes applies to the next call here', () => {
    const read = vi.spyOn(Storage.prototype, 'getItem');
    expect(m.diagIdsOn()).toBe(true);
    localStorage.setItem('fc-diag-ids', 'off');
    expect(m.diagIdsOn()).toBe(false);
    localStorage.removeItem('fc-diag-ids');
    expect(m.diagIdsOn()).toBe(true);
    expect(read).toHaveBeenCalledTimes(3);
  });
});

describe('a browser that will not keep the choice', () => {
  it('reads the default when getItem throws, and a choice made then holds for the session', () => {
    refuse('getItem');
    expect(m.diagIdsOn()).toBe(true);
    m.setDiagIds(false);
    expect(m.diagIdsOn()).toBe(false);
    expect(m.diagIdsOn()).toBe(false);
    m.setDiagIds(true);
    expect(m.diagIdsOn()).toBe(true);
  });

  it('reads the default when the localStorage getter itself throws (storage blocked), and holds a choice for the session', () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('The operation is insecure.', 'SecurityError');
    });
    expect(m.diagIdsOn()).toBe(true);
    m.setDiagIds(false);
    expect(m.diagIdsOn()).toBe(false);
    expect(m.diagIdsSaved()).toBe(false);
  });

  it('keeps the choice in memory when setItem throws, and flags it as not saved', () => {
    refuse('setItem');
    expect(m.diagIdsSaved()).toBe(true);
    m.setDiagIds(false);
    expect(localStorage.getItem('fc-diag-ids')).toBeNull();
    expect(m.diagIdsOn()).toBe(false);
    expect(m.diagIdsSaved()).toBe(false);
  });

  it('keeps an on in memory when setItem throws over a stored off, and flags it as not saved', () => {
    localStorage.setItem('fc-diag-ids', 'off');
    refuse('setItem');
    m.setDiagIds(true);
    expect(localStorage.getItem('fc-diag-ids')).toBe('off');
    expect(m.diagIdsOn()).toBe(true);
    expect(m.diagIdsSaved()).toBe(false);
  });

  it('lets storage decide again once a later choice is saved', () => {
    const write = refuse('setItem');
    m.setDiagIds(false);
    expect(m.diagIdsSaved()).toBe(false);
    write.mockRestore();
    m.setDiagIds(false);
    expect(m.diagIdsSaved()).toBe(true);
    expect(localStorage.getItem('fc-diag-ids')).toBe('off');
    localStorage.removeItem('fc-diag-ids');
    expect(m.diagIdsOn()).toBe(true);
  });

  it('never throws to the caller', () => {
    refuse('getItem');
    refuse('setItem');
    refuse('removeItem');
    expect(() => m.diagIdsOn()).not.toThrow();
    expect(() => m.setDiagIds(false)).not.toThrow();
    expect(() => m.setDiagIds(true)).not.toThrow();
    expect(() => m.diagIdsSaved()).not.toThrow();
  });
});

// LG-M1 (Ross 11-14, "EU a"): off by default where the phone's time zone is in the EU or the EEA, or cannot be told.
// The zone is read on the phone only. A stored choice always wins over the default.
describe('the default, decided by the time zone this phone reports', () => {
  const EU_EEA = [
    // EU27
    'Europe/Vienna', 'Europe/Brussels', 'Europe/Sofia', 'Europe/Zagreb', 'Asia/Nicosia', 'Asia/Famagusta', 'Europe/Nicosia',
    'Europe/Prague', 'Europe/Copenhagen', 'Europe/Tallinn', 'Europe/Helsinki', 'Europe/Mariehamn', 'Europe/Paris',
    'Europe/Berlin', 'Europe/Busingen', 'Europe/Athens', 'Europe/Budapest', 'Europe/Dublin', 'Europe/Rome', 'Europe/Riga',
    'Europe/Vilnius', 'Europe/Luxembourg', 'Europe/Malta', 'Europe/Amsterdam', 'Europe/Warsaw', 'Europe/Lisbon',
    'Atlantic/Azores', 'Atlantic/Madeira', 'Europe/Bucharest', 'Europe/Bratislava', 'Europe/Ljubljana', 'Europe/Madrid',
    'Africa/Ceuta', 'Atlantic/Canary', 'Europe/Stockholm',
    // EEA
    'Europe/Oslo', 'Arctic/Longyearbyen', 'Atlantic/Jan_Mayen', 'Atlantic/Reykjavik', 'Europe/Vaduz',
    // EU outermost regions
    'America/Guadeloupe', 'America/Martinique', 'America/Cayenne', 'Indian/Reunion', 'Indian/Mayotte', 'America/Marigot',
  ];
  const GENERIC = ['UTC', 'GMT', 'Etc/UTC', 'Etc/GMT', 'Etc/GMT-1', 'Etc/GMT+5', 'CET', 'EET', 'MET', 'WET', 'Universal', 'Zulu'];
  const ON = ['America/Chicago', 'America/New_York', 'America/Los_Angeles', 'Asia/Tokyo', 'Europe/London', 'Europe/Zurich',
    'Europe/Gibraltar', 'Atlantic/Faroe', 'America/St_Barthelemy', 'Europe/Monaco', 'Australia/Sydney'];

  it.each(EU_EEA)('%s: off', (zone) => {
    stubTimeZone(zone);
    expect(m.diagIdsDefault()).toBe(false);
    expect(m.diagIdsOn()).toBe(false);
  });

  it.each(ON)('%s: on', (zone) => {
    stubTimeZone(zone);
    expect(m.diagIdsDefault()).toBe(true);
    expect(m.diagIdsOn()).toBe(true);
  });

  it.each(GENERIC)('%s, a zone that names no place: off', (zone) => {
    stubTimeZone(zone);
    expect(m.diagIdsDefault()).toBe(false);
  });

  it.each([[''], [undefined]])('a browser that reports no zone (%j): off', (zone) => {
    stubTimeZone(zone);
    expect(m.diagIdsDefault()).toBe(false);
  });

  it('an Intl that throws: off, and diagIdsOn does not throw', () => {
    stubTimeZone(new RangeError('Incorrect locale information provided'));
    expect(m.diagIdsDefault()).toBe(false);
    expect(m.diagIdsOn()).toBe(false);
  });

  it('a browser without Intl at all: off', () => {
    vi.stubGlobal('Intl', undefined);
    try {
      expect(m.diagIdsDefault()).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('reads the zone at each call, so a phone that moves takes the new default', () => {
    stubTimeZone('America/Chicago');
    expect(m.diagIdsOn()).toBe(true);
    stubTimeZone('Europe/Berlin');
    expect(m.diagIdsOn()).toBe(false);
  });

  it('a stored choice wins over either default, both ways', () => {
    stubTimeZone('Europe/Berlin');
    m.setDiagIds(true);
    expect(m.diagIdsOn()).toBe(true);
    stubTimeZone('America/Chicago');
    m.setDiagIds(false);
    stubTimeZone('Europe/London');
    expect(m.diagIdsOn()).toBe(false);
    stubTimeZone('Europe/Berlin');
    localStorage.setItem('fc-diag-ids', 'on');
    expect(m.diagIdsOn()).toBe(true);
  });

  it('a value it never writes reads as no choice: the region default', () => {
    localStorage.setItem('fc-diag-ids', 'yes');
    stubTimeZone('Europe/Berlin');
    expect(m.diagIdsOn()).toBe(false);
    stubTimeZone('America/Chicago');
    expect(m.diagIdsOn()).toBe(true);
  });
});

// LG-M1: one line, no pop-up, on a device whose region default is off and that has no choice stored.
describe('the one-line ask', () => {

  it('is due only where the region default is off and no choice is stored', () => {
    stubTimeZone('America/Chicago');
    expect(m.diagIdsAskDue()).toBe(false);
    stubTimeZone('Europe/Berlin');
    expect(m.diagIdsAskDue()).toBe(true);
    localStorage.setItem('fc-diag-ids', 'off');
    expect(m.diagIdsAskDue()).toBe(false);
    localStorage.setItem('fc-diag-ids', 'on');
    expect(m.diagIdsAskDue()).toBe(false);
    localStorage.setItem('fc-diag-ids', 'yes');
    expect(m.diagIdsAskDue()).toBe(true);
  });

  it('is due where the zone cannot be told', () => {
    stubTimeZone('UTC');
    expect(m.diagIdsAskDue()).toBe(true);
  });

  it('is never due in a build without diagnostic ids', () => {
    vi.stubEnv('VITE_DIAG_IDS', undefined);
    stubTimeZone('Europe/Berlin');
    expect(m.diagIdsAskDue()).toBe(false);
  });

  it('yes stores the on choice, so ids start and the ask is gone, on this page and after a reload', async () => {
    stubTimeZone('Europe/Berlin');
    expect(m.diagIdsOn()).toBe(false);
    m.answerDiagIdsAsk(true);
    expect(localStorage.getItem('fc-diag-ids')).toBe('on');
    expect(m.diagIdsOn()).toBe(true);
    expect(m.diagIdsAskDue()).toBe(false);
    vi.resetModules();
    const reloaded: DiagIds = await import('../diagIds');
    expect(reloaded.diagIdsOn()).toBe(true);
    expect(reloaded.diagIdsAskDue()).toBe(false);
  });

  // CHAL1 B1: "No thanks" is an explicit refusal, a choice like the switch's off: it must never turn into on when the
  // phone's zone leaves the EU/EEA.
  it("no stores the off choice, as the switch's off does, and is never asked again on this device", async () => {
    stubTimeZone('Europe/Berlin');
    m.answerDiagIdsAsk(false);
    expect(localStorage.getItem('fc-diag-ids')).toBe('off');
    expect(m.diagIdsOn()).toBe(false);
    expect(m.diagIdsAskDue()).toBe(false);
    vi.resetModules();
    const reloaded: DiagIds = await import('../diagIds');
    expect(reloaded.diagIdsAskDue()).toBe(false);
    expect(reloaded.diagIdsOn()).toBe(false);
  });

  it('no in Berlin stays off after the phone moves to an on-zone (New York, London): no ids, no ask', async () => {
    stubTimeZone('Europe/Berlin');
    m.answerDiagIdsAsk(false);
    vi.resetModules();
    const reloaded: DiagIds = await import('../diagIds');
    for (const zone of ['America/New_York', 'Europe/London']) {
      stubTimeZone(zone);
      expect(reloaded.diagIdsDefault()).toBe(true);
      expect(reloaded.diagIdsOn()).toBe(false);
      expect(reloaded.diagIdsAskDue()).toBe(false);
    }
  });

  it('a choice made with the switch on this page ends the ask, even one storage refused', () => {
    stubTimeZone('Europe/Berlin');
    refuse('setItem');
    m.setDiagIds(true);
    expect(m.diagIdsSaved()).toBe(false);
    expect(m.diagIdsOn()).toBe(true);
    expect(m.diagIdsAskDue()).toBe(false);
  });

  it('storage refuses the yes: ids are on for this page (the tolerance path) and the ask is gone', () => {
    stubTimeZone('Europe/Berlin');
    refuse('setItem');
    m.answerDiagIdsAsk(true);
    expect(m.diagIdsOn()).toBe(true);
    expect(m.diagIdsSaved()).toBe(false);
    expect(m.diagIdsAskDue()).toBe(false);
  });

  it('storage refuses the no: off holds for this page (the tolerance path), even in an on-zone, and nothing throws', () => {
    stubTimeZone('Europe/Berlin');
    refuse('setItem');
    expect(() => m.answerDiagIdsAsk(false)).not.toThrow();
    expect(m.diagIdsSaved()).toBe(false);
    expect(m.diagIdsAskDue()).toBe(false);
    expect(m.diagIdsOn()).toBe(false);
    stubTimeZone('America/New_York');
    expect(m.diagIdsOn()).toBe(false);
  });

  it('storage blocked outright: the ask is due (nothing says otherwise) and reading never throws', () => {
    stubTimeZone('Europe/Berlin');
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('The operation is insecure.', 'SecurityError');
    });
    expect(m.diagIdsAskDue()).toBe(true);
    m.answerDiagIdsAsk(false);
    expect(m.diagIdsAskDue()).toBe(false);
  });
});

// LGMOB M2: an off owes a device-wide clear of origin_trace. The marker says so until a clear has committed,
// across reloads and whatever the switch says by then.
describe('the clear an off owes', () => {
  const MARK = 'fc-diag-ids-clear-pending';

  it('is owed by no one on a fresh device', () => {
    expect(m.DIAG_IDS_CLEAR_KEY).toBe(MARK);
    expect(m.diagIdsClearPending()).toBeUndefined();
  });

  it('off writes the marker with the choice, and on leaves it', () => {
    m.setDiagIds(false);
    const mark = localStorage.getItem(MARK);
    expect(mark).not.toBeNull();
    expect(m.diagIdsClearPending()).toBe(mark);
    m.setDiagIds(true);
    expect(m.diagIdsOn()).toBe(true);
    expect(m.diagIdsClearPending()).toBe(mark);
  });

  it('survives a reload: a fresh module instance still sees it, with the switch back on', async () => {
    m.setDiagIds(false);
    m.setDiagIds(true);
    const mark = m.diagIdsClearPending();
    vi.resetModules();
    const reloaded: DiagIds = await import('../diagIds');
    expect(reloaded.diagIdsOn()).toBe(true);
    expect(reloaded.diagIdsClearPending()).toBe(mark);
  });

  it('done removes the mark it is given, and only that one: a newer off keeps its own', () => {
    m.setDiagIds(false);
    const first = m.diagIdsClearPending()!;
    m.setDiagIds(false);
    const newer = m.diagIdsClearPending()!;
    expect(newer).not.toBe(first);
    m.diagIdsClearDone(first);
    expect(m.diagIdsClearPending()).toBe(newer);
    m.diagIdsClearDone(newer);
    expect(m.diagIdsClearPending()).toBeUndefined();
    expect(localStorage.getItem(MARK)).toBeNull();
  });

  it("done for an older stored mark leaves a newer one held in memory (that clear began before this page's off)", () => {
    m.setDiagIds(false);
    const older = m.diagIdsClearPending()!;
    const write = refuse('setItem');
    m.setDiagIds(false);
    write.mockRestore();
    const held = m.diagIdsClearPending()!;
    expect(held).not.toBe(older);
    expect(localStorage.getItem(MARK)).toBe(older);
    m.diagIdsClearDone(older);
    expect(localStorage.getItem(MARK)).toBeNull();
    expect(m.diagIdsClearPending()).toBe(held);
  });

  it('storage refuses the marker: it is kept in memory for this page until done', () => {
    refuse('setItem');
    m.setDiagIds(false);
    expect(localStorage.getItem(MARK)).toBeNull();
    const mark = m.diagIdsClearPending();
    expect(mark).toEqual(expect.any(String));
    m.diagIdsClearDone(mark!);
    expect(m.diagIdsClearPending()).toBeUndefined();
  });

  it('storage blocked outright: the page still owes the clear, and done never throws', () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('The operation is insecure.', 'SecurityError');
    });
    expect(m.diagIdsClearPending()).toBeUndefined();
    m.setDiagIds(false);
    const mark = m.diagIdsClearPending()!;
    expect(mark).toEqual(expect.any(String));
    expect(() => m.diagIdsClearDone(mark)).not.toThrow();
    expect(m.diagIdsClearPending()).toBeUndefined();
  });

  it('a later saved marker takes over from one held in memory', () => {
    const write = refuse('setItem');
    m.setDiagIds(false);
    const held = m.diagIdsClearPending()!;
    write.mockRestore();
    m.setDiagIds(false);
    const stored = localStorage.getItem(MARK)!;
    expect(stored).not.toBe(held);
    expect(m.diagIdsClearPending()).toBe(stored);
  });

  it('a removal storage refuses leaves the marker set, so the next start or sync clears again', () => {
    m.setDiagIds(false);
    const mark = m.diagIdsClearPending()!;
    refuse('removeItem');
    expect(() => m.diagIdsClearDone(mark)).not.toThrow();
    expect(m.diagIdsClearPending()).toBe(mark);
  });
});
