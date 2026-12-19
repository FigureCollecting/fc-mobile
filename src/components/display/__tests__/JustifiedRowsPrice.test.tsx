// HL-APP: the price on a tile: on the plate, on the caption and on a bare picture, spoken, and never a "no price" mark.
import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/preact';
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

  it('keeps each amount whole: a narrow tile breaks the line only between the two parts', () => {
    const price = draw(withPrice(REM, RANGE)).querySelector('.jrows__price')!;
    expect([...price.children].map((c) => c.textContent)).toEqual(['≈ $85.33', 'to $129.99']);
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
