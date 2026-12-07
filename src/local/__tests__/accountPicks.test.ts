// SC-MOBILE-PREFS PR-3 (A5): the photo picks on the account (photo/{head}/pick).
// Read rule, as PR-2's: the account's pick when any head of the figure holds an event (a DELETE is "use default"),
// else the device's legacy pick (fc-photo-choices-v1:<sub>), which stays where it is until PR-4's one-time push.
// Golden `merged` (18 cases) runs here through the real path: Delta into the store, the card in the store, the choices
// the screens read, and the key the next pick is written to. M3: one facet group per pick (F5: never one group past
// the 200-event Push cap). D3: hidden at sign-out. F3: another account never sees them. Never logged.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signal } from '@preact/signals';
import { act, renderHook } from '@testing-library/preact';
import { create } from '@bufbuild/protobuf';
import { ProductCardSchema, SyncOp, photoPickKey } from '@figurecollecting/fc-api-contract';
import type { AuthStatus } from '../../auth/statusGate';
import { MEDIA_PUBLIC_BASE_URL } from '../../media/address';
import { PHOTO_CHOICES_KEY, __resetPhotoChoices, readPhotoChoices, setPhotoChoice, usePhotoChoices } from '../../media/photoChoice';
import { localSession, type LocalSession } from '../session';
import { FakeCoordinator, MAX_PUSH_EVENTS } from '../../sync/__tests__/fakeCoordinator';
import { FakeClock, OTHER_DEVICE } from '../../sync/__tests__/harness';
import { rig, uuid, type Rig } from '../../sync/__tests__/engineSupport';
import { accountPicks, startAccountPicks } from '../accountPicks';
import { pickIdOf, shownPick } from '../pickMap';
import { payloadOf, pickVectors } from './pickVectors';

const SUB = 'user-a';
const HEAD = '5b0c7c7e-2f1d-4c1e-9a1b-3c4d5e6f7a8b';
const id = (c: string) => c.repeat(64);
const at = (i: string) => `${MEDIA_PUBLIC_BASE_URL}/${i}`;
/** After every golden version (2026-11-21), so this device's writes are the newest. */
const DECEMBER = Date.UTC(2026, 11, 1, 12);

let stop: (() => void) | undefined;
let current = true;

/** `sub` null: nobody (a session after its sign-out). */
function publish(r: Rig, sub: string | null = SUB, status: AuthStatus = 'signed-in'): LocalSession {
  const session = {
    engine: r.engine,
    status: signal<AuthStatus>(status),
    sub: () => sub ?? undefined,
    current: () => current,
    signIn: vi.fn(),
    signOut: vi.fn(),
    clients: {} as LocalSession['clients'],
  } as LocalSession;
  localSession.value = session;
  return session;
}

/** A device signed in to the account on `server`, its picks loaded. */
async function device(server: FakeCoordinator, clock: FakeClock, deviceId?: string): Promise<Rig> {
  const r = await rig({ server, clock, ...(deviceId === undefined ? {} : { device: deviceId }) });
  publish(r);
  await vi.waitFor(() => expect(accountPicks.value?.sub).toBe(SUB));
  return r;
}

type Pushed = { facetKey: string; op: number; payload: string };
const pushed = (server: FakeCoordinator): Pushed[] =>
  server.calls.filter((c) => c.rpc === 'push').flatMap((c) => (c.request as { events: Pushed[] }).events);

const pickEvent = (head: string, op: 'UPSERT' | 'DELETE', version: string, derivative?: string) => ({
  facetKey: photoPickKey(head),
  version,
  op: op === 'UPSERT' ? SyncOp.UPSERT : SyncOp.DELETE,
  payload: payloadOf({ key: photoPickKey(head), op, version, ...(derivative === undefined ? {} : { derivative_id: derivative }) }),
});

beforeEach(() => {
  localStorage.clear();
  __resetPhotoChoices();
  current = true;
  stop = startAccountPicks();
});

afterEach(() => {
  stop?.();
  localSession.value = undefined;
  localStorage.clear();
  __resetPhotoChoices();
  vi.restoreAllMocks();
});

