// SC-MOBILE-PREFS PR-3 fix round 1 (the challenger's probes L1, L2, E1, E4, T1 and T2, made tests).
// S1: while signed in and current, a pick always goes to the account, whether or not the account's picks are read yet;
//     the write decides its key in the store. A failed read of the picks is tried again on its own.
// S2: the generation check (a load older than a pick never shows), the sub check on reading, the sub check on writing.
// S3: a stale tab writes no pick, to the account or to the device.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signal } from '@preact/signals';
import { SyncOp, photoPickKey } from '@figurecollecting/fc-api-contract';
import type { AuthStatus } from '../../auth/statusGate';
import { MEDIA_PUBLIC_BASE_URL } from '../../media/address';
import { PHOTO_CHOICES_KEY, __resetPhotoChoices, readPhotoChoices, setPhotoChoice } from '../../media/photoChoice';
import { localSession, type LocalSession } from '../session';
import { FakeCoordinator } from '../../sync/__tests__/fakeCoordinator';
import { FakeClock, OTHER_DEVICE } from '../../sync/__tests__/harness';
import { rig, type Rig } from '../../sync/__tests__/engineSupport';
import { LOAD_RETRIES, accountPicks, startAccountPicks } from '../accountPicks';
import { payloadOf } from './pickVectors';

const SUB = 'user-a';
const HEAD = '5b0c7c7e-2f1d-4c1e-9a1b-3c4d5e6f7a8b';
const OTHER = '6b0c7c7e-2f1d-4c1e-9a1b-3c4d5e6f7a8b';
const id = (c: string) => c.repeat(64);
const at = (i: string) => `${MEDIA_PUBLIC_BASE_URL}/${i}`;
const DECEMBER = Date.UTC(2026, 11, 1, 12);
const OLD = '2026-11-21T10:00:00.000000Z#0000000000#' + OTHER_DEVICE;
const settle = (ms = 30) => new Promise((done) => setTimeout(done, ms));

let stop: (() => void) | undefined;

function publish(r: Rig, sub: () => string | undefined = () => SUB, current: () => boolean = () => true): LocalSession {
  const session = {
    engine: r.engine,
    status: signal<AuthStatus>('signed-in'),
    sub,
    current,
    signIn: vi.fn(),
    signOut: vi.fn(),
    clients: {} as LocalSession['clients'],
  } as LocalSession;
  localSession.value = session;
  return session;
}

/** A device whose store already holds the account's older pick `a` for HEAD. */
async function withOlderPick(): Promise<Rig> {
  const clock = new FakeClock(DECEMBER);
  const server = new FakeCoordinator(clock.wall);
  const r = await rig({ server, clock });
  server.write([{ facetKey: photoPickKey(HEAD), version: OLD, op: SyncOp.UPSERT, payload: payloadOf({ key: photoPickKey(HEAD), op: 'UPSERT', version: OLD, derivative_id: id('a') }) }]);
  await r.engine.trigger('manual');
  return r;
}

/** The engine's next read waits for the returned release. */
function holdNextRead(r: Rig): () => void {
  const realRead = r.engine.read.bind(r.engine);
  let release!: () => void;
  const gate = new Promise<void>((done) => (release = done));
  vi.spyOn(r.engine, 'read').mockImplementationOnce(async (fn) => {
    await gate;
    return realRead(fn as never);
  });
  return release;
}

beforeEach(() => {
  localStorage.clear();
  __resetPhotoChoices();
  stop = startAccountPicks();
});
afterEach(() => {
  stop?.();
  localSession.value = undefined;
  localStorage.clear();
  __resetPhotoChoices();
  vi.restoreAllMocks();
});

