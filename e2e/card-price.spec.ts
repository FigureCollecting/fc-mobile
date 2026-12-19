import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { CASE_VIEWPORTS } from './caseViewports';

/**
 * HL-APP: the lowest price on the cards, from the ?fxprice=1 fixtures (invented prices; Madoka Kaname's runs out an hour after
 * the page opens). A price that goes with the page open moves nothing: no tile, no name; and while it stands, each amount is
 * whole, inside its tile and clear of the name, with long names and with large text too.
 */

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'runs in the chromium project');
});

const SIZES = [...CASE_VIEWPORTS.filter((v) => ['android', 'fold8-cover', 'fold8-open'].includes(v.name)), { name: 'desktop', width: 1440, height: 900 }];
const LONG_NAME = 'Hatsune Miku: Deep Sea Girl, the Tenth Anniversary Reissue with the Illuminated Base';

async function open(page: Page, size: { width: number; height: number }, query: string) {
  await page.addInitScript(() => {
    localStorage.setItem('onboarding_complete', '1');
    localStorage.setItem('fc-fixture-mode', 'on');
  });
  await page.clock.install({ time: new Date('2026-12-19T18:00:00Z') });
  await page.setViewportSize(size);
  await page.goto(`/?layout=rows&fxprice=1&${query}`);
  await page.waitForSelector('.jrows__price');
  await page.evaluate(() => document.fonts.ready);
}

/** Where each tile and each name in it stands, by the tile's place in the list. */
const boxes = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.jrows__item')].map((tile) => ({
      index: tile.dataset['index'],
      boxes: [tile, ...tile.querySelectorAll('.jrows__plate-name, .jrows__plate-mfr, .jrows__caption-name, .jrows__caption-mfr')].map((e) => {
        const b = e.getBoundingClientRect();
        return [b.x, b.y, b.width, b.height].map((n) => Math.round(n * 10) / 10);
      }),
    })),
  );

/** What is wrong with the prices as drawn: an amount on two lines, one past its tile, or one over the name. */
const faults = (page: Page) =>
  page.evaluate(() => {
    const out: string[] = [];
    for (const tile of document.querySelectorAll<HTMLElement>('.jrows__item')) {
      const t = tile.getBoundingClientRect();
      const name = tile.querySelector('.jrows__plate-name, .jrows__caption-name')?.getBoundingClientRect();
      for (const part of tile.querySelectorAll<HTMLElement>('.jrows__price > span')) {
        const b = part.getBoundingClientRect();
        const at = `${tile.dataset['index']} "${part.textContent}" in ${Math.round(t.width)} x ${Math.round(t.height)}`;
        if (part.getClientRects().length !== 1) out.push(`${at}: on ${part.getClientRects().length} lines`);
        if (b.left < t.left - 0.5 || b.right > t.right + 0.5 || b.top < t.top - 0.5 || b.bottom > t.bottom + 0.5) out.push(`${at}: leaves its tile`);
        if (name !== undefined && b.bottom > name.top + 1) out.push(`${at}: over the name`);
      }
    }
    return out;
  });

const VARIANTS = [
  { name: 'captions', query: 'fx=2&labels=1', long: false, large: false },
  { name: 'plates', query: 'fx=2&fxbranch=silhouette', long: false, large: false },
  { name: 'plates with long names', query: 'fx=2&fxbranch=silhouette', long: true, large: false },
  { name: 'plates with long names in large text', query: 'fx=2&fxbranch=silhouette', long: true, large: true },
];

for (const size of SIZES) {
  for (const v of VARIANTS) {
    test(`${size.name}, ${v.name}: the prices are whole and clear of the names, and one that runs out moves nothing`, async ({ page }) => {
      await open(page, size, v.query);
      await page.evaluate(
        ([long, large]) => {
          if (large) document.documentElement.style.fontSize = '24px';
          if (long) for (const n of document.querySelectorAll('.jrows__plate-name')) n.textContent = long as string;
        },
        [v.long ? LONG_NAME : '', v.large] as const,
      );
      expect(await faults(page)).toEqual([]);
      const before = await boxes(page);
      const shown = await page.locator('.jrows__price', { hasText: '$42.50' }).count();
      expect(shown).toBeGreaterThan(0);
      await page.clock.fastForward('01:00:01');
      await expect(page.locator('.jrows__price', { hasText: '$42.50' })).toHaveCount(0);
      await expect(page.locator('.jrows__price', { hasText: '$85.33' }).first()).toBeVisible();
      expect(await boxes(page)).toEqual(before);
    });
  }
}

test('Refine sorts by price with no price last both ways, filters by a price band, says what it hides, and Clear puts it back', async ({ page }) => {
  await open(page, { width: 443, height: 558 }, 'labels=1');
  const names = () => page.locator('.jrows__item .jrows__caption-name').allTextContents();
  await page.getByRole('button', { name: 'Refine' }).click();
  const sort = page.getByRole('group', { name: 'Sort' });
  await sort.getByRole('button', { name: 'Price' }).click();
  const low = ['Madoka Kaname', 'Rem', 'Spike Spiegel', 'Hatsune Miku: Deep Sea Girl', 'Dark Angel Olivia'];
  const none = ['Nendoroid Hatsune Miku', 'Ryuko Matoi'];
  await expect.poll(names).toEqual([...low, ...none]);
  await sort.getByRole('button', { name: 'Sort ascending' }).click();
  await expect.poll(names).toEqual([...[...low].reverse(), ...none]);

  await page.getByRole('tab', { name: 'Price' }).click();
  await page.getByRole('button', { name: /^\$50 to \$100/ }).click();
  await expect.poll(names).toEqual(['Rem']);
  await expect(page.getByText('2 figures without a price are hidden.')).toBeVisible();
  await page.getByRole('button', { name: 'Clear' }).click();
  await expect.poll(names).toHaveLength(7);
});

test('the case view draws no price', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('onboarding_complete', '1');
    localStorage.setItem('fc-fixture-mode', 'on');
  });
  await page.goto('/?layout=case&fxprice=1&labels=1');
  await page.waitForSelector('button.cab-figure');
  await expect(page.locator('.cabinet-scene')).not.toContainText('$');
});