describe('A5 a pick on the account is its derivative_id; "use default" is a DELETE', () => {
  it('a pick is written as photo/{head}/pick with the derivative_id, never the address, and pushed so', async () => {
    const clock = new FakeClock();
    const server = new FakeCoordinator(clock.wall);
    const r = await device(server, clock);
    setPhotoChoice(SUB, HEAD, at(id('a')));
    expect(readPhotoChoices(SUB).get(HEAD)).toBe(at(id('a')));
    await vi.waitFor(async () => expect((await r.store.getFacet(photoPickKey(HEAD)))?.value?.op).toBe('upsert'));
    const payload = JSON.parse((await r.store.getFacet(photoPickKey(HEAD)))!.value!.payload) as Record<string, unknown>;
    expect(payload['derivative_id']).toBe(id('a'));
    expect(JSON.stringify(payload)).not.toContain('https:');
    await r.engine.trigger('manual');
    expect(pushed(server).map((e) => [e.facetKey, e.op, (JSON.parse(e.payload) as { derivative_id: string }).derivative_id])).toEqual([
      [photoPickKey(HEAD), SyncOp.UPSERT, id('a')],
    ]);
    // the device's own record is not where an account pick goes
    expect(localStorage.getItem(PHOTO_CHOICES_KEY(SUB))).toBeNull();
    r.engine.stop();
  });

  it('"use default" is a DELETE with an empty payload, and the figure shows no pick', async () => {
    const clock = new FakeClock();
    const server = new FakeCoordinator(clock.wall);
    const r = await device(server, clock);
    setPhotoChoice(SUB, HEAD, at(id('a')));
    await r.engine.trigger('manual');
    setPhotoChoice(SUB, HEAD, null);
    expect(readPhotoChoices(SUB).has(HEAD)).toBe(false);
    await vi.waitFor(async () => expect((await r.store.getFacet(photoPickKey(HEAD)))?.value).toMatchObject({ op: 'delete', payload: '' }));
    await r.engine.trigger('manual');
    expect(pushed(server).at(-1)).toMatchObject({ facetKey: photoPickKey(HEAD), op: SyncOp.DELETE, payload: '' });
    r.engine.stop();
  });

  it.each([
    ['a foreign base', `https://elsewhere.example/d/${id('a')}`],
    ['an uppercase id', at(id('A'))],
    ['a query', `${at(id('a'))}?raw=1`],
    ['a bare id', id('a')],
  ])('F7 %s: no write, no throw, and the pick in place stays', async (_name, address) => {
    const clock = new FakeClock();
    const server = new FakeCoordinator(clock.wall);
    const r = await device(server, clock);
    setPhotoChoice(SUB, HEAD, at(id('b')));
    await vi.waitFor(async () => expect(await r.store.listOutbox()).toHaveLength(1));
    const before = (await r.store.getFacet(photoPickKey(HEAD)))!.value;
    expect(() => setPhotoChoice(SUB, HEAD, address)).not.toThrow();
    expect(readPhotoChoices(SUB).get(HEAD)).toBe(at(id('b')));
    expect((await r.store.getFacet(photoPickKey(HEAD)))!.value).toEqual(before);
    expect(await r.store.listOutbox()).toHaveLength(1);
    r.engine.stop();
  });

  it('a write the store refuses (a head that is no uuid) throws nothing and leaves the store\'s truth shown', async () => {
    const clock = new FakeClock();
    const r = await device(new FakeCoordinator(clock.wall), clock);
    expect(() => setPhotoChoice(SUB, 'not-a-head', at(id('a')))).not.toThrow();
    await vi.waitFor(() => expect(readPhotoChoices(SUB).has('not-a-head')).toBe(false));
    expect(await r.store.listOutbox()).toHaveLength(0);
    r.engine.stop();
  });
});