describe('S1 a pick made before the account\'s picks are read goes to the account', () => {
  it('L1 the first read fails once: it is tried again on its own; a pick made meanwhile stays shown and reaches the account', async () => {
    const r = await withOlderPick();
    const realRead = r.engine.read.bind(r.engine);
    vi.spyOn(r.engine, 'read')
      .mockImplementationOnce(() => Promise.reject(new Error('UnknownError: Connection to Indexed Database server lost')))
      .mockImplementation(realRead as never);
    publish(r);
    await settle();
    setPhotoChoice(SUB, HEAD, at(id('b')));
    expect(readPhotoChoices(SUB).get(HEAD)).toBe(at(id('b')));
    // no engine change asked for: the read is tried again by itself
    await vi.waitFor(() => expect(accountPicks.value?.picks.get(HEAD)?.version).toMatch(/^2026-12-/), { timeout: 5_000 });
    expect(readPhotoChoices(SUB).get(HEAD)).toBe(at(id('b')));
    expect((await r.store.listOutbox()).map((e) => e.facet_key)).toEqual([photoPickKey(HEAD)]);
    expect(localStorage.getItem(PHOTO_CHOICES_KEY(SUB))).toBeNull();
    r.engine.stop();
  });

  it('a read that keeps failing is tried a bounded number of times, then waits for the next engine change', async () => {
    const r = await withOlderPick();
    const read = vi.spyOn(r.engine, 'read').mockRejectedValue(new Error('the store closed'));
    publish(r);
    // the retries are due by 100 + 200 + 400 + 800 ms; a fifth would come 1.6 s after the fourth
    await settle(3_400);
    expect(read.mock.calls.length).toBe(1 + LOAD_RETRIES);
    expect(accountPicks.value).toBeUndefined();
    read.mockRestore();
    await r.engine.trigger('manual');
    await vi.waitFor(() => expect(accountPicks.value?.picks.get(HEAD)?.pick).toBe(id('a')));
    r.engine.stop();
  }, 10_000);

  it('L2 a pick made while the first read is in flight stays shown and reaches the account', async () => {
    const r = await withOlderPick();
    const release = holdNextRead(r);
    publish(r);
    await settle();
    expect(accountPicks.value).toBeUndefined();
    setPhotoChoice(SUB, HEAD, at(id('b')));
    expect(readPhotoChoices(SUB).get(HEAD)).toBe(at(id('b')));
    // the write does not wait for the read
    await vi.waitFor(async () => expect((await r.store.listOutbox()).map((e) => e.facet_key)).toEqual([photoPickKey(HEAD)]));
    release();
    await vi.waitFor(() => expect(accountPicks.value?.picks.get(HEAD)?.version).toMatch(/^2026-12-/));
    expect(readPhotoChoices(SUB).get(HEAD)).toBe(at(id('b')));
    expect((await r.store.listOutbox()).map((e) => e.facet_key)).toEqual([photoPickKey(HEAD)]);
    expect(localStorage.getItem(PHOTO_CHOICES_KEY(SUB))).toBeNull();
    r.engine.stop();
  });

  it('the write decides its key in the store: a pick on a merged figure before its picks are read goes to the deciding head', async () => {
    const r = await withOlderPick();
    const { create } = await import('@bufbuild/protobuf');
    const { ProductCardSchema } = await import('@figurecollecting/fc-api-contract');
    // OTHER is the card's head; the account's pick sits on HEAD, which the card absorbed
    await r.store.putProducts([create(ProductCardSchema, { headId: OTHER, requestedAs: [{ ref: { case: 'headId', value: HEAD } }] })]);
    const release = holdNextRead(r);
    publish(r);
    await settle();
    setPhotoChoice(SUB, OTHER, at(id('b')));
    await vi.waitFor(async () => expect((await r.store.listOutbox()).map((e) => e.facet_key)).toEqual([photoPickKey(HEAD)]));
    release();
    await vi.waitFor(() => expect(readPhotoChoices(SUB).get(OTHER)).toBe(at(id('b'))));
    r.engine.stop();
  });
});

describe('FU-5 a quick second pick after a first whose write fails', () => {
  it('the second pick stays shown while its own write is still on its way', async () => {
    const r = await withOlderPick();
    publish(r);
    await vi.waitFor(() => expect(accountPicks.value?.picks.get(HEAD)?.pick).toBe(id('a')));
    const realWrite = r.engine.write.bind(r.engine);
    let fail!: () => void;
    let land!: () => void;
    const failed = new Promise<void>((done) => (fail = done));
    const landed = new Promise<void>((done) => (land = done));
    vi.spyOn(r.engine, 'write')
      .mockImplementationOnce(async () => {
        await failed;
        throw new Error('the store refused');
      })
      .mockImplementationOnce(async (fn) => {
        await landed;
        return realWrite(fn as never);
      });
    setPhotoChoice(SUB, OTHER, at(id('b')));
    setPhotoChoice(SUB, HEAD, at(id('c')));
    fail();
    await settle();
    expect(readPhotoChoices(SUB).get(HEAD)).toBe(at(id('c')));
    land();
    await vi.waitFor(() => expect(accountPicks.value?.picks.get(HEAD)?.version).toMatch(/^2026-12-/));
    expect(readPhotoChoices(SUB).get(HEAD)).toBe(at(id('c')));
    r.engine.stop();
  });
});

