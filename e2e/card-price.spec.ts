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

async function open(page: Page, size: { width: number; height: number }, query: string, large = false) {
  await page.addInitScript(() => {
    localStorage.setItem('onboarding_complete', '1');
    localStorage.setItem('fc-fixture-mode', 'on');
  });
  // large text from the first frame, as a phone's text size setting gives it: the tiles measure their price as they draw
  if (large) {
    await page.addInitScript(() => {
      new MutationObserver((_, watch) => {
        if (document.documentElement === null) return;
        document.documentElement.style.fontSize = '24px';
        watch.disconnect();
      }).observe(document, { childList: true });
    });
  }
  await page.clock.install({ time: new Date('2026-12-19T18:00:00Z') });
  await page.setViewportSize(size);
  await page.goto(`/?layout=rows&fxprice=1&${query}`);
  await page.waitForSelector('.jrows__item');
  await page.evaluate(() => document.fonts.ready);
}

/** How many tiles speak a price with this amount in it (drawn or not). */
const spoken = (page: Page, amount: string) => page.locator('.jrows__item .sr-only', { hasText: amount }).count();

/**
 * What must stay put, by the tile's place in the list: the tile, its maker and its caption name whole, and a plate name's
 * bottom edge and width. A plate name's top is not held: in a plate too short for a long name and the price (large text),
 * the name gives up lines to the price, by design; `nameHeights` counts the plates where that happened.
 */
const boxes = (page: Page) =>
  page.evaluate(() => {
    const r = (n: number) => Math.round(n * 10) / 10;
    const box = (e: Element) => {
      const b = e.getBoundingClientRect();
      return [b.x, b.y, b.width, b.height].map(r);
    };
    return [...document.querySelectorAll<HTMLElement>('.jrows__item')].map((tile) => {
      const plateName = tile.querySelector('.jrows__plate-name')?.getBoundingClientRect();
      return {
        index: tile.dataset['index'],
        tile: box(tile),
        makers: [...tile.querySelectorAll('.jrows__plate-mfr, .jrows__caption-mfr')].map(box),
        captionNames: [...tile.querySelectorAll('.jrows__caption-name')].map(box),
        plateName: plateName === undefined ? null : [plateName.x, plateName.bottom, plateName.width].map(r),
        plateNameHeight: plateName === undefined ? null : r(plateName.height),
      };
    });
  });

const held = (list: Awaited<ReturnType<typeof boxes>>) => list.map(({ plateNameHeight: _h, ...rest }) => rest);

/** What is wrong with the prices as drawn: an amount on two lines, one past its tile, one over the name, one under a badge. */
const faults = (page: Page) =>
  page.evaluate(() => {
    const out: string[] = [];
    for (const tile of document.querySelectorAll<HTMLElement>('.jrows__item')) {
      const t = tile.getBoundingClientRect();
      const name = tile.querySelector('.jrows__plate-name, .jrows__caption-name')?.getBoundingClientRect();
      // B1 (challenger r1): the corner badges (count, Pending, Offline, "as of") that have an area
      const badges = [...tile.querySelectorAll('.jrows__corner > *')].map((e) => e.getBoundingClientRect()).filter((b) => b.width > 0.5 && b.height > 0.5);
      const line = tile.querySelector('.jrows__price');
      if (line !== null) {
        const b = line.getBoundingClientRect();
        if (b.left < t.left - 0.5 || b.right > t.right + 0.5) out.push(`${tile.dataset['index']} "${line.textContent}": the line leaves its tile`);
      }
      for (const part of tile.querySelectorAll<HTMLElement>('.jrows__price > span')) {
        const b = part.getBoundingClientRect();
        const at = `${tile.dataset['index']} "${part.textContent}" in ${Math.round(t.width)} x ${Math.round(t.height)}`;
        if (part.getClientRects().length !== 1) out.push(`${at}: on ${part.getClientRects().length} lines`);
        if (b.left < t.left - 0.5 || b.right > t.right + 0.5 || b.top < t.top - 0.5 || b.bottom > t.bottom + 0.5) out.push(`${at}: leaves its tile`);
        if (name !== undefined && b.bottom > name.top + 1) out.push(`${at}: over the name`);
        for (const c of badges) {
          if (Math.min(b.right, c.right) - Math.max(b.left, c.left) > 0.5 && Math.min(b.bottom, c.bottom) - Math.max(b.top, c.top) > 0.5) out.push(`${at}: under a corner badge`);
        }
      }
    }
    return out;
  });