describe('the read rule: the account when the figure holds any event, else the device\'s legacy pick', () => {
  it('legacy shows while the key has no event; an account pick, then a DELETE, win over it; the legacy key stays', async () => {
    localStorage.setItem(PHOTO_CHOICES_KEY(SUB), JSON.stringify({ [HEAD]: at(id('a')) }));
    const clock = new FakeClock(DECEMBER);
    const server = new FakeCoordinator(clock.wall);
    const r = await device(server, clock);
    expect(readPhotoChoices(SUB).get(HEAD)).toBe(at(id('a')));

    server.write([pickEvent(HEAD, 'UPSERT', '2026-11-21T10:00:00.000000Z#0000000000#' + OTHER_DEVICE, id('b'))]);
    await r.engine.trigger('manual');
    await vi.waitFor(() => expect(readPhotoChoices(SUB).get(HEAD)).toBe(at(id('b'))));

    server.write([pickEvent(HEAD, 'DELETE', '2026-11-21T11:00:00.000000Z#0000000000#' + OTHER_DEVICE)]);
    await r.engine.trigger('manual');
    await vi.waitFor(() => expect(readPhotoChoices(SUB).has(HEAD)).toBe(false));
    // PR-4 removes the device's record, after its one-time push is answered; this PR never does
    expect(JSON.parse(localStorage.getItem(PHOTO_CHOICES_KEY(SUB))!)).toEqual({ [HEAD]: at(id('a')) });
    expect(pushed(server)).toEqual([]);
    r.engine.stop();
  });

  it('a legacy pick under an absorbed head is hidden once the merged figure holds an event', async () => {
    const absorbed = '1b0c7c7e-2f1d-4c1e-9a1b-3c4d5e6f7a8b';
    localStorage.setItem(PHOTO_CHOICES_KEY(SUB), JSON.stringify({ [absorbed]: at(id('a')), [uuid(7, 'c')]: at(id('c')) }));
    const clock = new FakeClock(DECEMBER);
    const server = new FakeCoordinator(clock.wall);
    const r = await rig({ server, clock });
    await r.store.putProducts([create(ProductCardSchema, { headId: HEAD, requestedAs: [{ ref: { case: 'headId', value: absorbed } }] })]);
    publish(r);
    server.write([pickEvent(HEAD, 'UPSERT', '2026-11-21T10:00:00.000000Z#0000000000#' + OTHER_DEVICE, id('b'))]);
    await r.engine.trigger('manual');
    await vi.waitFor(() => expect(readPhotoChoices(SUB).get(HEAD)).toBe(at(id('b'))));
    expect(readPhotoChoices(SUB).has(absorbed)).toBe(false);
    // a legacy pick on a figure the account holds nothing for still shows
    expect(readPhotoChoices(SUB).get(uuid(7, 'c'))).toBe(at(id('c')));
    r.engine.stop();
  });

  it('S1: with the account\'s picks never read on this page, a pick still goes to the account, never the device record', async () => {
    const r = await rig({ clock: new FakeClock() });
    const stopped = stop!;
    stopped();
    stop = undefined;
    publish(r);
    setPhotoChoice(SUB, HEAD, at(id('a')));
    expect(readPhotoChoices(SUB).get(HEAD)).toBe(at(id('a')));
    await vi.waitFor(async () => expect((await r.store.listOutbox()).map((e) => e.facet_key)).toEqual([photoPickKey(HEAD)]));
    expect(localStorage.getItem(PHOTO_CHOICES_KEY(SUB))).toBeNull();
    r.engine.stop();
  });

  it('a pick made here keeps the choices\' identity when the store reads it back (no second image sync at the pick)', async () => {
    localStorage.setItem(PHOTO_CHOICES_KEY(SUB), JSON.stringify({ [uuid(9, 'c')]: at(id('c')) }));
    const clock = new FakeClock();
    const r = await device(new FakeCoordinator(clock.wall), clock);
    setPhotoChoice(SUB, uuid(8, 'c'), at(id('b')));
    setPhotoChoice(SUB, HEAD, at(id('a')));
    const picked = readPhotoChoices(SUB);
    expect([...picked.keys()]).toEqual([uuid(9, 'c'), uuid(8, 'c'), HEAD]);
    await vi.waitFor(() => expect(accountPicks.value?.picks.get(HEAD)?.version).toMatch(/^2026-/));
    expect(readPhotoChoices(SUB)).toBe(picked);
    r.engine.stop();
  });

  it('the choices list the account\'s picks oldest first, a pick not read back yet after every other (the newest)', () => {
    const v = (s: number) => `2026-11-2${s}T10:00:00.000000Z#0000000000#${OTHER_DEVICE}`;
    const [w, x, y, z] = [uuid(1, 'e'), uuid(2, 'e'), uuid(3, 'e'), uuid(4, 'e')];
    localSession.value = undefined;
    accountPicks.value = {
      sub: SUB,
      picks: new Map([
        [z, { pick: id('d'), target: z, version: '' }],
        [y, { pick: id('c'), target: y, version: '' }],
        [x, { pick: id('b'), target: x, version: v(2) }],
        [w, { pick: id('a'), target: w, version: v(1) }],
        [HEAD, { pick: null, target: HEAD, version: v(3) }],
      ]),
      covered: new Set([w, x, y, z, HEAD]),
    };
    expect([...readPhotoChoices(SUB)]).toEqual([
      [w, at(id('a'))],
      [x, at(id('b'))],
      [z, at(id('d'))],
      [y, at(id('c'))],
    ]);
    accountPicks.value = undefined;
  });

  it('a store that cannot be read leaves the picks as they were', async () => {
    const clock = new FakeClock();
    const r = await device(new FakeCoordinator(clock.wall), clock);
    setPhotoChoice(SUB, HEAD, at(id('a')));
    await vi.waitFor(() => expect(accountPicks.value?.picks.get(HEAD)?.version).toMatch(/^2026-/));
    const loaded = accountPicks.value;
    vi.spyOn(r.engine, 'read').mockRejectedValue(new Error('the store closed'));
    await r.engine.write((s) => s.writeFacet(`uf/${HEAD}/score`, { score: 3 }));
    await new Promise((done) => setTimeout(done, 20));
    expect(accountPicks.value).toBe(loaded);
    expect(readPhotoChoices(SUB).get(HEAD)).toBe(at(id('a')));
    r.engine.stop();
  });

  it('a write that fails after the page changed account reads nothing back for the old one', async () => {
    const clock = new FakeClock();
    const a = await device(new FakeCoordinator(clock.wall), clock);
    const read = vi.spyOn(a.engine, 'read');
    setPhotoChoice(SUB, 'not-a-head', at(id('a')));
    const reads = read.mock.calls.length;
    publish(a, null, 'signed-out');
    await new Promise((done) => setTimeout(done, 20));
    expect(read.mock.calls.length).toBe(reads);
    expect(accountPicks.value).toBeUndefined();
    a.engine.stop();
  });

  it('the choices keep their identity across a reload that changes no pick (the case reruns its image sync on a new map)', async () => {
    const clock = new FakeClock();
    const r = await device(new FakeCoordinator(clock.wall), clock);
    setPhotoChoice(SUB, HEAD, at(id('a')));
    await vi.waitFor(async () => expect(await r.store.listOutbox()).toHaveLength(1));
    await vi.waitFor(() => expect(accountPicks.value?.picks.get(HEAD)?.version).toMatch(/^2026-/));
    const loaded = accountPicks.value;
    const first = readPhotoChoices(SUB);
    await r.engine.write((s) => s.writeFacet(`uf/${HEAD}/score`, { score: 3 }));
    await r.engine.trigger('manual');
    expect(accountPicks.value).toBe(loaded);
    expect(readPhotoChoices(SUB)).toBe(first);
    r.engine.stop();
  });
});

