// ZOOM-23X: one rule for every photo in the full-screen viewer, with the real PhotoSwipe: how far one step and the furthest zoom go,
// measured against the picture as it stands whole. Before, a 4000x3000 photo went to 23 and 45 times that, a 3:4 one to 3.4 and 6.8.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PhotoSwipe from 'photoswipe';
import { fitSlideToPicture, VIEWER_ZOOM, zoomToFace, type ZoomSlide } from '../FigureViewer';

let pswp: PhotoSwipe | undefined;
beforeEach(() => void vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(false));
afterEach(() => {
  pswp?.destroy();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The slide of a photo of this size, its file loaded, in the room the viewer has on a Fold8 cover (352 px wide). */
function zoomOf(width: number, height: number, density = 2.8125, room = { x: 352, y: 701 }) {
  vi.stubGlobal('devicePixelRatio', density);
  pswp = new PhotoSwipe({ dataSource: [{ src: 'https://x.test/a', width: 600, height: 800 }], index: 0, showHideAnimationType: 'none', getViewportSizeFn: () => room, ...VIEWER_ZOOM });
  pswp.on('loadComplete', ({ content, slide }) => fitSlideToPicture(content, slide));
  pswp.init();
  const img = pswp.currSlide!.content.element as HTMLImageElement;
  Object.defineProperty(img, 'naturalWidth', { value: width });
  Object.defineProperty(img, 'naturalHeight', { value: height });
  img.dispatchEvent(new Event('load'));
  const { zoomLevels, width: laidOut, currZoomLevel } = pswp.currSlide!;
  expect(currZoomLevel).toBe(zoomLevels.fit);
  return { whole: laidOut * zoomLevels.fit, step: zoomLevels.secondary / zoomLevels.fit, most: zoomLevels.max / zoomLevels.fit, deepest: laidOut * zoomLevels.max };
}

describe('the viewer\'s zoom', () => {
  it.each([[3000, 4000], [4000, 3000], [6400, 4267], [4000, 6400], [450, 600], [1500, 1125]])('a photo of %ix%i: one step 2.5 times the whole picture, the furthest 6.8 times', (width, height) => {
    const { whole, step, most } = zoomOf(width, height);
    expect(whole).toBeCloseTo(352, 0);
    expect(step).toBeCloseTo(2.5, 5);
    expect(most).toBeCloseTo(6.8, 5);
  });

  it('a small old picture, fewer pixels than its room: one step still zooms it, and no further than 4 CSS px for each of its own, as before', () => {
    const { whole, step, deepest } = zoomOf(300, 200);
    // never drawn larger than it is until a finger asks
    expect(whole).toBe(300);
    expect(step).toBeCloseTo(2.5, 5);
    expect(deepest).toBeCloseTo(4 * 300, 1);
    expect(zoomOf(400, 300).deepest).toBeCloseTo(4 * 400, 1);
  });

  it('a photo with more pixels than that shows goes on to its own pixels at the screen\'s density', () => {
    const { step, deepest } = zoomOf(9000, 12000);
    expect(step).toBeCloseTo(2.5, 5);
    expect(deepest).toBeCloseTo(9000 / 2.8125, 1);
    expect(zoomOf(4000, 3000, 1).deepest).toBeCloseTo(4000, 1);
  });

  it('so does one shown from a small copy: its own pixels count, not the copy\'s', () => {
    vi.stubGlobal('devicePixelRatio', 2.8125);
    const photo = { url: 'https://x.test/a', width: 9000, height: 12000 };
    pswp = new PhotoSwipe({ dataSource: [{ src: 'https://x.test/a/512', width: 600, height: 800, photo }], index: 0, showHideAnimationType: 'none', getViewportSizeFn: () => ({ x: 352, y: 701 }), ...VIEWER_ZOOM });
    pswp.init();
    expect(600 * pswp.currSlide!.zoomLevels.max).toBeCloseTo(9000 / 2.8125, 1);
  });

  it.each([480, 639])('a large 3:4 photo goes 6.8 times in a window of %i px too, as the others do', (window) => {
    const { most } = zoomOf(3000, 4000, 2.8125, { x: window - 92, y: 1000 });
    expect(most).toBeCloseTo(6.8, 5);
    expect(zoomOf(4000, 3000, 2.8125, { x: window - 92, y: 1000 }).most).toBeCloseTo(6.8, 5);
  });

  // the Info sheet still rising moves the room between the slide's layout and its picture's arrival
  it.each([['the same', 122.6875, 122.6875], ['a hair more', 122.6875, 122.68753051757812], ['a hair less', 122.68753051757812, 122.6875], ['48 px more', 122.6875, 170.6875], ['48 px less', 170.6875, 122.6875]])(
    'the first tap on the zoom control zooms in, the room below measured %s once the picture is there',
    (_, atLayout, atLoad) => {
      let bottom = atLayout;
      pswp = new PhotoSwipe({ dataSource: [{ src: 'https://x.test/a', width: 600, height: 800 }], index: 0, showHideAnimationType: 'none', getViewportSizeFn: () => ({ x: 352, y: 520 }), paddingFn: () => ({ top: 0, left: 0, right: 0, bottom }), ...VIEWER_ZOOM });
      pswp.on('loadComplete', ({ content, slide }) => fitSlideToPicture(content, slide));
      pswp.init();
      bottom = atLoad;
      const slide = pswp.currSlide!;
      const img = slide.content.element as HTMLImageElement;
      Object.defineProperty(img, 'naturalWidth', { value: 3000 });
      Object.defineProperty(img, 'naturalHeight', { value: 4000 });
      img.dispatchEvent(new Event('load'));
      const whole = slide.currZoomLevel;
      zoomToFace(slide as unknown as ZoomSlide, false);
      expect(slide.currZoomLevel / whole).toBeCloseTo(2.5, 5);
    },
  );
});
