// PRC-1 (STORES-TAB v1): the figure card's Stores section. One block per store with every offer: the native price, tax and
// shipping, a deposit as a deposit, condition and offer type, availability, and how old the price is (a stale one says so,
// with the store's last known orderable price). MFC is the maker's list price, not a store; editions stand apart; the
// heads the figure's barcode names that are not this figure stand in a collapsed "Same barcode, not yet linked" group.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { CompareResponseSchema } from '@figurecollecting/fc-api-contract';
import type { Figure } from '@figurecollecting/fc-shared';
import { StoresSheet } from '../StoresSheet';
import { localRig, queryWrapper, type LocalRig } from '../../../local/__tests__/localHarness';
import { localSession } from '../../../local/session';
import { useOnlineStatus } from '../../../hooks/useOnlineStatus';
import { FX_EDITION, FX_GTIN, FX_HEAD, FX_OTHER_HEAD, STORE_FIXTURES, head, offer, result, store, type StoreFixture } from '../../../dev-fixtures/storeFixtures';
import { renderHook } from '@testing-library/preact';
import axe from 'axe-core';

/** A figure with a local item under `headId`, or (null) one with none. */
const figure = (gtins: string[] = [], headId: string | null = FX_HEAD): Figure =>
  ({ _id: 'f1', name: 'Kurumi', manufacturer: 'M', userId: 'u', createdAt: '', updatedAt: '', ...(headId === null ? {} : { local: { headId, gtin14s: gtins, copies: [] } }) }) as unknown as Figure;

function answerWith(r: LocalRig, f: StoreFixture, redacted: string[] = []) {
  r.clients.compare.mockImplementation(async (req: { seed: { case: string; value: string } }) =>
    create(CompareResponseSchema, { resultJson: req.seed.case === 'headId' ? f.byHead : (f.byGtin[req.seed.value] ?? '{"heads":[]}'), coverage: { redacted, semanticsRev: 'x' } }),
  );
}

async function openWith(f: StoreFixture, over: { onClose?: () => void; redacted?: string[] } = {}) {
  const r = await localRig();
  answerWith(r, f, over.redacted);
  const Wrapper = queryWrapper();
  render(
    <Wrapper>
      <StoresSheet figure={figure(f.gtins)} open onClose={over.onClose ?? vi.fn()} />
    </Wrapper>,
  );
  await waitFor(() => expect(screen.queryByText('Loading store prices')).toBeNull());
  return r;
}

const block = (name: string) => screen.getByRole('region', { name });
const rows = (name: string) => within(block(name)).getAllByRole('listitem');
const setOnline = (on: boolean) =>
  act(() => {
    window.dispatchEvent(new Event(on ? 'online' : 'offline'));
  });

beforeEach(() => {
  renderHook(() => useOnlineStatus());
});
afterEach(() => {
  setOnline(true);
  cleanup();
  localSession.value = undefined;
});

