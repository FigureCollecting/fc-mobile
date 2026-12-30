import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';

// Fake PhotoSwipe capturing options + event handlers, so we can assert the
// dataSource and drive 'change' events without a real gesture engine.
// U2 (failure class 8): as PhotoSwipe's own, every listener of an event hears it (a second never replaces the first), and
// dispatch says whether one prevented it (PhotoSwipe's dispatch(...).defaultPrevented), so a "prevented" test asserts that.
type Listener = (payload?: any) => void;
const instances: FakePswp[] = [];
class FakePswp {
  options: any;
  listeners: Record<string, Listener[]> = {};
  updateSize = vi.fn();
  refreshSlideContent = vi.fn();
  currIndex: number;
  /** The slide in view (none until a test gives one): the viewer reads its currZoomLevel and zoomLevels.initial. */
  currSlide: any = undefined;
  initialized = false;
  destroyed = false;
  constructor(options: any) {
    this.options = { allowPanToNext: true, ...options };
    this.currIndex = options.index ?? 0;
    instances.push(this);
  }
  /** The first listener of each event, for tests that call one directly. */
  get handlers(): Record<string, Listener> {
    return Object.fromEntries(Object.entries(this.listeners).map(([k, v]) => [k, v[0]!]));
  }
  on(event: string, cb: Listener) {
    (this.listeners[event] ??= []).push(cb);
  }
  dispatch(event: string, payload: Record<string, unknown> = {}): { defaultPrevented: boolean } {
    const e = {
      ...payload,
      defaultPrevented: false,
      preventDefault() {
        e.defaultPrevented = true;
      },
    };
    for (const cb of this.listeners[event] ?? []) cb(e);
    return e;
  }
  init() {
    this.initialized = true;
  }
  destroy() {
    this.destroyed = true;
    this.dispatch('destroy');
  }
  close() {
    this.destroy();
  }
  swipeTo(i: number) {
    this.currIndex = i;
    this.dispatch('change');
  }
}

describe('FakePswp (the test double itself)', () => {
  it('every listener of an event hears it, and dispatch says whether one prevented it', () => {
    const p = new FakePswp({});
    instances.length = 0;
    const heard: string[] = [];
    p.on('pointerMove', () => heard.push('first'));
    p.on('pointerMove', (e) => {
      heard.push('second');
      e.preventDefault();
    });
    expect(p.dispatch('pointerMove').defaultPrevented).toBe(true);
    expect(heard).toEqual(['first', 'second']);
    expect(p.dispatch('pointerUp').defaultPrevented).toBe(false);
  });
});

vi.mock('photoswipe', () => ({ default: FakePswp }));
vi.mock('photoswipe/style.css', () => ({}));

import { FigureViewer, fitSlideToPicture } from '../FigureViewer';
import { RAIL_INSET_PX, RAIL_WIDTH_PX, railHeightPx } from '../../ui/SideRail';
import { renderWithProviders, flushAll } from '../../../test/testUtils';
import { FIXTURE_FIGURES, FIXTURE_META, setFixtureMode } from '../../../dev-fixtures/fixtures';
import { pictureSizes } from '../../../config/serverFeatures';

beforeEach(() => {
  instances.length = 0;
});

