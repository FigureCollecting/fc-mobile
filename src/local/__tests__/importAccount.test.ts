// ACCT-SWITCH: an MFC import asked on A's page goes only with A's credentials, or not at all: never into B's account
// after another page made B the device's account (the import client is pinned to the account, src/local/publish.ts).
import { afterEach, describe, expect, it } from 'vitest';
import { World } from '../../auth/__tests__/world';
import { SUB_A, SUB_B } from '../../auth/__tests__/fakes';
import type { SyncEngine } from '../../sync/engine';
import { publishLocalSession } from '../publish';
import { localSession } from '../session';

afterEach(() => {
  localSession.value = undefined;
});

const importsAs = (world: World) =>
  world.net.sent.filter((r) => r.url.endsWith('.ImportService/ImportMfcExport')).map((r) => r.headers.get('authorization')?.split('-').at(-1));

describe('ACCT-SWITCH: the MFC import client', () => {
  it("asked as A after another page made B the device's account: refused, and nothing goes with B's token", async () => {
    const world = await World.create();
    const tab = world.tab();
    await world.signIn(tab, SUB_A);
    const local = publishLocalSession(tab, {} as SyncEngine);
    const other = world.tab();
    await other.start();
    await other.signOut();
    await world.signIn(world.tab(), SUB_B);
    await expect(local.clients.import(SUB_A).importMfcExport({ csvText: 'ID,Status\n', exportDate: '2026-10-05' })).rejects.toThrow();
    expect(importsAs(world)).toEqual([]);
  });

  it('asked as A while A is the device’s account: it goes with A’s token', async () => {
    const world = await World.create();
    const tab = world.tab();
    await world.signIn(tab, SUB_A);
    const local = publishLocalSession(tab, {} as SyncEngine);
    // the fake coordinator has no import route (404): only who it went as is checked here
    await local.clients.import(SUB_A).importMfcExport({ csvText: 'ID,Status\n', exportDate: '2026-10-05' }).catch(() => undefined);
    expect([...new Set(importsAs(world))]).toEqual([SUB_A.slice(0, 4)]);
  });
});
