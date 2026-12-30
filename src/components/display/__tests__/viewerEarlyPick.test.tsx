// VIEWER-EARLY-PICK: PhotoSwipe's code comes after the viewer is on the screen, and the Photos sheet can be used before it. A photo
// picked by then is the large picture once the gallery opens. Here the code arrives when the test says.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { pictureSizes } from '../../../config/serverFeatures';
import { FIXTURE_FIGURES, setFixtureMode } from '../../../dev-fixtures/fixtures';
import { flushAll, renderWithProviders } from '../../../test/testUtils';
import { FigureViewer } from '../FigureViewer';

interface Slide {
  src?: string;
}
/** The gallery as far as the viewer uses it at its opening. */
class Gallery {
  static all: Gallery[] = [];
  options: { dataSource: Slide[]; index: number };
  currIndex: number;
  /** What the slide in view was last made from. */
  shown: string | undefined;
  currSlide = { content: { isError: () => false } };
  constructor(options: Gallery['options']) {
    this.options = options;
    this.currIndex = options.index;
    Gallery.all.push(this);
  }
  on() {}
  updateSize() {}
  destroy() {}
  init() {
    this.shown = this.options.dataSource[this.currIndex]!.src;
  }
  refreshSlideContent(i: number) {
    if (i === this.currIndex) this.shown = this.options.dataSource[i]!.src;
  }
}

const photo = (c: string) => `https://images.figurecollecting.com/d/${c.repeat(64)}`;
const figures = FIXTURE_FIGURES.map((f) => ({ ...f, local: { headId: f._id, kind: 'owned', sync: 'known', asOf: null, copies: [] } })) as never as typeof FIXTURE_FIGURES;
let arrives: () => void;

beforeEach(() => {
  Gallery.all = [];
  const code = new Promise<void>((resolve) => (arrives = resolve));
  vi.doMock('photoswipe', async () => {
    await code;
    return { default: Gallery };
  });
  vi.doMock('photoswipe/style.css', () => ({}));
  setFixtureMode(true);
  window.history.pushState({}, '', '/?fxphotos=1&fxphotocount=5');
});
afterEach(() => {
  pictureSizes.value = false;
  setFixtureMode(false);
  window.history.pushState({}, '', '/');
});

async function openSheet() {
  const user = userEvent.setup();
  const view = renderWithProviders(<FigureViewer figures={figures} index={0} onClose={() => {}} />);
  await user.click(await screen.findByRole('button', { name: '5 photos' }));
  const sheet = await screen.findByRole('dialog', { name: 'Photos' });
  const tap = (n: number) => user.click(within(sheet).getAllByRole('button', { name: /^Photo \d/ })[n - 1]!);
  return { rerender: view.rerender, tap, user };
}
const opens = async () => {
  expect(Gallery.all).toHaveLength(0);
  await act(async () => arrives());
  await waitFor(() => expect(Gallery.all).toHaveLength(1));
  await act(flushAll);
  return Gallery.all[0]!;
};

it('a photo picked before the gallery is there is the large picture once it opens; the last pick wins', async () => {
  const { tap } = await openSheet();
  await tap(2);
  await tap(3);
  const gallery = await opens();
  expect(gallery.shown).toBe(photo('c'));
  // from here on as ever: another tile, and that one again
  await tap(4);
  expect(gallery.shown).toBe(photo('0'));
  await tap(3);
  expect(gallery.shown).toBe(photo('c'));
});

it('by size as well: the picked photo stands from its tile\'s copy', async () => {
  pictureSizes.value = true;
  const { tap } = await openSheet();
  await tap(3);
  expect((await opens()).shown).toBe(`${photo('c')}/512`);
});

it('picked and the sheet closed again before the gallery is there: the figure\'s own picture', async () => {
  const { tap, user } = await openSheet();
  await tap(3);
  await user.click(screen.getByRole('button', { name: 'Close photos' }));
  expect((await opens()).shown).toBe(FIXTURE_FIGURES[0]!.imageUrl);
});

it('a photo the figure takes up before the gallery is there ("Use for me") is the large picture too', async () => {
  const { rerender } = await openSheet();
  rerender(<FigureViewer figures={figures.map((f, i) => (i === 0 ? { ...f, imageUrl: photo('b') } : f))} index={0} onClose={() => {}} />);
  expect((await opens()).shown).toBe(photo('b'));
});
