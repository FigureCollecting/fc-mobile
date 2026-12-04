import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { CASE_VIEWPORTS, FOLD8_DPR } from './caseViewports';
import { goToFirstFigure } from './goTo';
import { decodePng } from './paintCheck';
import { CAST_BUDGET_VIEWPORTS } from '../src/components/display/caseBudget';

/**
 * NAV-SHADE cast (Ross 11-24): each case figure's silhouette shadow, behind it and on the surface it stands on, as the
 * browser draws it: it darkens the picture, it has its own figure's shape, a figure whose photo is refused casts none, and
 * on a full wall the figures are drawn as sharp as without it.
 */

test.use({ serviceWorkers: 'block', hasTouch: true, isMobile: true, deviceScaleFactor: FOLD8_DPR });

const COVER = CASE_VIEWPORTS.find((v) => v.name === 'fold8-cover')!;
const OPEN = CASE_VIEWPORTS.find((v) => v.name === 'fold8-open')!;

test.beforeEach(async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'runs in the chromium project');
  await page.addInitScript(() => {
    localStorage.setItem('onboarding_complete', '1');
    localStorage.setItem('fc-fixture-mode', 'on');
    localStorage.setItem('fc-case-prefs', JSON.stringify({ clearanceMm: 0, pattern: 'ikea-klingsbo+ikea-detolf+open-steel-rack' }));
  });
});

async function openCase(page: Page, size: { width: number; height: number }, query: string) {
  await page.setViewportSize(size);
  await page.goto(`/?layout=case${query}`);
  await page.waitForSelector('button.cab-figure');
  await expect(page.locator('#pre-splash')).toHaveCount(0, { timeout: 30_000 });
  await page.waitForFunction(() => Array.from(document.querySelectorAll<HTMLElement>('button.cab-figure')).every((b) => b.dataset.grounded === '1'));
  await page.waitForTimeout(800);
}