describe('golden `merged` through the store: what the figure shows, and where its next pick is written', () => {
  it.each(pickVectors.merged.map((c) => [c.name, c] as const))('%s', async (_name, c) => {
    const clock = new FakeClock(DECEMBER);
    const server = new FakeCoordinator(clock.wall);
    const r = await rig({ server, clock });
    await r.store.putProducts([
      create(ProductCardSchema, { headId: c.card.head_id, requestedAs: c.card.requested_as.map((value) => ({ ref: { case: 'headId' as const, value } })) }),
    ]);
    publish(r);
    server.write(c.events.map((e) => ({ facetKey: e.key, version: e.version, op: e.op === 'UPSERT' ? SyncOp.UPSERT : SyncOp.DELETE, payload: payloadOf(e) })));
    await r.engine.trigger('manual');
    await vi.waitFor(async () => expect((await r.store.listFacets()).filter((f) => f.family === 'photo/pick')).toHaveLength(c.events.length));
    await vi.waitFor(() => expect(accountPicks.value?.sub).toBe(SUB));
    await vi.waitFor(() => expect(accountPicks.value!.picks.size).toBeGreaterThan(0));
    const shown = readPhotoChoices(SUB).get(c.card.head_id);
    expect(shownPick(shown === undefined ? null : pickIdOf(shown)!, c.images)).toBe(c.expect.shown);

    setPhotoChoice(SUB, c.card.head_id, at(id('e')));
    await vi.waitFor(async () => expect(await r.store.listOutbox()).toHaveLength(1));
    expect((await r.store.listOutbox())[0]!.facet_key).toBe(photoPickKey(c.expect.write_to));
    await vi.waitFor(() => expect(readPhotoChoices(SUB).get(c.card.head_id)).toBe(at(id('e'))));
    r.engine.stop();
  });
});