describe('FigureViewer (Display D)', () => {
  // GALLERY-1: the rail's Photos opens the figure's photos over the viewer; a figure with no local item has none to open
  it('Photos is disabled for a figure with no local item, and opens the figure\'s photos over the viewer for one that has it', async () => {
    const user = userEvent.setup();
    const bare = renderWithProviders(<FigureViewer figures={FIXTURE_FIGURES} index={0} onClose={() => {}} />);
    await waitFor(() => expect(instances).toHaveLength(1));
    expect(screen.getByRole('button', { name: 'Photos' })).toBeDisabled();
    bare.unmount();
    const local = FIXTURE_FIGURES.map((f) => ({ ...f, local: { headId: 'h9', kind: 'owned', sync: 'known', asOf: null, copies: [] } })) as never;
    renderWithProviders(<FigureViewer figures={local} index={0} onClose={() => {}} />);
    await user.click(screen.getByRole('button', { name: 'Photos' }));
    expect(await screen.findByRole('dialog', { name: 'Photos' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Close photos' }));
    expect(screen.queryByRole('dialog', { name: 'Photos' })).toBeNull();
  });

  // PRC-1: the rail's Stores opens the figure's store prices over the viewer; a figure with no local item has no head to ask
  it('Stores is disabled for a figure with no local item, and opens the figure\'s store prices over the viewer for one that has it', async () => {
    const user = userEvent.setup();
    const bare = renderWithProviders(<FigureViewer figures={FIXTURE_FIGURES} index={0} onClose={() => {}} />);
    await waitFor(() => expect(instances).toHaveLength(1));
    expect(screen.getByRole('button', { name: 'Stores' })).toBeDisabled();
    bare.unmount();
    const local = FIXTURE_FIGURES.map((f) => ({ ...f, local: { headId: 'h9', kind: 'owned', sync: 'known', asOf: null, copies: [], gtin14s: [] } })) as never;
    renderWithProviders(<FigureViewer figures={local} index={0} onClose={() => {}} />);
    await user.click(screen.getByRole('button', { name: 'Stores' }));
    expect(await screen.findByRole('dialog', { name: 'Stores' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Close stores' }));
    expect(screen.queryByRole('dialog', { name: 'Stores' })).toBeNull();
  });

  // GALLERY-1: "Use for me" in the Photos tab changes the photo the card's figure shows; the photo behind the sheet follows
  // it at once, in the slide that stands, and no other is refreshed for nothing
  it('shows the photo a figure takes up after the viewer opened: its slide is rewritten and refreshed, once, and only the current one', async () => {
    const { rerender } = renderWithProviders(<FigureViewer figures={FIXTURE_FIGURES} index={1} onClose={() => {}} />);
    await waitFor(() => expect(instances).toHaveLength(1));
    const pswp = instances[0]!;
    expect(pswp.refreshSlideContent).not.toHaveBeenCalled();
    const taken = FIXTURE_FIGURES.map((f, i) => (i === 1 ? { ...f, imageUrl: 'https://images.figurecollecting.com/d/' + 'b'.repeat(64) } : { ...f, imageUrl: f.imageUrl + '?other' }));
    rerender(<FigureViewer figures={taken} index={1} onClose={() => {}} />);
    await waitFor(() => expect(pswp.refreshSlideContent).toHaveBeenCalledTimes(1));
    expect(pswp.refreshSlideContent).toHaveBeenCalledWith(1);
    expect(pswp.options.dataSource[1].src).toBe('https://images.figurecollecting.com/d/' + 'b'.repeat(64));
    // the figures beside it kept the slides they opened with
    expect(pswp.options.dataSource[0].src).toBe(FIXTURE_FIGURES[0].imageUrl);
    // the same photo again: nothing to refresh
    rerender(<FigureViewer figures={[...taken]} index={1} onClose={() => {}} />);
    expect(pswp.refreshSlideContent).toHaveBeenCalledTimes(1);
  });

  it('PHOTO-USABLE: a plate says "No photo yet" only as long as it is so, the one in view and one beside it; no other slide is made again', async () => {
    const bare = FIXTURE_FIGURES.map((f, i) => (i < 2 ? { ...f, imageUrl: undefined } : f));
    const none = new Set([bare[0]!._id, bare[1]!._id]);
    const { rerender } = renderWithProviders(<FigureViewer figures={bare} index={0} onClose={() => {}} noPhoto={(f) => none.has(f._id)} />);
    await waitFor(() => expect(instances).toHaveLength(1));
    const pswp = instances[0]!;
    const said = () => [0, 1].map((i) => (pswp.options.dataSource[i].html as string).includes('No photo yet'));
    expect(said()).toEqual([true, true]);
    none.delete(bare[1]!._id);
    rerender(<FigureViewer figures={bare} index={0} onClose={() => {}} noPhoto={(f) => none.has(f._id)} />);
    await waitFor(() => expect(said()).toEqual([true, false]));
    expect(pswp.refreshSlideContent.mock.calls).toEqual([[1]]);
    none.clear();
    rerender(<FigureViewer figures={bare} index={0} onClose={() => {}} noPhoto={(f) => none.has(f._id)} />);
    await waitFor(() => expect(said()).toEqual([false, false]));
    expect(pswp.refreshSlideContent.mock.calls).toEqual([[1], [0]]);
  });

  it('shows a figure\'s plate when its photo goes (a withdrawn image), in the slide that stands', async () => {
    const { rerender } = renderWithProviders(<FigureViewer figures={FIXTURE_FIGURES} index={0} onClose={() => {}} />);
    await waitFor(() => expect(instances).toHaveLength(1));
    const pswp = instances[0]!;
    // PHOTO-USABLE: and the slide made again says it has no photo, when that is known
    rerender(<FigureViewer figures={FIXTURE_FIGURES.map((f, i) => (i === 0 ? { ...f, imageUrl: undefined } : f))} index={0} onClose={() => {}} noPhoto={() => true} />);
    await waitFor(() => expect(pswp.refreshSlideContent).toHaveBeenCalledWith(0));
    expect(pswp.options.dataSource[0].html).toContain('No photo yet');
    expect(pswp.options.dataSource[0].html).toContain('figure-viewer__no-image');
    expect(pswp.options.dataSource[0].src).toBeUndefined();
  });

  it('opens photoswipe over the whole result set with native uncropped dimensions', async () => {
    renderWithProviders(<FigureViewer figures={FIXTURE_FIGURES} index={2} onClose={() => {}} />);
    await waitFor(() => expect(instances).toHaveLength(1));
    const pswp = instances[0];
    expect(pswp.initialized).toBe(true);
    expect(pswp.options.index).toBe(2);
    expect(pswp.options.dataSource).toHaveLength(FIXTURE_FIGURES.length);
    const first = pswp.options.dataSource[0];
    const meta = FIXTURE_META[FIXTURE_FIGURES[0]._id];
    if (first.src) {
      expect(first.width).toBe(meta.width);
      expect(first.height).toBe(meta.height);
    } else {
      // gitignored fixture images absent (CI): html fallback slide, a plate naming the figure
      expect(first.html).toContain(FIXTURE_FIGURES[0].name);
    }
    expect(pswp.options.initialZoomLevel).toBe('fit');
  });

  it('builds the no-image slide without a style attribute, which a strict CSP blocks', async () => {
    const noImage = FIXTURE_FIGURES.map((f) => ({ ...f, imageUrl: undefined }));
    renderWithProviders(<FigureViewer figures={noImage} index={0} onClose={() => {}} />);
    await waitFor(() => expect(instances).toHaveLength(1));
    const slide = instances[0].options.dataSource[0];
    expect(slide.html).not.toMatch(/style=/);
    expect(slide.html).toContain('class="figure-viewer__no-image"');
  });

  it('draws a placeholder plate naming the figure and its maker, its text escaped', async () => {
    const figure = { ...FIXTURE_FIGURES[0]!, imageUrl: undefined, name: 'Rem <b>&</b> Ram', manufacturer: 'A "Co"' };
    renderWithProviders(<FigureViewer figures={[figure]} index={0} onClose={() => {}} />);
    await waitFor(() => expect(instances).toHaveLength(1));
    const html: string = instances[0].options.dataSource[0].html;
    expect(html).toContain('Rem &lt;b&gt;&amp;&lt;/b&gt; Ram');
    expect(html).toContain('A &quot;Co&quot;');
    expect(html).not.toContain('<b>');
  });

  it('takes down a gallery still opening, whose destroy() would only close a fully open one', async () => {
    const onClose = vi.fn();
    const { unmount } = renderWithProviders(<FigureViewer figures={FIXTURE_FIGURES} index={0} onClose={onClose} />);
    await waitFor(() => expect(instances[0]?.initialized).toBe(true));
    const pswp = instances[0]!;
    const element = document.createElement('div');
    document.body.appendChild(element);
    const removeAll = vi.fn();
    Object.assign(pswp, { element, events: { removeAll }, destroy: () => undefined });
    unmount();
    expect(element.isConnected).toBe(false);
    expect(removeAll).toHaveBeenCalled();
  });

  it('closes itself before it opens the full detail of a local figure', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const local = { ...FIXTURE_FIGURES[0]!, imageUrl: undefined, local: { headId: 'h1', kind: 'owned', sync: 'known', asOf: null } } as never;
    const { currentPath } = renderWithProviders(<FigureViewer figures={[local]} index={0} onClose={onClose} />);
    await waitFor(() => expect(instances[0]?.initialized).toBe(true));
    await user.click(screen.getByRole('button', { name: 'Copies and actions' }));
    expect(instances[0]!.destroyed).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(currentPath()).toBe('/figure/h1');
  });

  it('shows the tapped figure data in the pull-up sheet', async () => {
    renderWithProviders(<FigureViewer figures={FIXTURE_FIGURES} index={0} onClose={() => {}} />);
    expect(screen.getByText('Rem')).toBeInTheDocument();
    // the badges; the fields below may repeat a name (Rem's distributor is her maker)
    const badges = within(document.querySelector<HTMLElement>('.figure-viewer-sheet__badges')!);
    expect(badges.getByText('1/7')).toBeInTheDocument();
    expect(badges.getByText('Good Smile Company')).toBeInTheDocument();
    expect(badges.getByText(/owned/i)).toBeInTheDocument();
  });

  it('follows swipes across the result set', async () => {
    renderWithProviders(<FigureViewer figures={FIXTURE_FIGURES} index={0} onClose={() => {}} />);
    await waitFor(() => expect(instances).toHaveLength(1));
    instances[0].swipeTo(3);
    await flushAll();
    expect(await screen.findByText('Madoka Kaname')).toBeInTheDocument();
    expect(screen.getByText('4 of 7')).toBeInTheDocument();
  });

  it('CARD-FLICKER-1: a swipe to a figure whose card is taller stands the sheet on its low detent in the same frame, never a frame at the old one', async () => {
    // jsdom lays nothing out: a sheet is 200 px and 40 more per field row, its summary the top 120 px
    const rows = (el: HTMLElement) => el.querySelectorAll('.figure-viewer-sheet__row').length;
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('figure-viewer-sheet') ? 200 + 40 * rows(this) : 0;
    });
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return { top: 0, bottom: this.classList.contains('figure-viewer-sheet__summary') ? 120 : 0 } as DOMRect;
    });
    onTestFinished(() => {
      height.mockRestore();
      rect.mockRestore();
    });
    const longer = { ...FIXTURE_FIGURES[1]!, note: 'A note.', version: 'Limited', materials: 'PVC, ABS' };
    renderWithProviders(<FigureViewer figures={[FIXTURE_FIGURES[0]!, longer]} index={0} onClose={() => {}} />);
    await waitFor(() => expect(instances[0]?.initialized).toBe(true));
    const sheet = document.body.querySelector<HTMLElement>('.figure-viewer-sheet')!;
    const low = () => `translateY(${200 + 40 * rows(sheet) - 120}px)`;
    // opened on the summary: its detent is the sheet's height less the summary's 120 px
    await waitFor(() => expect(sheet.style.transform).toBe(low()));
    const before = rows(sheet);
    act(() => instances[0]!.swipeTo(1));
    expect(rows(sheet)).toBeGreaterThan(before);
    // written already, before framer-motion's next frame would write it
    expect(sheet.style.transform).toBe(low());
    // and back to the shorter card
    act(() => instances[0]!.swipeTo(0));
    expect(sheet.style.transform).toBe(low());
  });

  // SIDE-RAIL-1 (Ross 10-18): the figure card's sections on a right rail, above its sheet
  describe('the right rail: the card\'s sections, stacked icon over label, beside the photo and above the sheet', () => {
    const local = (f: (typeof FIGURE_FIXTURES)[number]) => ({ ...f, imageUrl: undefined, local: { headId: 'h1', kind: 'owned', sync: 'known', asOf: null } }) as never;
    const FIGURE_FIXTURES = FIXTURE_FIGURES;

    it('carries Details, Photos, Copies and Stores, a rail of the figure sections inside the sheet so it rides above the sheet\'s top edge', () => {
      renderWithProviders(<FigureViewer figures={FIGURE_FIXTURES} index={0} onClose={() => {}} />);
      const rail = document.body.querySelector('.figure-viewer-sheet .side-rail')!;
      expect(rail).not.toBeNull();
      expect(rail.getAttribute('aria-label')).toBe('Figure sections');
      expect(Array.from(rail.querySelectorAll('button')).map((b) => b.textContent)).toEqual(['Details', 'Photos', 'Copies', 'Stores']);
    });

    it('Details does what the handle does: it takes the sheet up to all of its fields and back to the summary', async () => {
      const user = userEvent.setup();
      // jsdom lays nothing out: a 400 px sheet whose handle and summary take its top 120 px (two detents)
      const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
        return this.classList.contains('figure-viewer-sheet') ? 400 : 0;
      });
      const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        return { top: 0, bottom: this.classList.contains('figure-viewer-sheet__summary') ? 120 : 0 } as DOMRect;
      });
      onTestFinished(() => {
        height.mockRestore();
        rect.mockRestore();
      });
      renderWithProviders(<FigureViewer figures={FIGURE_FIXTURES} index={1} onClose={() => {}} />);
      const sheet = document.body.querySelector('.figure-viewer-sheet')!;
      const details = screen.getByRole('button', { name: 'Details' });
      expect(sheet.getAttribute('data-detent')).toBe('summary');
      expect(details).not.toHaveAttribute('aria-current');
      await user.click(details);
      expect(sheet.getAttribute('data-detent')).toBe('all');
      expect(details).toHaveAttribute('aria-current', 'true');
      await user.click(details);
      expect(sheet.getAttribute('data-detent')).toBe('summary');
      expect(details).not.toHaveAttribute('aria-current');
    });

    it('Copies closes the viewer and opens the figure\'s full page, as "Copies and actions" does', async () => {
      const user = userEvent.setup();
      const onClose = vi.fn();
      const { currentPath } = renderWithProviders(<FigureViewer figures={[local(FIGURE_FIXTURES[0]!)]} index={0} onClose={onClose} />);
      await waitFor(() => expect(instances[0]?.initialized).toBe(true));
      await user.click(screen.getByRole('button', { name: 'Copies' }));
      expect(instances[0]!.destroyed).toBe(true);
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(currentPath()).toBe('/figure/h1');
    });

    it('a figure with no local item has no copies to open: Copies is disabled', () => {
      renderWithProviders(<FigureViewer figures={FIGURE_FIXTURES} index={0} onClose={() => {}} />);
      expect(screen.getByRole('button', { name: 'Copies' })).toBeDisabled();
    });

    it('the photo leaves the rail\'s room on its right: the rail\'s width and its 24 px inset, and a little more', async () => {
      renderWithProviders(<FigureViewer figures={FIGURE_FIXTURES} index={0} onClose={() => {}} />);
      await waitFor(() => expect(instances[0]?.initialized).toBe(true));
      const { right } = instances[0]!.options.paddingFn();
      expect(right).toBe(RAIL_INSET_PX + RAIL_WIDTH_PX + 8);
    });

    it('the rail sits 24 px in from the edge, above the sheet, and the sheet leaves it room above; the prev/next arrows keep above the rail\'s places', () => {
      renderWithProviders(<FigureViewer figures={FIGURE_FIXTURES} index={0} onClose={() => {}} />);
      const css = Array.from(document.querySelectorAll('style')).map((st) => st.textContent ?? '').join('\n');
      expect(css).toMatch(/\.figure-viewer-sheet__rail\s*\{[^}]*right:\s*calc\(24px \+ var\(--safe-area-right/);
      expect(css).toMatch(/\.figure-viewer-sheet__rail\s*\{[^}]*bottom:\s*calc\(100% \+ 12px\)/);
      // the sheet stops short of the top by the rail's room, so the rail is never pushed off the screen
      expect(css).toMatch(/\.figure-viewer-sheet\s*\{[^}]*max-height:\s*min\(80dvh, calc\(100dvh - var\(--rail-room, 0px\)\)\)/);
      // PRC-1: on a short screen the rail packs tighter, and the sheet leaves it that tighter room
      expect(css).toMatch(/@media \(max-height: 420px\)\s*\{\s*\.figure-viewer-sheet\s*\{\s*max-height:\s*min\(80dvh, calc\(100dvh - var\(--rail-room-compact, 0px\)\)\)/);
      const sheet = document.body.querySelector('.figure-viewer-sheet') as HTMLElement;
      expect(sheet.style.getPropertyValue('--rail-room')).toBe(`${railHeightPx(4) + 76}px`);
      expect(sheet.style.getPropertyValue('--rail-room-compact')).toBe(`${railHeightPx(4, true) + 76}px`);
      // PhotoSwipe's arrows are moved up, clear of the rail
      expect(css).toMatch(/\.pswp \.pswp__button--arrow\s*\{[^}]*top:\s*28%/);
    });
  });

  // STRETCH-FIX (Ross 10-18, Fold8 cover: "She's stretched")
  describe('the photo is laid out in its own shape, whole, above the sheet', () => {
    const picture = (naturalWidth: number, naturalHeight: number) => {
      const img = document.createElement('img');
      Object.defineProperty(img, 'naturalWidth', { value: naturalWidth });
      Object.defineProperty(img, 'naturalHeight', { value: naturalHeight });
      return img;
    };
    const slideOf = (width: number, height: number) => ({ width, height, panAreaSize: { x: 352, y: 701 }, zoomLevels: { update: vi.fn() }, calculateSize: vi.fn(), zoomAndPanToInitial: vi.fn(), applyCurrentZoomPan: vi.fn(), updateContentSize: vi.fn() });
    const contentOf = (element: HTMLElement | undefined, width: number, height: number) => ({ element, width, height, data: { width, height } });

    it('a photo of another shape than the app guessed for it is laid out in the photo\'s own: the slide, its content and its data take the natural size, and the slide is sized again', () => {
      const content = contentOf(picture(540, 960), 600, 800);
      const slide = slideOf(600, 800);
      fitSlideToPicture(content, slide);
      expect([content.width, content.height, content.data.width, content.data.height, slide.width, slide.height]).toEqual([540, 960, 540, 960, 540, 960]);
      expect(slide.calculateSize).toHaveBeenCalledOnce();
      expect(slide.zoomAndPanToInitial).toHaveBeenCalledOnce();
      expect(slide.applyCurrentZoomPan).toHaveBeenCalledOnce();
      expect(slide.updateContentSize).toHaveBeenCalledWith(true);
    });

    it('leaves a slide whose declared shape is the photo\'s (a fixture, a figure whose size was known) alone', () => {
      const content = contentOf(picture(550, 800), 550, 800);
      const slide = slideOf(550, 800);
      fitSlideToPicture(content, slide);
      expect(slide.calculateSize).not.toHaveBeenCalled();
      // within a tenth of a percent is the same shape (a rounded size)
      const rounded = contentOf(picture(1101, 1600), 550, 800);
      fitSlideToPicture(rounded, slide);
      expect([slide.width, slide.height]).toEqual([550, 800]);
      expect(slide.zoomAndPanToInitial).not.toHaveBeenCalled();
      // ZOOM-23X: its own pixels are noted, for how deep it zooms
      expect(rounded.data).toMatchObject({ pixels: 1101 });
      // in the room it was laid out in, which is not measured again
      expect(slide.zoomLevels.update.mock.calls).toEqual([[550, 800, slide.panAreaSize]]);
      expect(slide.calculateSize).not.toHaveBeenCalled();
    });

    it('leaves a slide that has no picture (a plate, a failed load, an image with no size yet) alone', () => {
      const slide = slideOf(600, 800);
      fitSlideToPicture(contentOf(document.createElement('div'), 600, 800), slide);
      fitSlideToPicture(contentOf(undefined, 600, 800), slide);
      fitSlideToPicture(contentOf(picture(0, 0), 600, 800), slide);
      expect(slide.calculateSize).not.toHaveBeenCalled();
    });

    it('lays every slide out once its picture has loaded', async () => {
      renderWithProviders(<FigureViewer figures={FIXTURE_FIGURES} index={0} onClose={() => {}} />);
      await waitFor(() => expect(instances[0]?.initialized).toBe(true));
      const content = contentOf(picture(900, 600), 550, 800);
      const slide = slideOf(550, 800);
      instances[0]!.handlers['loadComplete']!({ content, slide });
      expect([slide.width, slide.height]).toEqual([900, 600]);
    });

    // STRETCH-2 (Ross 10-20): PhotoSwipe loads the pictures beside the open one before it has a slide for them and says no
    // loadComplete for those, so a slide made later (a swipe two figures on) held the guessed shape: laid out when it is set
    it('lays a slide out when it is made over a picture that loaded before it existed, not only when a load completes', async () => {
      renderWithProviders(<FigureViewer figures={FIXTURE_FIGURES} index={0} onClose={() => {}} />);
      await waitFor(() => expect(instances[0]?.initialized).toBe(true));
      const handler = instances[0]!.handlers['afterSetContent'];
      expect(handler, 'a handler for the slide being set with its content').toBeTypeOf('function');
      const slide = { ...slideOf(600, 800), content: contentOf(picture(540, 960), 600, 800) };
      handler!({ slide });
      expect([slide.width, slide.height, slide.content.width, slide.content.height]).toEqual([540, 960, 540, 960]);
      expect(slide.updateContentSize).toHaveBeenCalledWith(true);
      // a slide whose picture has not loaded yet is left to its loadComplete
      const waiting = { ...slideOf(600, 800), content: contentOf(picture(0, 0), 600, 800) };
      handler!({ slide: waiting });
      expect(waiting.calculateSize).not.toHaveBeenCalled();
    });

    it('reserves what the sheet covers at its summary for the photo, so it stands above the sheet and not under it', async () => {
      // jsdom lays nothing out: a 400 px sheet whose handle and summary take its top 120 px (the summary detent: 120 px of it show)
      const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
        return this.classList.contains('figure-viewer-sheet') ? 400 : 0;
      });
      const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        return { top: 0, bottom: this.classList.contains('figure-viewer-sheet__summary') ? 120 : 0 } as DOMRect;
      });
      onTestFinished(() => {
        height.mockRestore();
        rect.mockRestore();
      });
      renderWithProviders(<FigureViewer figures={FIXTURE_FIGURES} index={0} onClose={() => {}} />);
      await waitFor(() => expect(instances[0]?.initialized).toBe(true));
      expect(instances[0]!.options.paddingFn()).toEqual({ top: 0, left: 0, right: RAIL_INSET_PX + RAIL_WIDTH_PX + 8, bottom: 120 });
    });

    it('reserves nothing before the sheet is there, and the whole sheet when it has no lower detent', async () => {
      renderWithProviders(<FigureViewer figures={FIXTURE_FIGURES} index={0} onClose={() => {}} />);
      await waitFor(() => expect(instances[0]?.initialized).toBe(true));
      // jsdom: a sheet of no height at all
      expect(instances[0]!.options.paddingFn().bottom).toBe(0);
      const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
        return this.classList.contains('figure-viewer-sheet') ? 90 : 0;
      });
      const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        return { top: 0, bottom: this.classList.contains('figure-viewer-sheet__summary') ? 90 : 0 } as DOMRect;
      });
      onTestFinished(() => {
        height.mockRestore();
        rect.mockRestore();
      });
      // 90 px of sheet that is all summary: one detent, all of it shows
      expect(instances[0]!.options.paddingFn().bottom).toBe(90);
    });

    it('fits the photo above the new card\'s sheet when the figure changes (another card is another height)', async () => {
      renderWithProviders(<FigureViewer figures={FIXTURE_FIGURES} index={0} onClose={() => {}} />);
      await waitFor(() => expect(instances[0]?.initialized).toBe(true));
      instances[0]!.updateSize.mockClear();
      act(() => instances[0]!.swipeTo(1));
      expect(instances[0]!.updateSize).toHaveBeenCalledWith(true);
    });
  });

  it('every field is in the sheet from the start; its handle toggles it between the summary and all of them (SHEETS-FB1 6)', async () => {
    const user = userEvent.setup();
    // jsdom lays nothing out: a 400 px sheet whose handle and summary take its top 120 px
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('figure-viewer-sheet') ? 400 : 0;
    });
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return { top: 0, bottom: this.classList.contains('figure-viewer-sheet__summary') ? 120 : 0 } as DOMRect;
    });
    onTestFinished(() => {
      height.mockRestore();
      rect.mockRestore();
    });
    renderWithProviders(<FigureViewer figures={FIXTURE_FIGURES} index={1} onClose={() => {}} />);
    expect(screen.getByText('Original Character')).toBeInTheDocument();
    expect(screen.getByText('Distributor')).toBeInTheDocument();
    const handle = screen.getByRole('button', { name: 'Show all details' });
    expect(handle).toHaveAttribute('aria-expanded', 'false');
    await user.click(handle);
    expect(screen.getByRole('button', { name: 'Show the summary' })).toHaveAttribute('aria-expanded', 'true');
    await user.click(screen.getByRole('button', { name: 'Show the summary' }));
    expect(screen.getByRole('button', { name: 'Show all details' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('a sheet whose summary is all of it has one detent: up', () => {
    renderWithProviders(<FigureViewer figures={FIXTURE_FIGURES} index={1} onClose={() => {}} />);
    expect(document.body.querySelector('.figure-viewer-sheet')).toHaveAttribute('data-detent', 'all');
  });

  it('the fields scroll in their own body under the handle', () => {
    renderWithProviders(<FigureViewer figures={FIXTURE_FIGURES} index={1} onClose={() => {}} />);
    const sheet = document.body.querySelector('.figure-viewer-sheet')!;
    const body = sheet.querySelector('.figure-viewer-sheet__body')!;
    expect(body).not.toBeNull();
    expect(body.contains(sheet.querySelector('.figure-viewer-sheet__handle'))).toBe(false);
    expect(body.querySelector('.figure-viewer-sheet__more')).not.toBeNull();
  });

  it('portals the pull-up sheet to document.body so it stacks over photoswipe', () => {
    const { container } = renderWithProviders(
      <FigureViewer figures={FIXTURE_FIGURES} index={0} onClose={() => {}} />,
    );
    // PhotoSwipe appends its root to document.body; the sheet must share that
    // stacking context, so it can't live inside the page's subtree.
    expect(container.querySelector('.figure-viewer-sheet')).toBeNull();
    const sheet = document.body.querySelector('.figure-viewer-sheet');
    expect(sheet).not.toBeNull();
    expect(sheet?.parentElement).toBe(document.body);
  });

  it('an X shows from the first moment, before the gallery opens, and closes it (SHEETS-FB1 6c)', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    renderWithProviders(<FigureViewer figures={FIXTURE_FIGURES} index={0} onClose={onClose} />);
    const x = screen.getByRole('button', { name: 'Close' });
    expect(x.parentElement).toBe(document.body);
    await waitFor(() => expect(instances[0]?.initialized).toBe(true));
    await user.click(x);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(instances[0]!.destroyed).toBe(true);
  });

  it('PhotoSwipe draws no X of its own; a tap off the picture closes, a tap on the picture or its plate does not', async () => {
    const onClose = vi.fn();
    renderWithProviders(<FigureViewer figures={FIXTURE_FIGURES} index={0} onClose={onClose} />);
    await waitFor(() => expect(instances[0]?.initialized).toBe(true));
    const pswp = instances[0]!;
    expect(pswp.options.close).toBe(false);
    const tap = (el: Element) => pswp.options.tapAction.call(pswp, { x: 1, y: 1 }, { target: el });
    const img = document.createElement('img');
    img.className = 'pswp__img';
    const plate = document.createElement('span');
    plate.className = 'figure-viewer__plate-name';
    tap(img);
    tap(plate);
    expect(onClose).not.toHaveBeenCalled();
    tap(document.createElement('div'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Esc closes it from the first moment, the gallery still opening or not', async () => {
    const onClose = vi.fn();
    renderWithProviders(<FigureViewer figures={FIXTURE_FIGURES} index={0} onClose={onClose} />);
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    // the gallery's code arrives after: it finds the viewer closed and opens nothing
    await new Promise((r) => setTimeout(r, 50));
    expect(instances.filter((i) => !i.destroyed)).toHaveLength(0);
  });

  it('Back (Android or the browser) closes it: it opens a history entry', async () => {
    // the viewers of the tests before took their entries back off: let those Backs land first
    await new Promise((r) => setTimeout(r, 30));
    const onClose = vi.fn();
    renderWithProviders(<FigureViewer figures={FIXTURE_FIGURES} index={0} onClose={onClose} />);
    history.back();
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("the full detail of a local figure takes the viewer's place in history, so Back from it returns to the collection", async () => {
    const user = userEvent.setup();
    const local = { ...FIXTURE_FIGURES[0]!, imageUrl: undefined, local: { headId: 'h1', kind: 'owned', sync: 'known', asOf: null } } as never;
    const { history: visited } = renderWithProviders(<FigureViewer figures={[local]} index={0} onClose={() => {}} />, { initialPath: '/?layout=case' });
    await user.click(screen.getByRole('button', { name: 'Copies and actions' }));
    expect(visited).toEqual(['/figure/h1']);
  });

  // CARD-VIEW-1 part 2 (Ross 10-25: "more often than not, you want to start zoomed in around the face/upper"): PhotoSwipe's zoom
  // control and its z key both call pswp.toggleZoom() with no point; a double-tap or a click calls the slide's with its point
  describe('the zoom control and the z key start at the face', () => {
    /** A slide laid out whole (fit 0.5) in a 400 x 600 pan area offset (0, 10) in the viewport: a 600 x 1000 picture, 300 x 500 at 1x. */
    function slide(currZoomLevel = 0.5) {
      return {
        currZoomLevel,
        zoomLevels: { initial: 0.5, secondary: 2, min: 0.5, max: 4 },
        width: 600,
        height: 1000,
        pan: { x: 50, y: 60 },
        panAreaSize: { x: 400, y: 600 },
        bounds: { center: { x: 50, y: 60 } },
        zoomTo: vi.fn(),
        toggleZoom: vi.fn(),
      };
    }

    it('the gallery\'s toggleZoom (its control, its z key) zooms the current slide in centred half across and a third down the picture', async () => {
      renderWithProviders(<FigureViewer figures={FIXTURE_FIGURES} index={0} onClose={() => {}} />);
      await waitFor(() => expect(instances).toHaveLength(1));
      const pswp = instances[0] as FakePswp & { currSlide?: ReturnType<typeof slide>; toggleZoom: () => void };
      const s = slide();
      pswp.currSlide = s;
      pswp.toggleZoom();
      expect(s.toggleZoom).not.toHaveBeenCalled();
      expect(s.zoomTo).toHaveBeenCalledTimes(1);
      const [level, point] = s.zoomTo.mock.calls[0] as [number, { x: number; y: number }];
      expect(level).toBe(2);
      // PhotoSwipe keeps `point` still: the pan it lands at is (pan - point) * 2 / 0.5 + point
      const landed = { x: (s.pan.x - point.x) * 4 + point.x, y: (s.pan.y - point.y) * 4 + point.y };
      // 1200 x 2000 at 2x in the 400 x 600 area at (0, 10): the face (600, 666.7) in the area's middle (200, 310)
      expect(landed.x + 1200 / 2).toBeCloseTo(200);
      expect(landed.y + 2000 / 3).toBeCloseTo(310);
    });

    it('zoomed in, the control zooms back out as before; a gallery with no slide does nothing', async () => {
      renderWithProviders(<FigureViewer figures={FIXTURE_FIGURES} index={0} onClose={() => {}} />);
      await waitFor(() => expect(instances).toHaveLength(1));
      const pswp = instances[0] as FakePswp & { currSlide?: ReturnType<typeof slide>; toggleZoom: () => void };
      pswp.toggleZoom();
      const s = slide(2);
      pswp.currSlide = s;
      pswp.toggleZoom();
      expect(s.toggleZoom).toHaveBeenCalledTimes(1);
      expect(s.zoomTo).not.toHaveBeenCalled();
    });

    it('a slide that cannot zoom further (secondary = initial) toggles as PhotoSwipe does', async () => {
      renderWithProviders(<FigureViewer figures={FIXTURE_FIGURES} index={0} onClose={() => {}} />);
      await waitFor(() => expect(instances).toHaveLength(1));
      const pswp = instances[0] as FakePswp & { currSlide?: ReturnType<typeof slide>; toggleZoom: () => void };
      const s = { ...slide(), zoomLevels: { initial: 0.5, secondary: 0.5, min: 0.5, max: 4 } };
      pswp.currSlide = s;
      pswp.toggleZoom();
      expect(s.toggleZoom).toHaveBeenCalledTimes(1);
      expect(s.zoomTo).not.toHaveBeenCalled();
    });
  });

  // CARD-VIEW-1 part 3: Go to goes to the figure the viewer shows now, after any flip through the result set
  it('Go to goes to the figure shown now: the tapped one, or the one a swipe brought', async () => {
    const user = userEvent.setup();
    const goTo = vi.fn();
    renderWithProviders(<FigureViewer figures={FIXTURE_FIGURES} index={1} onClose={() => {}} goTo={goTo} goToBlocked={(f) => (f._id === FIXTURE_FIGURES[3]!._id ? 'Not on a shelf' : null)} />);
    await waitFor(() => expect(instances).toHaveLength(1));
    await user.click(screen.getByRole('button', { name: 'Go to' }));
    expect(goTo).toHaveBeenLastCalledWith(FIXTURE_FIGURES[1]);
    act(() => instances[0]!.swipeTo(2));
    await user.click(screen.getByRole('button', { name: 'Go to' }));
    expect(goTo).toHaveBeenLastCalledWith(FIXTURE_FIGURES[2]);
    act(() => instances[0]!.swipeTo(3));
    expect(screen.getByRole('button', { name: 'Go to' })).toBeDisabled();
  });

  it('reports close when photoswipe is dismissed', async () => {
    const onClose = vi.fn();
    renderWithProviders(<FigureViewer figures={FIXTURE_FIGURES} index={0} onClose={onClose} />);
    await waitFor(() => expect(instances).toHaveLength(1));
    instances[0].destroy(); // user closed the gallery (pinch/vertical drag)
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

// PHOTOS-FIND-1 (Ross 10-31: "only one picture per figure"): the viewer's picture says how many photos its figure has when
// it has more than the one shown, and a tap on that opens them; it rides the sheet's top edge at the left, the rail's opposite
describe('FigureViewer: the photos chip', () => {
  const locals = (figures = FIXTURE_FIGURES) => figures.map((f) => ({ ...f, local: { headId: f._id, kind: 'owned', sync: 'known', asOf: null, copies: [] } })) as never;
  const fixturePhotos = (count: number) => {
    setFixtureMode(true);
    window.history.pushState({}, '', `/?fxphotos=1&fxphotocount=${count}`);
  };
  afterEach(() => {
    setFixtureMode(false);
    window.history.pushState({}, '', '/');
  });

  it('stands on the sheet for a figure with five photos, says 5 photos, and opens all five', async () => {
    fixturePhotos(5);
    const user = userEvent.setup();
    renderWithProviders(<FigureViewer figures={locals()} index={0} onClose={() => {}} />);
    const chip = await screen.findByRole('button', { name: '5 photos' });
    expect(chip.closest('.figure-viewer-sheet')).not.toBeNull();
    expect(chip).toHaveClass('figure-viewer-sheet__photos');
    await user.click(chip);
    const sheet = await screen.findByRole('dialog', { name: 'Photos' });
    expect(within(sheet).getAllByRole('button', { name: /^Photo \d/ })).toHaveLength(5);
  });

  // PHOTOS-FIND-1 item 6 (Ross 10-31: "inspect the tapped image behind"): GALLERY-1's rewrite of the slide that stands, for the
  // photo picked in the sheet; the figure's own picture once the sheet closes
  it('a photo picked in the sheet is the large picture behind it, by tap or by Next; closing puts the figure\'s own back', async () => {
    fixturePhotos(5);
    const user = userEvent.setup();
    const figures = locals();
    renderWithProviders(<FigureViewer figures={figures} index={0} onClose={() => {}} />);
    await waitFor(() => expect(instances[0]?.initialized).toBe(true));
    await user.click(await screen.findByRole('button', { name: '5 photos' }));
    const sheet = await screen.findByRole('dialog', { name: 'Photos' });
    await user.click(within(sheet).getAllByRole('button', { name: /^Photo \d/ })[2]!);
    const slides = instances[0]!.options.dataSource;
    const photoUrl = (c: string) => `https://images.figurecollecting.com/d/${c.repeat(64)}`;
    expect(slides[0].src).toBe(photoUrl('c'));
    expect(instances[0]!.refreshSlideContent).toHaveBeenLastCalledWith(0);
    await user.click(within(sheet).getByRole('button', { name: 'Next photo' }));
    expect(slides[0].src).toBe(photoUrl('0'));
    expect(slides[1].src).toBe((figures as { imageUrl: string }[])[1]!.imageUrl);
    await user.click(screen.getByRole('button', { name: 'Close photos' }));
    expect(slides[0].src).toBe((figures as { imageUrl: string }[])[0]!.imageUrl);
  });

  // IMG-S1-D: the picked photo by size in the gallery: the tile's copy at once, sharper files decoded aside and put into the same <img>
  describe('a picked photo by size', () => {
    const photoUrl = (c: string) => `https://images.figurecollecting.com/d/${c.repeat(64)}`;
    let aside: { src: string; crossOrigin: string | null; ok: () => Promise<void>; fail: () => Promise<void> }[];
    beforeEach(() => {
      aside = [];
      pictureSizes.value = true;
      vi.stubGlobal('devicePixelRatio', 2);
      Object.defineProperty(HTMLImageElement.prototype, 'decode', {
        configurable: true,
        value(this: HTMLImageElement) {
          return new Promise<void>((resolve, reject) =>
            aside.push({ src: this.src, crossOrigin: this.crossOrigin, ok: () => act(async () => resolve()), fail: () => act(async () => reject(new DOMException('no', 'EncodingError'))) }),
          );
        },
      });
    });
    afterEach(() => {
      pictureSizes.value = false;
      vi.unstubAllGlobals();
      delete (HTMLImageElement.prototype as Partial<HTMLImageElement>).decode;
    });

    /** The viewer with its sheet open on photos of this size, photo 3 picked, and its slide as PhotoSwipe would have made it. */
    async function pickThird(size: string) {
      fixturePhotos(5);
      window.history.pushState({}, '', `/?fxphotos=1&fxphotocount=5&fxphotosize=${size}`);
      const user = userEvent.setup();
      const figures = locals();
      renderWithProviders(<FigureViewer figures={figures} index={0} onClose={() => {}} />);
      await waitFor(() => expect(instances[0]?.initialized).toBe(true));
      const pswp = instances[0]!;
      await user.click(await screen.findByRole('button', { name: '5 photos' }));
      const sheet = await screen.findByRole('dialog', { name: 'Photos' });
      const element = document.createElement('img');
      let error = false;
      pswp.refreshSlideContent.mockImplementation((i: number) => {
        error = false;
        const data = pswp.options.dataSource[i];
        element.src = data.src;
        pswp.currSlide = { data, content: { data, element, isError: () => error }, currZoomLevel: 1, zoomLevels: { initial: 1 } };
      });
      await user.click(within(sheet).getAllByRole('button', { name: /^Photo \d/ })[2]!);
      const drawn = (width: number, height: number) => act(() => void pswp.dispatch('imageSizeChange', { slide: pswp.currSlide, content: pswp.currSlide.content, width, height }));
      const breaks = () => act(() => {
        error = true;
        pswp.dispatch('loadError', { slide: pswp.currSlide, content: pswp.currSlide.content });
      });
      return { user, pswp, sheet, element, drawn, breaks, figures, slide: () => pswp.options.dataSource[0] };
    }

    it('the slide starts with the tile\'s copy; the file that covers it goes into the same <img>, the slide not made anew', async () => {
      const { pswp, element, drawn, slide } = await pickThird('4800x6400');
      expect(slide().src).toBe(`${photoUrl('c')}/512`);
      expect(pswp.refreshSlideContent).toHaveBeenCalledTimes(1);
      drawn(444, 592);
      expect(aside.map((a) => [a.src, a.crossOrigin])).toEqual([[`${photoUrl('c')}/2048`, null]]);
      await aside[0]!.ok();
      expect(element.src).toBe(`${photoUrl('c')}/2048`);
      expect(slide().src).toBe(`${photoUrl('c')}/2048`);
      // zoomed in past it: the photo itself; back out, it stays
      drawn(1200, 1600);
      await aside[1]!.ok();
      expect(element.src).toBe(photoUrl('c'));
      drawn(444, 592);
      expect(element.src).toBe(photoUrl('c'));
      expect(aside).toHaveLength(2);
      expect(pswp.refreshSlideContent).toHaveBeenCalledTimes(1);
    });

    it('the slide has the size it had before copies: the guess where the photo has the guessed shape, else the photo\'s own; a loaded copy changes neither', async () => {
      const guess = FIXTURE_META[FIXTURE_FIGURES[0]!._id]!;
      const guessed = await pickThird(`${guess.width * 8}x${guess.height * 8}`);
      expect([guessed.slide().width, guessed.slide().height]).toEqual([guess.width, guess.height]);
      const slideLike = { width: 600, height: 800, panAreaSize: { x: 352, y: 701 }, zoomLevels: { update: vi.fn() }, calculateSize: vi.fn(), zoomAndPanToInitial: vi.fn(), applyCurrentZoomPan: vi.fn(), updateContentSize: vi.fn() };
      const copy = document.createElement('img');
      Object.defineProperty(copy, 'naturalWidth', { value: 512 });
      Object.defineProperty(copy, 'naturalHeight', { value: 341 });
      fitSlideToPicture({ element: copy, width: 6400, height: 4267, data: { width: 6400, height: 4267, photo: { url: photoUrl('c'), width: 6400, height: 4267 } } }, slideLike);
      expect(slideLike.calculateSize).not.toHaveBeenCalled();
    });

    it('a photo of another shape has its own size', async () => {
      const { slide } = await pickThird('6400x4267');
      expect([slide().width, slide().height]).toEqual([6400, 4267]);
    });

    it('the first copy failing: the photo itself, in a slide made anew; closing the sheet puts the figure\'s own picture back whole', async () => {
      const { user, pswp, breaks, slide, figures } = await pickThird('4800x6400');
      breaks();
      expect(slide().src).toBe(photoUrl('c'));
      expect(pswp.refreshSlideContent).toHaveBeenCalledTimes(2);
      await user.click(screen.getByRole('button', { name: 'Close photos' }));
      expect(slide().src).toBe((figures as { imageUrl: string }[])[0]!.imageUrl);
      expect(slide().photo).toBeUndefined();
    });

    it('a photo whose sharper files failed is asked for again when its own tile is tapped again', async () => {
      const { user, sheet, drawn, slide } = await pickThird('4800x6400');
      drawn(444, 592);
      await aside[0]!.fail();
      await aside[1]!.fail();
      expect(aside.map((a) => a.src)).toEqual([`${photoUrl('c')}/2048`, photoUrl('c')]);
      await user.click(within(sheet).getAllByRole('button', { name: /^Photo \d/ })[2]!);
      expect(aside.slice(2).map((a) => a.src)).toEqual([`${photoUrl('c')}/2048`]);
      await aside[2]!.ok();
      expect(slide().src).toBe(`${photoUrl('c')}/2048`);
    });

    it('the next photo asks for nothing by the last one\'s zoom', async () => {
      const { user, sheet, drawn, slide } = await pickThird('4800x6400');
      drawn(4000, 5333);
      await user.click(within(sheet).getByRole('button', { name: 'Next photo' }));
      expect(slide().src).toBe(`${photoUrl('0')}/512`);
      drawn(200, 266);
      expect(aside.map((a) => a.src).filter((u) => u.startsWith(photoUrl('0')))).toEqual([`${photoUrl('0')}/1024`]);
    });

    it('a photo whose size the list does not know, and the switch off, are shown whole as ever', async () => {
      const unknown = await pickThird('0x0');
      expect(unknown.slide().src).toBe(photoUrl('c'));
      expect(aside).toEqual([]);
    });
  });

  // DESK1: the sheet tries a failed tile again when it is picked; the large picture of it is tried again with it. A re-aim at
  // the address the slide already shows changes no state, so the slide that failed is refreshed here, and only that one.
  it('a photo the large picture failed to draw is tried again when it is picked again; one it drew is not asked again', async () => {
    fixturePhotos(5);
    const user = userEvent.setup();
    renderWithProviders(<FigureViewer figures={locals()} index={0} onClose={() => {}} />);
    await waitFor(() => expect(instances[0]?.initialized).toBe(true));
    const pswp = instances[0] as FakePswp & { currSlide?: { content: { isError: () => boolean } } };
    let failed = false;
    pswp.currSlide = { content: { isError: () => failed } };
    await user.click(await screen.findByRole('button', { name: '5 photos' }));
    const sheet = await screen.findByRole('dialog', { name: 'Photos' });
    const third = () => within(sheet).getAllByRole('button', { name: /^Photo \d/ })[2]!;
    await user.click(third());
    expect(pswp.refreshSlideContent).toHaveBeenCalledTimes(1);
    // drawn: picked again, nothing is asked again
    await user.click(third());
    expect(pswp.refreshSlideContent).toHaveBeenCalledTimes(1);
    // the slide says it cannot be loaded: picked again, that slide is made again (a fresh <img>), once per pick
    failed = true;
    await user.click(third());
    expect(pswp.refreshSlideContent).toHaveBeenCalledTimes(2);
    expect(pswp.refreshSlideContent).toHaveBeenLastCalledWith(0);
    expect(pswp.options.dataSource[0].src).toBe(`https://images.figurecollecting.com/d/${'c'.repeat(64)}`);
    // a different photo picked while the slide has failed is refreshed once, by the rewrite, not twice
    await user.click(within(sheet).getByRole('button', { name: 'Next photo' }));
    expect(pswp.refreshSlideContent).toHaveBeenCalledTimes(3);
  });

  // PHOTOS-ZOOM U2 (bug 6: only the photo in use zoomed): with the sheet open the gallery keeps to the figure's photos. At
  // fit, one finger never moves PhotoSwipe's own slides (a swipe steps the PHOTO); a pinch-in or a pan past the edge never
  // closes the viewer or changes the figure; a tap off the figure closes nothing. Closed, all of that is PhotoSwipe's again.
  describe('U2: the gallery while the Photos sheet is open', () => {
    const photoUrl = (c: string) => `https://images.figurecollecting.com/d/${c.repeat(64)}`;
    const atFit = { currZoomLevel: 1, zoomLevels: { initial: 1 } };
    const zoomedIn = { currZoomLevel: 2, zoomLevels: { initial: 1 } };
    const down = (p: FakePswp, id: number, x: number, y = 300) => p.dispatch('pointerDown', { originalEvent: { pointerId: id, clientX: x, clientY: y } });
    const move = (p: FakePswp, id: number, x: number, y = 300) => p.dispatch('pointerMove', { originalEvent: { pointerId: id, clientX: x, clientY: y } });
    const up = (p: FakePswp, id: number, x: number, y = 300) => p.dispatch('pointerUp', { originalEvent: { pointerId: id, clientX: x, clientY: y } });
    async function openWithSheet() {
      fixturePhotos(5);
      const user = userEvent.setup();
      const onClose = vi.fn();
      renderWithProviders(<FigureViewer figures={locals()} index={0} onClose={onClose} />);
      await waitFor(() => expect(instances[0]?.initialized).toBe(true));
      const pswp = instances[0]!;
      pswp.currSlide = { ...atFit };
      await user.click(await screen.findByRole('button', { name: '5 photos' }));
      const sheet = await screen.findByRole('dialog', { name: 'Photos' });
      return { user, onClose, pswp, sheet };
    }

    it('item 6: open, pinch-to-close and pan-to-next are off and one finger at fit is kept from the slides; closed, all as before', async () => {
      const { user, pswp } = await openWithSheet();
      expect(pswp.options.pinchToClose).toBe(false);
      expect(pswp.options.allowPanToNext).toBe(false);
      down(pswp, 1, 200);
      expect(move(pswp, 1, 150).defaultPrevented, 'one finger at fit').toBe(true);
      expect(pswp.dispatch('verticalDrag', { panY: 40 }).defaultPrevented, 'a drag down closes nothing').toBe(true);
      // zoomed in, the finger pans: PhotoSwipe's own
      pswp.currSlide = { ...zoomedIn };
      expect(move(pswp, 1, 120).defaultPrevented, 'zoomed, a pan').toBe(false);
      up(pswp, 1, 120);
      // two fingers at fit: a pinch, PhotoSwipe's own
      pswp.currSlide = { ...atFit };
      down(pswp, 2, 100);
      down(pswp, 3, 300);
      expect(move(pswp, 2, 80).defaultPrevented, 'a pinch').toBe(false);
      up(pswp, 2, 80);
      up(pswp, 3, 300);
      await user.click(screen.getByRole('button', { name: 'Close photos' }));
      expect(pswp.options.pinchToClose).toBe(true);
      expect(pswp.options.allowPanToNext).toBe(true);
      down(pswp, 4, 200);
      expect(move(pswp, 4, 150).defaultPrevented).toBe(false);
      expect(pswp.dispatch('verticalDrag', { panY: 40 }).defaultPrevented).toBe(false);
      up(pswp, 4, 150);
    });

    it('item 6: on close, pan-to-next goes back to what PhotoSwipe chose (off without touch), never simply on', async () => {
      fixturePhotos(5);
      const user = userEvent.setup();
      renderWithProviders(<FigureViewer figures={locals()} index={0} onClose={() => {}} />);
      await waitFor(() => expect(instances[0]?.initialized).toBe(true));
      const pswp = instances[0]!;
      // PhotoSwipe turns it off at init on a device with no touch
      act(() => {
        pswp.options.allowPanToNext = false;
      });
      await user.click(await screen.findByRole('button', { name: '5 photos' }));
      await screen.findByRole('dialog', { name: 'Photos' });
      await user.click(screen.getByRole('button', { name: 'Close photos' }));
      expect(pswp.options.allowPanToNext).toBe(false);
      expect(pswp.options.pinchToClose).toBe(true);
    });

    it('item 4 (unit): a one-finger swipe at fit steps the PHOTO, never the figure; short, upright, zoomed or two-finger moves do not', async () => {
      const { pswp, sheet } = await openWithSheet();
      const pressed = () => within(sheet).getAllByRole('button', { name: /^Photo \d/ }).findIndex((t) => t.getAttribute('aria-pressed') === 'true');
      const swipe = (id: number, dx: number, dy = 0) => {
        let prevented = false;
        act(() => {
          down(pswp, id, 300, 300);
          prevented = up(pswp, id, 300 + dx, 300 + dy).defaultPrevented;
        });
        return prevented;
      };
      expect(swipe(1, -80), 'a swipe left is the photos\'').toBe(true);
      expect(pressed()).toBe(1);
      expect(pswp.options.dataSource[0].src).toBe(photoUrl('b'));
      expect(pswp.currIndex, 'the same figure').toBe(0);
      swipe(2, 90);
      expect(pressed()).toBe(0);
      // at the first photo a swipe right goes nowhere: no wrap
      swipe(3, 90);
      expect(pressed()).toBe(0);
      // 39 px, upright: no step
      expect(swipe(4, -39)).toBe(false);
      expect(swipe(5, -60, -80)).toBe(false);
      expect(pressed()).toBe(0);
      // zoomed: a pan, no step
      pswp.currSlide = { ...zoomedIn };
      expect(swipe(6, -120)).toBe(false);
      pswp.currSlide = { ...atFit };
      // two fingers: no step
      act(() => {
        down(pswp, 7, 300);
        down(pswp, 8, 400);
        up(pswp, 7, 100);
        up(pswp, 8, 400);
      });
      expect(pressed()).toBe(0);
      // the last photo: a swipe left changes nothing, and never the figure
      for (let i = 0; i < 6; i++) swipe(10 + i, -80);
      expect(pressed()).toBe(4);
      expect(pswp.currIndex).toBe(0);
    });

    // review S1: closed, a swipe is PhotoSwipe's again (it changes FIGURE): nothing of it is prevented
    it('S1: with the sheet closed, a one-finger swipe at fit is PhotoSwipe\'s: neither its move nor its lift is prevented', async () => {
      const { user, pswp } = await openWithSheet();
      await user.click(screen.getByRole('button', { name: 'Close photos' }));
      expect(screen.queryByRole('dialog', { name: 'Photos' })).toBeNull();
      const before = pswp.options.dataSource[0].src;
      let moved = true;
      let lifted = true;
      act(() => {
        down(pswp, 1, 300);
        moved = move(pswp, 1, 220).defaultPrevented;
        lifted = up(pswp, 1, 220).defaultPrevented;
      });
      expect(moved, 'its move').toBe(false);
      expect(lifted, 'its lift').toBe(false);
      expect(pswp.options.dataSource[0].src, 'no photo stepped').toBe(before);
    });

    // review S2: the thresholds at their edges: 39 px no step, 40 px a step; across equal to down is no swipe
    it('S2: a 39 px swipe does not step, a 40 px one does; a move as far down as across does not', async () => {
      const { pswp, sheet } = await openWithSheet();
      const pressed = () => within(sheet).getAllByRole('button', { name: /^Photo \d/ }).findIndex((t) => t.getAttribute('aria-pressed') === 'true');
      const swipe = (id: number, dx: number, dy = 0) => {
        let prevented = false;
        act(() => {
          down(pswp, id, 300, 300);
          prevented = up(pswp, id, 300 + dx, 300 + dy).defaultPrevented;
        });
        return prevented;
      };
      expect(swipe(1, -39)).toBe(false);
      expect(pressed()).toBe(0);
      expect(swipe(2, -40)).toBe(true);
      expect(pressed()).toBe(1);
      expect(swipe(3, -50, 50), 'across equal to down').toBe(false);
      expect(swipe(4, -50, -50)).toBe(false);
      expect(pressed()).toBe(1);
      expect(swipe(5, -51, 50), 'across just more than down').toBe(true);
      expect(pressed()).toBe(2);
    });

    it('item 9: a tap off the figure closes neither the viewer nor the sheet; on the figure it still shows or hides the controls', async () => {
      const { pswp, onClose } = await openWithSheet();
      (pswp as FakePswp & { element: HTMLElement }).element = document.createElement('div');
      const tap = (el: Element) => act(() => pswp.options.tapAction.call(pswp, { x: 1, y: 1 }, { target: el }));
      tap(document.createElement('div'));
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByRole('dialog', { name: 'Photos' })).toBeInTheDocument();
      const img = document.createElement('img');
      img.className = 'pswp__img';
      tap(img);
      expect((pswp as FakePswp & { element: HTMLElement }).element).toHaveClass('pswp--ui-visible');
    });

    it('item 10: the sheet opened before the gallery is made: the gallery is made with pinch-to-close and pan-to-next off', async () => {
      fixturePhotos(5);
      renderWithProviders(<FigureViewer figures={locals()} index={0} onClose={() => {}} />);
      // the rail's Photos, before PhotoSwipe's chunk has arrived
      expect(instances).toHaveLength(0);
      fireEvent.click(screen.getByRole('button', { name: 'Photos' }));
      await waitFor(() => expect(instances[0]?.initialized).toBe(true));
      expect(screen.getByRole('dialog', { name: 'Photos' })).toBeInTheDocument();
      expect(instances[0]!.options.pinchToClose).toBe(false);
      expect(instances[0]!.options.allowPanToNext).toBe(false);
    });

    it('item 11: with a chosen photo in use and nothing picked, a swipe left shows the photo after the one in use', async () => {
      const { setPhotoChoice } = await import('../../../media/photoChoice');
      const { FIXTURE_SUB } = await import('../../../dev-fixtures/fixtures');
      setPhotoChoice(FIXTURE_SUB, FIXTURE_FIGURES[0]!._id, photoUrl('c'));
      onTestFinished(() => setPhotoChoice(FIXTURE_SUB, FIXTURE_FIGURES[0]!._id, null));
      const { pswp } = await openWithSheet();
      act(() => {
        down(pswp, 1, 300);
        up(pswp, 1, 200);
      });
      expect(pswp.options.dataSource[0].src).toBe(photoUrl('0'));
    });

    it('item 13 (SHOULD): open, the arrow keys step photos (kept from PhotoSwipe); closed, they are PhotoSwipe\'s (the figures)', async () => {
      const { user, pswp } = await openWithSheet();
      const key = (k: string) => {
        let prevented = false;
        act(() => {
          prevented = pswp.dispatch('keydown', { originalEvent: new KeyboardEvent('keydown', { key: k }) }).defaultPrevented;
        });
        return prevented;
      };
      expect(key('ArrowRight')).toBe(true);
      expect(pswp.options.dataSource[0].src).toBe(photoUrl('b'));
      expect(key('ArrowLeft')).toBe(true);
      expect(pswp.options.dataSource[0].src).toBe(photoUrl('a'));
      // other keys stay PhotoSwipe's (z zooms, Escape is the viewer's own)
      expect(key('z')).toBe(false);
      await user.click(screen.getByRole('button', { name: 'Close photos' }));
      expect(key('ArrowRight')).toBe(false);
    });
  });

  // PHOTOS-FIT U3 (point 4: the whole picture above the strip): the gallery reserves the larger of the Info summary and
  // what the Photos strip covers, and lays the picture out again whenever that changes
  describe('U3: the picture fits above the Photos strip', () => {
    /** jsdom lays nothing out: Info's summary ends `summary` px down a 400 px sheet; the strip's first tile ends 170 px down its sheet (it covers 182). */
    function laidOut(summary = 120) {
      const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
        return this.classList.contains('figure-viewer-sheet') || this.classList.contains('photos-sheet') ? 400 : 0;
      });
      const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        const bottom = this.classList.contains('figure-viewer-sheet__summary') ? summary : this.classList.contains('photos-sheet__tile') ? 170 : 0;
        return { top: 0, bottom } as DOMRect;
      });
      onTestFinished(() => {
        height.mockRestore();
        rect.mockRestore();
      });
    }

    it('item 1: open, the strip\'s 182 px is reserved and the picture laid out again; closed, the summary\'s 120 again', async () => {
      laidOut();
      fixturePhotos(5);
      const user = userEvent.setup();
      renderWithProviders(<FigureViewer figures={locals()} index={0} onClose={() => {}} />);
      await waitFor(() => expect(instances[0]?.initialized).toBe(true));
      const pswp = instances[0]!;
      expect(pswp.options.paddingFn().bottom).toBe(120);
      pswp.updateSize.mockClear();
      await user.click(await screen.findByRole('button', { name: '5 photos' }));
      await screen.findByRole('dialog', { name: 'Photos' });
      await waitFor(() => expect(pswp.options.paddingFn().bottom).toBe(182));
      expect(pswp.updateSize).toHaveBeenCalledWith(true);
      pswp.updateSize.mockClear();
      await user.click(screen.getByRole('button', { name: 'Close photos' }));
      expect(pswp.options.paddingFn().bottom).toBe(120);
      expect(pswp.updateSize).toHaveBeenCalledWith(true);
    });

    it('item 1: an Info summary taller than the strip is what is reserved (the larger of the two)', async () => {
      laidOut(200);
      fixturePhotos(5);
      const user = userEvent.setup();
      renderWithProviders(<FigureViewer figures={locals()} index={0} onClose={() => {}} />);
      await waitFor(() => expect(instances[0]?.initialized).toBe(true));
      await user.click(await screen.findByRole('button', { name: '5 photos' }));
      await screen.findByRole('dialog', { name: 'Photos' });
      await act(flushAll);
      expect(instances[0]!.options.paddingFn().bottom).toBe(200);
    });

    it('item 2: a cover told before the gallery is made is in its first layout; once the viewer is closed, the sheet\'s 0 changes nothing', async () => {
      laidOut();
      fixturePhotos(5);
      renderWithProviders(<FigureViewer figures={locals()} index={0} onClose={() => {}} />);
      expect(instances).toHaveLength(0);
      fireEvent.click(screen.getByRole('button', { name: 'Photos' }));
      await screen.findByRole('dialog', { name: 'Photos' });
      await waitFor(() => expect(instances[0]?.initialized).toBe(true));
      await waitFor(() => expect(within(screen.getByRole('dialog', { name: 'Photos' })).getAllByRole('button', { name: /^Photo \d/ })).toHaveLength(5));
      expect(instances[0]!.options.paddingFn().bottom).toBe(182);
      // the viewer's X takes the gallery down; the sheet closing after it tells 0 to no gallery
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      expect(instances[0]!.destroyed).toBe(true);
      expect(() => fireEvent.click(screen.getByRole('button', { name: 'Close photos' }))).not.toThrow();
    });
  });

  it('says nothing for a figure with one photo, nor for one with no local item', async () => {
    fixturePhotos(1);
    const one = renderWithProviders(<FigureViewer figures={locals()} index={0} onClose={() => {}} />);
    await waitFor(() => expect(instances).toHaveLength(1));
    await act(flushAll);
    expect(screen.queryByRole('button', { name: /photos$/ })).toBeNull();
    one.unmount();
    fixturePhotos(5);
    renderWithProviders(<FigureViewer figures={FIXTURE_FIGURES} index={0} onClose={() => {}} />);
    await act(flushAll);
    expect(screen.queryByRole('button', { name: /photos$/ })).toBeNull();
  });
});
