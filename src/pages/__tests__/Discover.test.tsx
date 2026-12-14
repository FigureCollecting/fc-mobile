// Search and add (WK-15, ADD-SEARCH U1): one field. On-device search over the user's figures
// (offline too, each word in some field), 'add to collection' from a result, catalog search, and
// an exact lookup of a barcode or MFC link through GetProducts, which is online only.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import {
  GetProductsResponseSchema,
  ProductCardSchema,
  SearchProductsResponseSchema,
  occFacetKey,
  type GetProductsRequest,
  type ProductCard,
} from '@figurecollecting/fc-api-contract';

vi.mock('framer-motion', () => import('../../test/framerMotionMock'));

import { Discover } from '../Discover';
import { renderWithProviders } from '../../test/testUtils';
import { localRig, type LocalRig } from '../../local/__tests__/localHarness';
import { seedFigures } from '../../local/__tests__/seedFigures';
import { localSession } from '../../local/session';
import { headOf } from '../../sync/__tests__/engineSupport';
import { shownCopies } from '../../sync/occurrences';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';
import { toasts } from '../../stores/toast';
import { offerJog, useJogStore } from '../../stores/jog';
import { requestFindFocus, useAddStore } from '../../stores/add';
import { TAB_LABEL } from '../../components/collection/holdings';

const toasted = () => toasts.value.map((t) => `${t.type}: ${t.message}`);

/** The add preview sheet (SEARCH-TAP a): one figure, and Owned / Ordered / Wished. */
const preview = () => screen.getByRole('group', { name: /^Add / });

/** The preview once its add buttons take taps (B1: not while it is still opening under the finger). */
async function armedSheet(): Promise<HTMLElement> {
  const sheet = await screen.findByRole('group', { name: /^Add / });
  await waitFor(() => expect(sheet).toHaveAttribute('data-armed', 'true'));
  return sheet;
}

afterEach(() => {
  localSession.value = undefined;
});

async function seeded(): Promise<LocalRig> {
  const r = await localRig();
  await seedFigures(r, [
    { title: 'Hatsune Miku: Deep Sea Girl', manufacturer: 'Good Smile Company', character: '初音ミク', gtin: '04580416940986' },
    { title: 'Spike Spiegel', manufacturer: 'Bandai Spirits', status: 'wished' },
  ]);
  return r;
}

/** ADD-SEARCH U1: the one field's placeholder. */
const FIELD = 'Name, character, maker, barcode or MFC link';

async function searchFor(q: string) {
  const user = userEvent.setup();
  await user.type(screen.getByPlaceholderText(FIELD), q);
  return user;
}

/** Pastes text into the field at once, as a paste does (one input event). */
async function paste(q: string) {
  const user = userEvent.setup();
  await user.click(screen.getByPlaceholderText(FIELD));
  await user.paste(q);
  return user;
}

const kinds = async (r: LocalRig, head: string) =>
  shownCopies(await r.store.getView())
    .filter((c) => c.head_id === head)
    .map((c) => c.status)
    .sort();

function goOffline() {
  renderHook(() => useOnlineStatus());
  act(() => {
    window.dispatchEvent(new Event('offline'));
  });
}

function goOnline() {
  act(() => {
    window.dispatchEvent(new Event('online'));
  });
}