describe('F2 two devices', () => {
  it('a pick on device X shows on device Y after its pull; a later "use default" on Y reaches X', async () => {
    const clock = new FakeClock();
    const server = new FakeCoordinator(clock.wall);
    const x = await device(server, clock);
    setPhotoChoice(SUB, HEAD, at(id('a')));
    await vi.waitFor(async () => expect(await x.store.listOutbox()).toHaveLength(1));
    await x.engine.trigger('manual');

    const y = await device(server, clock, OTHER_DEVICE);
    await y.engine.trigger('manual');
    await vi.waitFor(() => expect(readPhotoChoices(SUB).get(HEAD)).toBe(at(id('a'))));
    clock.advance(1_000);
    setPhotoChoice(SUB, HEAD, null);
    await vi.waitFor(async () => expect(await y.store.listOutbox()).toHaveLength(1));
    await y.engine.trigger('manual');

    publish(x);
    await x.engine.trigger('manual');
    await vi.waitFor(async () => expect((await x.store.getFacet(photoPickKey(HEAD)))?.value?.op).toBe('delete'));
    await vi.waitFor(() => expect(readPhotoChoices(SUB).has(HEAD)).toBe(false));
    x.engine.stop();
    y.engine.stop();
  });
});

describe('the screens follow the account', () => {
  it('a pick another device made reaches a mounted reader after the pull, with no redraw asked for', async () => {
    const clock = new FakeClock(DECEMBER);
    const server = new FakeCoordinator(clock.wall);
    const r = await device(server, clock);
    const hook = renderHook(() => usePhotoChoices());
    expect(hook.result.current.has(HEAD)).toBe(false);
    server.write([pickEvent(HEAD, 'UPSERT', '2026-11-21T10:00:00.000000Z#0000000000#' + OTHER_DEVICE, id('b'))]);
    await act(async () => {
      await r.engine.trigger('manual');
    });
    await vi.waitFor(() => expect(hook.result.current.get(HEAD)).toBe(at(id('b'))));
    hook.unmount();
    r.engine.stop();
  });
});

describe('M3 / F5 one facet group per pick', () => {
  it('250 picks made offline go as 250 groups in batches under the cap; the outbox drains and nothing wedges', async () => {
    const clock = new FakeClock();
    const server = new FakeCoordinator(clock.wall);
    const r = await device(server, clock);
    const heads = Array.from({ length: 250 }, (_, i) => uuid(i + 1, 'd'));
    for (const h of heads) setPhotoChoice(SUB, h, at(id('a')));
    await vi.waitFor(
      async () => {
        const held = new Set((await r.store.listFacets()).filter((f) => f.value?.op === 'upsert').map((f) => f.facet_key));
        expect(heads.every((h) => held.has(photoPickKey(h)))).toBe(true);
      },
      { timeout: 60_000 },
    );
    const queued = await r.store.listOutbox();
    for (let i = 0; i < 5 && (await r.store.listOutbox()).some((e) => e.state === 'PENDING'); i++) await r.engine.trigger('manual');
    // every Push the client sent, refused ones included: none past the server's cap (INVALID_ARGUMENT wedges the outbox)
    const pushes = server.calls.filter((c) => c.rpc === 'push').map((c) => (c.request as { events: unknown[] }).events.length);
    expect(Math.max(...pushes)).toBeLessThanOrEqual(MAX_PUSH_EVENTS);
    expect(heads.filter((h) => !server.facets.has(photoPickKey(h)))).toEqual([]);
    expect((await r.store.listOutbox()).filter((e) => e.state === 'PENDING' || e.state === 'IN_FLIGHT')).toEqual([]);
    // one facet group per pick, each carrying that pick alone
    expect(queued).toHaveLength(250);
    expect(new Set(queued.map((e) => e.group)).size).toBe(250);
    r.engine.stop();
  }, 120_000);
});

