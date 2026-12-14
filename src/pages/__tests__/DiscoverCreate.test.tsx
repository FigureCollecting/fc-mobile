// ADD-SEARCH U2: "Create an entry" when nothing matches. The form is filled from the field, a duplicate
// guard shows the figures it may already be (never blocking the save), and one local write makes the
// figure and its copy: it shows at once, offline too, and its links are kept, never fetched.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, screen, waitFor, within } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { ProductCardSchema, SearchProductsResponseSchema, ufFacetKey, type ProductCard } from '@figurecollecting/fc-api-contract';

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
import { IntentError } from '../../storage/userStore';

const FIELD = 'Name, character, maker, barcode or MFC link';
const CREATE = 'Not in the list? Create an entry';
const toasted = () => toasts.value.map((t) => `${t.type}: ${t.message}`);
const form = () => screen.getByRole('form', { name: 'Create an entry' });
const guard = () => screen.getByRole('group', { name: 'Is it one of these?' });
const CARD_AS_OF = '2026-10-02T00:00:00.000000Z';

afterEach(() => {
  localSession.value = undefined;
  vi.restoreAllMocks();
});

async function seeded(): Promise<LocalRig> {
  const r = await localRig();
  await seedFigures(r, [{ title: 'Hatsune Miku: Deep Sea Girl', manufacturer: 'Good Smile Company' }]);
  return r;
}

function card(i: number, title: string): ProductCard {
  return create(ProductCardSchema, { headId: headOf(i), title: { value: title, asOf: CARD_AS_OF } });
}

async function paste(q: string) {
  const user = userEvent.setup();
  await user.click(screen.getByPlaceholderText(FIELD));
  await user.paste(q);
  return user;
}

async function openCreate(q: string) {
  const user = await paste(q);
  await user.click(await screen.findByRole('button', { name: CREATE }));
  return user;
}

const field = (label: string) => within(form()).getByLabelText(label) as HTMLInputElement;

function setOnline(on: boolean) {
  renderHook(() => useOnlineStatus());
  act(() => {
    window.dispatchEvent(new Event(on ? 'online' : 'offline'));
  });
}

/** The label a minted head carries on the device. */
async function labelOf(r: LocalRig, head: string) {
  const rec = await r.store.getFacet(ufFacetKey(head, 'label'));
  return rec?.value?.op === 'upsert' ? (JSON.parse(rec.value.payload) as Record<string, unknown>) : null;
}

/** The copies of figures this device minted: a version-5 head (a seeded or catalog head is not one). */
const labelledCopies = async (r: LocalRig) => shownCopies(await r.store.getView()).filter((c) => c.head_id![14] === '5');