describe('Discover: search on the device', () => {
  it('shows the search field and what it searches', async () => {
    await seeded();
    renderWithProviders(<Discover />);
    expect(screen.getByPlaceholderText(FIELD)).toBeInTheDocument();
    expect(screen.getByText('Find a figure in your collection or the catalog by its name, character, maker, barcode or MFC link.')).toBeInTheDocument();
    // ADD-SEARCH: one field; the separate barcode box is gone.
    expect(screen.queryByLabelText('Barcode')).toBeNull();
  });

  it('ADD-SEARCH: shows what the field finds only while it is empty', async () => {
    await seeded();
    renderWithProviders(<Discover />);
    const hint = 'Find a figure in your collection or the catalog by its name, character, maker, barcode or MFC link.';
    const user = await paste('https://example.com/x');
    expect(screen.queryByText(hint)).toBeNull();
    await user.clear(screen.getByPlaceholderText(FIELD));
    await user.click(document.body);
    expect(await screen.findByText(hint)).toBeInTheDocument();
  });

  it('ADD-SEARCH: takes the focus when the Add sheet sent the user here, and only then', async () => {
    await seeded();
    const first = renderWithProviders(<Discover />);
    expect(screen.getByPlaceholderText(FIELD)).not.toHaveFocus();
    first.unmount();
    requestFindFocus();
    renderWithProviders(<Discover />);
    expect(screen.getByPlaceholderText(FIELD)).toHaveFocus();
    expect(useAddStore.getState().focusFind).toBe(false);
  });

  it('ADD-SEARCH: finds "miku taito", a figure whose name has Miku and whose maker is Taito', async () => {
    const r = await localRig();
    await seedFigures(r, [
      { title: 'Hatsune Miku Coreful Figure', manufacturer: 'Taito' },
      { title: 'Hatsune Miku: Deep Sea Girl', manufacturer: 'Good Smile Company' },
    ]);
    renderWithProviders(<Discover />);
    await searchFor('miku taito');
    const items = within(await screen.findByRole('list', { name: 'Search results' })).getAllByRole('listitem');
    expect(items.map((i) => i.querySelector('.discover-results__name')?.textContent)).toEqual(['Hatsune Miku Coreful Figure']);
  });

  it('ADD-SEARCH: typing never moves the camera (no jog, look, depth, tilt or reset of an offered case)', async () => {
    await seeded();
    const target = { start: vi.fn(() => true), aim: vi.fn(), stop: vi.fn(), reset: vi.fn() };
    const withdraw = offerJog(target);
    try {
      renderWithProviders(<Discover />);
      const user = await searchFor('miku 1/7 ←→↑↓');
      await user.keyboard('{ArrowLeft}{ArrowRight}{ArrowUp}{ArrowDown}{Home}{End}{PageUp}{PageDown} {Enter}');
      await screen.findByText(/no figure in your collection matches/i);
      for (const fn of Object.values(target)) expect(fn).not.toHaveBeenCalled();
      expect(useJogStore.getState().target).toBe(target);
    } finally {
      withdraw();
    }
  });

  it('lists local hits, each with what the user holds of it, and makes no request', async () => {
    const r = await seeded();
    const calls = r.server.calls.length;
    renderWithProviders(<Discover />);
    await searchFor('miku');
    const results = await screen.findByRole('list', { name: 'Search results' });
    const items = within(results).getAllByRole('listitem');
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveTextContent('Hatsune Miku: Deep Sea Girl');
    expect(items[0]).toHaveTextContent('Owned ×1');
    expect(r.server.calls.length).toBe(calls);
  });

  it('keeps the hits on Enter (Go) and puts the keyboard away: the field lets go of focus (SEARCH-1)', async () => {
    await seeded();
    renderWithProviders(<Discover />);
    const user = await searchFor('miku');
    const field = screen.getByPlaceholderText(FIELD);
    await screen.findByRole('list', { name: 'Search results' });
    expect(field).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(field).not.toHaveFocus();
    expect(field).toHaveValue('miku');
    expect(within(screen.getByRole('list', { name: 'Search results' })).getAllByRole('listitem')).toHaveLength(1);
  });

  it('searches offline', async () => {
    await seeded();
    goOffline();
    try {
      renderWithProviders(<Discover />);
      await searchFor('spiegel');
      expect(await screen.findByText('Spike Spiegel')).toBeInTheDocument();
    } finally {
      goOnline();
    }
  });

  it('says so when nothing matches', async () => {
    await seeded();
    renderWithProviders(<Discover />);
    await searchFor('zzzz');
    expect(await screen.findByText(/no figure in your collection matches/i)).toBeInTheDocument();
  });

  it('adds another copy to a tab from a search result', async () => {
    const r = await seeded();
    renderWithProviders(<Discover />);
    const user = await searchFor('spike');
    const item = (await screen.findByText('Spike Spiegel')).closest('li')!;
    await user.click(within(item).getByRole('button', { name: 'Add to collection' }));
    await user.click(within(await armedSheet()).getByRole('button', { name: 'Add to Owned' }));
    await waitFor(async () => expect(await kinds(r, headOf(1))).toEqual(['owned', 'wished']));
  });

  it('opens a result in the full detail', async () => {
    await seeded();
    const { currentPath } = renderWithProviders(<Discover />);
    const user = await searchFor('spike');
    await user.click(await screen.findByRole('button', { name: 'Spike Spiegel' }));
    expect(currentPath()).toBe(`/figure/${headOf(1)}`);
    expect(JSON.parse(localStorage.getItem('fc-recent-searches') ?? '[]')).toContain('spike');
  });

  it('SHOWC-U6a: opened before the session has started, shows no recent search until the start has cleared another account’s', async () => {
    localStorage.setItem('fc-recent-searches', '["a private search"]');
    const r = await localRig({ status: 'loading' });
    renderWithProviders(<Discover />);
    await userEvent.setup().click(screen.getByPlaceholderText(FIELD));
    expect(screen.queryByText('a private search')).toBeNull();
    // The session's start clears before it settles (src/auth/session.ts).
    localStorage.removeItem('fc-recent-searches');
    act(() => {
      r.status.value = 'signed-out';
    });
    expect(screen.queryByText('a private search')).toBeNull();
  });

  it('SHOWC-U6a: shows the account’s own recent searches once its session has started', async () => {
    localStorage.setItem('fc-recent-searches', '["my own search"]');
    const r = await localRig({ status: 'loading' });
    renderWithProviders(<Discover />);
    await userEvent.setup().click(screen.getByPlaceholderText(FIELD));
    expect(screen.queryByText('my own search')).toBeNull();
    act(() => {
      r.status.value = 'signed-in';
    });
    expect(await screen.findByText('my own search')).toBeInTheDocument();
  });

  it('SHOWC-U6a: shows recent searches in fixture mode, which starts no session', async () => {
    localStorage.setItem('fc-fixture-mode', 'on');
    localStorage.setItem('fc-recent-searches', '["a demo search"]');
    renderWithProviders(<Discover />);
    await userEvent.setup().click(screen.getByPlaceholderText(FIELD));
    expect(await screen.findByText('a demo search')).toBeInTheDocument();
  });
});

const CARD_AS_OF = '2026-10-02T00:00:00.000000Z';

/** A catalog hit as SearchProducts returns it: only the fields given are present (the rest absent or redacted). */
function catalogCard(i: number, fields: Partial<Record<'title' | 'manufacturer' | 'scale' | 'releaseYm' | 'series' | 'character', string>> = {}): ProductCard {
  const texts = Object.fromEntries(Object.entries(fields).map(([k, value]) => [k, { value, asOf: CARD_AS_OF }]));
  return create(ProductCardSchema, { headId: headOf(i), ...texts });
}

const catalogPage = (cards: ProductCard[], nextPageToken = '') => create(SearchProductsResponseSchema, { products: cards, nextPageToken });

const catalogList = () => screen.findByRole('list', { name: 'Catalog results' });

