// SC-MOBILE-PREFS PR-4 (A6) on the local full stack: a device that kept a theme, a case look and photo picks before the
// account kept them (an earlier build) signs in for the first time on this build. After its first complete Delta it
// pushes them once, at the floor version 2026-11-21T00:00:00.000000Z#0000000000#<device>, to the real coordinator, and
// removes the pick record once the push is answered. As user C, whom no other stack spec writes for.
import { randomUUID } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import { guardedTest as test } from '../fixtures';
import type { E2eHooks } from '../../src/auth/e2eHooks';
import type { SyncHooks } from '../../src/sync/e2eHooks';
import { loginDevice } from '../stack/src/device.js';
import { readStackState, stackClient, type StackClient } from '../stack/src/client.js';
import type { StackUser } from '../stack/src/issuer.js';
import type { StackState } from '../stack/src/stack.js';

declare global {
  interface Window {
    __fcAuth?: E2eHooks;
    __fcSync?: SyncHooks;
  }
}

const MEDIA = 'https://images.figurecollecting.com/d';
const FLOOR = '2026-11-21T00:00:00.000000Z#0000000000#';

let state: StackState;
let stack: StackClient;
let USER_C: StackUser;

test.beforeAll(() => {
  const found = readStackState();
  if (found === undefined) throw new Error('no stack state file: run through playwright.stack.config.ts');
  state = found;
  stack = stackClient(state.controlUrl);
  USER_C = state.users[2]!;
});

test.beforeEach(async ({ context }, testInfo) => {
  test.skip(!testInfo.project.name.endsWith('fold8-cover'), 'one device is enough: the account is shared by every project');
  await context.addInitScript(() => localStorage.setItem('onboarding_complete', '1'));
  await stack.edge.clearFaults();
  await stack.issuer.configure({ accessTokenTtlSeconds: 600, offlineAccess: true });
});

const authStatus = (page: Page) => page.evaluate(() => window.__fcAuth?.status() ?? 'loading').catch(() => 'navigating');

/** What a fresh device of user C reads from the feed: each key's latest event. */
async function accountHolds(): Promise<Map<string, { version: string; payload: string }>> {
  const device = await loginDevice({
    origin: state.origin,
    authorizationEndpoint: state.issuer.authorizationEndpoint,
    tokenEndpoint: state.issuer.tokenEndpoint,
    clientId: state.issuer.clientId,
    loginHint: USER_C.email,
  });
  expect((await device.enrol('legacy-push reader')).status).toBe(201);
  const held = new Map<string, { version: string; payload: string }>();
  let cursor = '';
  for (let i = 0; i < 50; i++) {
    const res = await device.connect('coordinator.v1.SyncService', 'Delta', { cursor, limit: 1000 });
    const body = res.body as { events?: { facetKey: string; version: string; payload?: string }[]; nextCursor?: string; hasMore?: boolean };
    for (const e of body.events ?? []) held.set(e.facetKey, { version: e.version, payload: e.payload ?? '' });
    if (body.hasMore !== true) break;
    cursor = body.nextCursor ?? '';
  }
  return held;
}

test('a first sign-in on this build pushes the kept theme, look and picks once, at the floor version', async ({ page }) => {
  test.setTimeout(180_000);
  const before = await accountHolds();
  const [h1, h2] = [randomUUID(), randomUUID()];
  const picks = { [h1]: `${MEDIA}/${'a'.repeat(64)}`, [h2]: `https://elsewhere.example/d/${'b'.repeat(64)}` };
  // what an earlier build kept on the device, written once (an init script runs again on every load)
  await page.addInitScript(
    ([sub, kept]) => {
      if (sessionStorage.getItem('legacy-seeded') !== null) return;
      sessionStorage.setItem('legacy-seeded', '1');
      localStorage.setItem('fc-theme', 'light');
      localStorage.setItem('fc-case-prefs', JSON.stringify({ showEstimated: true }));
      localStorage.setItem(`fc-photo-choices-v1:${sub}`, kept);
    },
    [USER_C.sub, JSON.stringify(picks)] as const,
  );
  await stack.issuer.loginAs(USER_C.sub);
  await page.goto('/');
  await page.waitForFunction(() => window.__fcAuth !== undefined && window.__fcSync !== undefined, undefined, { timeout: 30_000 });
  await expect.poll(() => authStatus(page), { timeout: 30_000 }).toMatch(/^(signed-in|signed-out|reauth-required)$/);
  if ((await authStatus(page)) !== 'signed-in') {
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect.poll(() => authStatus(page), { timeout: 30_000 }).toBe('signed-in');
  }

  // the pick record goes once its push is answered
  await expect
    .poll(() => page.evaluate((sub) => localStorage.getItem(`fc-photo-choices-v1:${sub}`), USER_C.sub), { timeout: 60_000, message: 'the pick record is removed after the push' })
    .toBeNull();

  const after = await accountHolds();
  const pick = after.get(`photo/${h1}/pick`);
  expect(pick?.version.startsWith(FLOOR), 'the pick went at the floor version').toBe(true);
  expect(JSON.parse(pick!.payload).derivative_id).toBe('a'.repeat(64));
  expect(after.has(`photo/${h2}/pick`), 'an address on a foreign base names no pick').toBe(false);
  for (const key of ['pref/theme', 'pref/case']) {
    // an account that held the key already keeps its own value (the floor push was STALE)
    if (before.has(key)) expect(after.get(key)!.version, key).toBe(before.get(key)!.version);
    else expect(after.get(key)?.version.startsWith(FLOOR), `${key} went at the floor version`).toBe(true);
  }
  if (!before.has('pref/theme')) expect(JSON.parse(after.get('pref/theme')!.payload).theme).toBe('light');
  if (!before.has('pref/case')) expect(JSON.parse(after.get('pref/case')!.payload).show_estimated).toBe(true);

  // once: a reload with a pick an older tab kept since pushes nothing more
  await page.evaluate((sub) => localStorage.setItem(`fc-photo-choices-v1:${sub}`, JSON.stringify({ [crypto.randomUUID()]: `https://images.figurecollecting.com/d/${'c'.repeat(64)}` })), USER_C.sub);
  await page.evaluate(() => window.__fcSync!.syncNow());
  const outbox = await page.evaluate(() => window.__fcSync!.outbox());
  expect(outbox.filter((e) => e.state === 'PENDING' || e.state === 'IN_FLIGHT')).toEqual([]);
  expect([...(await accountHolds()).keys()].filter((k) => k.startsWith('photo/')).sort()).toEqual([...after.keys()].filter((k) => k.startsWith('photo/')).sort());
});
