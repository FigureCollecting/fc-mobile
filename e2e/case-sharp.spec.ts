import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { CASE_VIEWPORTS, FOLD8_DPR } from './caseViewports';
import { touchFingers } from './touch';
import { centreOf, depth, hat } from './navControls';
import { goToFirstFigure } from './goTo';
import { DEPTH_FULL_PX } from '../src/components/display/caseDepth';
import { JOG_FULL_PX } from '../src/components/display/casePose';
import { FIGURE_TEXEL_MAX } from '../src/components/display/caseCull';
import { CAST_BUDGET_VIEWPORTS, SCENE_CEILING_VIEWPORTS } from '../src/components/display/caseBudget';

/**
 * SHARP-2 (Ross 11-24): close up the figures are drawn at up to FIGURE_TEXEL_MAX px per mm, the rest of the scene at 1 or
 * under, on a full wall, as the browser composites it: under the scene's ceiling, and steady while the view moves (no
 * figure in it drawn softer, then sharper, and none with its picture gone).
 */

const SIZES = [
  { name: 'pc', width: 1280, height: 800, dpr: 1 },
  { name: 'fold8-open', ...CASE_VIEWPORTS.find((v) => v.name === 'fold8-open')!, dpr: FOLD8_DPR },
];

interface Seen {
  t: number;
  z: number;
  room: number;
  figures: { key: string; k: number; picture: boolean }[];
}

/** The composited layers' element px of the scene and of its figures, from the compositor (CDP LayerTree). */
async function sceneLayers(page: Page) {
  interface L {
    backendNodeId?: number;
    width: number;
    height: number;
    drawsContent: boolean;
  }
  const cdp = await page.context().newCDPSession(page);
  try {
    const tree = new Promise<L[]>((resolve) => {
      cdp.on('LayerTree.layerTreeDidChange', (e: { layers?: L[] }) => {
        if (e.layers) resolve(e.layers);
      });
    });
    await cdp.send('LayerTree.enable');
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const layers = (await tree).filter((l) => l.drawsContent && l.backendNodeId !== undefined);
    const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
    const { nodeIds } = await cdp.send('DOM.pushNodesByBackendIdsToFrontend', { backendNodeIds: layers.map((l) => l.backendNodeId!) });
    const area = async (selector: string) => {
      const of = new Set((await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector })).nodeIds);
      return layers.reduce((sum, l, i) => sum + (of.has(nodeIds[i]) ? l.width * l.height : 0), 0);
    };
    return { scene: await area('.cabinet-scene, .cabinet-scene *'), figures: await area('.cab-figure, .cab-figure *, .cab-plate') };
  } finally {
    await cdp.detach();
  }
}

