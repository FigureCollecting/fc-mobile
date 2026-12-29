// TAP-FIRST: the Photos sheet's whole photos two at a time, and none begun while a tapped one is on its way, with the app's own
// worker in a real browser. The picture server holds every photo but the figure's first until the test lets it go.
import { test, expect } from './fixtures';
import { openPhotos, pictureServer, tapAt } from './photoSizes';

test.use({ hasTouch: true, isMobile: true, serviceWorkers: 'allow' });

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'runs in the chromium project');
});

const PHOTO = { width: 600, height: 800 };

for (const [name, size] of [['the cover viewer', { width: 444, height: 701 }], ['the pane', { width: 870, height: 657 }]] as const) {
  test(`whole photos come two at a time, and one tapped goes before those not begun: ${name}`, async ({ page, context }) => {
    await page.setViewportSize(size);
    // the nine photos, in their order: a b c 0 1 2 3 4 5
    const server = await pictureServer(context, PHOTO, false);
    server.hold = /^[^a]$/;
    const { tiles, picture } = await openPhotos(page, PHOTO, 9);
    await expect(tiles.first()).toHaveAttribute('data-state', 'loaded');
    await expect.poll(() => server.asked).toEqual(['a', 'b', 'c']);

    await tiles.nth(5).evaluate((e) => e.scrollIntoView({ inline: 'center', block: 'nearest' }));
    await tapAt(page, tiles.nth(5));
    await expect.poll(() => server.asked, 'the tapped photo, once for its tile and the large picture').toEqual(['a', 'b', 'c', '2']);

    server.releaseOne('b');
    server.releaseOne('c');
    await expect(tiles.nth(1)).toHaveAttribute('data-state', 'loaded');
    await expect(tiles.nth(2)).toHaveAttribute('data-state', 'loaded');
    await page.waitForTimeout(500);
    expect(server.asked, 'none begun beside it').toEqual(['a', 'b', 'c', '2']);

    server.releaseOne('2');
    await expect(picture).toHaveAttribute('src', /\/2{64}$/);
    await expect.poll(() => picture.evaluate((i) => (i as HTMLImageElement).naturalWidth)).toBe(PHOTO.width);
    await expect.poll(() => server.asked.length, 'two more once it stands').toBe(6);

    server.release();
    for (const tile of await tiles.all()) await expect(tile).toHaveAttribute('data-state', 'loaded');
    expect([...server.asked].sort(), 'each asked for once').toEqual(['0', '1', '2', '3', '4', '5', 'a', 'b', 'c']);
  });
}
