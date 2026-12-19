// HL-APP: the price on a tile: on the plate, on the caption and on a bare picture, spoken, and never a "no price" mark.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor } from '@testing-library/preact';
import type { Figure } from '@figurecollecting/fc-shared';

import { JustifiedRows } from '../JustifiedRows';
import { renderWithProviders } from '../../../test/testUtils';
import { FIXTURE_FIGURES, getFixtureFigures } from '../../../dev-fixtures/fixtures';

const REM = FIXTURE_FIGURES.find((f) => f._id === 'fx-rem')!;
const withPrice = (figure: Figure, price?: object) => ({ ...figure, local: { kind: 'owned', sync: 'known', asOf: null, ...(price === undefined ? {} : { price }) } }) as unknown as Figure;
const FROM = { usdFrom: '85.33', freshUntil: 0, asOf: '' };
const RANGE = { ...FROM, usdTo: '129.99' };
const PLATE = { ...REM, imageUrl: undefined } as Figure;

const draw = (figure: Figure, labels = false) => renderWithProviders(<JustifiedRows figures={[figure]} density="compact" labels={labels} />).container;

describe('JustifiedRows: the price on a tile', () => {
  it('on a plate it stands over the name, so the name and maker stay where they are', () => {
    const plate = draw(withPrice(PLATE, FROM)).querySelector('.jrows__plate')!;
    expect([...plate.children].map((c) => c.textContent)).toEqual(['from ≈ $85', 'Rem', 'Good Smile Company']);
  });

  it('on a captioned picture it stands over the name', () => {
    const caption = draw(withPrice(REM, RANGE), true).querySelector('.jrows__caption')!;
    expect([...caption.children].map((c) => c.textContent)).toEqual(['≈ $85 to $130', 'Rem', 'Good Smile Company']);
  });

  it('with the labels off the price still shows, alone', () => {
    const caption = draw(withPrice(REM, FROM)).querySelector('.jrows__caption')!;
    expect([...caption.children].map((c) => c.textContent)).toEqual(['from ≈ $85']);
  });

  it('keeps each amount whole: a narrow tile breaks the line only between words', () => {
    const price = draw(withPrice(REM, RANGE)).querySelector('.jrows__price')!;
    expect([...price.children].map((c) => c.textContent)).toEqual(['≈', '$85', 'to', '$130']);
    expect(price.textContent).toBe('≈ $85 to $130');
  });

  describe('a price that does not fit its tile, measured as laid out (A8)', () => {
    /** Where the browser lays out a word of the price: inside the 100 x 100 tile, or past one of its edges. */
    let word: Partial<DOMRect>;
    const rect = (r: Partial<DOMRect>) => ({ left: 10, right: 50, top: 60, bottom: 75, x: 10, y: 60, width: 40, height: 15, toJSON: () => r, ...r }) as DOMRect;
    beforeEach(() => {
      word = {};
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        if (this.classList.contains('jrows__item')) return rect({ left: 0, right: 100, top: 0, bottom: 100 });
        return rect(this.parentElement?.classList.contains('jrows__price') ? word : {});
      });
    });
    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    });
    const tile = (c: HTMLElement) => c.querySelector<HTMLElement>('.jrows__item')!;

    it.each<[string, Partial<DOMRect>]>([
      ['past its right edge', { right: 101 }],
      ['past its left edge', { left: -1 }],
      ['above it (large text, many lines)', { top: -1 }],
      ['below it', { bottom: 101 }],
    ])('a word %s: draws no price, keeps it spoken', async (_where, at) => {
      word = at;
      const container = draw(withPrice(PLATE, RANGE));
      await waitFor(() => expect(container.querySelector('.jrows__price')).toBeNull());
      expect(tile(container)).toHaveAttribute('data-price-fit', 'no');
      expect(screen.getByRole('button').textContent).toContain('Rem, about 85 US dollars to 130 US dollars');
    });

    it('every word inside: drawn, half a pixel of rounding allowed', async () => {
      word = { left: -0.4, right: 100.4, top: -0.4, bottom: 100.4 };
      const container = draw(withPrice(PLATE, RANGE));
      await new Promise((r) => setTimeout(r, 20));
      expect(container.querySelector('.jrows__price')).toHaveTextContent('≈ $85 to $130');
      expect(tile(container)).not.toHaveAttribute('data-price-fit');
    });

    it('measures again on a new layout (another density): a price that fits now is drawn again', async () => {
      word = { right: 150 };
      const figure = withPrice(PLATE, RANGE);
      const r = renderWithProviders(<JustifiedRows figures={[figure]} density="compact" />);
      await waitFor(() => expect(r.container.querySelector('.jrows__price')).toBeNull());
      word = {};
      r.rerender(<JustifiedRows figures={[figure]} density="gallery" />);
      await waitFor(() => expect(r.container.querySelector('.jrows__price')).not.toBeNull());
      expect(tile(r.container)).not.toHaveAttribute('data-price-fit');
    });

    it('a new amount on the same tile is measured on its own', async () => {
      word = { right: 150 };
      const r = renderWithProviders(<JustifiedRows figures={[withPrice(PLATE, RANGE)]} density="compact" />);
      await waitFor(() => expect(r.container.querySelector('.jrows__price')).toBeNull());
      word = {};
      r.rerender(<JustifiedRows figures={[withPrice(PLATE, FROM)]} density="compact" />);
      await waitFor(() => expect(r.container.querySelector('.jrows__price')).toHaveTextContent('from ≈ $85'));
    });

    it('measures again once the page fonts finish loading', async () => {
      const fonts = new EventTarget();
      vi.stubGlobal('document', Object.assign(document, { fonts }));
      word = { right: 150 };
      const container = draw(withPrice(PLATE, RANGE));
      await waitFor(() => expect(container.querySelector('.jrows__price')).toBeNull());
      word = {};
      act(() => void fonts.dispatchEvent(new Event('loadingdone')));
      await waitFor(() => expect(container.querySelector('.jrows__price')).not.toBeNull());
    });
  });

  it('is spoken as words after the name, the drawn one hidden from screen readers', () => {
    const container = draw(withPrice(REM, RANGE), true);
    expect(screen.getByRole('button').textContent).toContain('Rem, about 85 US dollars to 130 US dollars');
    expect(container.querySelector('.jrows__price')!.closest('[aria-hidden="true"]')).not.toBeNull();
  });

  it('no price: no mark, no word, no empty line; the same tile as before', () => {
    const container = draw(withPrice(REM));
    expect(container.querySelector('.jrows__price')).toBeNull();
    expect(container.querySelector('.jrows__caption')).toBeNull();
    expect(screen.getByRole('button', { name: /^Rem$/ })).toBeInTheDocument();
  });

  it('a price arriving changes no tile size', () => {
    const sizes = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>('.jrows, .jrows__row, .jrows__item')].map((e) => [e.style.height, e.style.width]);
    expect(sizes(draw(withPrice(REM, RANGE), true))).toEqual(sizes(draw(withPrice(REM), true)));
  });
});

describe('the priced fixtures (?fxprice=1)', () => {
  it('carry one price, a range and none, only when asked for', () => {
    history.replaceState(null, '', '/?fxprice=1');
    const figures = getFixtureFigures();
    history.replaceState(null, '', '/');
    const prices = figures.map((f) => (f as unknown as { local: { price?: { usdTo?: string } } }).local.price);
    expect(prices.some((p) => p === undefined)).toBe(true);
    expect(prices.some((p) => p?.usdTo !== undefined)).toBe(true);
    expect(prices.some((p) => p !== undefined && p.usdTo === undefined)).toBe(true);
    expect(getFixtureFigures()).toBe(FIXTURE_FIGURES);
  });
});
