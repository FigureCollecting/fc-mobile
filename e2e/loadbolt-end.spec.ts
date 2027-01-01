import { test, expect } from './fixtures';

/**
 * BOLT-PULSE: the end of a load crashed the page in WebKit while the bolt's pulse (an animated opacity) and its flash (an
 * animated filter) ran on one element, once in some 1 to 20 ends. So the bolt goes through its end here 120 times, as 8 copies
 * of the app's own bolt side by side, each from another moment of the pulse. WebKit only; CI runs it in stack.yml, where WebKit is.
 */

test.use({ serviceWorkers: 'block' });

const COPIES = 8;
const ENDS = 15;

test('BOLT-PULSE: the page lives through the end of a load, 120 times', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'webkit', 'the crash was WebKit\'s: runs in the webkit project');
  test.setTimeout(90_000);
  let crashed = false;
  page.on('crash', () => { crashed = true; });
  await page.addInitScript(() => {
    localStorage.setItem('onboarding_complete', '1');
    localStorage.setItem('fc-fixture-mode', 'on');
  });
  await page.goto('/?layout=case&fxloadbar=pictures:310:620');
  await page.waitForSelector('button.cab-figure');
  await expect(page.locator('#pre-splash')).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator('.picture-bolt')).toBeVisible();

  const lived = await page
    .evaluate(async ([copies, ends]) => {
      const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
      const bolt = document.querySelector<HTMLElement>('.picture-bolt')!;
      const row = document.createElement('div');
      row.style.cssText = 'position: fixed; left: 8px; top: 80px; z-index: 1000; display: flex; gap: 12px';
      document.body.append(row);
      const all = Array.from({ length: copies! }, () => row.appendChild(bolt.cloneNode(true) as HTMLElement));
      let flashed = 0;
      await Promise.all(
        all.map(async (one, i) => {
          for (let n = 0; n < ends!; n++) {
            one.dataset['phase'] = 'loading';
            await wait(200 + ((i * ends! + n) * 137) % 800);
            one.dataset['phase'] = 'complete';
            if (one.getAnimations({ subtree: true }).length > 1) flashed++;
            await wait(1100); // PICTURES_BYE_MS
          }
        }),
      );
      return flashed;
    }, [COPIES, ENDS])
    .catch((e: unknown) => String(e));
  expect(crashed, 'the page crashed').toBe(false);
  expect(lived, 'every end was drawn').toBe(COPIES * ENDS);
});
