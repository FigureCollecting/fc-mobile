// HL-APP: the price on a tile: on the plate, on the caption and on a bare picture, spoken, and never a "no price" mark.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/preact';
import type { Figure } from '@figurecollecting/fc-shared';

import { JustifiedRows } from '../JustifiedRows';
import { renderWithProviders } from '../../../test/testUtils';
import { FIXTURE_FIGURES, getFixtureFigures } from '../../../dev-fixtures/fixtures';
import { PRICE_INSET_PX, priceFits } from '../priceFit';

const REM = FIXTURE_FIGURES.find((f) => f._id === 'fx-rem')!;
const withPrice = (figure: Figure, price?: object) => ({ ...figure, local: { kind: 'owned', sync: 'known', asOf: null, ...(price === undefined ? {} : { price }) } }) as unknown as Figure;
const FROM = { usdFrom: '85.33', freshUntil: 0, asOf: '' };
const RANGE = { ...FROM, usdTo: '129.99' };
const PLATE = { ...REM, imageUrl: undefined } as Figure;

const draw = (figure: Figure, labels = false) => renderWithProviders(<JustifiedRows figures={[figure]} density="compact" labels={labels} />).container;

describe('JustifiedRows: the price on a tile', () => {
  it('on a plate it stands over the name, so the name and maker stay where they are', () => {
    const plate = draw(withPrice(PLATE, FROM)).querySelector('.jrows__plate')!;
    expect([...plate.children].map((c) => c.textContent)).toEqual(['from ≈ $85.33', 'Rem', 'Good Smile Company']);
  });

  it('on a captioned picture it stands over the name', () => {
    const caption = draw(withPrice(REM, RANGE), true).querySelector('.jrows__caption')!;
    expect([...caption.children].map((c) => c.textContent)).toEqual(['≈ $85.33 to $129.99', 'Rem', 'Good Smile Company']);
  });

  it('with the labels off the price still shows, alone', () => {
    const caption = draw(withPrice(REM, FROM)).querySelector('.jrows__caption')!;
    expect([...caption.children].map((c) => c.textContent)).toEqual(['from ≈ $85.33']);
  });

  it('keeps each amount whole: a narrow tile breaks the line only between words', () => {
    const price = draw(withPrice(REM, RANGE)).querySelector('.jrows__price')!;
    expect([...price.children].map((c) => c.textContent)).toEqual(['≈', '$85.33', 'to', '$129.99']);
    expect(price.textContent).toBe('≈ $85.33 to $129.99');
  });

  describe('a tile too narrow for a whole amount (a measured browser)', () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });
    /** A browser's text measure, `px` per character at the tile's font. */
    const measuring = (px: number) => {
      const fonts: string[] = [];
      vi.stubGlobal(
        'OffscreenCanvas',
        class {
          getContext() {
            return {
              set font(f: string) {
                fonts.push(f);
              },
              measureText: (t: string) => ({ width: t.length * px }),
            };
          }
        },
      );
      return fonts;
    };
    const tile = (c: HTMLElement) => c.querySelector<HTMLElement>('.jrows__item')!;

    it('draws no price, keeps it spoken, and moves nothing', () => {
      measuring(1000);
      const container = draw(withPrice(PLATE, RANGE));
      expect(container.querySelector('.jrows__price')).toBeNull();
      expect(tile(container)).toHaveAttribute('data-price-fit', 'no');
      expect(screen.getByRole('button').textContent).toContain('Rem, about 85.33 US dollars to 129.99 US dollars');
    });

    it('draws it where the widest word fits, measured in the tile\'s own font', () => {
      const fonts = measuring(1);
      const container = draw(withPrice(PLATE, RANGE));
      expect(container.querySelector('.jrows__price')).toHaveTextContent('≈ $85.33 to $129.99');
      expect(tile(container)).not.toHaveAttribute('data-price-fit');
      expect(fonts.at(-1)).toMatch(/^600 11px /);
    });
  });

  describe('priceFits', () => {
    const width = (t: string) => t.length * 7;
    it('compares the widest word, with the tile\'s inset, against the tile', () => {
      // widest word "$129.99": 7 characters, 49 px
      expect(priceFits(RANGE, 49 + PRICE_INSET_PX, width)).toBe(true);
      expect(priceFits(RANGE, 49 + PRICE_INSET_PX - 1, width)).toBe(false);
      expect(priceFits(FROM, 42 + PRICE_INSET_PX, width)).toBe(true);
    });
    it('with no measure (no browser canvas) it draws the price', () => {
      expect(priceFits(RANGE, 1, undefined)).toBe(true);
    });
  });

  it('is spoken as words after the name, the drawn one hidden from screen readers', () => {
    const container = draw(withPrice(REM, RANGE), true);
    expect(screen.getByRole('button').textContent).toContain('Rem, about 85.33 US dollars to 129.99 US dollars');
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