const VARIANTS = [
  { name: 'captions', query: 'fx=2&labels=1', long: false, large: false },
  { name: 'plates', query: 'fx=2&fxbranch=silhouette', long: false, large: false },
  { name: 'plates with long names', query: 'fx=2&fxbranch=silhouette', long: true, large: false },
  { name: 'plates with long names in large text', query: 'fx=2&fxbranch=silhouette', long: true, large: true },
  // B1 (challenger r1): every badge (count, Pending, Offline, "as of"), on plates and on captions
  { name: 'plates with badges', query: 'fx=2&fxsync=1&fxbranch=silhouette', long: false, large: false },
  { name: 'plates with badges in large text', query: 'fx=2&fxsync=1&fxbranch=silhouette', long: false, large: true },
  { name: 'captions with badges', query: 'fx=2&fxsync=1&labels=1', long: false, large: false },
  { name: 'captions with badges in large text', query: 'fx=2&fxsync=1&labels=1', long: false, large: true },
];

for (const size of SIZES) {
  for (const v of VARIANTS) {
    test(`${size.name}, ${v.name}: the prices are whole and clear of the names, and one that runs out moves nothing`, async ({ page }) => {
      await open(page, size, v.query, v.large);
      if (v.long) await page.evaluate((long) => document.querySelectorAll('.jrows__plate-name').forEach((n) => (n.textContent = long)), LONG_NAME);
      expect(await faults(page)).toEqual([]);
      // a tile too narrow for a whole amount draws none and still speaks it; counted for the report
      const unfit = page.locator('.jrows__item[data-price-fit="no"]');
      for (const tile of await unfit.all()) await expect(tile.locator('.sr-only')).toContainText(/about [\d,.]+ US dollars/);
      const tiles = await page.locator('.jrows__item').count();
      test.info().annotations.push({ type: 'tiles without a drawn price', description: `${await unfit.count()} of ${tiles}` });
      // with badges in large text, every price on a narrow plate may be left undrawn (still spoken): nothing to wait for then
      const drawn = await page.locator('.jrows__price').count();
      test.info().annotations.push({ type: 'tiles with a drawn price', description: `${drawn} of ${tiles}` });
      if (!v.large) expect(drawn).toBeGreaterThan(0);
      const before = await boxes(page);
      // the fixtures' $42.50 runs out after an hour; whole dollars from $10, so it reads $43
      expect(await spoken(page, 'about 43 US dollars')).toBeGreaterThan(0);
      await page.clock.fastForward('01:00:01');
      await expect.poll(() => spoken(page, 'about 43 US dollars')).toBe(0);
      await expect(page.locator('.jrows__price', { hasText: '$43' })).toHaveCount(0);
      expect(await spoken(page, 'about 85 US dollars')).toBeGreaterThan(0);
      const after = await boxes(page);
      expect(held(after)).toEqual(held(before));
      const grew = after.filter((b, i) => b.plateNameHeight !== before[i]!.plateNameHeight).length;
      test.info().annotations.push({ type: 'plate names that took back lines', description: `${grew} of ${tiles}` });
      if (!v.long) expect(grew).toBe(0);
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

for (const scheme of ['dark', 'light'] as const) {
  test(`S4: the caption price reads at 4.5:1 or more even over a white picture: ${scheme} theme`, async ({ page }) => {
    // the theme as a member chooses it (src/stores/theme.ts keeps it under fc-theme; dark by default)
    await page.addInitScript((t) => localStorage.setItem('fc-theme', t), scheme);
    await open(page, { width: 443, height: 558 }, 'labels=1');
    await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
    const ratios = await page.evaluate(() => {
      const channels = (css: string) => (css.match(/[\d.]+/g) ?? []).map(Number);
      const linear = (c: number) => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      const luminance = ([r, g, b]: number[]) => 0.2126 * linear(r!) + 0.7152 * linear(g!) + 0.0722 * linear(b!);
      return [...document.querySelectorAll('.jrows__caption .jrows__price')].map((line) => {
        const style = getComputedStyle(line);
        const [r, g, b, a = 1] = channels(style.backgroundColor);
        // the backing laid over the worst picture: pure white
        const under = [r!, g!, b!].map((c) => c * a + 255 * (1 - a));
        const [lo, hi] = [luminance(under), luminance(channels(style.color))].sort((x, y) => x - y);
        return (hi! + 0.05) / (lo! + 0.05);
      });
    });
    expect(ratios.length).toBeGreaterThan(0);
    expect(Math.min(...ratios)).toBeGreaterThanOrEqual(4.5);
  });
}

test('the case view draws no price', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('onboarding_complete', '1');
    localStorage.setItem('fc-fixture-mode', 'on');
  });
  await page.goto('/?layout=case&fxprice=1&labels=1');
  await page.waitForSelector('button.cab-figure');
  await expect(page.locator('.cabinet-scene')).not.toContainText('$');
});
