import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_SUB, seedSignedIn, stubOffMachine } from './signedIn';

/**
 * FCINV-MOBILE: Profile's account rows open the sign-in server's own pages in this tab, and the onboarding's Create
 * Account explains that accounts are by invitation instead of starting a sign-in that has no sign-up. Every request
 * that would leave the machine is answered by a stub (e2e/signedIn.ts), so the sign-in server is never reached.
 */

const IDP = 'https://login.figurecollecting.com';
// Both rows go through a sign-in, then to their page: fc's own password flow, or the user settings' Credentials tab
// (e2e/login-host.spec.ts follows both all the way).
const AUTHORIZE = `${IDP}/application/o/authorize/`;
type Row = 'Change Password' | 'Two-Factor Authentication';

/** The row leaves for the authorize address, in this tab, carrying nothing of the page it was pressed on. */
async function pressRow(page: Page, row: Row, offMachine: string[]): Promise<void> {
  offMachine.length = 0;
  await page.getByRole('button', { name: row, exact: true }).click();
  await page.waitForURL((url) => url.href.startsWith(AUTHORIZE));
  expect(offMachine).toEqual([page.url()]);
  const asked = new URL(page.url());
  expect([...asked.searchParams.keys()].sort()).toEqual([
    'client_id', 'code_challenge', 'code_challenge_method', 'max_age', 'nonce', 'redirect_uri', 'response_type', 'scope', 'state',
  ]);
  // this seeded device has no enrolled key: its sign-in must be a recent one
  expect(asked.searchParams.get('max_age')).toBe('300');
  expect(asked.searchParams.get('redirect_uri')).toMatch(/^http:\/\/localhost:\d+\/callback$/);
  expect(asked.hash).toBe('');
  expect(asked.href).not.toMatch(/evil|page-sessions/);
}
/** Long enough for a late read (a microtask, a timer) to have moved the rows if anything could. */
const SETTLE_MS = 1500;

test('Profile: Change Password and Two-Factor each start a sign-in, in this tab', async ({ page, context }) => {
  const offMachine = await stubOffMachine(context);
  await seedSignedIn(page);
  await page.goto('/profile');
  await expect(page.getByText(`Account ${E2E_SUB.slice(0, 8)}`)).toBeVisible({ timeout: 15_000 });

  await expect(page.getByRole('button', { name: 'Two-Factor Authentication', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Change Password', exact: true })).toBeVisible();
  // The sign-in server's settings flow changes the name only, so the email row waits for a later unit.
  await expect(page.getByText(/change email/i)).toHaveCount(0);
  expect(offMachine, 'nothing left the machine before a row was chosen').toEqual([]);

  const pages = context.pages().length;
  await pressRow(page, 'Change Password', offMachine);
  await page.goBack();
  await pressRow(page, 'Two-Factor Authentication', offMachine);
  expect(context.pages()).toHaveLength(pages);
});

test('Profile: a hostile ?idp=, settings hash or stored host cannot move the account rows, even once settled', async ({ page, context }) => {
  const offMachine = await stubOffMachine(context);
  await seedSignedIn(page);
  await page.evaluate(() => {
    for (const store of [localStorage, sessionStorage]) {
      for (const key of ['fc.idp', 'idp', 'VITE_OIDC_ORIGIN']) store.setItem(key, 'https://evil.example');
    }
    window.name = 'https://evil.example';
  });
  const evilTab = encodeURIComponent(JSON.stringify({ page: 'page-sessions', next: 'https://evil.example/' }));
  await page.goto(`/profile?idp=https%253A%252F%252Fevil.example&next=%2F%5Cevil.example%2F#/settings;${evilTab}`);
  await expect(page.getByText(`Account ${E2E_SUB.slice(0, 8)}`)).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(SETTLE_MS);
  await expect(page.locator('a.profile__item')).toHaveCount(0);
  expect(offMachine).toEqual([]);

  // The app's hostile query and hash must not ride along.
  await pressRow(page, 'Change Password', offMachine);
  await page.goBack();
  await expect(page.getByText(`Account ${E2E_SUB.slice(0, 8)}`)).toBeVisible({ timeout: 15_000 });
  await pressRow(page, 'Two-Factor Authentication', offMachine);
});

test('Onboarding: Create Account says accounts are by invitation, starts nothing, and keeps Sign In', async ({ page, context }) => {
  const offMachine = await stubOffMachine(context);
  await page.goto('/');
  await page.getByRole('tab', { name: 'Page 4' }).click();
  const create = page.getByRole('button', { name: 'Create Account', exact: true });
  await expect(create).toBeVisible();
  await create.click();
  await expect(create).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#onboarding-invite')).toHaveText(
    'Accounts are by invitation. If you have an invitation link, open it to create your account.',
  );
  await expect(page.locator('#onboarding-invite')).toHaveAttribute('role', 'status');
  // Text in the DOM is not enough: the note must be seen (a display:none or off-screen note passes toHaveText).
  await expect(page.locator('#onboarding-invite')).toBeVisible();
  await expect(page.locator('#onboarding-invite')).toBeInViewport({ ratio: 0.99 });
  await expect(page.getByRole('button', { name: 'Sign In', exact: true })).toBeInViewport({ ratio: 0.99 });
  await page.waitForTimeout(500);
  // toBeVisible counts opacity 0 as visible and reads no colour: the note and its ancestors must be painted, in a
  // colour that is not transparent.
  const paint = await page.locator('#onboarding-invite').evaluate((el) => {
    let opacity = 1;
    for (let n: Element | null = el; n; n = n.parentElement) opacity *= Number(getComputedStyle(n).opacity);
    const color = getComputedStyle(el).color;
    const channels = color.match(/[\d.]+%?/g) ?? [];
    // Alpha is the last number of rgba(...) or the one after "/" in the space-separated forms; otherwise opaque.
    const last = color.startsWith('rgba(') || color.includes('/') ? channels[channels.length - 1]! : '1';
    const alpha = last.endsWith('%') ? Number(last.slice(0, -1)) / 100 : Number(last);
    return { opacity, color, alpha };
  });
  expect(paint.opacity, JSON.stringify(paint)).toBeGreaterThan(0.9);
  expect(paint.alpha, JSON.stringify(paint)).toBeGreaterThan(0.9);
  expect(new URL(page.url()).pathname).toBe('/');
  expect(await page.evaluate(() => localStorage.getItem('onboarding_complete'))).toBeNull();
  expect(offMachine).toEqual([]);
});
