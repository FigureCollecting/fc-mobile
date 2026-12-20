// HL-APP: the price where one figure is read (the Info card, the figure page) and on a catalogue search row.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { create } from '@bufbuild/protobuf';
import { ProductCardSchema, SearchProductsResponseSchema, type PriceHeadline } from '@figurecollecting/fc-api-contract';
import type { Figure } from '@figurecollecting/fc-shared';

vi.mock('framer-motion', () => import('../../test/framerMotionMock'));

import { Discover } from '../Discover';
import { FigureDetail } from '../FigureDetail';
import { FigureDetailContent } from '../../components/display/FigureDetailContent';
import { renderWithProviders } from '../../test/testUtils';
import { localRig } from '../../local/__tests__/localHarness';
import { seedFigures, seedPrice } from '../../local/__tests__/seedFigures';
import { localSession } from '../../local/session';
import { headOf } from '../../sync/__tests__/engineSupport';
import { FIXTURE_FIGURES } from '../../dev-fixtures/fixtures';

afterEach(() => {
  localSession.value = undefined;
});

describe('the Info card', () => {
  const price = { usdFrom: '85.33', usdTo: '129.99', freshUntil: 0, asOf: '2026-12-01T18:00:00.000000Z' };
  const figure = (p?: object) => ({ ...FIXTURE_FIGURES[0]!, note: 'boxed', local: { headId: 'h', kind: 'owned', sync: 'known', asOf: null, ...(p === undefined ? {} : { price: p }) } }) as unknown as Figure;
  const rows = (c: HTMLElement) => [...c.querySelectorAll('.figure-viewer-sheet__row')];

  it('shows the price in its last row, so no other row moves when one arrives, with the day it was seen', () => {
    const before = rows(renderWithProviders(<FigureDetailContent figure={figure()} index={0} total={1} />).container).map((r) => r.textContent);
    const after = rows(renderWithProviders(<FigureDetailContent figure={figure(price)} index={0} total={1} />).container);
    expect(before.some((t) => t?.startsWith('Price'))).toBe(false);
    expect(after.slice(0, -1).map((r) => r.textContent)).toEqual(before);
    const last = within(after.at(-1) as HTMLElement);
    expect(last.getByText('Price')).toBeInTheDocument();
    expect(after.at(-1)!.querySelector('[aria-hidden="true"]')).toHaveTextContent(/^≈ \$85 to \$130$/);
    expect(last.getByText('about 85 US dollars to 130 US dollars')).toHaveClass('sr-only');
    expect(last.getByText('Seen Dec 1, 2026')).toBeInTheDocument();
  });
});

describe('the figure page', () => {
  const section = () => screen.queryByRole('heading', { name: 'Price' })?.closest('section');

  it('shows the price after everything else, and takes it away at its fresh_until', async () => {
    const r = await localRig();
    await seedFigures(r, [{ title: 'Brief', price: seedPrice('85.33', { freshForMs: 1_500 }) }]);
    renderWithProviders(<FigureDetail />, { initialPath: `/figure/${headOf(0)}` });
    await screen.findByRole('heading', { level: 1 });
    expect(section()).toHaveTextContent('from ≈ $85');
    expect(section()!.nextElementSibling).toHaveClass('figure-detail__bottom-spacer');
    await waitFor(() => expect(section()).toBeUndefined(), { timeout: 4_000 });
  });

  it('has no Price section for a figure without one', async () => {
    const r = await localRig();
    await seedFigures(r, [{ title: 'Plain' }]);
    renderWithProviders(<FigureDetail />, { initialPath: `/figure/${headOf(0)}` });
    await screen.findByRole('heading', { level: 1 });
    expect(section()).toBeUndefined();
  });
});

describe('a catalogue search row', () => {
  async function search(priceHeadline?: PriceHeadline) {
    const r = await localRig();
    r.clients.searchProducts.mockResolvedValue(
      create(SearchProductsResponseSchema, { products: [create(ProductCardSchema, { headId: headOf(20), title: { value: 'Racing Miku', asOf: '2026-10-01T09:30:00.000000Z' }, ...(priceHeadline === undefined ? {} : { priceHeadline }) })] }),
    );
    renderWithProviders(<Discover />);
    await userEvent.setup().type(screen.getByRole('searchbox'), 'racing');
    const row = within(await screen.findByRole('list', { name: 'Catalog results' })).getByRole('listitem');
    return { r, row };
  }

  it('shows the price and speaks it after the name, with no request for it', async () => {
    const { r, row } = await search(seedPrice('85.33'));
    expect(row).toHaveTextContent('from ≈ $85');
    expect(row).not.toHaveTextContent('85.33');
    expect(within(row).getByRole('button', { name: 'Racing Miku, from about 85 US dollars' })).toBeInTheDocument();
    expect(r.clients.compare).not.toHaveBeenCalled();
    expect(r.clients.getProducts).not.toHaveBeenCalled();
  });

  it('keeps the line the price stood on when it expires, so the rows below do not move', async () => {
    const { row } = await search(seedPrice('85.33', { freshForMs: 2_000 }));
    await waitFor(() => expect(row).not.toHaveTextContent('$'), { timeout: 4_000 });
    expect(row.querySelector('.discover-results__price')).not.toBeNull();
    expect(within(row).getByRole('button', { name: 'Racing Miku' })).toBeInTheDocument();
  });

  it('without one there is no line and the name alone', async () => {
    const { row } = await search();
    expect(row.querySelector('.discover-results__price')).toBeNull();
    expect(within(row).getByRole('button', { name: 'Racing Miku' })).toBeInTheDocument();
  });
});