describe('StoresSheet', () => {
  it('draws nothing while closed', () => {
    render(<StoresSheet figure={figure()} open={false} onClose={vi.fn()} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('three stores on one head: a block per store in the order served, every offer, native prices', async () => {
    await openWith(STORE_FIXTURES.threeStores);
    expect(screen.getByRole('dialog', { name: 'Stores' })).toBeInTheDocument();
    const stores = screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'));
    expect(stores).toEqual(['AmiAmi', 'HobbySearch', 'Solaris Japan', 'MyFigureCollection list price']);
    expect(rows('AmiAmi')).toHaveLength(2);
    expect(within(block('HobbySearch')).getByText('¥11,520')).toBeInTheDocument();
    const solaris = rows('Solaris Japan');
    expect(solaris[0]).toHaveTextContent('$224.86');
    expect(solaris[0]).toHaveTextContent('Tax extra');
    expect(solaris[0]).toHaveTextContent('Shipping included');
    expect(solaris[0]).toHaveTextContent('New');
    expect(solaris[0]).toHaveTextContent('Regular');
    expect(solaris[0]).toHaveTextContent('In stock');
    expect(solaris[0]).toHaveTextContent('Seen Nov 20, 2026');
    expect(solaris[0]).not.toHaveTextContent('Price since');
    expect(solaris[1]).toHaveTextContent('$189.50');
    expect(solaris[1]).toHaveTextContent('Used');
  });

  it('a price is spoken with its currency: screen-reader text beside the drawn price, which is hidden from it', async () => {
    await openWith(STORE_FIXTURES.threeStores);
    const spoken = within(block('HobbySearch')).getByText('11,520 Japanese yen');
    expect(spoken).toHaveClass('sr-only');
    expect(spoken.parentElement).toHaveTextContent('¥11,520');
    expect(within(block('HobbySearch')).getByText('¥11,520')).toHaveAttribute('aria-hidden', 'true');
  });

  it('axe finds nothing on the sheet, and no aria-label sits where it is prohibited (axe "incomplete" too)', async () => {
    await openWith(STORE_FIXTURES.showcase);
    const res = await axe.run(document.querySelector('.stores-sheet')!, { resultTypes: ['violations', 'incomplete'] });
    expect(res.violations.map((v) => v.id)).toEqual([]);
    expect(res.incomplete.filter((v) => v.id === 'aria-prohibited-attr').map((v) => v.nodes.map((n) => n.html))).toEqual([]);
  });

  it('MFC is the maker\'s list price, labelled as not a store', async () => {
    await openWith(STORE_FIXTURES.threeStores);
    const mfc = block('MyFigureCollection list price');
    expect(mfc).toHaveTextContent('The maker\'s list price as MFC records it, not a store');
    expect(within(mfc).getByRole('listitem')).toHaveTextContent('List price ¥14,300');
  });

  it('a deposit is a deposit: "deposit X, full price unknown", never the price', async () => {
    await openWith(STORE_FIXTURES.depositOnly);
    const row = rows('AmiAmi')[0]!;
    expect(row).toHaveTextContent('Deposit ¥3,000, full price unknown');
    expect(within(row).queryByText('3,000 Japanese yen')).toBeNull();
    expect(within(row).getByText('Deposit 3,000 Japanese yen, full price unknown')).toHaveClass('sr-only');
    // a deposit-only offer has no price row: its "seen" day is the deposit's own
    expect(row).toHaveTextContent('Seen Nov 20, 2026');
  });

  it('a stale deposit-only offer says it is old, with the deposit\'s date', async () => {
    const o = offer({ deposit: { amount: '3000', currency: 'JPY', fullKnown: false }, verdict: { freshness: 'stale', depositOnly: true } });
    await openWith({ gtins: [], byHead: JSON.stringify(result([head(FX_HEAD, [store('amiami', 'JPY', [o])])])), byGtin: {} });
    const row = rows('AmiAmi')[0]!;
    expect(row).toHaveAttribute('data-stale', 'true');
    expect(row).toHaveTextContent('Not seen recently: may have changed since Nov 20, 2026');
    expect(within(row).getByText('Deposit 3,000 Japanese yen, full price unknown, an old price')).toHaveClass('sr-only');
  });

  it('a stale offer with no date still says it is old', async () => {
    const o = offer({ reference: { amount: '9800', currency: 'JPY' }, verdict: { freshness: 'stale' } });
    await openWith({ gtins: [], byHead: JSON.stringify(result([head(FX_HEAD, [store('hlj', 'JPY', [o])])])), byGtin: {} });
    expect(rows('HLJ')[0]).toHaveTextContent('Not seen recently: may have changed');
    expect(rows('HLJ')[0]).not.toHaveTextContent('since');
  });

  it('the condition shown is the spine\'s effective one: a store\'s unstated condition it resolved to new reads New', async () => {
    const o = { ...offer({ price: { amount: '12800', currency: 'JPY' } }), condition: 'unknown', conditionEffective: 'new', conditionProvenance: 'store_default' };
    await openWith({ gtins: [], byHead: JSON.stringify(result([head(FX_HEAD, [store('amiami', 'JPY', [o])])])), byGtin: {} });
    expect(rows('AmiAmi')[0]).toHaveTextContent('New');
    expect(rows('AmiAmi')[0]).not.toHaveTextContent('Condition not stated');
  });

  it('an offer the spine flags edition-ambiguous is marked "may be another edition", and a plain one is not', async () => {
    const o = { ...offer({ price: { amount: '19800', currency: 'JPY' } }), editionAmbiguous: true };
    await openWith({ gtins: [], byHead: JSON.stringify(result([head(FX_HEAD, [store('amiami', 'JPY', [o, offer({ price: { amount: '1', currency: 'JPY' } })]), store('mfc', 'JPY', [{ ...offer({ reference: { amount: '2', currency: 'JPY' } }), editionAmbiguous: true }])])])), byGtin: {} });
    expect(rows('AmiAmi')[0]).toHaveAttribute('data-edition-ambiguous', 'true');
    expect(rows('AmiAmi')[0]).toHaveTextContent('May be another edition');
    expect(rows('AmiAmi')[1]).not.toHaveTextContent('May be another edition');
    expect(rows('MyFigureCollection list price')[0]).toHaveTextContent('May be another edition');
  });

  it('the orderability verdict is drawn: an ended window (UNKNOWN + order_window_ended, as the spine sends it) reads as ended, never as an open preorder', async () => {
    const ended = offer({ offerType: 'early_bird', price: { amount: '11000', currency: 'JPY', endsAt: '2026-11-10T12:00:00.000Z' }, availability: { state: 'preorder' }, verdict: { verdict: 'UNKNOWN', qualifier: 'order_window_ended' } });
    const unsure = offer({ price: { amount: '9000', currency: 'JPY' }, availability: { state: 'in_stock' }, verdict: { verdict: 'UNKNOWN', qualifier: 'no_signal' } });
    const staleUnsure = offer({ price: { amount: '8000', currency: 'JPY' }, verdict: { verdict: 'UNKNOWN', qualifier: 'stale', freshness: 'stale' } });
    const staleEnded = offer({ price: { amount: '7000', currency: 'JPY' }, availability: { state: 'preorder' }, verdict: { verdict: 'UNKNOWN', qualifier: 'order_window_ended', freshness: 'stale' } });
    const soldOut = offer({ price: { amount: '6000', currency: 'JPY' }, availability: { state: 'out_of_stock' }, verdict: { verdict: 'NOT_ORDERABLE', qualifier: 'sold_out' } });
    await openWith({ gtins: [], byHead: JSON.stringify(result([head(FX_HEAD, [store('amiami', 'JPY', [ended, unsure, staleUnsure, staleEnded, soldOut]), store('mfc', 'JPY', [offer({ reference: { amount: '2', currency: 'JPY' }, verdict: { verdict: 'UNKNOWN', qualifier: 'no_signal' } })])])])), byGtin: {} });
    const [r0, r1, r2, r3, r4] = rows('AmiAmi');
    expect(r0).toHaveAttribute('data-verdict', 'UNKNOWN');
    expect(r0).toHaveTextContent('Order window ended');
    expect(r0).toHaveTextContent('Early bird');
    expect(r0).not.toHaveTextContent('Preorder');
    expect(r0).not.toHaveTextContent("Can't confirm");
    expect(r0).toHaveAttribute('data-blocked', 'true');
    expect(r1).toHaveTextContent("Can't confirm it can be ordered");
    expect(r1).toHaveTextContent('In stock');
    expect(r1).not.toHaveAttribute('data-blocked');
    // the stale line already says it is unconfirmed; an ended window is a fact of its own, stale or not
    expect(r2).not.toHaveTextContent("Can't confirm");
    expect(r3).toHaveTextContent('Order window ended');
    expect(r3).not.toHaveTextContent('Preorder');
    expect(r4).toHaveTextContent("Can't order now: sold out");
    expect(r4).not.toHaveTextContent('Sold outCan');
    expect(within(r4).queryByText('Sold out')).toBeNull();
    // MFC is not a store
    expect(rows('MyFigureCollection list price')[0]).not.toHaveTextContent("Can't confirm");
  });

  it('the day seen is the price\'s own; a deposit\'s date is used only when there is no price', async () => {
    const o = { ...offer({ price: { amount: '12800', currency: 'JPY', asOf: '2026-11-21T12:00:00.000Z' }, deposit: { amount: '3000', currency: 'JPY', fullKnown: true } }) };
    (o.deposit as Record<string, unknown>).asOf = '2026-10-02T12:00:00.000Z';
    await openWith({ gtins: [], byHead: JSON.stringify(result([head(FX_HEAD, [store('amiami', 'JPY', [o])])])), byGtin: {} });
    expect(rows('AmiAmi')[0]).toHaveTextContent('Seen Nov 21, 2026');
    expect(rows('AmiAmi')[0]).not.toHaveTextContent('Oct 2');
  });

  it('a deposit beside a known price is shown as the deposit, after the price', async () => {
    const f = { ...STORE_FIXTURES.depositOnly, byHead: STORE_FIXTURES.depositOnly.byHead.replace('"fullKnown":false', '"fullKnown":true').replace('"offerType":"regular"', '"offerType":"regular","price":{"amount":"12800","currency":"JPY","asOf":"2026-11-20T12:00:00.000Z","priceKind":"actual","taxInclusion":"included","shippingInclusion":"excluded","conf":"high"}') };
    await openWith(f);
    const row = rows('AmiAmi')[0]!;
    expect(row).toHaveTextContent('¥12,800');
    expect(row).toHaveTextContent('Deposit ¥3,000');
    expect(row).not.toHaveTextContent('full price unknown');
  });

  it('a stale price says it is old, and the store shows its last known orderable price with that date', async () => {
    await openWith(STORE_FIXTURES.stale);
    const row = rows('HLJ')[0]!;
    expect(row).toHaveAttribute('data-stale', 'true');
    expect(row).toHaveTextContent('Not seen recently: may have changed since Aug 2, 2026');
    expect(within(row).getByText('9,800 Japanese yen, an old price')).toHaveClass('sr-only');
    expect(block('HLJ')).toHaveTextContent('Last known orderable (New): ¥9,800 on Aug 2, 2026');
  });

  it('a fresh price is not marked stale', async () => {
    await openWith(STORE_FIXTURES.threeStores);
    expect(rows('HobbySearch')[0]).toHaveAttribute('data-stale', 'false');
    expect(block('HobbySearch')).not.toHaveTextContent('Last known orderable');
  });

  it('editions stand as their own blocks, never folded into the figure\'s offers', async () => {
    await openWith(STORE_FIXTURES.edition);
    const edition = screen.getByRole('group', { name: 'Edition: Limited edition' });
    expect(within(edition).getByRole('region', { name: 'Good Smile' })).toHaveTextContent('¥18,000');
    const own = screen.getByRole('group', { name: 'This figure' });
    expect(within(own).queryByRole('region', { name: 'Good Smile' })).toBeNull();
    expect(within(own).getByRole('region', { name: 'HobbySearch' })).toBeInTheDocument();
  });

  it('withheld stock says "not available to you"; a served count is shown', async () => {
    await openWith(STORE_FIXTURES.redacted);
    expect(rows('AmiAmi')[0]).toHaveTextContent('Stock count: not available to you');
    cleanup();
    await openWith(STORE_FIXTURES.entitled);
    expect(rows('AmiAmi')[0]).toHaveTextContent('3 in stock');
    expect(rows('AmiAmi')[0]).not.toHaveTextContent('not available to you');
  });

  it('no heads: says there are no store listings yet', async () => {
    await openWith(STORE_FIXTURES.empty);
    expect(screen.getByText('No store listings for this figure yet.')).toBeInTheDocument();
  });

  it('an unknown store is shown under its key, never dropped', async () => {
    await openWith(STORE_FIXTURES.unknownStore);
    expect(rows('zz-newstore')[0]).toHaveTextContent('€149.99');
  });

  it('a malformed answer says the prices could not be read, and the sheet stands', async () => {
    await openWith(STORE_FIXTURES.malformed);
    expect(screen.getByRole('dialog', { name: 'Stores' })).toBeInTheDocument();
    expect(screen.getByText('Store prices could not be read.')).toBeInTheDocument();
  });

  it('pieces it could not read are said to be missing', async () => {
    const f = { ...STORE_FIXTURES.threeStores, byHead: STORE_FIXTURES.threeStores.byHead.replace('"offers":[', '"offers":["junk",') };
    await openWith(f);
    expect(screen.getByText('Some store entries could not be read.')).toBeInTheDocument();
  });

  it('the same-barcode group is collapsed by default, with its own store blocks and no pick across it', async () => {
    await openWith(STORE_FIXTURES.sameBarcode);
    const group = screen.getByRole('group', { name: 'Same barcode, not yet linked' });
    const summary = within(group).getByText('Same barcode, not yet linked (1)');
    const details = summary.closest('details')!;
    expect(details.open).toBe(false);
    fireEvent.click(summary);
    details.open = true;
    expect(within(group).getByRole('region', { name: 'Suruga-ya' })).toHaveTextContent('¥7,480');
    expect(within(group).getByText(/not joined to this figure yet/)).toBeInTheDocument();
    // this figure's own block does not take the other head's store
    expect(within(screen.getByRole('group', { name: 'This figure' })).queryByRole('region', { name: 'Suruga-ya' })).toBeNull();
  });

  it('says so where there is nothing: an offer with no price, an unlabelled edition with no stores, a same-barcode head with none', async () => {
    const byHead = JSON.stringify(result([head(FX_HEAD, [store('amiami', 'JPY', [offer({ availability: { state: 'out_of_stock' } })]), store('hlj', 'JPY', [])], [{ productId: FX_EDITION, productIds: [], editionAmbiguous: false, perStore: [] }])]));
    const byGtin = { [FX_GTIN]: JSON.stringify(result([head(FX_OTHER_HEAD, [], [{ productId: 'e2', editionLabel: 'Bonus', productIds: [], editionAmbiguous: false, perStore: [] }]), head('h3', [])])) };
    await openWith({ gtins: [FX_GTIN], byHead, byGtin });
    expect(rows('AmiAmi')[0]).toHaveTextContent('No price listed');
    expect(rows('AmiAmi')[0]).toHaveTextContent('Sold out');
    expect(block('HLJ')).toHaveTextContent('No offers listed.');
    expect(screen.getByRole('group', { name: 'Edition: Another edition' })).toHaveTextContent('No store listings for this edition yet.');
    const same = screen.getByRole('group', { name: 'Same barcode, not yet linked' });
    expect(within(same).getByText('Same barcode, not yet linked (2)')).toBeInTheDocument();
    expect(within(same).getByRole('group', { name: 'Edition: Bonus' })).toBeInTheDocument();
    expect(within(same).getByRole('group', { name: 'Not yet linked listing 2' })).toHaveTextContent('No store listings.');
  });

  it('a barcode check that did not finish is said, and the figure\'s stores still show', async () => {
    const r = await localRig();
    r.clients.compare.mockImplementation(async (req: { seed: { case: string } }) => {
      if (req.seed.case === 'gtin14') throw new ConnectError('down', Code.Unavailable);
      return create(CompareResponseSchema, { resultJson: STORE_FIXTURES.threeStores.byHead });
    });
    const Wrapper = queryWrapper();
    render(
      <Wrapper>
        <StoresSheet figure={figure(['04580590123456'])} open onClose={vi.fn()} />
      </Wrapper>,
    );
    await waitFor(() => expect(screen.getByText('Couldn\'t check this figure\'s barcode for listings not yet linked.')).toBeInTheDocument());
    expect(screen.getAllByRole('region')).toHaveLength(4);
  });

  it('barcodes past the four it asks about are counted, not dropped silently', async () => {
    const gtins = ['1', '2', '3', '4', '5', '6'].map((d) => d.padStart(14, '0'));
    await openWith({ gtins, byHead: STORE_FIXTURES.threeStores.byHead, byGtin: {} });
    expect(screen.getByText('+2 more barcodes not checked for listings not yet linked.')).toBeInTheDocument();
    cleanup();
    await openWith({ gtins: gtins.slice(0, 5), byHead: STORE_FIXTURES.threeStores.byHead, byGtin: {} });
    expect(screen.getByText('+1 more barcode not checked for listings not yet linked.')).toBeInTheDocument();
    cleanup();
    await openWith({ gtins: gtins.slice(0, 4), byHead: STORE_FIXTURES.threeStores.byHead, byGtin: {} });
    expect(screen.queryByText(/more barcode/)).toBeNull();
  });

  it('offline: "connect to see store prices", never an empty list', async () => {
    const r = await localRig();
    setOnline(false);
    const Wrapper = queryWrapper();
    render(
      <Wrapper>
        <StoresSheet figure={figure()} open onClose={vi.fn()} />
      </Wrapper>,
    );
    expect(screen.getByText('Connect to see store prices.')).toBeInTheDocument();
    expect(r.clients.compare).not.toHaveBeenCalled();
  });

  it('unreachable: "connect to see store prices", with a retry that asks again', async () => {
    const r = await localRig();
    r.clients.compare.mockRejectedValueOnce(new ConnectError('down', Code.Unavailable));
    r.clients.compare.mockImplementation(async () => create(CompareResponseSchema, { resultJson: STORE_FIXTURES.threeStores.byHead }));
    const Wrapper = queryWrapper();
    render(
      <Wrapper>
        <StoresSheet figure={figure()} open onClose={vi.fn()} />
      </Wrapper>,
    );
    await waitFor(() => expect(screen.getByText('Connect to see store prices.')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getAllByRole('region')).toHaveLength(4));
  });

  it('too slow, or any other failure: says so, with a retry', async () => {
    const r = await localRig();
    r.clients.compare.mockRejectedValue(new ConnectError('slow', Code.DeadlineExceeded));
    const Wrapper = queryWrapper();
    const { unmount } = render(
      <Wrapper>
        <StoresSheet figure={figure()} open onClose={vi.fn()} />
      </Wrapper>,
    );
    await waitFor(() => expect(screen.getByText('Store prices took too long to answer.')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    unmount();
    r.clients.compare.mockRejectedValue(new ConnectError('boom', Code.Internal));
    render(
      <Wrapper>
        <StoresSheet figure={figure()} open onClose={vi.fn()} />
      </Wrapper>,
    );
    await waitFor(() => expect(screen.getByText('Store prices could not be loaded.')).toBeInTheDocument());
  });

  it('a figure with no local item has no head to ask', async () => {
    await localRig();
    const Wrapper = queryWrapper();
    render(
      <Wrapper>
        <StoresSheet figure={figure([], null)} open onClose={vi.fn()} />
      </Wrapper>,
    );
    expect(screen.getByText('No store listings for this figure yet.')).toBeInTheDocument();
  });

  it('the X closes it', async () => {
    const onClose = vi.fn();
    await openWith(STORE_FIXTURES.empty, { onClose });
    fireEvent.click(screen.getByRole('button', { name: 'Close stores' }));
    expect(onClose).toHaveBeenCalled();
  });
});