for (const size of SIZES) {
  test.describe(size.name, () => {
    test.use({ serviceWorkers: 'block', hasTouch: true, isMobile: size.dpr > 1, deviceScaleFactor: size.dpr, viewport: { width: size.width, height: size.height } });

    test(`SHARP-2 ${size.name}: on a full wall the close figures are drawn past 1 px per mm, the scene is not, all of it under the ceiling; walked sideways none flickers`, async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== 'chromium', 'runs in the chromium project');
      test.setTimeout(120_000);
      await page.addInitScript(() => {
        localStorage.setItem('onboarding_complete', '1');
        localStorage.setItem('fc-fixture-mode', 'on');
        localStorage.setItem('fc-case-prefs', JSON.stringify({ clearanceMm: 0, pattern: 'ikea-klingsbo+ikea-detolf+open-steel-rack' }));
      });
      await page.goto('/?layout=case&fx=170');
      await page.waitForSelector('button.cab-figure');
      await expect(page.locator('#pre-splash')).toHaveCount(0, { timeout: 30_000 });
      await page.waitForFunction(() => Array.from(document.querySelectorAll<HTMLElement>('button.cab-figure')).every((b) => b.dataset.grounded === '1'));
      const scene = page.locator('.cabinet-scene');
      const attr = async (name: string) => Number(await scene.getAttribute(name));
      const z = async () => (JSON.parse((await scene.getAttribute('data-camera'))!) as { z: number }).z;
      const opening = { room: await attr('data-px-per-mm'), figures: await attr('data-figure-px-per-mm') };
      expect(opening.figures, 'at the opening the figures are drawn as the scene is').toBe(opening.room);

      // level with a shelf, then the rail, until the eye asks the figures at their finest, and its lift
      await goToFirstFigure(page);
      const f = await touchFingers(page);
      const rail = await centreOf(depth(page));
      await f.down(1, rail.x, rail.y);
      await f.to(1, rail.x, rail.y - DEPTH_FULL_PX * 0.8, 6);
      await expect.poll(() => attr('data-figure-px-per-mm'), { intervals: [50], timeout: 30_000 }).toBeGreaterThanOrEqual(FIGURE_TEXEL_MAX / 2 ** 0.5 - 1e-9);
      await f.up(1);
      await page.waitForTimeout(800);
      const near = await page.locator('button.cab-figure').evaluateAll((bs) => bs.map((b) => Number((b as HTMLElement).style.getPropertyValue('--s'))));
      const layers = await sceneLayers(page);
      const viewport = size.width * size.height;
      const castPx = await page.locator('.cab-cast').evaluateAll((els) => els.reduce((n, e) => n + (e as HTMLElement).offsetWidth * (e as HTMLElement).offsetHeight, 0));
      console.log(
        `sharp-2 ${size.name} ${JSON.stringify({ z: Math.round(await z()), room: await attr('data-px-per-mm'), mesh: await attr('data-mesh-px-per-mm'), sharpest: Math.max(...near), past1: near.filter((k) => k > 1).length, drawn: near.length, sceneViewports: +(layers.scene / viewport).toFixed(3), figureViewports: +(layers.figures / viewport).toFixed(3), castViewports: +(castPx / viewport).toFixed(3) })}`,
      );
      expect(await attr('data-px-per-mm'), 'the scene').toBeLessThanOrEqual(1);
      expect(await attr('data-mesh-px-per-mm'), 'its mesh shelves').toBeLessThanOrEqual(1);
      expect(Math.max(...near), 'the sharpest figure').toBeGreaterThan(1);
      expect(Math.max(...near)).toBeLessThanOrEqual(FIGURE_TEXEL_MAX);
      expect(layers.scene / viewport, 'the scene\'s composited layers').toBeLessThanOrEqual(SCENE_CEILING_VIEWPORTS);
      expect(castPx / viewport).toBeLessThanOrEqual(CAST_BUDGET_VIEWPORTS);

      // the hat held to the side: every frame, each figure in the frame, its px per mm and whether its picture is there
      await page.evaluate(() => {
        const w = window as unknown as { __seen: Seen[]; __stop: boolean };
        w.__seen = [];
        const host = document.querySelector<HTMLElement>('.cabinet-scene')!;
        const root = document.querySelector<HTMLElement>('.cabinet-scene__root')!;
        const frame = document.querySelector('.cabinet-scene__frame')!.getBoundingClientRect();
        const on = (t: number) => {
          const figures = Array.from(host.querySelectorAll<HTMLElement>('button.cab-figure')).flatMap((b) => {
            const r = b.getBoundingClientRect();
            const [x, y] = [(r.left + r.right) / 2, (r.top + r.bottom) / 2];
            if (x < frame.left || x > frame.right || y < frame.top || y > frame.bottom) return [];
            return [{ key: b.dataset.world!, k: Number(b.style.getPropertyValue('--s')), picture: Array.from(b.querySelectorAll('img')).every((i) => i.complete && i.naturalWidth > 0) }];
          });
          w.__seen.push({ t, z: JSON.parse(host.dataset.camera!).z, room: Number(root.style.getPropertyValue('--s')), figures });
          if (!w.__stop) requestAnimationFrame(on);
        };
        requestAnimationFrame(on);
      });
      const h = await centreOf(hat(page));
      const x0 = (JSON.parse((await scene.getAttribute('data-camera'))!) as { x: number }).x;
      await f.down(2, h.x, h.y);
      await f.to(2, h.x + JOG_FULL_PX * 0.7, h.y, 6);
      await expect.poll(async () => (JSON.parse((await scene.getAttribute('data-camera'))!) as { x: number }).x, { intervals: [50], timeout: 30_000 }).toBeGreaterThan(x0 + 1200);
      const seen = await page.evaluate(() => {
        const w = window as unknown as { __seen: Seen[]; __stop: boolean };
        w.__stop = true;
        return w.__seen;
      });
      await f.up(2);
      const tracks = new Map<string, number[]>();
      let gone = 0;
      for (const s of seen) {
        for (const g of s.figures) {
          if (!g.picture) gone++;
          const track = tracks.get(g.key) ?? [];
          if (track.at(-1) !== g.k) track.push(g.k);
          tracks.set(g.key, track);
        }
      }
      const gaps = seen.slice(1).map((s, i) => s.t - seen[i].t).sort((a, b) => a - b);
      const dips = [...tracks.values()].filter((ks) => ks.some((k, i) => i > 0 && i < ks.length - 1 && k < ks[i - 1] && ks[i + 1] > k));
      const changes = [...tracks.values()].reduce((n, ks) => n + ks.length - 1, 0);
      console.log(`sharp-2 ${size.name} sideways: frames=${seen.length} figures=${tracks.size} changes=${changes} dips=${dips.length} median=${gaps[gaps.length >> 1]?.toFixed(1)} ms longest=${gaps.at(-1)?.toFixed(1)} ms`);
      expect(tracks.size).toBeGreaterThan(5);
      expect(gone, 'a figure in the frame without its picture').toBe(0);
      expect(dips, 'figures drawn softer, then sharper again').toEqual([]);
      expect(new Set(seen.map((s) => s.room)).size, 'the room\'s px per mm stays').toBe(1);
    });
  });
}
