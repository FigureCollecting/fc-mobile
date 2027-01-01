import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { signoffPath, signoffShot } from './signoffShots';

/**
 * LOAD-BOLT (Ross 12-27: "a small lightning bolt that fills from outline"): beside the collection's title while its pictures
 * load, the fixtures' share given by ?fxloadbar=pictures:<done>:<total>. No element of the page moves by a pixel when it comes
 * or goes, a tap on it reaches what lies under it, and a title too long for both is cut for it, never a button covered.
 * Sign-off PNGs land in test-results/signoff/<project>/loadbolt-*.png.
 */

test.use({ serviceWorkers: 'block' });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('onboarding_complete', '1');
    localStorage.setItem('fc-fixture-mode', 'on');
  });
});

const HALF = 'pictures:310:620';
async function ready(page: Page, query = '') {
  await page.goto(`/?layout=case${query}`);
  await page.waitForSelector('button.cab-figure');
  await expect(page.locator('#pre-splash')).toHaveCount(0, { timeout: 15_000 });
  await page.waitForTimeout(500);
}
/** The switch turned in place (no reload), as a load starts and ends. */
const setLoad = (page: Page, load: string | null) =>
  page.evaluate((to) => {
    const url = new URL(location.href);
    if (to === null) url.searchParams.delete('fxloadbar');
    else url.searchParams.set('fxloadbar', to);
    history.replaceState(history.state, '', url);
  }, load);
/** Where everything on the page stands, but the bolt itself. */
const boxes = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('body *')]
      .filter((e) => e.closest('.picture-bolt, .picture-bolt-said') === null && !['STYLE', 'SCRIPT'].includes(e.tagName) && e.getClientRects().length > 0)
      .map((e) => {
        const b = e.getBoundingClientRect();
        return `${e.tagName}.${e.getAttribute('class') ?? ''} ${[b.x, b.y, b.width, b.height].map((n) => n.toFixed(2)).join(' ')}`;
      }),
  );
const bolt = (page: Page) => page.locator('.picture-bolt');
const rect = async (page: Page, selector: string) => (await page.locator(selector).first().boundingBox())!;

test('LOAD-BOLT: beside the title, moving nothing, taking no tap', async ({ page }, testInfo) => {
  await ready(page);
  // the title and its glyph take the row's free space with the bolt or without: their box is the row's, not the text's
  const before = await boxes(page);
  await setLoad(page, HALF);
  await expect(bolt(page)).toBeVisible();
  await page.waitForTimeout(400);
  await signoffShot(page, testInfo, 'loadbolt-half');
  expect(await boxes(page)).toEqual(before);

  const at = await rect(page, '.picture-bolt');
  const header = await rect(page, '.slim-header');
  const title = await rect(page, '.slim-header__context span');
  const actions = await rect(page, '.slim-header__actions');
  expect(at.width).toBeCloseTo(21, 0);
  expect(at.height).toBeCloseTo(24.5, 0);
  expect(at.x - (title.x + title.width)).toBeCloseTo(10, 0);
  expect(at.y).toBeGreaterThanOrEqual(header.y);
  expect(at.y + at.height).toBeLessThanOrEqual(header.y + header.height);
  expect(at.x + at.width).toBeLessThanOrEqual(actions.x);
  const under = await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest('.picture-bolt') === null, [at.x + at.width / 2, at.y + at.height / 2]);
  expect(under, 'a tap there reaches what lies under it').toBe(true);

  await setLoad(page, null);
  await expect(bolt(page)).toHaveCount(0);
  expect(await boxes(page)).toEqual(before);
});

test('LOAD-BOLT: a title too long for both is cut for it; no button is covered or moved', async ({ page }, testInfo) => {
  await ready(page);
  await page.evaluate(() => {
    document.querySelector('.slim-header__context span')!.firstChild!.textContent = 'Collection, with a name far longer than any screen here has the room for, however wide it is, and then some more of it, and more again, to the very end of the row (1,500';
  });
  const buttons = await rect(page, '.slim-header__actions');
  await setLoad(page, HALF);
  await expect(bolt(page)).toBeVisible();
  await page.waitForTimeout(400);
  await signoffShot(page, testInfo, 'loadbolt-long-title');
  const at = await rect(page, '.picture-bolt');
  const title = await rect(page, '.slim-header__context');
  expect(await rect(page, '.slim-header__actions')).toEqual(buttons);
  expect(at.width).toBeCloseTo(21, 0);
  expect(at.x + at.width).toBeLessThanOrEqual(buttons.x);
  expect(title.x + title.width).toBeLessThanOrEqual(at.x);
});