/** Each surface's shadow elements: its kind, how many figures' shadows it holds, their bitmaps. */
const castElements = (page: Page) =>
  page.locator('.cab-cast').evaluateAll((els) =>
    els.map((e) => ({ kind: e.classList.contains('cab-cast--back') ? 'back' : 'floor', urls: Array.from((e as HTMLElement).style.backgroundImage.matchAll(/url\("([^"]+)"\)/g), (m) => m[1]) })),
  );

test('the shadows darken the picture behind and under the figures, and never lighten it', async ({ page }) => {
  await openCase(page, COVER, '&fx=20');
  const els = await castElements(page);
  expect(els.filter((e) => e.kind === 'back').length).toBeGreaterThan(0);
  expect(els.filter((e) => e.kind === 'floor').length).toBeGreaterThan(0);
  const clip = (await page.locator('.cabinet-scene__frame').boundingBox())!;
  const on = decodePng(await page.screenshot({ clip }));
  await page.locator('.cab-cast').evaluateAll((all) => all.forEach((e) => ((e as HTMLElement).style.visibility = 'hidden')));
  await page.waitForTimeout(300);
  const off = decodePng(await page.screenshot({ clip }));
  let darker = 0;
  let lighter = 0;
  for (let i = 0; i < on.data.length; i += 4) {
    const d = on.data[i] + on.data[i + 1] + on.data[i + 2] - off.data[i] - off.data[i + 1] - off.data[i + 2];
    if (d < -12) darker++;
    if (d > 12) lighter++;
  }
  const px = on.width * on.height;
  console.log(`case-cast darker=${((100 * darker) / px).toFixed(2)} % lighter=${((100 * lighter) / px).toFixed(3)} % of the frame`);
  expect(darker / px, 'share of the frame the shadows darken').toBeGreaterThan(0.01);
  expect(lighter / px, 'share of the frame they lighten').toBeLessThan(0.0005);
});

test('each figure\'s back shadow has its own picture\'s shape', async ({ page }) => {
  await openCase(page, COVER, '&fx=3');
  // the bitmap's alpha against every fixture picture's own, at the bitmap's size: the likest is a figure's, and each is like one
  const rows = await page.evaluate(async () => {
    const load = async (src: string) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      return img;
    };
    const ROWS = 32;
    const PAD = 5;
    const alpha = (img: HTMLImageElement, w: number, h: number, pad: number) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d')!;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, pad, pad, w - 2 * pad, h - 2 * pad);
      const d = ctx.getImageData(0, 0, w, h).data;
      return Array.from({ length: w * h }, (_, i) => d[4 * i + 3] > 110);
    };
    const pictures = new Map<string, HTMLImageElement>();
    for (const i of Array.from(document.querySelectorAll<HTMLImageElement>('img.cab-figure__art--cutout'))) pictures.set(i.src, await load(i.src));
    const casts = new Set<string>();
    for (const e of Array.from(document.querySelectorAll<HTMLElement>('.cab-cast--back'))) for (const m of e.style.backgroundImage.matchAll(/url\("([^"]+)"\)/g)) casts.add(m[1]);
    const out: { best: number; next: number; of: string }[] = [];
    for (const url of casts) {
      const cast = await load(url);
      const a = alpha(cast, cast.naturalWidth, cast.naturalHeight, 0);
      const like = Array.from(pictures, ([src, img]) => {
        // the picture's aspect, on 32 rows (a column either way: the mask it was read into rounds its own)
        const w = cast.naturalWidth;
        if (Math.abs(Math.round((ROWS * img.naturalWidth) / img.naturalHeight) + 2 * PAD - w) > 1) return { src, iou: 0 };
        const b = alpha(img, w, ROWS + 2 * PAD, PAD);
        let both = 0;
        let either = 0;
        a.forEach((on, i) => {
          if (on && b[i]) both++;
          if (on || b[i]) either++;
        });
        return { src, iou: both / either };
      }).sort((x, y) => y.iou - x.iou);
      out.push({ best: like[0].iou, next: like[1]?.iou ?? 0, of: like[0].src.split('/').pop()! });
    }
    return out;
  });
  console.log(`case-cast shapes ${JSON.stringify(rows)}`);
  expect(rows.length).toBeGreaterThan(2);
  for (const r of rows) {
    expect(r.best, `the shadow of ${r.of}`).toBeGreaterThan(0.75);
    expect(r.best, `${r.of}, not another figure's`).toBeGreaterThan(r.next);
  }
  expect(new Set(rows.map((r) => r.of)).size, 'one shadow per picture').toBe(rows.length);
});

test('a masked figure whose photo is refused casts nothing, its mask read all the same; the others cast', async ({ page }) => {
  const PATH = '&fxbranch=masked&fx=3&fxuniq=1';
  const requests = new Map<string, number>();
  page.on('request', (r) => requests.set(r.url(), (requests.get(r.url()) ?? 0) + 1));
  await openCase(page, COVER, `${PATH}&cast=0`);
  const without = new Map(requests);
  requests.clear();
  await openCase(page, COVER, PATH);
  const count = async () => (await castElements(page)).filter((e) => e.kind === 'floor').reduce((n, e) => n + e.urls.length, 0);
  const all = await count();
  expect(all).toBeGreaterThan(3);
  const photos = await page.locator('.cab-figure__art--masked').evaluateAll((els) => els.map((e) => new URL((e as HTMLElement).dataset.imageUrl!, location.href).href));
  // every photo asked for by its own CSS and by the shadow's question: one fetch answers both
  const fetched = photos.map((u) => [without.get(u) ?? 0, requests.get(u) ?? 0]);
  console.log(`case-cast requests per photo, without the shadows and with ${JSON.stringify(fetched)}`);
  for (const [off, on] of fetched) expect(on, 'requests for one photo, no more than without the shadows').toBeLessThanOrEqual(off);
  const refused = new Set(photos);
  await page.route(
    (url) => refused.has(url.href),
    (route) => route.abort('failed'),
  );
  await openCase(page, COVER, PATH);
  expect(await page.locator('.cab-figure__art--masked').count(), 'the masks still read').toBe(photos.length);
  expect(await count(), 'shadows cast with every photo refused').toBe(0);
});

test('masked photos that fail at first (a weak link) are drawn with their shadows once the link is back, each asked for once more', async ({ page }) => {
  test.setTimeout(60_000);
  const PATH = '&fxbranch=masked&fx=3&fxuniq=1';
  const floors = async () => (await castElements(page)).filter((e) => e.kind === 'floor').reduce((n, e) => n + e.urls.length, 0);
  await openCase(page, COVER, PATH);
  const clip = (await page.locator('.cabinet-scene__frame').boundingBox())!;
  const all = await floors();
  expect(all).toBeGreaterThan(3);
  const good = decodePng(await page.screenshot({ clip }));
  const photos = new Set(await page.locator('.cab-figure__art--masked').evaluateAll((els) => els.map((e) => new URL((e as HTMLElement).dataset.imageUrl!, location.href).href)));
  let down = true;
  const asked = new Map<string, number>();
  await page.route(
    (url) => photos.has(url.href),
    (route) => {
      if (down) return route.abort('failed');
      asked.set(route.request().url(), (asked.get(route.request().url()) ?? 0) + 1);
      return route.continue();
    },
  );
  await openCase(page, COVER, PATH);
  expect(await floors(), 'shadows with no photo').toBe(0);
  down = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(floors, { message: 'the shadows once the photos are in' }).toBe(all);
  await page.waitForTimeout(500);
  // and the figures are seen too: the picture is the one a case whose photos loaded at once draws
  const late = decodePng(await page.screenshot({ clip }));
  let off = 0;
  for (let i = 0; i < good.data.length; i += 4) if (Math.abs(good.data[i] - late.data[i]) + Math.abs(good.data[i + 1] - late.data[i + 1]) + Math.abs(good.data[i + 2] - late.data[i + 2]) > 12) off++;
  console.log(`case-cast late photos: shadows ${all}, off the healthy picture ${((100 * off) / (good.width * good.height)).toFixed(3)} %, requests ${JSON.stringify([...asked.values()])}`);
  expect(off / (good.width * good.height), 'share of the frame unlike the case whose photos loaded at once').toBeLessThan(0.001);
  expect(asked.size).toBe(photos.size);
  for (const [url, n] of asked) expect(n, `requests for ${url}`).toBe(1);
});

/**
 * CASE-BACK-GLASS (Ross 11-24): the KLINGSBO's and the Detolf's glass back, seen close in and from below too. Chromium's 3D
 * sorting drops part of a face whose edge lies in another face's plane: flush with the posts and the base board, the tint was
 * gone from the KLINGSBO (0 % of its pane) and from all but the Detolf's upper part (28 %) in this view.
 */
test('the glass backs stay drawn close in, at the lowest shelf', async ({ page }) => {
  await openCase(page, COVER, '&fx=20');
  await goToFirstFigure(page);
  const frame = (await page.locator('.cabinet-scene__frame').boundingBox())!;
  for (let k = 0; k < 2; k++) {
    const at = { x: frame.x + frame.width * 0.25, y: frame.y + frame.height * 0.65 };
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(at.x, at.y - (frame.height * 0.3 * i) / 8);
    await page.mouse.up();
    await page.waitForTimeout(700);
  }
  const panes = page.locator('.cab-pane-fill');
  const shot = async () => decodePng(await page.screenshot());
  const on = await shot();
  const k = on.width / COVER.width;
  const shares: number[] = [];
  for (let i = 0; i < (await panes.count()); i++) {
    const r = await panes.nth(i).evaluate((e) => {
      const b = e.getBoundingClientRect();
      (e as HTMLElement).style.visibility = 'hidden';
      return { x0: b.left, x1: b.right, y0: b.top, y1: b.bottom };
    });
    await page.waitForTimeout(200);
    const off = await shot();
    await panes.nth(i).evaluate((e) => ((e as HTMLElement).style.visibility = ''));
    await page.waitForTimeout(200);
    const [x0, x1] = [Math.max(r.x0, frame.x), Math.min(r.x1, frame.x + frame.width)].map((v) => Math.round(v * k));
    const [y0, y1] = [Math.max(r.y0, frame.y), Math.min(r.y1, frame.y + frame.height)].map((v) => Math.round(v * k));
    if (x1 - x0 < 40 * k || y1 - y0 < 40 * k) continue;
    let tinted = 0;
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) {
        const o = (y * on.width + x) * 4;
        if (Math.abs(on.data[o] - off.data[o]) + Math.abs(on.data[o + 1] - off.data[o + 1]) + Math.abs(on.data[o + 2] - off.data[o + 2]) > 5) tinted++;
      }
    shares.push(Number((tinted / ((x1 - x0) * (y1 - y0))).toFixed(2)));
  }
  console.log(`case-cast glass backs, the share of each tinted (the rest is behind posts, boards and figures) ${JSON.stringify(shares)}`);
  expect(shares.length).toBeGreaterThan(1);
  for (const share of shares) expect(share).toBeGreaterThan(0.45);
});

for (const size of [COVER, OPEN]) {
  for (const branch of ['', '&fxonly=spike']) {
    test(`a full wall's figures are drawn at the same px per mm with the shadows as without: ${size.name}${branch}`, async ({ page }) => {
      test.setTimeout(180_000);
      const scales = () => page.locator('button.cab-figure').evaluateAll((bs) => bs.map((b) => `${(b as HTMLElement).dataset.figureId} ${(b as HTMLElement).style.getPropertyValue('--s')}`).sort());
      await openCase(page, size, `&fx=170&labels=1${branch}`);
      const casts = await page.locator('.cab-cast').count();
      const castPx = await page.locator('.cab-cast').evaluateAll((els) => els.reduce((n, e) => n + (e as HTMLElement).offsetWidth * (e as HTMLElement).offsetHeight, 0));
      const on = await scales();
      await openCase(page, size, `&fx=170&labels=1${branch}&cast=0`);
      expect(await page.locator('.cab-cast').count()).toBe(0);
      const off = await scales();
      console.log(`case-cast ${size.name}${branch} figures=${on.length} shadow elements=${casts} viewports=${(castPx / (size.width * size.height)).toFixed(3)}`);
      expect(casts, 'shadow elements').toBeGreaterThan(0);
      expect(castPx / (size.width * size.height), 'the shadows\' own budget').toBeLessThanOrEqual(CAST_BUDGET_VIEWPORTS);
      expect(on).toEqual(off);
    });
  }
}
