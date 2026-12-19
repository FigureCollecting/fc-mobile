// HL-APP: the card's price on the Collection screen, from the local store: shown, sorted, filtered, gone at its
// fresh_until with the page open or offline, with no request of its own.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { Code, ConnectError } from '@connectrpc/connect';

vi.mock('framer-motion', () => import('../../test/framerMotionMock'));

import { Collection } from '../Collection';
import { renderWithProviders } from '../../test/testUtils';
import { localRig } from '../../local/__tests__/localHarness';
import { seedFigures, seedPrice } from '../../local/__tests__/seedFigures';
import { localSession } from '../../local/session';

afterEach(() => {
  localSession.value = undefined;
});

const names = (container: HTMLElement) => [...container.querySelectorAll('.jrows__plate-name')].map((e) => e.textContent);
const prices = (container: HTMLElement) => [...container.querySelectorAll('.jrows__price')].map((e) => e.textContent);

const FIVE = [
  { title: 'Plain' },
  { title: 'Dear', price: seedPrice('1250.00') },
  { title: 'Cheap', price: seedPrice('9.99') },
  { title: 'Ranged', price: seedPrice('85.33', { usdTo: '129.99' }) },
  { title: 'Other plain' },
];

describe('Collection: the lowest price on each card', () => {
  it('A1: one price, a range and nothing at all', async () => {
    const r = await localRig();
    await seedFigures(r, FIVE);
    const { container } = renderWithProviders(<Collection />, { initialPath: '/?layout=rows' });
    await waitFor(() => expect(names(container)).toHaveLength(5));
    expect(prices(container)).toEqual(['from ≈ $1,250.00', 'from ≈ $9.99', '≈ $85.33 to $129.99']);
    expect(screen.getByRole('button', { name: 'Plain' })).not.toHaveTextContent(/\$|n\/a|≈/);
    expect(screen.getByRole('button', { name: /^Ranged, about 85\.33 US dollars to 129\.99 US dollars/ })).toBeInTheDocument();
  });

  it('A3: sorts by price both ways, figures without one last in both', async () => {
    const r = await localRig();
    await seedFigures(r, FIVE);
    const user = userEvent.setup();
    const { container, currentPath } = renderWithProviders(<Collection />, { initialPath: '/?layout=rows' });
    await waitFor(() => expect(names(container)).toHaveLength(5));
    await user.click(screen.getByRole('button', { name: 'Refine' }));
    const sort = await screen.findByRole('group', { name: 'Sort' });
    await user.click(within(sort).getByRole('button', { name: 'Price' }));
    await waitFor(() => expect(names(container)).toEqual(['Cheap', 'Ranged', 'Dear', 'Plain', 'Other plain']));
    expect(currentPath()).toContain('sort=price');
    await user.click(within(sort).getByRole('button', { name: 'Sort ascending' }));
    await waitFor(() => expect(names(container)).toEqual(['Dear', 'Ranged', 'Cheap', 'Plain', 'Other plain']));
  });

  it('A4: the price filter hides what has no price and says how many; Clear brings them back', async () => {
    const r = await localRig();
    await seedFigures(r, FIVE);
    const user = userEvent.setup();
    const { container, currentPath } = renderWithProviders(<Collection />, { initialPath: '/?layout=rows' });
    await waitFor(() => expect(names(container)).toHaveLength(5));
    await user.click(screen.getByRole('button', { name: 'Refine' }));
    await user.click(await screen.findByRole('tab', { name: 'Price' }));
    expect(screen.queryByText(/without a price/)).toBeNull();
    await user.click(screen.getByRole('button', { name: /^Under \$50/ }));
    await waitFor(() => expect(names(container)).toEqual(['Cheap']));
    await user.click(screen.getByRole('button', { name: /^\$50 to \$100/ }));
    await waitFor(() => expect(names(container)).toEqual(['Cheap', 'Ranged']));
    expect(screen.getByText('2 figures without a price are hidden.')).toBeInTheDocument();
    expect(screen.getByRole('listitem', { name: 'Remove filter Under $50' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(names(container)).toHaveLength(5));
    expect(currentPath()).not.toContain('price');
    expect(screen.queryByText(/without a price/)).toBeNull();
  });

  it('A2: a price goes at its fresh_until with the page open and the server out of reach, and the sort moves the figure last', async () => {
    const r = await localRig();
    await seedFigures(r, [{ title: 'Brief', price: seedPrice('9.99', { freshForMs: 1_500 }) }, { title: 'Lasting', price: seedPrice('20.00') }]);
    r.server.fault('status', { kind: 'throw', error: new ConnectError('down', Code.Unavailable) });
    await act(() => r.engine.trigger('manual'));
    expect(r.engine.state.value.reachability).toBe('unreachable');
    const { container } = renderWithProviders(<Collection />, { initialPath: '/?layout=rows&sort=price' });
    await waitFor(() => expect(prices(container)).toEqual(['from ≈ $9.99', 'from ≈ $20.00']));
    await waitFor(() => expect(prices(container)).toEqual(['from ≈ $20.00']), { timeout: 4_000 });
    expect(names(container)).toEqual(['Lasting', 'Brief']);
  });

  it('A10: the prices cost no request: one GetProducts for all five cards, and no Compare', async () => {
    const r = await localRig();
    const getProducts = vi.spyOn(r.server.catalog, 'getProducts');
    await seedFigures(r, FIVE);
    const { container } = renderWithProviders(<Collection />, { initialPath: '/?layout=rows' });
    await waitFor(() => expect(prices(container)).toHaveLength(3));
    expect(getProducts).toHaveBeenCalledTimes(1);
    expect(r.clients.getProducts).not.toHaveBeenCalled();
    expect(r.clients.compare).not.toHaveBeenCalled();
  });
});
