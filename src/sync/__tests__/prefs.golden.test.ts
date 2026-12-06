// A1 (SC-MOBILE-PREFS): the contract's golden vectors for the account preferences and the photo pick are
// the client's oracle, the same files fc-coordinator's Push validation is tested against. Every `pushes`
// case gets the client's verdict (accepted or payload_invalid), and every `lastWriterWins` case ends at
// the same value in every arrival order, repeats included, with no 'replaced by another device' notice
// on the three account preferences (F2).
import { describe, expect, it } from 'vitest';
import { SyncOp, accountPrefKey, parseUserFacetKey, photoPickKey, type UserFacetFamily } from '@figurecollecting/fc-api-contract';
import prefVectorsText from '@figurecollecting/fc-api-contract/golden/account-pref-vectors.json?raw';
import pickVectorsText from '@figurecollecting/fc-api-contract/golden/photo-pick-vectors.json?raw';
import { PayloadInvalidError, buildPayload, readPayload } from '../payload';
import { emptyFacet, mergeRemote } from '../facetMerge';
import { DEVICE, OTHER_DEVICE, PushOutcome, T0, ev, freshDb, openStore, result, status } from './harness';

interface PushCase {
  name: string;
  op: 'UPSERT' | 'DELETE';
  body?: unknown;
  raw?: string;
  expect: 'accepted' | 'payload_invalid';
}
interface LwwEvent {
  op: 'UPSERT' | 'DELETE';
  version: string;
  body?: Record<string, unknown>;
  derivative_id?: string;
}
interface LwwCase {
  name: string;
  events: LwwEvent[];
  expect: unknown;
}
interface FamilyVectors {
  key: string;
  parsedKey: Record<string, unknown>;
  pushes: PushCase[];
  lastWriterWins: LwwCase[];
}

const prefVectors = JSON.parse(prefVectorsText) as { families: Record<string, FamilyVectors> };
const pickVectors = JSON.parse(pickVectorsText) as FamilyVectors;

const FAMILIES: Array<[UserFacetFamily, FamilyVectors]> = [
  ['pref/theme', prefVectors.families['pref/theme']],
  ['pref/case', prefVectors.families['pref/case']],
  ['pref/recents', prefVectors.families['pref/recents']],
  ['photo/pick', pickVectors],
];

const wire = (c: PushCase): string => c.raw ?? JSON.stringify(c.body);

/** The client's verdict on a pushed event: a DELETE carries nothing; an UPSERT is one its family's schema reads. */
function clientVerdict(family: UserFacetFamily, c: PushCase): 'accepted' | 'payload_invalid' {
  const payload = wire(c);
  if (c.op === 'DELETE') return payload === '' ? 'accepted' : 'payload_invalid';
  return readPayload(family, payload) === undefined ? 'payload_invalid' : 'accepted';
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function fieldsOf(body: Record<string, unknown>): Record<string, unknown> {
  const { edited_at: _at, tz: _tz, ...fields } = body;
  return fields;
}

function permutations<T>(xs: T[]): T[][] {
  if (xs.length <= 1) return [xs];
  return xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((rest) => [x, ...rest]));
}

const AT = new Date(Date.UTC(2026, 10, 22, 0, 40, 0));

describe('A1 golden pushes: the client agrees with the contract on every case', () => {
  it('reads each key the vectors name as its family', () => {
    for (const [family, v] of FAMILIES) {
      expect(parseUserFacetKey(v.key)).toEqual(v.parsedKey);
      expect(parseUserFacetKey(v.key)?.family).toBe(family);
    }
    expect(accountPrefKey('theme')).toBe('pref/theme');
    expect(photoPickKey('5b0c7c7e-2f1d-4c1e-9a1b-3c4d5e6f7a8b')).toBe(pickVectors.key);
  });

  for (const [family, v] of FAMILIES) {
    it.each(v.pushes.map((c) => [c.name, c] as const))(`${family}: %s`, (_name, c) => {
      expect(clientVerdict(family, c)).toBe(c.expect);
    });
  }

  // buildPayload stamps edited_at and tz itself: a body whose own stamp is valid must build exactly when it is accepted.
  for (const [family, v] of FAMILIES) {
    const accepted = v.pushes.find((c) => c.op === 'UPSERT' && c.expect === 'accepted' && isRecord(c.body))!;
    const stampOk = (body: Record<string, unknown>) =>
      readPayload(family, JSON.stringify({ ...fieldsOf(accepted.body as Record<string, unknown>), edited_at: body.edited_at, tz: body.tz })) !== undefined;
    const cases = v.pushes.filter((c) => c.op === 'UPSERT' && c.raw === undefined && isRecord(c.body) && stampOk(c.body));
    it(`${family}: buildPayload builds every accepted body and refuses every refused one (${cases.length} cases)`, () => {
      expect(cases.length).toBeGreaterThan(3);
      for (const c of cases) {
        const fields = fieldsOf(c.body as Record<string, unknown>);
        if (c.expect === 'accepted') {
          const text = buildPayload(family, fields, AT, 'America/Chicago');
          expect(readPayload(family, text), c.name).toMatchObject(fields);
        } else {
          expect(() => buildPayload(family, fields, AT, 'America/Chicago'), c.name).toThrow(PayloadInvalidError);
        }
      }
    });
  }

  it('a refused pref write leaves nothing in the outbox and nothing shown', async () => {
    const { db } = await freshDb();
    const store = await openStore(db);
    await expect(store.writeFacet('pref/theme', { theme: 'sepia' })).rejects.toThrow(PayloadInvalidError);
    await expect(store.writeFacet('pref/recents', { searches: ['a\tb'] })).rejects.toThrow(PayloadInvalidError);
    expect(await store.listOutbox()).toEqual([]);
    expect(await store.getFacet('pref/theme')).toBeUndefined();
  });
});

