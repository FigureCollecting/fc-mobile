import type { BrowserContext, Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_SUB, seedSignedIn, stubOffMachine } from './signedIn';

/**
 * LGMOB-2 U3b (U9t): signed in, with a coordinator answered by a route here, a failure in the app's own code is
 * drafted; in a build with error reports the sheet asks about it, "See what is sent" shows the request body, Send
 * sends exactly that body once and the report's number is shown; Settings > Privacy has the Always send switch.
 * .env.test leaves VITE_ERROR_REPORTS unset, so the --mode test build has none: no sheet, no switch, no Submit.
 * `VITE_ERROR_REPORTS=true npx playwright test e2e/error-reports-consent.spec.ts` builds with them. Run under the
 * shipped CSP (fixtures.ts fails the test on any violation): reports go to the same-origin /api. With SHOTS set to a
 * folder, the sheet, the see-what-is-sent view and the switch are saved there at 390 px.
 */
const BUILD_WITH_REPORTS = process.env['VITE_ERROR_REPORTS'] === 'true';
const SHOTS = process.env['SHOTS'];
const DEVICE = '0b9e1c52-0000-4000-8000-0000000000de';
const SHEET_TEXT = 'Something went wrong. Send us a report? It has nothing you typed.';
const SWITCH = 'Error reports: always send';

test.use({ viewport: { width: 390, height: 844 } });

/** The coordinator: enrolment answers, a Submit is recorded as sent and answered OK, anything else is unavailable. */
async function coordinator(context: BrowserContext): Promise<string[]> {
  const submits: string[] = [];
  await context.route('**/api/**', async (route: Route) => {
    const url = new URL(route.request().url());
    const json = (status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === '/api/auth/devices') return json(201, { deviceId: DEVICE, enrolledAt: '2026-12-15T00:00:00.000000Z' });
    if (url.pathname === '/api/coordinator.v1.ReportService/Submit') {
      submits.push(route.request().postData() ?? '');
      return json(200, {});
    }
    // offline-like: the sync and every other call are unreachable, which drafts nothing
    return json(503, { code: 'unavailable', message: 'e2e' });
  });
  return submits;
}

/** A TypeError whose stack runs through the app's own code (as e2e/error-reports.spec.ts makes it). */
async function failInAppCode(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const orig = EventTarget.prototype.addEventListener;
    const w = window as unknown as { __fcProbe?: Error };
    EventTarget.prototype.addEventListener = function (this: EventTarget, ...args: Parameters<typeof orig>) {
      if (w.__fcProbe === undefined && document.readyState !== 'loading') w.__fcProbe = new TypeError('Cannot read e2e probe');
      return orig.apply(this, args);
    };
  });
}

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

async function prefRows(page: Page): Promise<unknown[]> {
  return page.evaluate(
    () =>
      new Promise<unknown[]>((resolve, reject) => {
        const open = indexedDB.open('fc-mobile');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains('report_prefs')) return resolve([]);
          const req = db.transaction('report_prefs').objectStore('report_prefs').getAll();
          req.onsuccess = () => resolve(req.result as unknown[]);
          req.onerror = () => reject(req.error);
        };
      }),
  );
}

test('signed in: a failure is asked about; See what is sent shows the body Send then sends once; the number shows; the Settings switch', async ({ page, context }) => {
  test.setTimeout(90_000);
  await stubOffMachine(context);
  const submits = await coordinator(context);
  await failInAppCode(page);
  await seedSignedIn(page);
  await page.goto('/settings');
  await expect(page.getByRole('heading', { level: 3, name: 'About' })).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('#pre-splash')).toHaveCount(0, { timeout: 15_000 });
  await page.waitForFunction(() => (window as unknown as { __fcProbe?: Error }).__fcProbe !== undefined);
  await page.evaluate(() => {
    const err = (window as unknown as { __fcProbe: Error }).__fcProbe;
    window.dispatchEvent(new ErrorEvent('error', { error: err, message: err.message }));
  });

  if (!BUILD_WITH_REPORTS) {
    await page.waitForTimeout(2_000);
    await expect(page.getByText(SHEET_TEXT)).toHaveCount(0);
    await expect(page.getByRole('switch', { name: SWITCH })).toHaveCount(0);
    expect(submits).toEqual([]);
    return;
  }

  await expect(page.getByRole('group', { name: SHEET_TEXT })).toBeVisible({ timeout: 15_000 });
  // the same sheet, whose name becomes what the send came to
  const sheet = page.locator('.report-sheet');
  const always = sheet.getByRole('checkbox', { name: /Always send/ });
  await expect(always).not.toBeChecked();
  await expect(sheet.getByRole('button', { name: 'Send', exact: true })).toBeInViewport({ ratio: 1 });
  await expect(sheet.getByRole('button', { name: 'Not now' })).toBeInViewport({ ratio: 1 });
  await shot(page, 'report-sheet-390');
  expect(submits).toEqual([]);

  await sheet.getByRole('button', { name: 'See what is sent' }).click();
  const body = sheet.getByTestId('report-body');
  await expect(body).toBeVisible();
  const shown = (await body.textContent())!;
  const id = (JSON.parse(shown) as { report: { reportId: string } }).report.reportId;
  await expect(sheet.getByText(`Report number ${id}`)).toBeVisible();
  // wrapped by CSS, never wider than the sheet
  expect(await body.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await shot(page, 'report-see-what-is-sent-390');

  await sheet.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(sheet.getByText('Sent.', { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(sheet.getByText(`Report number ${id}`)).toBeVisible();
  expect(submits).toHaveLength(1);
  expect(submits[0] === shown).toBe(true);
  await shot(page, 'report-sent-390');
  await sheet.getByRole('button', { name: 'Done' }).click();
  await expect(sheet).toHaveCount(0);

  // the Send alone turned nothing on: the switch is off, and no row was written
  const sw = page.getByRole('switch', { name: SWITCH });
  await sw.scrollIntoViewIfNeeded();
  await expect(sw).toHaveAttribute('aria-checked', 'false');
  expect(await prefRows(page)).toEqual([]);
  await sw.click();
  await expect(sw).toHaveAttribute('aria-checked', 'true');
  await expect.poll(() => prefRows(page)).toEqual([expect.objectContaining({ sub: E2E_SUB, choice: 'always' })]);
  await page.getByText('When this is off, the app asks before it sends an error report.', { exact: false }).scrollIntoViewIfNeeded();
  await shot(page, 'report-settings-switch-390');
  expect(submits).toHaveLength(1);
});