test('LOAD-BOLT: in the light theme, at least 3:1 against the bar', async ({ page }, testInfo) => {
  await ready(page, `&fxloadbar=${HALF}`);
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
  await page.waitForTimeout(400);
  await signoffShot(page, testInfo, 'loadbolt-light');
  const contrast = await page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    const light = (name: string) => {
      // the build writes #ffffff as #fff
      const hex = root.getPropertyValue(name).trim().slice(1).replace(/^(.)(.)(.)$/, '$1$1$2$2$3$3');
      const [r, g, b] = [0, 2, 4].map((i) => {
        const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const [a, b] = [light('--loading-bolt'), light('--surface-primary')].sort((x, y) => y - x);
    return (a! + 0.05) / (b! + 0.05);
  });
  expect(contrast).toBeGreaterThanOrEqual(3);
});

/** The faintest moment of the 1.6 s pulse, and the opacity then. */
const FAINTEST_MS = 800;
const FAINTEST = 0.2;
/** The pulse put at `ms` (held there if asked), the phase then set if one is given; what the drawing shows and runs after. */
const pulseAt = (page: Page, ms: number, to: { hold?: boolean; phase?: string } = {}) =>
  page.evaluate(([ms, to]) => {
    const drawing = document.querySelector<HTMLElement>('.picture-bolt__drawing')!;
    const named = (name: string) => drawing.getAnimations().find((a) => (a as CSSAnimation).animationName === name);
    const pulse = named('picture-bolt-pulse')!;
    if (to.hold === true) pulse.pause();
    pulse.currentTime = ms;
    const whole = document.querySelector('.picture-bolt__whole')!;
    // what is seen: the full bolt, as far as it is faded in, over the drawing
    const opacity = () => 1 - (1 - Number(getComputedStyle(drawing).opacity)) * (1 - Number(getComputedStyle(whole).opacity));
    const before = opacity();
    if (to.phase === undefined) return { before, after: before, rise: [] as number[], pulse: pulse.playState, flash: false };
    drawing.parentElement!.dataset['phase'] = to.phase;
    const after = opacity();
    // the full bolt's fading in, walked through by hand: no frame of a busy machine is waited for
    const [rising] = whole.getAnimations();
    rising?.pause();
    const rise = rising === undefined ? [] : [0, 30, 60, 90, 120, 149.9].map((t) => {
      rising.currentTime = t;
      return opacity();
    });
    return { before, after, rise, pulse: named('picture-bolt-pulse')!.playState, flash: document.querySelector('.picture-bolt__flash')!.getAnimations().length === 1 };
  }, [ms, to] as const);

for (const theme of ['dark', 'light']) {
  test(`BOLT-PULSE: the whole bolt goes from full to faint and back, ${theme} theme`, async ({ page }, testInfo) => {
    await ready(page, `&fxloadbar=${HALF}`);
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
    // the theme's own colour change is over
    await page.waitForTimeout(400);
    const shot = (name: string) => page.screenshot({ path: signoffPath(testInfo.project.outputDir, testInfo.project.name, name), scale: 'device' });
    expect((await pulseAt(page, 0, { hold: true })).before).toBeCloseTo(1, 2);
    await shot(`loadbolt-pulse-full-${theme}`);
    expect((await pulseAt(page, FAINTEST_MS, { hold: true })).before).toBeCloseTo(FAINTEST, 2);
    await shot(`loadbolt-pulse-faint-${theme}`);
    expect((await pulseAt(page, 1600, { hold: true })).before).toBeCloseTo(1, 2);
  });
}

test('BOLT-PULSE: only the opacity moves, on the whole drawing and nowhere in it', async ({ page }) => {
  await ready(page, `&fxloadbar=${HALF}`);
  const running = await page.evaluate(() =>
    document.querySelector('.picture-bolt')!.getAnimations({ subtree: true }).map((a) => {
      const effect = a.effect as KeyframeEffect;
      const properties = new Set(effect.getKeyframes().flatMap((k) => Object.keys(k)));
      for (const own of ['offset', 'computedOffset', 'easing', 'composite']) properties.delete(own);
      return { on: effect.target!.getAttribute('class'), properties: [...properties], ms: effect.getComputedTiming().duration, state: a.playState };
    }),
  );
  expect(running).toEqual([{ on: 'picture-bolt__drawing', properties: ['opacity'], ms: 1600, state: 'running' }]);
});

for (const at of [400, FAINTEST_MS, 1100]) {
  test(`BOLT-PULSE: when all is in ${at} ms into the pulse, it rises to full brightness from there, then flashes`, async ({ page }) => {
    await ready(page, `&fxloadbar=${HALF}`);
    const seen = await pulseAt(page, at, { hold: true, phase: 'complete' });
    expect(seen.before, 'faint').toBeLessThan(0.9);
    expect(seen.after, 'no jump').toBeCloseTo(seen.before, 1);
    expect(seen.rise[0]).toBeCloseTo(seen.before, 2);
    expect(seen.rise).toEqual([...seen.rise].sort((a, b) => a - b));
    expect(seen.rise.at(-1)).toBeCloseTo(1, 1);
    expect(seen.flash).toBe(true);
  });
}

test('BOLT-PULSE: at the end, too, no filter is animated: with an opacity it crashed WebKit', async ({ page }) => {
  await ready(page, `&fxloadbar=${HALF}`);
  const moved = await page.evaluate(() => {
    const bolt = document.querySelector<HTMLElement>('.picture-bolt')!;
    bolt.dataset['phase'] = 'complete';
    const own = ['offset', 'computedOffset', 'easing', 'composite'];
    return bolt.getAnimations({ subtree: true }).map((a) => {
      const effect = a.effect as KeyframeEffect;
      const properties = new Set(effect.getKeyframes().flatMap((k) => Object.keys(k)).filter((p) => !own.includes(p)));
      return `${effect.target!.getAttribute('class')}: ${[...properties].join(' ')}`;
    });
  });
  expect(moved.sort()).toEqual([
    'picture-bolt: opacity',
    'picture-bolt__drawing: opacity',
    'picture-bolt__flash: opacity',
    'picture-bolt__whole: opacity',
  ]);
});

test('BOLT-PULSE: the flash brightens the whole bolt, and is not seen before the end', async ({ page }, testInfo) => {
  await ready(page, `&fxloadbar=${HALF}`);
  const flash = await page.evaluate(() => {
    const copy = document.querySelector<SVGElement>('.picture-bolt__flash')!;
    const shown = () => Number(getComputedStyle(copy).opacity);
    const loading = shown();
    // the end held before its fade, the full bolt in, the flash walked through by hand
    document.querySelector<HTMLElement>('.picture-bolt')!.dataset['phase'] = 'complete';
    for (const a of document.querySelector('.picture-bolt')!.getAnimations({ subtree: true })) a.pause();
    document.querySelector('.picture-bolt__whole')!.getAnimations()[0]!.finish();
    const [running] = copy.getAnimations();
    return [loading, ...[0, 150, 375, 599.9].map((t) => {
      running!.currentTime = t;
      return shown();
    }), ((running!.currentTime = 375), shown())];
  });
  expect(flash.map((n) => Math.round(n * 100) / 100)).toEqual([0, 0, 0, 1, 0, 1]);
  await page.screenshot({ path: signoffPath(testInfo.project.outputDir, testInfo.project.name, 'loadbolt-flash'), scale: 'device' });
});

for (const phase of ['partial', 'failed', 'stopped']) {
  test(`BOLT-PULSE: a load that ends as ${phase} fades from where the pulse is`, async ({ page }) => {
    await ready(page, `&fxloadbar=${HALF}`);
    const seen = await pulseAt(page, FAINTEST_MS, { phase });
    expect(seen.before).toBeCloseTo(FAINTEST, 2);
    expect(seen.after).toBeCloseTo(FAINTEST, 1);
    expect(seen.pulse).toBe('paused');
    expect(seen.flash).toBe(false);
  });
}

test('BOLT-PULSE: with reduced motion it stands still at full opacity', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await ready(page, `&fxloadbar=${HALF}`);
  const still = await page.evaluate(() => {
    const bolt = document.querySelector('.picture-bolt')!;
    return { running: bolt.getAnimations({ subtree: true }).length, opacity: getComputedStyle(bolt.querySelector('.picture-bolt__drawing')!).opacity };
  });
  expect(still).toEqual({ running: 0, opacity: '1' });
});
