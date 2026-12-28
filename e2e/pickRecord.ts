// What came of a tap on a photo's tile: whether it reached the page and on what, whether a tile was marked, and the large
// picture's address over time. A failure prints it, so a tap that changes nothing says where it was lost.
import type { Locator, Page } from '@playwright/test';
import { expect } from './fixtures';

type Recorded = Window & { pickRecord?: string[] };

/** Before the page is opened. */
export async function recordPicks(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const log: string[] = ((window as Recorded).pickRecord = []);
    const say = (what: string) => log.push(`${Math.round(performance.now())} ms ${what}`);
    const nameOf = (el: Element) => `${el.tagName.toLowerCase()} "${el.getAttribute('aria-label') ?? el.getAttribute('class') ?? ''}"`;
    for (const type of ['touchstart', 'touchend', 'touchcancel', 'click']) {
      addEventListener(type, (e) => e.target instanceof Element && say(`${type} on ${nameOf(e.target.closest('button') ?? e.target)}`), { capture: true, passive: true });
    }
    const large = '.pswp__img, .zoomable__img';
    new MutationObserver((changes) => {
      for (const { target, attributeName, addedNodes } of changes) {
        if (attributeName === 'aria-pressed') say(`${nameOf(target as Element)} aria-pressed ${(target as Element).getAttribute('aria-pressed')}`);
        const pictures = attributeName === 'src' ? [target] : [...addedNodes].flatMap((n) => (n instanceof Element ? [n, ...n.querySelectorAll(large)] : []));
        for (const p of pictures) if (p instanceof HTMLImageElement && p.matches(large)) say(`large picture ${p.getAttribute('src')}`);
      }
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-pressed', 'src'] });
  });
}

/** The large picture is this photo; else the failure carries the last of the record. */
export async function expectPicked(page: Page, picture: Locator, url: string): Promise<void> {
  try {
    await expect(picture).toHaveAttribute('src', url);
  } catch (error) {
    const record = await page.evaluate(() => (window as Recorded).pickRecord ?? []);
    throw new Error(`${(error as Error).message}\nWhat the page saw (e2e/pickRecord.ts):\n  ${record.slice(-40).join('\n  ')}`, { cause: error });
  }
}
