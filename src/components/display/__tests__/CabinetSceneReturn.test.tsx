import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, render, waitFor } from '@testing-library/preact';
import { CabinetScene } from '../CabinetScene';
import { DEFAULT_CASE_PREFS } from '../casePrefs';
import { FIXTURE_FIGURES } from '../../../dev-fixtures/fixtures';

// CASE-BLANK-RETURN: a figure whose picture was read before, its element made anew, stands as its plate where the browser
// is still fetching the picture after the wait; the picture's element stands meanwhile, hidden, a masked one's CSS asking for
// nothing until the picture is in.

vi.mock('../alphaMargin', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../alphaMargin')>()),
  useAlphaMarginsOf: (urls: readonly string[]) => new Map(urls.map((u) => [u, { top: 0.1, bottom: 0.1, left: 0.1, right: 0.1 }] as const)),
  useContactBand: () => null,
  getAlphaMask: () => null,
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const FIGURE = FIXTURE_FIGURES[0];
const PHOTO = 'https://images.test/a.webp';
const MASK = 'https://images.test/a-mask.png';
const masked = () => ({ url: PHOTO, maskUrl: MASK, width: 550, height: 800 });

describe.each([
  ['a cut-out', undefined],
  ['a masked photo', masked],
])('CabinetScene: %s read before, its element made anew', (_, imageFor) => {
  const open = () => {
    const { container } = render(<CabinetScene figures={[FIGURE]} onSelect={() => {}} prefs={DEFAULT_CASE_PREFS} imageFor={imageFor} />);
    const figure = container.querySelector<HTMLElement>('button.cab-figure')!;
    return { figure, art: () => figure.querySelector<HTMLElement>('.cab-figure__art')!, plate: () => figure.querySelector('.cab-figure__plate') };
  };
  const drawnByCss = (art: HTMLElement) => [art.style.backgroundImage, art.style.maskImage].filter((v) => v !== '');

  it('stands as its plate past the wait until the picture has loaded, then is the same picture', async () => {
    let held = false;
    vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockImplementation(() => held);
    vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockImplementation(() => (held ? 550 : 0));
    const made: HTMLImageElement[] = [];
    const RealImage = Image;
    vi.stubGlobal('Image', function () {
      const img = new RealImage();
      made.push(img);
      return img;
    });
    const { figure, art, plate } = open();
    const drawn = art();
    expect(plate(), 'no plate before the wait').toBeNull();
    // CASE-PLATE-FLAKE: the figure says where its returning picture stands, so a plate for a late picture is told from one
    // for an alpha not read; a cut-out draws its own image, so it is never 'asked'
    expect(figure.dataset.picture).toBe(imageFor ? 'asked' : 'in');
    expect(drawnByCss(drawn)).toEqual([]);
    await waitFor(() => expect(plate()?.textContent).toBe(FIGURE.name));
    expect(figure.dataset.picture).toBe('plate');
    expect(figure.dataset.grounded).toBe('0');
    expect(drawn.style.visibility).toBe('hidden');
    held = true;
    act(() => {
      for (const img of imageFor ? made : [drawn]) img.dispatchEvent(new Event('load'));
    });
    vi.unstubAllGlobals();
    expect(plate()).toBeNull();
    expect(figure.dataset.picture).toBe('in');
    expect(figure.dataset.grounded).toBe('1');
    expect(art()).toBe(drawn);
    expect(drawn.style.visibility).toBe('');
    expect(drawnByCss(drawn)).toEqual(imageFor ? [PHOTO, MASK].map((u) => expect.stringContaining(u)) : []);
  });

  it('is drawn at once where the browser still has the picture', () => {
    const { figure, art, plate } = open();
    expect(plate()).toBeNull();
    expect(figure.dataset.picture).toBe('in');
    expect(figure.dataset.grounded).toBe('1');
    expect(drawnByCss(art())).toHaveLength(imageFor ? 2 : 0);
  });
});
