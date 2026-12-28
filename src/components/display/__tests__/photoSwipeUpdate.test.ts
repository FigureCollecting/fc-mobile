// IMG-S1-D: FigureViewer puts a photo's sharper file straight into PhotoSwipe's own <img> and its slide data. PhotoSwipe offers
// no way for that, so its version is exact in package.json, and this test runs the real library (FigureViewer.test.tsx has a
// stand-in). Red after an update: look at FigureViewer.tsx, the effect that sets `content.element.src`, and its
// imageSizeChange and loadError handlers; then run e2e/photos-sizes.spec.ts.
import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import PhotoSwipe from 'photoswipe';

let pswp: PhotoSwipe | undefined;
afterEach(() => {
  pswp?.destroy();
  vi.restoreAllMocks();
});

it('after a PhotoSwipe update: its <img> still takes another file with the zoom kept, and it still says how large the picture is drawn and that a file failed', () => {
  // jsdom loads nothing and calls every picture complete: here each is still on its way, as in a browser
  vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(false);
  const sized: [number, number][] = [];
  const failed = vi.fn();
  const dataSource = [{ src: 'https://x.test/512', width: 600, height: 800 }];
  pswp = new PhotoSwipe({ dataSource, index: 0, showHideAnimationType: 'none', initialZoomLevel: 'fit', secondaryZoomLevel: 2, maxZoomLevel: 4, getViewportSizeFn: () => ({ x: 300, y: 400 }) });
  pswp.on('imageSizeChange', ({ slide, width, height }) => void (slide === pswp!.currSlide && sized.push([width, height])));
  pswp.on('loadError', ({ slide }) => failed(slide === pswp!.currSlide));
  pswp.init();

  // drawn whole, and its size said
  const slide = pswp.currSlide!;
  const img = slide.content.element as HTMLImageElement;
  expect(img).toBeInstanceOf(HTMLImageElement);
  expect(sized.at(-1)).toEqual([300, 400]);
  img.dispatchEvent(new Event('load'));

  // zoomed: the new size said once the zoom ends
  slide.zoomTo(2, { x: 150, y: 200 }, false);
  expect(sized.at(-1)).toEqual([1200, 1600]);

  // another file in its <img>: the same slide, element, zoom and place, also once it has loaded
  const at = [slide.currZoomLevel, slide.pan.x, slide.pan.y];
  dataSource[0]!.src = 'https://x.test/2048';
  img.src = 'https://x.test/2048';
  img.dispatchEvent(new Event('load'));
  expect(pswp.currSlide).toBe(slide);
  expect(slide.content.element).toBe(img);
  expect([slide.currZoomLevel, slide.pan.x, slide.pan.y]).toEqual(at);
  expect(slide.content.isError()).toBe(false);

  // a file that fails is said, for this slide; the slide made anew takes its file from the slide data
  pswp.refreshSlideContent(0);
  const second = pswp.currSlide!.content.element as HTMLImageElement;
  expect(second.src).toBe('https://x.test/2048');
  second.dispatchEvent(new Event('error'));
  expect(failed.mock.calls).toEqual([[true]]);
  expect(pswp.currSlide!.content.isError()).toBe(true);
});

it('PhotoSwipe is pinned to one exact version, so an update is a decision and runs the test above', () => {
  const { dependencies } = JSON.parse(readFileSync('package.json', 'utf8')) as { dependencies: Record<string, string> };
  expect(dependencies['photoswipe']).toMatch(/^\d+\.\d+\.\d+$/);
});
