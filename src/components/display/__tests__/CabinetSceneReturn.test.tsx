import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, render, waitFor } from '@testing-library/preact';
import { CabinetScene } from '../CabinetScene';
import { DEFAULT_CASE_PREFS } from '../casePrefs';
import { FIXTURE_FIGURES } from '../../../dev-fixtures/fixtures';

// CASE-BLANK-RETURN: a figure whose picture was read before, its element made anew, stands as its plate where the browser
// is still fetching the picture after the wait; the picture stays in its element meanwhile, hidden.

vi.mock('../alphaMargin', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../alphaMargin')>()),
  useAlphaMarginsOf: (urls: readonly string[]) => new Map(urls.map((u) => [u, { top: 0.1, bottom: 0.1, left: 0.1, right: 0.1 }] as const)),
  useContactBand: () => null,
  getAlphaMask: () => null,
}));

const proto = HTMLImageElement.prototype as { decode?: () => Promise<void> };
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete proto.decode;
});

const FIGURE = FIXTURE_FIGURES[0];
const masked = () => ({ url: 'https://images.test/a.webp', maskUrl: 'https://images.test/a-mask.png', width: 550, height: 800 });

describe.each([
  ['a cut-out', undefined],
  ['a masked photo', masked],
])('CabinetScene: %s read before, its element made anew', (_, imageFor) => {
  const open = () => {
    const { container } = render(<CabinetScene figures={[FIGURE]} onSelect={() => {}} prefs={DEFAULT_CASE_PREFS} imageFor={imageFor} />);
    const figure = container.querySelector<HTMLElement>('button.cab-figure')!;
    return { figure, art: () => figure.querySelector<HTMLElement>('.cab-figure__art')!, plate: () => figure.querySelector('.cab-figure__plate') };
  };

  it('stands as its plate past the wait until the picture is decoded, then is the same picture', async () => {
    vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(false);
    const land: (() => void)[] = [];
    proto.decode = () => new Promise<void>((resolve) => void land.push(resolve));
    const { figure, art, plate } = open();
    const made = art();
    expect(plate(), 'no plate before the wait').toBeNull();
    await waitFor(() => expect(plate()?.textContent).toBe(FIGURE.name));
    expect(figure.dataset.grounded).toBe('0');
    expect(made.style.visibility).toBe('hidden');
    await act(async () => {
      land.forEach((l) => l());
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(plate()).toBeNull();
    expect(figure.dataset.grounded).toBe('1');
    expect(art()).toBe(made);
    expect(made.style.visibility).toBe('');
  });

  it('is drawn at once where the browser still has the picture', () => {
    const { figure, plate } = open();
    expect(plate()).toBeNull();
    expect(figure.dataset.grounded).toBe('1');
  });
});