describe('S2 the guards', () => {
  it('E4 (generation) a load that began before a pick and lands after it never shows the pre-pick state', async () => {
    const r = await withOlderPick();
    publish(r);
    await vi.waitFor(() => expect(accountPicks.value?.picks.get(HEAD)?.pick).toBe(id('a')));
    const realRead = r.engine.read.bind(r.engine);
    let release!: () => void;
    const gate = new Promise<void>((done) => (release = done));
    vi.spyOn(r.engine, 'read').mockImplementationOnce(async (fn) => {
      const out = await realRead(fn as never);
      await gate;
      return out;
    });
    await r.engine.write((s) => s.writeFacet(`uf/${HEAD}/score`, { score: 3 }));
    // every later write is held, so only the stale load can land
    vi.spyOn(r.engine, 'write').mockImplementation(() => new Promise(() => undefined));
    setPhotoChoice(SUB, HEAD, at(id('b')));
    expect(readPhotoChoices(SUB).get(HEAD)).toBe(at(id('b')));
    release();
    await settle();
    expect(readPhotoChoices(SUB).get(HEAD)).toBe(at(id('b')));
    r.engine.stop();
  });

  describe('the page changes account in place (Callback.tsx) before the new account\'s picks are read', () => {
    async function loadedThenFlipped(): Promise<Rig> {
      const r = await rig({ server: new FakeCoordinator(DECEMBER), clock: new FakeClock(DECEMBER) });
      let sub = 'user-a';
      publish(r, () => sub);
      await vi.waitFor(() => expect(accountPicks.value?.sub).toBe('user-a'));
      setPhotoChoice('user-a', HEAD, at(id('a')));
      await vi.waitFor(async () => expect(await r.store.listOutbox()).toHaveLength(1));
      // the same session object, the same status, a new sub; no engine change yet
      sub = 'user-b';
      return r;
    }

    it('T1 (sub check on reading) user-b is never shown user-a\'s account picks', async () => {
      const r = await loadedThenFlipped();
      expect(accountPicks.value?.sub).toBe('user-a');
      expect(readPhotoChoices('user-b').has(HEAD)).toBe(false);
      r.engine.stop();
    });

    it('T2 (sub check on writing) a pick as user-b never takes on user-a\'s picks, and nothing of user-b lands in user-a\'s store', async () => {
      const r = await loadedThenFlipped();
      setPhotoChoice('user-b', OTHER, at(id('b')));
      expect(accountPicks.value?.sub === 'user-b' && accountPicks.value.picks.has(HEAD)).toBe(false);
      expect(readPhotoChoices('user-b').has(HEAD)).toBe(false);
      await settle();
      expect((await r.store.listOutbox()).map((e) => e.facet_key)).toEqual([photoPickKey(HEAD)]);
      expect(localStorage.getItem(PHOTO_CHOICES_KEY('user-a'))).toBeNull();
      expect(localStorage.getItem(PHOTO_CHOICES_KEY('user-b'))).toBeNull();
      r.engine.stop();
    });
  });
});

describe('S3 a stale tab', () => {
  it('E1 with the account\'s picks not read yet writes nothing, to the account or the device', async () => {
    const r = await rig({ server: new FakeCoordinator(DECEMBER), clock: new FakeClock(DECEMBER) });
    const release = holdNextRead(r);
    publish(r, () => SUB, () => false);
    await settle();
    setPhotoChoice(SUB, HEAD, at(id('a')));
    release();
    await settle(50);
    expect(localStorage.getItem(PHOTO_CHOICES_KEY(SUB))).toBeNull();
    expect(await r.store.listOutbox()).toHaveLength(0);
    r.engine.stop();
  });

  it('with nobody signed in on the page but a stale session object, the device record is not written', () => {
    localSession.value = { sub: () => undefined, status: signal<AuthStatus>('signed-out'), current: () => false, engine: { changes: signal(0) } } as unknown as LocalSession;
    setPhotoChoice(SUB, HEAD, at(id('a')));
    expect(localStorage.getItem(PHOTO_CHOICES_KEY(SUB))).toBeNull();
  });
});