describe('A1 golden lastWriterWins: every arrival order ends at the same value, never merged', () => {
  const payloadOf = (family: UserFacetFamily, e: LwwEvent): string =>
    e.op === 'DELETE' ? '' : JSON.stringify(family === 'photo/pick' ? { derivative_id: e.derivative_id, edited_at: '2026-11-21T10:15:00-06:00', tz: 'America/Chicago' } : e.body);

  const shown = (family: UserFacetFamily, payload: string | null): unknown => {
    if (payload === null) return null;
    const read = readPayload(family, payload);
    return family === 'photo/pick' ? (read?.derivative_id ?? null) : read;
  };

  for (const [family, v] of FAMILIES) {
    it.each(v.lastWriterWins.map((c) => [c.name, c] as const))(`${family}: %s`, (_name, c) => {
      const events = c.events.map((e) => ev(v.key, e.version, e.op === 'UPSERT' ? 'upsert' : 'delete', payloadOf(family, e)));
      for (const order of permutations(events)) {
        // every order, then the same events again in reverse (repeats)
        for (const run of [order, [...order, ...[...order].reverse()]]) {
          const rec = emptyFacet('user-a', v.key);
          for (const e of run) {
            mergeRemote(rec, { version: e.version, op: e.op === SyncOp.UPSERT ? 'upsert' : 'delete', payload: e.payload }, DEVICE);
          }
          expect(shown(family, rec.value?.op === 'upsert' ? rec.value.payload : null)).toEqual(c.expect);
        }
      }
    });
  }

  it('the store applies the same cases through Delta and ends at the golden value', async () => {
    for (const [family, v] of FAMILIES) {
      for (const c of v.lastWriterWins) {
        const { db } = await freshDb();
        const store = await openStore(db);
        const events = c.events.map((e) => ev(v.key, e.version, e.op === 'UPSERT' ? 'upsert' : 'delete', payloadOf(family, e)));
        await store.apply([...events].reverse());
        await store.apply(events);
        const rec = (await store.getFacet(v.key))!;
        expect(rec.family, c.name).toBe(family);
        expect(shown(family, rec.value?.op === 'upsert' ? rec.value.payload : null), c.name).toEqual(c.expect);
      }
    }
  });
});

describe('F2 no "replaced by another device" notice on the three account preferences', () => {
  const STAMP = { edited_at: '2026-09-26T07:00:00.000-05:00', tz: 'America/Chicago' };
  const other = (ms: number) => `${new Date(ms).toISOString().slice(0, 23)}000Z#0000000000#${OTHER_DEVICE}`;
  const VALUES: Record<string, [Record<string, unknown>, Record<string, unknown>]> = {
    'pref/theme': [{ theme: 'light' }, { theme: 'dark' }],
    'pref/case': [
      { pattern: 'ikea-klingsbo', ceiling_tenths_mm: 24384, clearance_tenths_mm: 254, wall: 'cream', wall_custom: '#d8d2c4', arrange: 'series-scale-name', show_estimated: false },
      { pattern: 'ikea-detolf', ceiling_tenths_mm: 24384, clearance_tenths_mm: 254, wall: 'cream', wall_custom: '#d8d2c4', arrange: 'series-scale-name', show_estimated: false },
    ],
    'pref/recents': [{ searches: ['synthetic alpha'] }, { searches: ['synthetic beta', 'synthetic alpha'] }],
  };

  it.each(Object.keys(VALUES))('%s: another device replacing this device\'s applied value raises no notice', async (key) => {
    const { db } = await freshDb();
    const store = await openStore(db);
    const [mine, theirs] = VALUES[key];
    await store.writeFacet(key, mine);
    await store.onStatus(status(T0), 0);
    const next = await store.nextBatch(100, { flush: true });
    if (next.kind !== 'send') throw new Error(`expected a batch, got ${next.kind}`);
    const sent = next.batch.request.events[0];
    await store.recordPush(next.batch.clientId, { results: [result(key, PushOutcome.APPLIED, sent)] });
    // the other device's search, theme or look arrives by Delta
    await store.apply([ev(key, other(T0 + 60_000), 'upsert', JSON.stringify({ ...theirs, ...STAMP }))]);
    const rec = (await store.getFacet(key))!;
    expect(readPayload(rec.family!, rec.value!.payload)).toMatchObject(theirs);
    expect(rec.overwritten).toBeNull();
  });

  it('the photo pick keeps the notice, like every other facet', async () => {
    const key = photoPickKey('5b0c7c7e-2f1d-4c1e-9a1b-3c4d5e6f7a8b');
    const rec = emptyFacet('user-a', key);
    const mine = `${new Date(T0).toISOString().slice(0, 23)}000Z#0000000000#${DEVICE}`;
    mergeRemote(rec, { version: mine, op: 'upsert', payload: JSON.stringify({ derivative_id: 'a'.repeat(64), ...STAMP }) }, DEVICE);
    mergeRemote(rec, { version: other(T0 + 1000), op: 'upsert', payload: JSON.stringify({ derivative_id: 'b'.repeat(64), ...STAMP }) }, DEVICE);
    expect(rec.overwritten?.version).toBe(mine);
  });
});
