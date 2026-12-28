// An edit that waits in the outbox while its account's sign-in ends: the real session, engine and transport against the
// auth fakes, whose coordinator serves sync for each account apart.
import { fromJson, toJson, type DescMessage, type JsonValue } from '@bufbuild/protobuf';
import { CatalogService, SyncService, ufFacetKey } from '@figurecollecting/fc-api-contract';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SUB_A, SUB_B } from '../../auth/__tests__/fakes';
import { World } from '../../auth/__tests__/world';
import type { AuthSession } from '../../auth/session';
import { createBrowserSync, type BrowserSync } from '../browser';
import { headOf } from './engineSupport';
import { FakeCoordinator } from './fakeCoordinator';

const KEY = ufFacetKey(headOf(0), 'note');
const MIN = 60_000;

interface Setup {
  world: World;
  tab: AuthSession;
  sync: BrowserSync;
  /** What the server holds, per account. */
  servers: Map<string, FakeCoordinator>;
  /** Every Push the coordinator took up: whose token it came with. */
  pushes: string[];
  signIn: (sub: string) => Promise<void>;
}

const running: BrowserSync[] = [];
afterEach(() => {
  for (const sync of running.splice(0)) sync.dispose();
});

async function setup(): Promise<Setup> {
  const world = await World.create();
  world.t = Date.now();
  world.idp.keepsBrowser = true;
  world.coord.signInCheck = 'enforce';
  const servers = new Map([SUB_A, SUB_B].map((sub) => [sub, new FakeCoordinator(world.t)]));
  const pushes: string[] = [];
  world.coord.service = async (path, body, sub) => {
    const server = servers.get(sub)!;
    const calls: [string, DescMessage, DescMessage, (req: never) => Promise<unknown>][] = [
      ['SyncService/Status', SyncService.method.status.input, SyncService.method.status.output, server.sync.status],
      ['SyncService/Delta', SyncService.method.delta.input, SyncService.method.delta.output, server.sync.delta],
      ['SyncService/Push', SyncService.method.push.input, SyncService.method.push.output, server.sync.push],
      ['CatalogService/GetProducts', CatalogService.method.getProducts.input, CatalogService.method.getProducts.output, server.catalog.getProducts],
    ];
    const call = calls.find(([name]) => path.endsWith(`.${name}`));
    if (call === undefined) return undefined;
    if (call[0] === 'SyncService/Push') pushes.push(sub);
    return { status: 200, body: toJson(call[2], (await call[3](fromJson(call[1], body as JsonValue) as never)) as never) };
  };
  const tab = world.tab();
  const signIn = async (sub: string): Promise<void> => {
    let at = world.navigations.length;
    await tab.signIn();
    for (; at < world.navigations.length; at++) await tab.completeSignIn(world.idp.authorize(world.navigations[at]!, sub));
  };
  await signIn(SUB_A);
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' as const });
  const sync = createBrowserSync({ session: tab, window: new EventTarget(), document, peers: null });
  running.push(sync);
  await vi.waitFor(() => expect(sync.engine.state.value.lastSyncedAt).not.toBeNull());
  return { world, tab, sync, servers, pushes, signIn };
}

const write = (sync: BrowserSync): Promise<unknown> => sync.engine.write((store) => store.writeFacet(KEY, { note: 'mine' }));

/** A's sign-in ends at the servers, then A writes. */
async function endedWithAnEdit(s: Setup): Promise<void> {
  s.world.t += 5 * MIN;
  s.world.idp.notBefore.set(SUB_A, Math.floor(s.world.t / 1000));
  s.world.coord.ended.add(`${SUB_A} ${s.world.idp.browser!.authTime}`);
  await write(s.sync);
  await s.sync.engine.trigger('manual');
  await vi.waitFor(() => expect(s.tab.status.value).toBe('reauth-required'));
}

describe('an edit waiting while its sign-in ends', () => {
  it('stays on the device, readable, and goes out after the next sign-in of the same person', async () => {
    const s = await setup();
    await endedWithAnEdit(s);
    expect(s.pushes).toEqual([]);
    expect(s.sync.engine.state.value.pending).toBe(1);
    await s.signIn(SUB_A);
    expect(s.tab.status.value).toBe('signed-in');
    await vi.waitFor(() => expect(s.servers.get(SUB_A)!.facets.get(KEY)?.payload).toContain('mine'), 5_000);
    await vi.waitFor(() => expect(s.sync.engine.state.value.pending).toBe(0));
    expect(new Set(s.pushes)).toEqual(new Set([SUB_A]));
    expect(await s.sync.engine.read((store) => store.listFacets())).toHaveLength(1);
  }, 20_000);

  it('never goes out as somebody else who signs in on the device, and still goes out when its own person is back', async () => {
    const s = await setup();
    await endedWithAnEdit(s);
    s.world.idp.browser = undefined;
    await s.signIn(SUB_B);
    await s.sync.engine.trigger('manual');
    expect(s.tab.sub()).toBe(SUB_B);
    expect(s.sync.engine.state.value.pending).toBe(0);
    expect(s.pushes).toEqual([]);
    expect(s.servers.get(SUB_B)!.facets.size).toBe(0);
    s.world.idp.browser = undefined;
    s.world.t += MIN;
    await s.signIn(SUB_A);
    await vi.waitFor(() => expect(s.servers.get(SUB_A)!.facets.get(KEY)?.payload).toContain('mine'), 5_000);
    expect(new Set(s.pushes)).toEqual(new Set([SUB_A]));
    expect(s.servers.get(SUB_B)!.facets.size).toBe(0);
  }, 20_000);
});

describe('a sign-in the coordinator cannot check', () => {
  it('leaves the app usable from its store, not called out of reach, and sends the edit once it can', async () => {
    const s = await setup();
    s.world.coord.unconfirmed = true;
    await write(s.sync);
    await s.sync.engine.trigger('manual');
    await s.sync.engine.trigger('manual');
    expect(s.tab.status.value).toBe('unconfirmed');
    const { phase, reachability, pending } = s.sync.engine.state.value;
    expect({ phase, reachability, pending }).toEqual({ phase: 'idle', reachability: 'reachable', pending: 1 });
    expect(await s.sync.engine.read((store) => store.listFacets())).toHaveLength(1);
    s.world.coord.unconfirmed = false;
    s.world.t += MIN;
    await s.sync.engine.trigger('retry');
    expect(s.tab.status.value).toBe('signed-in');
    expect(s.servers.get(SUB_A)!.facets.get(KEY)?.payload).toContain('mine');
  }, 20_000);
});