describe('D3 sign-out, F3 another account, F1 a stale tab', () => {
  it('D3: the picks hide at sign-out (account and legacy), and come back at sign-in', async () => {
    localStorage.setItem(PHOTO_CHOICES_KEY(SUB), JSON.stringify({ [uuid(9, 'c')]: at(id('c')) }));
    const clock = new FakeClock();
    const r = await device(new FakeCoordinator(clock.wall), clock);
    setPhotoChoice(SUB, HEAD, at(id('a')));
    await vi.waitFor(async () => expect((await r.store.getFacet(photoPickKey(HEAD)))?.value?.op).toBe('upsert'));
    const hook = renderHook(() => usePhotoChoices());
    expect(hook.result.current.get(HEAD)).toBe(at(id('a')));
    expect(hook.result.current.get(uuid(9, 'c'))).toBe(at(id('c')));

    // the sign-out forgets the sub; a refused token settles signed-out with it still known: hidden either way
    for (const sub of [null, SUB]) {
      act(() => {
        publish(r, sub, 'signed-out');
      });
      hook.rerender();
      expect(accountPicks.value).toBeUndefined();
      expect([...hook.result.current]).toEqual([]);
    }
    expect(() => setPhotoChoice(SUB, HEAD, null)).not.toThrow();
    await r.engine.read(async (s) => expect((await s.getFacet(photoPickKey(HEAD)))?.value?.op).toBe('upsert'));

    act(() => {
      publish(r);
    });
    await vi.waitFor(() => {
      hook.rerender();
      expect(hook.result.current.get(HEAD)).toBe(at(id('a')));
    });
    hook.unmount();
    r.engine.stop();
  });

  it('F3: another account on this page never sees the first one\'s picks (the owner check)', async () => {
    localStorage.setItem(PHOTO_CHOICES_KEY(SUB), JSON.stringify({ [uuid(9, 'c')]: at(id('c')) }));
    const clock = new FakeClock();
    const r = await device(new FakeCoordinator(clock.wall), clock);
    setPhotoChoice(SUB, HEAD, at(id('a')));
    await vi.waitFor(async () => expect(await r.store.listOutbox()).toHaveLength(1));
    // a page whose session says user-b while the engine still serves user-a's store
    publish(r, 'user-b');
    await r.engine.write((s) => s.writeFacet(`uf/${HEAD}/score`, { score: 2 }));
    await new Promise((done) => setTimeout(done, 50));
    expect(accountPicks.value).toBeUndefined();
    expect(readPhotoChoices('user-b').size).toBe(0);
    setPhotoChoice('user-b', HEAD, at(id('b')));
    expect((await r.store.listOutbox()).map((e) => e.facet_key).filter((k) => k.startsWith('photo/'))).toEqual([photoPickKey(HEAD)]);
    expect(JSON.parse((await r.store.getFacet(photoPickKey(HEAD)))!.value!.payload).derivative_id).toBe(id('a'));
    r.engine.stop();
  });

  it('F1: a tab another page made stale writes no pick, to the account or the device', async () => {
    const clock = new FakeClock();
    const r = await device(new FakeCoordinator(clock.wall), clock);
    current = false;
    setPhotoChoice(SUB, HEAD, at(id('a')));
    setPhotoChoice(SUB, HEAD, null);
    await new Promise((done) => setTimeout(done, 20));
    expect(await r.store.listOutbox()).toHaveLength(0);
    expect(localStorage.getItem(PHOTO_CHOICES_KEY(SUB))).toBeNull();
    expect(readPhotoChoices(SUB).has(HEAD)).toBe(false);
    r.engine.stop();
  });
});

describe('never logged', () => {
  it('no console call carries a pick, and the pick modules call no logger', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    const clock = new FakeClock();
    const r = await device(new FakeCoordinator(clock.wall), clock);
    setPhotoChoice(SUB, HEAD, at(id('f')));
    setPhotoChoice(SUB, 'not-a-head', at(id('f')));
    setPhotoChoice(SUB, HEAD, `https://elsewhere.example/d/${id('f')}`);
    await r.engine.trigger('manual');
    setPhotoChoice(SUB, HEAD, null);
    for (const spy of spies) for (const call of spy.mock.calls) expect(JSON.stringify(call)).not.toContain(id('f'));
    r.engine.stop();
    for (const file of ['src/local/accountPicks.ts', 'src/local/pickMap.ts', 'src/media/photoChoice.ts']) {
      expect(fs.readFileSync(path.resolve(file), 'utf8'), file).not.toMatch(/console\.|\blogger\b/);
    }
  });
});

