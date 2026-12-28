// IMG-S1-D: the app under its own worker with a picture server that has the photos' sizes (or has none), and the Photos sheet
// opened on it. The server is a context route, which sees what the worker asks; every picture is made up.
import type { BrowserContext, Locator, Page, Route } from '@playwright/test';
import { expect } from './fixtures';
import { madeUpPicture, scaled } from './madeUpPicture';
import { atRest } from './sheetRest';
import { touchTap } from './touch';

export interface Photo {
  width: number;
  height: number;
}

export interface PictureServer {
  /** What was asked of it, in order: a photo's letter, and `/<size>` for a size of it. */
  asked: string[];
  /** Whether it has the photos' sizes. */
  sizes: boolean;
  /** Whether the app's server says so (/features.json). */
  switchedOn: boolean;
  up: boolean;
  /** Held answers: a request it matches waits for `release`. */
  hold: RegExp | undefined;
  release: () => void;
}

const HEADERS = { 'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin', 'cache-control': 'public, max-age=31536000, immutable' };

/** The photo and size an address names: `c`, `c/512`. */
const nameOf = (url: string): string => new URL(url).pathname.replace(/^\/d\/(.)\1*/, '$1');

export async function pictureServer(context: BrowserContext, photo: Photo, switchedOn = true): Promise<PictureServer> {
  let held: (() => void)[] = [];
  const server: PictureServer = {
    asked: [],
    sizes: true,
    switchedOn,
    up: true,
    hold: undefined,
    release: () => {
      server.hold = undefined;
      for (const go of held) go();
      held = [];
    },
  };
  await context.route('**/features.json', (route) => (server.up ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ signOutEverywhere: false, pictureSizes: server.switchedOn }) }) : route.abort('internetdisconnected')));
  await context.route(/^https:\/\/images\.figurecollecting\.com\//, async (route: Route) => {
    if (!server.up) return route.abort('internetdisconnected');
    const name = nameOf(route.request().url());
    server.asked.push(name);
    if (server.hold?.test(name) === true) await new Promise<void>((go) => held.push(go));
    const size = /\/(\d+)$/.exec(name)?.[1];
    if (size !== undefined && !server.sizes) return route.fulfill({ status: 404, contentType: 'text/plain', body: 'no such size', headers: HEADERS });
    const { width, height } = size === undefined ? photo : scaled(photo, Number(size));
    await route.fulfill({ status: 200, contentType: 'image/png', body: madeUpPicture(width, height), headers: HEADERS });
  });
  return server;
}

export const tapAt = async (page: Page, l: Locator): Promise<void> => {
  const b = (await l.boundingBox())!;
  await touchTap(page, b.x + b.width / 2, b.y + b.height / 2);
};

export interface OpenPhotos {
  sheet: Locator;
  tiles: Locator;
  /** The large picture behind the sheet: the full-screen viewer's on a narrow screen, else the pane's. */
  picture: Locator;
}

/** The app under its worker, a figure open, its Photos sheet at the strip with `count` photos of this size. */
export async function openPhotos(page: Page, photo: Photo, count = 5): Promise<OpenPhotos> {
  await page.addInitScript(() => {
    localStorage.setItem('onboarding_complete', '1');
    localStorage.setItem('fc-fixture-mode', 'on');
  });
  await page.goto(`/?layout=case&fxphotos=1&fxphotocount=${count}&fxphotosize=${photo.width}x${photo.height}`);
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null, undefined, { timeout: 15_000 });
  await page.waitForSelector('button.cab-figure');
  await expect(page.locator('#pre-splash')).toHaveCount(0, { timeout: 15_000 });
  const frame = (await page.locator('.cabinet-scene').boundingBox())!;
  const figures = page.locator('button.cab-figure');
  let opened = false;
  for (let i = 0; i < (await figures.count()) && !opened; i++) {
    const b = await figures.nth(i).boundingBox();
    if (b && b.y >= frame.y && b.y + b.height <= frame.y + frame.height && b.x >= frame.x && b.x + b.width <= frame.x + frame.width) {
      await touchTap(page, b.x + b.width / 2, b.y + b.height / 2);
      opened = true;
    }
  }
  expect(opened, 'a figure the frame shows whole').toBe(true);
  const viewer = page.viewportSize()!.width < 640;
  if (viewer) await atRest(page.locator('.figure-viewer-sheet'));
  await tapAt(page, page.getByRole('button', { name: `${count} photos`, exact: true }));
  const sheet = page.getByRole('dialog', { name: 'Photos' });
  await atRest(sheet);
  return { sheet, tiles: sheet.getByRole('button', { name: /^Photo \d/ }), picture: page.locator(viewer ? '.pswp__item[aria-hidden="false"] img.pswp__img:not(.pswp__img--placeholder)' : '.detail-pane .zoomable img') };
}

/** The addresses the worker's cache of shown pictures holds, named as `asked` is. */
export const kept = async (page: Page): Promise<string[]> => (await page.evaluate(async () => (await (await caches.open('fc-derivatives-v2')).keys()).map((r) => r.url))).map(nameOf).sort();