describe('Discover: create an entry when nothing matches', () => {
  it('offers to create an entry once the field holds a query, and fills the name from text', async () => {
    await seeded();
    renderWithProviders(<Discover />);
    expect(screen.queryByRole('button', { name: CREATE })).toBeNull();
    await openCreate('Coreful Miku Winter');
    expect(field('Name').value).toBe('Coreful Miku Winter');
    expect(field('Maker').value).toBe('');
    expect(within(form()).getByRole('button', { name: 'Owned' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('fills a link from a pasted URL and a note from a barcode', async () => {
    await seeded();
    const view = renderWithProviders(<Discover />);
    await openCreate('https://gift.example/prize/42');
    expect(field('Link 1').value).toBe('https://gift.example/prize/42');
    expect(field('Name').value).toBe('');
    view.unmount();

    renderWithProviders(<Discover />);
    await openCreate('4580416940986');
    expect(field('Note').value).toBe('Barcode 4580416940986');
  });

  it('shows the likely duplicates first, local and catalog, and saves a new figure all the same', async () => {
    const r = await seeded();
    r.clients.searchProducts.mockResolvedValue(create(SearchProductsResponseSchema, { products: [card(20, 'Hatsune Miku Coreful Winter'), card(21, 'Hatsune Miku Racing')] }));
    renderWithProviders(<Discover />);
    const user = await openCreate('Hatsune Miku');
    await user.type(field('Maker'), 'Taito');
    await user.click(within(form()).getByRole('button', { name: 'Ordered' }));
    await user.click(within(form()).getByRole('button', { name: 'Next' }));

    const g = guard();
    expect(within(g).getByRole('button', { name: 'Hatsune Miku: Deep Sea Girl' })).toBeInTheDocument();
    expect(await within(g).findByRole('button', { name: 'Hatsune Miku Coreful Winter' })).toBeInTheDocument();
    // The guard searched the typed name and maker.
    expect(r.clients.searchProducts).toHaveBeenLastCalledWith(expect.objectContaining({ query: 'Hatsune Miku Taito' }), expect.anything());

    await user.click(within(g).getByRole('button', { name: 'Save as a new figure' }));
    await waitFor(async () => expect((await labelledCopies(r)).map((c) => c.status)).toEqual(['ordered']));
    const [{ head_id: head }] = await labelledCopies(r);
    expect(await labelOf(r, head!)).toMatchObject({ name: 'Hatsune Miku', maker: 'Taito' });
    await waitFor(() => expect(toasted()).toContain('success: Added to Ordered'));
    // At once in the local hits of the query still in the field.
    const local = await screen.findByRole('list', { name: 'Search results' });
    expect(await within(local).findByText('Hatsune Miku')).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Create an entry' })).toBeNull();
  });

  it('never blocks the save: the catalog still checking, the save goes', async () => {
    const r = await seeded();
    r.clients.searchProducts.mockReturnValue(new Promise(() => undefined));
    renderWithProviders(<Discover />);
    const user = await openCreate('Gifted Prize Figure');
    await user.click(within(form()).getByRole('button', { name: 'Next' }));
    expect(await within(guard()).findByText('Checking the catalog…')).toBeInTheDocument();
    await user.click(within(guard()).getByRole('button', { name: 'Save as a new figure' }));
    await waitFor(async () => expect(await labelledCopies(r)).toHaveLength(1));
  });

  it.each([
    [Code.Unavailable, 'The catalog could not be checked.'],
    [Code.Unauthenticated, 'Sign in again to check the catalog.'],
  ])('a catalog that cannot answer (%s) is said so, and the save still goes', async (code, note) => {
    const r = await seeded();
    r.clients.searchProducts.mockRejectedValue(new ConnectError('down', code));
    renderWithProviders(<Discover />);
    const user = await openCreate('Gifted Prize Figure');
    await user.click(within(form()).getByRole('button', { name: 'Next' }));
    expect(await within(guard()).findByText(note)).toBeInTheDocument();
    await user.click(within(guard()).getByRole('button', { name: 'Save as a new figure' }));
    await waitFor(async () => expect(await labelledCopies(r)).toHaveLength(1));
  });

  it('a catalog candidate opens its preview instead; a local one opens the figure', async () => {
    const r = await seeded();
    r.clients.searchProducts.mockResolvedValue(create(SearchProductsResponseSchema, { products: [card(20, 'Hatsune Miku Coreful Winter')] }));
    const { currentPath } = renderWithProviders(<Discover />);
    const user = await openCreate('Hatsune Miku');
    await user.click(within(form()).getByRole('button', { name: 'Next' }));
    await user.click(await within(guard()).findByRole('button', { name: 'Hatsune Miku Coreful Winter' }));
    expect(screen.getByRole('group', { name: 'Add Hatsune Miku Coreful Winter' })).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Is it one of these?' })).toBeNull();
    expect(await labelledCopies(r)).toEqual([]);

    await user.click(screen.getByRole('button', { name: CREATE }));
    await user.click(within(form()).getByRole('button', { name: 'Next' }));
    await user.click(within(guard()).getByRole('button', { name: 'Hatsune Miku: Deep Sea Girl' }));
    expect(currentPath()).toBe(`/figure/${headOf(0)}`);
  });

  it('offline: the guard checks the collection only, and the figure is made and shown at once', async () => {
    const r = await seeded();
    setOnline(false);
    try {
      renderWithProviders(<Discover />);
      const user = await openCreate('Gifted Prize Figure');
      await user.click(within(form()).getByRole('button', { name: 'Next' }));
      expect(within(guard()).getByText('The catalog cannot be checked offline.')).toBeInTheDocument();
      expect(within(guard()).getByText('Nothing in your collection looks like it.')).toBeInTheDocument();
      await user.click(within(guard()).getByRole('button', { name: 'Save as a new figure' }));
      await waitFor(async () => expect(await labelledCopies(r)).toHaveLength(1));
      expect(await within(await screen.findByRole('list', { name: 'Search results' })).findByText('Gifted Prize Figure')).toBeInTheDocument();
      expect(r.clients.searchProducts).not.toHaveBeenCalled();
    } finally {
      setOnline(true);
    }
  });

  it('blocks a name over 200 characters and a bad link in the form: nothing is written or sent', async () => {
    const r = await seeded();
    renderWithProviders(<Discover />);
    const user = await openCreate('xy');
    await user.clear(field('Name'));
    await user.click(field('Name'));
    await user.paste('n'.repeat(201));
    expect(within(form()).getByText('At most 200 characters.')).toBeInTheDocument();
    await user.click(within(form()).getByRole('button', { name: 'Next' }));
    expect(screen.queryByRole('group', { name: 'Is it one of these?' })).toBeNull();

    await user.clear(field('Name'));
    await user.type(field('Name'), 'Fine');
    await user.type(field('Link 1'), 'javascript:alert(1)');
    expect(within(form()).getByText('Only a web link (http or https).')).toBeInTheDocument();
    await user.click(within(form()).getByRole('button', { name: 'Next' }));
    expect(screen.queryByRole('group', { name: 'Is it one of these?' })).toBeNull();
    expect(await r.store.listOutbox()).toEqual([]);
  });

  it('asks for a name before going on', async () => {
    await seeded();
    renderWithProviders(<Discover />);
    const user = await openCreate('https://gift.example/');
    await user.click(within(form()).getByRole('button', { name: 'Next' }));
    expect(within(form()).getByText('Give the figure a name.')).toBeInTheDocument();
  });

  it('takes up to 10 links, and a link can be removed', async () => {
    await seeded();
    renderWithProviders(<Discover />);
    const user = await openCreate('Ten Links');
    const add = within(form()).getByRole('button', { name: 'Add a link' });
    for (let i = 0; i < 9; i++) await user.click(add);
    expect(within(form()).getAllByLabelText(/^Link \d+$/)).toHaveLength(10);
    expect(add).toBeDisabled();
    await user.click(within(form()).getByRole('button', { name: 'Remove link 10' }));
    expect(within(form()).getAllByLabelText(/^Link \d+$/)).toHaveLength(9);
    expect(add).toBeEnabled();
  });

  it('saves once on a double tap, links stored and never fetched', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const r = await seeded();
    r.clients.searchProducts.mockResolvedValue(create(SearchProductsResponseSchema, {}));
    renderWithProviders(<Discover />);
    const user = await openCreate('https://gift.example/prize/42');
    await user.type(field('Name'), 'Gift Prize');
    await user.click(within(form()).getByRole('button', { name: 'Next' }));
    const save = within(guard()).getByRole('button', { name: 'Save as a new figure' });
    await user.dblClick(save);
    await waitFor(async () => expect(await labelledCopies(r)).toHaveLength(1));
    const [{ head_id: head }] = await labelledCopies(r);
    expect(await labelOf(r, head!)).toMatchObject({ name: 'Gift Prize' });
    const refs = await r.store.getFacet(ufFacetKey(head!, 'refs'));
    expect(JSON.parse(refs!.value!.payload)).toMatchObject({ links: [{ url: 'https://gift.example/prize/42' }] });
    expect(new Set((await r.store.listOutbox()).map((e) => e.group)).size).toBe(1);
    expect(fetchSpy.mock.calls.filter(([u]) => String(u instanceof Request ? u.url : u).includes('gift.example'))).toEqual([]);
  });

  it('S5 + M23: a failed write says so in plain words (the cause only in the log), and a second Save then writes', async () => {
    const r = await seeded();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const real = r.store.createLabelledFigure.bind(r.store);
    vi.spyOn(r.store, 'createLabelledFigure').mockRejectedValueOnce(new IntentError('invalid_entry', 'the figure would have 11 links')).mockImplementation(real);
    renderWithProviders(<Discover />);
    const user = await openCreate('Gift');
    await user.click(within(form()).getByRole('button', { name: 'Next' }));
    await user.click(within(guard()).getByRole('button', { name: 'Save as a new figure' }));
    await waitFor(() => expect(toasted()).toContain('error: Could not add the figure. Try again.'));
    expect(toasted().join(' ')).not.toContain('11 links');
    expect(warn).toHaveBeenCalledWith('[add-search] create failed: IntentError invalid_entry');
    expect(String(warn.mock.calls)).not.toContain('Gift');
    await user.click(within(guard()).getByRole('button', { name: 'Save as a new figure' }));
    await waitFor(async () => expect(await labelledCopies(r)).toHaveLength(1));
    await waitFor(() => expect(toasted()).toContain('success: Added to Owned'));
  });

  it('M31 + B1: two forms in one visit, the same name, make two figures', async () => {
    const r = await seeded();
    renderWithProviders(<Discover />);
    const user = await paste('Gifted Prize');
    for (let i = 0; i < 2; i++) {
      await user.click(await screen.findByRole('button', { name: CREATE }));
      await user.click(within(form()).getByRole('button', { name: 'Next' }));
      await user.click(within(guard()).getByRole('button', { name: 'Save as a new figure' }));
      await waitFor(() => expect(screen.queryByRole('group', { name: 'Is it one of these?' })).toBeNull());
    }
    await waitFor(async () => expect(new Set((await labelledCopies(r)).map((c) => c.head_id)).size).toBe(2));
  });

  it('S4: no "Added" when the write made nothing (a re-run of a form already saved)', async () => {
    const r = await seeded();
    vi.spyOn(r.store, 'createLabelledFigure').mockResolvedValue({ headId: 'h', occId: 'o', created: false });
    renderWithProviders(<Discover />);
    const user = await openCreate('Gift');
    await user.click(within(form()).getByRole('button', { name: 'Next' }));
    const before = toasted().length;
    await user.click(within(guard()).getByRole('button', { name: 'Save as a new figure' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Is it one of these?' })).toBeNull());
    expect(toasted().slice(before)).toEqual([]);
  });

  it('M25 + M26: at most 3 local candidates, and a catalog card already listed locally is not listed twice', async () => {
    const r = await localRig();
    await seedFigures(
      r,
      Array.from({ length: 5 }, (_, i) => ({ title: `Rem Figure ${i}`, manufacturer: 'Good Smile Company' })),
    );
    r.clients.searchProducts.mockResolvedValue(create(SearchProductsResponseSchema, { products: [card(0, 'Rem Figure 0'), card(30, 'Rem Catalog Only')] }));
    renderWithProviders(<Discover />);
    const user = await openCreate('Rem Figure');
    await user.click(within(form()).getByRole('button', { name: 'Next' }));
    const g = guard();
    expect(await within(g).findByRole('button', { name: 'Rem Catalog Only' })).toBeInTheDocument();
    const [local, catalog] = within(g).getAllByRole('list');
    expect(within(local!).getAllByRole('button')).toHaveLength(3);
    expect(within(catalog!).getAllByRole('button').map((b) => b.textContent)).toEqual(['Rem Catalog Only']);
  });

  it('goes back from the guard to the form, keeping what was typed, and closes', async () => {
    await seeded();
    renderWithProviders(<Discover />);
    const user = await openCreate('Gift');
    await user.type(field('Series'), 'Vocaloid');
    await user.click(within(form()).getByRole('button', { name: 'Next' }));
    await user.click(within(guard()).getByRole('button', { name: 'Back' }));
    expect(field('Series').value).toBe('Vocaloid');
    await user.click(within(form()).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('form', { name: 'Create an entry' })).toBeNull();
  });
});