describe('Discover: catalog search (online)', () => {
  it('lists the catalog hits below the local ones, without the figures already listed, after one debounced request', async () => {
    const r = await seeded();
    r.clients.searchProducts.mockResolvedValue(
      catalogPage([
        catalogCard(0, { title: 'Hatsune Miku: Deep Sea Girl' }),
        catalogCard(20, { title: 'Nendoroid Hatsune Miku', manufacturer: 'Good Smile Company', scale: 'Non-scale', releaseYm: '2026-12' }),
      ]),
    );
    renderWithProviders(<Discover />);
    await searchFor('miku');
    const catalog = await catalogList();
    const local = screen.getByRole('list', { name: 'Search results' });
    expect(local.compareDocumentPosition(catalog) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const items = within(catalog).getAllByRole('listitem');
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveTextContent('Nendoroid Hatsune Miku');
    expect(items[0]).toHaveTextContent('Good Smile Company · Non-scale · 2026-12');
    expect(items[0]).not.toHaveTextContent('In your collection');
    expect(within(items[0]!).getByRole('button', { name: 'Add to collection' })).toBeInTheDocument();
    expect(r.clients.searchProducts).toHaveBeenCalledTimes(1);
    expect(r.clients.searchProducts).toHaveBeenCalledWith(
      expect.objectContaining({ query: 'miku', pageSize: 50, pageToken: '' }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("adds a catalog hit as an owned copy through the local store, which syncs APPLIED and moves it to the local hits", async () => {
    const r = await seeded();
    const head = headOf(20);
    r.server.products.set(head, catalogCard(20, { title: 'Nendoroid Hatsune Miku' }));
    r.clients.searchProducts.mockResolvedValue(catalogPage([catalogCard(20, { title: 'Nendoroid Hatsune Miku' })]));
    renderWithProviders(<Discover />);
    const user = await searchFor('miku');
    const catalog = await catalogList();
    // ADD-SEARCH (SEARCH-TAP a): the row opens its preview, whose buttons add.
    await user.click(within(catalog).getByRole('button', { name: 'Nendoroid Hatsune Miku' }));
    await user.click(within(await armedSheet()).getByRole('button', { name: 'Add to Owned' }));
    await waitFor(async () => expect(await kinds(r, head)).toEqual(['owned']));
    expect((await r.store.getProduct(head))?.card.title?.value).toBe('Nendoroid Hatsune Miku');
    await waitFor(() => expect(toasted()).toContain('success: Added to Owned'));
    const local = screen.getByRole('list', { name: 'Search results' });
    const added = (await within(local).findByText('Nendoroid Hatsune Miku')).closest('li')!;
    expect(added.querySelector('[data-sync]')?.getAttribute('data-sync')).toBe('pending');
    expect(screen.queryByRole('list', { name: 'Catalog results' })).toBeNull();

    await r.engine.trigger('write');
    const copy = shownCopies(await r.store.getView()).find((c) => c.head_id === head)!;
    const status = r.server.facets.get(occFacetKey(copy.occ_id, 'status'));
    expect(JSON.parse(status!.payload)).toMatchObject({ status: 'owned' });
    expect(r.engine.state.value.pending).toBe(0);
    await waitFor(() => expect(added.querySelector('[data-sync]')?.getAttribute('data-sync')).toBe('known'));
  });

  // An ER merge as the device sees it: the copy sits on the merged-away head 0, and GetProducts
  // answered for head 0 with the survivor's card (head 30, requested_as names head 0). A search
  // request carries no refs, so a SearchProducts card's requested_as is always empty.
  async function mergedIntoSurvivor(r: LocalRig) {
    await r.store.putProducts([
      create(ProductCardSchema, { headId: headOf(30), requestedAs: [{ ref: { case: 'headId', value: headOf(0) } }], title: { value: 'Hatsune Miku: Deep Sea Girl', asOf: CARD_AS_OF } }),
    ]);
  }

  it("leaves out the survivor of a merge the local hits already show, as SearchProducts sends it (requested_as empty)", async () => {
    const r = await seeded();
    await mergedIntoSurvivor(r);
    r.clients.searchProducts.mockResolvedValue(catalogPage([catalogCard(30, { title: 'Hatsune Miku: Deep Sea Girl' }), catalogCard(21, { title: 'Racing Miku 2026' })]));
    renderWithProviders(<Discover />);
    await searchFor('miku');
    const items = within(await catalogList()).getAllByRole('listitem');
    expect(items.map((i) => i.querySelector('.discover-results__name')?.textContent)).toEqual(['Racing Miku 2026']);
  });

  it('leaves out a merged-away head the local hits answer for, while they show the survivor', async () => {
    const r = await seeded();
    await mergedIntoSurvivor(r);
    r.clients.searchProducts.mockResolvedValue(catalogPage([catalogCard(0, { title: 'Hatsune Miku: Deep Sea Girl' }), catalogCard(21, { title: 'Racing Miku 2026' })]));
    renderWithProviders(<Discover />);
    await searchFor('miku');
    const items = within(await catalogList()).getAllByRole('listitem');
    expect(items.map((i) => i.querySelector('.discover-results__name')?.textContent)).toEqual(['Racing Miku 2026']);
  });

  it('shows what the user holds of a catalog hit the local search did not match', async () => {
    const r = await seeded();
    r.clients.searchProducts.mockResolvedValue(catalogPage([catalogCard(1, { title: 'Spike Spiegel' })]));
    renderWithProviders(<Discover />);
    await searchFor('cowboy');
    const item = within(await catalogList()).getByRole('listitem');
    expect(item).toHaveTextContent('In your collection: Wished ×1');
  });

  it('renders redacted or absent fields as absent, never as a blank or "undefined"', async () => {
    const r = await seeded();
    r.clients.searchProducts.mockResolvedValue(
      catalogPage([catalogCard(21, { title: 'Racing Miku 2026', manufacturer: '' }), catalogCard(22, { scale: '1/7' }), catalogCard(23, { title: '' })]),
    );
    renderWithProviders(<Discover />);
    await searchFor('racing');
    const [titled, untitled, blank] = within(await catalogList()).getAllByRole('listitem');
    expect(blank!.querySelector('.discover-results__name')?.textContent).toBe('Untitled figure');
    expect(titled!.querySelector('.discover-results__meta')).toBeNull();
    expect(titled).not.toHaveTextContent(/undefined|·/);
    expect(untitled).toHaveTextContent('Untitled figure');
    expect(untitled!.querySelector('.discover-results__meta')?.textContent).toBe('1/7');
  });

  it('names an untitled catalog hit by its character, then its maker and scale, before "Untitled figure"', async () => {
    const r = await seeded();
    r.clients.searchProducts.mockResolvedValue(
      catalogPage([
        catalogCard(24, { character: 'Kurisu Makise', series: 'Steins;Gate', manufacturer: 'Good Smile Company' }),
        catalogCard(25, { manufacturer: 'Good Smile Company', scale: '1/8' }),
      ]),
    );
    renderWithProviders(<Discover />);
    await searchFor('kurisu');
    const items = within(await catalogList()).getAllByRole('listitem');
    expect(items.map((i) => i.querySelector('.discover-results__name')?.textContent)).toEqual(['Kurisu Makise (Steins;Gate)', 'Good Smile Company 1/8']);
  });

  it('follows the next page on request', async () => {
    const r = await seeded();
    r.clients.searchProducts
      .mockResolvedValueOnce(catalogPage([catalogCard(21, { title: 'Racing Miku 2026' })], 'p2'));
    renderWithProviders(<Discover />);
    const user = await searchFor('racing');
    await catalogList();
    expect(screen.queryByText('Could not load more.')).toBeNull();
    let answer!: (v: unknown) => void;
    r.clients.searchProducts.mockReturnValueOnce(new Promise((res) => (answer = res)));
    await user.click(screen.getByRole('button', { name: 'More results' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'More results' })).toBeDisabled());
    answer(catalogPage([catalogCard(22, { title: 'Racing Miku 2025' })]));
    await waitFor(async () => expect(within(await catalogList()).getAllByRole('listitem')).toHaveLength(2));
    expect(r.clients.searchProducts).toHaveBeenLastCalledWith(expect.objectContaining({ query: 'racing', pageToken: 'p2' }), expect.anything());
    expect(screen.queryByRole('button', { name: 'More results' })).toBeNull();
  });

  it('says when a further page could not load', async () => {
    const r = await seeded();
    r.clients.searchProducts
      .mockResolvedValueOnce(catalogPage([catalogCard(21, { title: 'Racing Miku 2026' })], 'p2'))
      .mockRejectedValueOnce(new ConnectError('down', Code.Unavailable));
    renderWithProviders(<Discover />);
    const user = await searchFor('racing');
    await catalogList();
    await user.click(screen.getByRole('button', { name: 'More results' }));
    expect(await screen.findByText('Could not load more.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'More results' })).toBeEnabled();
  });

  it('says so when the catalog has nothing else, below the local empty state', async () => {
    const r = await seeded();
    renderWithProviders(<Discover />);
    await searchFor('zzzz');
    expect(await screen.findByText('Nothing else in the catalog matches.')).toBeInTheDocument();
    expect(screen.getByText(/no figure in your collection matches/i)).toBeInTheDocument();
    expect(r.clients.searchProducts).toHaveBeenCalledTimes(1);
  });

  it('offers more rather than "nothing else" when a page held only figures already listed', async () => {
    const r = await seeded();
    r.clients.searchProducts.mockResolvedValue(catalogPage([catalogCard(0, { title: 'Hatsune Miku: Deep Sea Girl' })], 'p2'));
    renderWithProviders(<Discover />);
    await searchFor('miku');
    expect(await screen.findByRole('button', { name: 'More results' })).toBeInTheDocument();
    expect(screen.queryByText('Nothing else in the catalog matches.')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Catalog results' })).toBeNull();
  });

  it('cancels its catalog search when the screen goes away', async () => {
    const r = await seeded();
    let signal: AbortSignal | undefined;
    r.clients.searchProducts.mockImplementation((_req: unknown, opts: { signal: AbortSignal }) => {
      signal = opts.signal;
      return new Promise(() => undefined);
    });
    const { unmount } = renderWithProviders(<Discover />);
    await searchFor('miku');
    await waitFor(() => expect(signal).toBeDefined());
    unmount();
    expect(signal!.aborted).toBe(true);
  });

  it('shows that it is searching the catalog', async () => {
    const r = await seeded();
    r.clients.searchProducts.mockReturnValue(new Promise(() => undefined));
    renderWithProviders(<Discover />);
    await searchFor('miku');
    expect(await screen.findByRole('status', { name: 'Searching the catalog' })).toBeInTheDocument();
  });

  it('offline, hides the catalog section and sends nothing, with no error', async () => {
    const r = await seeded();
    goOffline();
    try {
      renderWithProviders(<Discover />);
      await searchFor('miku');
      expect(await screen.findByText('Hatsune Miku: Deep Sea Girl')).toBeInTheDocument();
      await new Promise((res) => setTimeout(res, 400));
      expect(r.clients.searchProducts).not.toHaveBeenCalled();
      expect(screen.queryByRole('region', { name: 'In the catalog' })).toBeNull();
      expect(screen.queryByText(/catalog search failed/i)).toBeNull();
    } finally {
      goOnline();
    }
  });

  it('sends nothing to SearchProducts while signed out, and searches once signed in', async () => {
    const r = await seeded();
    r.status.value = 'signed-out';
    renderWithProviders(<Discover />);
    await searchFor('miku');
    await new Promise((res) => setTimeout(res, 400));
    expect(r.clients.searchProducts).not.toHaveBeenCalled();
    expect(screen.queryByRole('region', { name: 'In the catalog' })).toBeNull();
    act(() => {
      r.status.value = 'signed-in';
    });
    await waitFor(() => expect(r.clients.searchProducts).toHaveBeenCalledTimes(1));
  });

  it('searches the catalog before the sync engine has first reached the server', async () => {
    const r = await localRig();
    expect(r.engine.state.value.reachability).toBe('unknown');
    renderWithProviders(<Discover />);
    await searchFor('miku');
    await waitFor(() => expect(r.clients.searchProducts).toHaveBeenCalledTimes(1));
  });

  it('treats a sync engine that cannot reach the server as offline', async () => {
    const r = await seeded();
    r.server.fault('status', { kind: 'throw', error: new ConnectError('unreachable', Code.Unavailable) });
    await r.engine.trigger('manual');
    expect(r.engine.state.value.reachability).toBe('unreachable');
    renderWithProviders(<Discover />);
    await searchFor('miku');
    await new Promise((res) => setTimeout(res, 400));
    expect(r.clients.searchProducts).not.toHaveBeenCalled();
    // S1: never silent: a name query says the catalog needs a connection.
    expect(screen.getByText('Catalog search needs a connection. Your collection still works.')).toBeInTheDocument();
  });

  it('S1: offline, a name query says catalog search needs a connection; a query too short to send, or signed out, says nothing', async () => {
    const r = await seeded();
    goOffline();
    try {
      renderWithProviders(<Discover />);
      const user = await searchFor('m');
      await new Promise((res) => setTimeout(res, 50));
      expect(screen.queryByText(/catalog search needs a connection/i)).toBeNull();
      await user.type(screen.getByPlaceholderText(FIELD), 'iku taito');
      expect(await screen.findByText('Catalog search needs a connection. Your collection still works.')).toBeInTheDocument();
      act(() => {
        r.status.value = 'signed-out';
      });
      await waitFor(() => expect(screen.queryByText(/catalog search needs a connection/i)).toBeNull());
      expect(r.clients.searchProducts).not.toHaveBeenCalled();
    } finally {
      goOnline();
    }
  });

  it.each([Code.Unavailable, Code.DeadlineExceeded, Code.Unimplemented])(
    'ADD-SEARCH: says the catalog is offline, never silently, when it cannot answer (code %s), and tries again',
    async (code) => {
      const r = await seeded();
      r.clients.searchProducts.mockRejectedValueOnce(new ConnectError('down', code)).mockResolvedValueOnce(catalogPage([catalogCard(21, { title: 'Racing Miku 2026' })]));
      renderWithProviders(<Discover />);
      const user = await searchFor('miku');
      const section = await screen.findByRole('region', { name: 'In the catalog' });
      expect(await within(section).findByText('Catalog search is offline right now. Your collection still works.')).toBeInTheDocument();
      expect(screen.getByText('Hatsune Miku: Deep Sea Girl')).toBeInTheDocument();
      expect(screen.queryByText(/catalog search failed/i)).toBeNull();
      await user.click(within(section).getByRole('button', { name: 'Try again' }));
      expect(within(await catalogList()).getByText('Racing Miku 2026')).toBeInTheDocument();
    },
  );

  it('ADD-SEARCH: asks to sign in again when the catalog refuses the session (Unauthenticated)', async () => {
    const r = await seeded();
    r.clients.searchProducts.mockRejectedValue(new ConnectError('expired', Code.Unauthenticated));
    renderWithProviders(<Discover />);
    const user = await searchFor('miku');
    const section = await screen.findByRole('region', { name: 'In the catalog' });
    expect(await within(section).findByText('Sign in again to search the catalog.')).toBeInTheDocument();
    await user.click(within(section).getByRole('button', { name: 'Sign in' }));
    expect(r.session.signIn).toHaveBeenCalledWith('/discover');
  });

  it('says a catalog search failed for another error, and tries again', async () => {
    const r = await seeded();
    r.clients.searchProducts.mockRejectedValueOnce(new ConnectError('boom', Code.Internal)).mockResolvedValueOnce(catalogPage([catalogCard(21, { title: 'Racing Miku 2026' })]));
    renderWithProviders(<Discover />);
    const user = await searchFor('racing');
    expect(await screen.findByText('Catalog search failed.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(within(await catalogList()).getByText('Racing Miku 2026')).toBeInTheDocument();
  });

  it('reports an add that failed', async () => {
    const r = await seeded();
    r.clients.searchProducts.mockResolvedValue(catalogPage([catalogCard(21, { title: 'Racing Miku 2026' })]));
    renderWithProviders(<Discover />);
    const user = await searchFor('racing');
    const catalog = await catalogList();
    vi.spyOn(r.engine, 'write').mockRejectedValueOnce(new Error('disk full'));
    await user.click(within(catalog).getByRole('button', { name: 'Add to collection' }));
    await user.click(within(await armedSheet()).getByRole('button', { name: 'Add to Owned' }));
    await waitFor(() => expect(toasted()).toContain('error: Could not add: disk full'));
  });
});

/** GetProducts as the coordinator answers an identifier: the cards found, and the refs nothing matched. */
const productsPage = (cards: ProductCard[], unresolved: GetProductsRequest['refs'] = []) => create(GetProductsResponseSchema, { products: cards, unresolved });
const GTIN = '04580416940986';
const gtinRef = { ref: { case: 'gtin14', value: GTIN } };
const mfcRef = (nativeId: string) => ({ ref: { case: 'sourceItem', value: expect.objectContaining({ site: 'mfc', nativeId }) } });
const exactMatch = () => screen.findByRole('region', { name: 'Exact match' });

describe('Discover: an identifier in the field (ADD-SEARCH U1), online only', () => {
  it('looks a typed barcode up with GetProducts{gtin14} once typing pauses, and shows the Exact match card', async () => {
    const r = await seeded();
    r.clients.getProducts.mockResolvedValue(productsPage([catalogCard(7, { title: 'Coreful Hatsune Miku', manufacturer: 'Taito', scale: 'Non-scale' })]));
    renderWithProviders(<Discover />);
    await searchFor('4580416940986');
    const exact = await exactMatch();
    expect(within(exact).getByText('Coreful Hatsune Miku')).toBeInTheDocument();
    expect(within(exact).getByText('Taito · Non-scale')).toBeInTheDocument();
    expect(r.clients.getProducts).toHaveBeenCalledTimes(1);
    expect(r.clients.getProducts).toHaveBeenCalledWith({ refs: [gtinRef] }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(r.clients.searchProducts).not.toHaveBeenCalled();
    expect(r.clients.compare).not.toHaveBeenCalled();
    // The local search still runs on the JAN field: the user's own figure with that barcode.
    expect(within(screen.getByRole('list', { name: 'Search results' })).getByText('Hatsune Miku: Deep Sea Girl')).toBeInTheDocument();
  });

  it('S3: a barcode typed digit by digit is looked up once, whole, though its 8- and 12-digit prefixes are barcodes too', async () => {
    const r = await seeded();
    r.clients.getProducts.mockResolvedValue(productsPage([]));
    renderWithProviders(<Discover />);
    // 96385074 and 963850740000 are valid GTIN-8 / UPC-A codes on the way to the JAN 9638507400002.
    await userEvent.setup({ delay: 20 }).type(screen.getByPlaceholderText(FIELD), '9638507400002');
    await waitFor(() => expect(r.clients.getProducts).toHaveBeenCalled());
    await new Promise((res) => setTimeout(res, 600));
    expect(r.clients.getProducts.mock.calls.map((c: unknown[]) => c[0])).toEqual([{ refs: [{ ref: { case: 'gtin14', value: '09638507400002' } }] }]);
  });

  it('adds the Exact match from its preview, its card kept for offline', async () => {
    const r = await seeded();
    const head = headOf(7);
    r.clients.getProducts.mockResolvedValue(productsPage([catalogCard(7, { title: 'Coreful Hatsune Miku' })]));
    renderWithProviders(<Discover />);
    const user = await searchFor('4580416940986');
    await user.click(within(await exactMatch()).getByRole('button', { name: 'Coreful Hatsune Miku' }));
    await user.click(within(await armedSheet()).getByRole('button', { name: 'Add to Ordered' }));
    await waitFor(async () => expect(await kinds(r, head)).toEqual(['ordered']));
    expect((await r.store.getProduct(head))?.card.title?.value).toBe('Coreful Hatsune Miku');
    expect(await within(await exactMatch()).findByText('In your collection: Ordered ×1')).toBeInTheDocument();
  });

  it('says so when no figure in the catalog carries the barcode', async () => {
    const r = await seeded();
    r.clients.getProducts.mockResolvedValue(productsPage([], [gtinRef as never]));
    renderWithProviders(<Discover />);
    await searchFor('4580416940986');
    expect(await screen.findByText('No figure in the catalog carries this barcode.')).toBeInTheDocument();
  });

  it('searches a barcode with a bad check digit as text: digits can be part of a name', async () => {
    const r = await seeded();
    renderWithProviders(<Discover />);
    await searchFor('4580416940987');
    await waitFor(() => expect(r.clients.searchProducts).toHaveBeenCalledWith(expect.objectContaining({ query: '4580416940987' }), expect.anything()));
    expect(r.clients.getProducts).not.toHaveBeenCalled();
  });

  it.each([
    ['https://myfigurecollection.net/item/1144', '1144'],
    ['http://www.myfigurecollection.net/item/987/?tab=pics', '987'],
    ['mfc:1144', '1144'],
  ])('looks %s up with GetProducts{source_item mfc}, and shows the Exact match card', async (input, nativeId) => {
    const r = await seeded();
    r.clients.getProducts.mockResolvedValue(productsPage([catalogCard(9, { title: 'Rem: Crystal Dress Ver.' })]));
    renderWithProviders(<Discover />);
    await paste(input);
    expect(within(await exactMatch()).getByText('Rem: Crystal Dress Ver.')).toBeInTheDocument();
    expect(r.clients.getProducts).toHaveBeenCalledTimes(1);
    expect(r.clients.getProducts).toHaveBeenCalledWith({ refs: [mfcRef(nativeId)] }, expect.anything());
    expect(r.clients.searchProducts).not.toHaveBeenCalled();
  });

  it('says "not found" for an MFC link the catalog does not hold, without a crash', async () => {
    const r = await seeded();
    r.clients.getProducts.mockResolvedValue(productsPage([], [{ ref: { case: 'sourceItem', value: { site: 'mfc', nativeId: '99999999' } } } as never]));
    renderWithProviders(<Discover />);
    await paste('https://myfigurecollection.net/item/99999999');
    expect(await screen.findByText('No figure in the catalog matches this MFC link.')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Exact match' })).toBeNull();
    expect(screen.getByPlaceholderText(FIELD)).toHaveValue('https://myfigurecollection.net/item/99999999');
  });

  it('never fetches a pasted URL: no request at all for a link it cannot look up, and no fetch of an MFC link', async () => {
    const r = await seeded();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const xhrOpen = vi.spyOn(XMLHttpRequest.prototype, 'open');
    try {
      renderWithProviders(<Discover />);
      await paste('https://example.com/products/abc?x=1');
      expect(await screen.findByText('Only an MFC item link can be looked up. Search by name instead.')).toBeInTheDocument();
      await new Promise((res) => setTimeout(res, 400));
      expect(r.clients.getProducts).not.toHaveBeenCalled();
      expect(r.clients.searchProducts).not.toHaveBeenCalled();
      await userEvent.setup().clear(screen.getByPlaceholderText(FIELD));
      await paste('https://myfigurecollection.net/item/1144');
      await waitFor(() => expect(r.clients.getProducts).toHaveBeenCalledTimes(1));
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(xhrOpen).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
      xhrOpen.mockRestore();
    }
  });

  it.each([
    [Code.Unavailable, 'Catalog search is offline right now. Your collection still works.'],
    [Code.DeadlineExceeded, 'Catalog search is offline right now. Your collection still works.'],
    [Code.Unauthenticated, 'Sign in again to search the catalog.'],
    [Code.Internal, 'Lookup failed.'],
  ])('says why a lookup could not answer (code %s)', async (code, note) => {
    const r = await seeded();
    r.clients.getProducts.mockRejectedValue(new ConnectError('no', code));
    renderWithProviders(<Discover />);
    await searchFor('4580416940986');
    expect(await screen.findByText(note)).toBeInTheDocument();
  });

  it('shows nothing for a lookup refused because the local store needs a reload (the app asks for the reload)', async () => {
    const r = await seeded();
    r.clients.getProducts.mockRejectedValue(new ConnectError('reload', Code.FailedPrecondition));
    renderWithProviders(<Discover />);
    await searchFor('4580416940986');
    await waitFor(() => expect(r.clients.getProducts).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText(/looking up the barcode/i)).toBeNull());
    expect(screen.queryByRole('region', { name: 'Exact match' })).toBeNull();
    expect(screen.queryByText(/lookup failed|offline right now|sign in again/i)).toBeNull();
  });

  it('tries a failed lookup again', async () => {
    const r = await seeded();
    r.clients.getProducts.mockRejectedValueOnce(new ConnectError('no', Code.Unavailable)).mockResolvedValueOnce(productsPage([catalogCard(7, { title: 'Coreful Hatsune Miku' })]));
    renderWithProviders(<Discover />);
    const user = await searchFor('4580416940986');
    await screen.findByText('Catalog search is offline right now. Your collection still works.');
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(within(await exactMatch()).getByText('Coreful Hatsune Miku')).toBeInTheDocument();
  });

  it('gives up on a lookup that does not answer in time and says the catalog is offline', async () => {
    const r = await seeded();
    // setTimeout only: the fake IndexedDB keeps its own (setImmediate) scheduling.
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let signal: AbortSignal | undefined;
      r.clients.getProducts.mockImplementation((_req: unknown, opts: { signal: AbortSignal }) => {
        signal = opts.signal;
        return new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
      });
      renderWithProviders(<Discover />);
      await paste('4580416940986');
      await waitFor(() => expect(signal).toBeDefined());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(signal!.aborted).toBe(true);
      expect(await screen.findByText('Catalog search is offline right now. Your collection still works.')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('offline, says an identifier needs a connection and still shows the local results', async () => {
    const r = await seeded();
    goOffline();
    try {
      renderWithProviders(<Discover />);
      const user = await searchFor('4580416940986');
      expect(await screen.findByText('Barcode lookup needs a connection.')).toBeInTheDocument();
      expect(within(await screen.findByRole('list', { name: 'Search results' })).getByText('Hatsune Miku: Deep Sea Girl')).toBeInTheDocument();
      await user.clear(screen.getByPlaceholderText(FIELD));
      await paste('mfc:1144');
      expect(await screen.findByText('Looking up an MFC link needs a connection.')).toBeInTheDocument();
      await new Promise((res) => setTimeout(res, 400));
      expect(r.clients.getProducts).not.toHaveBeenCalled();
    } finally {
      goOnline();
    }
  });

  it('sends nothing while signed out', async () => {
    const r = await seeded();
    r.status.value = 'signed-out';
    renderWithProviders(<Discover />);
    await searchFor('4580416940986');
    await new Promise((res) => setTimeout(res, 400));
    expect(r.clients.getProducts).not.toHaveBeenCalled();
  });
});

describe('Discover: the add preview (SEARCH-TAP a)', () => {
  it('shows the figure with its maker, scale and release, and what the user holds of it', async () => {
    const r = await seeded();
    r.clients.searchProducts.mockResolvedValue(catalogPage([catalogCard(1, { title: 'Spike Spiegel', manufacturer: 'Bandai Spirits', scale: '1/8', releaseYm: '2026-03' })]));
    renderWithProviders(<Discover />);
    const user = await searchFor('cowboy');
    await user.click(within(await catalogList()).getByRole('button', { name: 'Spike Spiegel' }));
    const sheet = preview();
    expect(within(sheet).getByRole('heading', { name: 'Add Spike Spiegel' })).toBeInTheDocument();
    expect(within(sheet).getByText('Bandai Spirits · 1/8 · 2026-03')).toBeInTheDocument();
    expect(within(sheet).getByText('In your collection: Wished ×1')).toBeInTheDocument();
    expect(within(sheet).getAllByRole('button', { name: /^Add to / }).map((b) => b.textContent)).toEqual(['Add to Owned', 'Add to Ordered', 'Add to Wished']);
  });

  it.each(['owned', 'ordered', 'wished'] as const)('Add to %s on a catalog row makes exactly one copy with that status', async (kind) => {
    const r = await seeded();
    const head = headOf(21);
    r.clients.searchProducts.mockResolvedValue(catalogPage([catalogCard(21, { title: 'Racing Miku 2026' })]));
    renderWithProviders(<Discover />);
    const user = await searchFor('racing');
    await user.click(within(await catalogList()).getByRole('button', { name: 'Racing Miku 2026' }));
    await user.click(within(await armedSheet()).getByRole('button', { name: `Add to ${TAB_LABEL[kind]}` }));
    await waitFor(async () => expect(await kinds(r, head)).toEqual([kind]));
    expect(screen.queryByRole('group', { name: /^Add / })).toBeNull();
  });

  it('a double tap on an add button makes one copy', async () => {
    const r = await seeded();
    const head = headOf(21);
    r.clients.searchProducts.mockResolvedValue(catalogPage([catalogCard(21, { title: 'Racing Miku 2026' })]));
    renderWithProviders(<Discover />);
    const user = await searchFor('racing');
    await user.click(within(await catalogList()).getByRole('button', { name: 'Racing Miku 2026' }));
    const button = within(await armedSheet()).getByRole('button', { name: 'Add to Wished' });
    const wishedToasts = () => toasted().filter((t) => t === 'success: Added to Wished').length;
    const before = wishedToasts();
    // Two clicks in one task: the second lands before the sheet could close.
    act(() => {
      button.click();
      button.click();
    });
    await waitFor(() => expect(wishedToasts()).toBe(before + 1));
    await r.engine.trigger('write');
    expect(await kinds(r, head)).toEqual(['wished']);
    await new Promise((res) => setTimeout(res, 100));
    expect(wishedToasts()).toBe(before + 1);
  });

  it('B1: a tap that lands on an add button while the sheet is still opening (a double tap on the row) adds nothing', async () => {
    const r = await seeded();
    const head = headOf(21);
    r.clients.searchProducts.mockResolvedValue(catalogPage([catalogCard(21, { title: 'Racing Miku 2026' })]));
    renderWithProviders(<Discover />);
    const user = await searchFor('racing');
    await user.click(within(await catalogList()).getByRole('button', { name: 'Racing Miku 2026' }));
    const sheet = preview();
    expect(sheet).toHaveAttribute('data-armed', 'false');
    // The second tap of a double tap: pointer down and click within ~200 ms of the sheet opening.
    const owned = within(sheet).getByRole('button', { name: 'Add to Owned' });
    fireEvent.pointerDown(owned);
    fireEvent.click(owned);
    await new Promise((res) => setTimeout(res, 50));
    expect(await kinds(r, head)).toEqual([]);
    expect(preview()).toBeInTheDocument();
    // Once open, a tap adds.
    await user.click(within(await armedSheet()).getByRole('button', { name: 'Add to Owned' }));
    await waitFor(async () => expect(await kinds(r, head)).toEqual(['owned']));
  });

  it('B1: a press that began before the sheet had opened adds nothing, even when it lifts after (pointer-down time decides)', async () => {
    const r = await seeded();
    const head = headOf(21);
    r.clients.searchProducts.mockResolvedValue(catalogPage([catalogCard(21, { title: 'Racing Miku 2026' })]));
    renderWithProviders(<Discover />);
    const user = await searchFor('racing');
    await user.click(within(await catalogList()).getByRole('button', { name: 'Racing Miku 2026' }));
    const owned = within(preview()).getByRole('button', { name: 'Add to Owned' });
    fireEvent.pointerDown(owned);
    await armedSheet();
    fireEvent.click(owned);
    await new Promise((res) => setTimeout(res, 50));
    expect(await kinds(r, head)).toEqual([]);
    // A fresh press after it opened does add, keyboard (no pointer) included.
    fireEvent.click(owned);
    await waitFor(async () => expect(await kinds(r, head)).toEqual(['owned']));
  });

  it('adds again when the preview is opened again', async () => {
    const r = await seeded();
    const head = headOf(21);
    r.clients.searchProducts.mockResolvedValue(catalogPage([catalogCard(21, { title: 'Racing Miku 2026' })]));
    renderWithProviders(<Discover />);
    const user = await searchFor('racing');
    await user.click(within(await catalogList()).getByRole('button', { name: 'Racing Miku 2026' }));
    await user.click(within(await armedSheet()).getByRole('button', { name: 'Add to Owned' }));
    await waitFor(async () => expect(await kinds(r, head)).toEqual(['owned']));
    // Held now, the figure moves to the local hits; its own add opens the same sheet.
    const local = await screen.findByRole('list', { name: 'Search results' });
    await user.click(within((await within(local).findByText('Racing Miku 2026')).closest('li')!).getByRole('button', { name: 'Add to collection' }));
    await user.click(within(await armedSheet()).getByRole('button', { name: 'Add to Owned' }));
    await waitFor(async () => expect(await kinds(r, head)).toEqual(['owned', 'owned']));
  });

  it('closes without adding', async () => {
    const r = await seeded();
    r.clients.searchProducts.mockResolvedValue(catalogPage([catalogCard(21, { title: 'Racing Miku 2026' })]));
    renderWithProviders(<Discover />);
    const user = await searchFor('racing');
    await user.click(within(await catalogList()).getByRole('button', { name: 'Add to collection' }));
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: /^Add / })).toBeNull());
    expect(await kinds(r, headOf(21))).toEqual([]);
  });
});
