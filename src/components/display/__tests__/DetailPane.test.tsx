import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';

import { DetailPane } from '../DetailPane';
import { flushAll, renderWithProviders } from '../../../test/testUtils';
import { FIXTURE_FIGURES, setFixtureMode } from '../../../dev-fixtures/fixtures';
import { pictureSizes } from '../../../config/serverFeatures';

describe('DetailPane (Fold dual-pane, >= 640px)', () => {
  it('renders the figure detail content, not a full-screen takeover', () => {
    const rem = FIXTURE_FIGURES.find((f) => f._id === 'fx-rem')!;
    const { container } = renderWithProviders(
      <DetailPane figure={rem} index={0} total={7} onClose={() => {}} />,
    );
    expect(screen.getByText('Rem')).toBeInTheDocument();
    expect(screen.getByText('1 of 7')).toBeInTheDocument();
    // No PhotoSwipe root, no fixed full-screen sheet — just the pane.
    expect(container.querySelector('.pswp')).toBeNull();
    expect(document.body.querySelector('.figure-viewer-sheet')).toBeNull();
  });

  it('a pane, not a sheet: no handle, and every field shown (SHEETS-FB1 6)', () => {
    const dark = FIXTURE_FIGURES.find((f) => f._id === 'fx-dark-angel')!;
    const { container } = renderWithProviders(<DetailPane figure={dark} index={1} total={7} onClose={() => {}} />);
    expect(container.querySelector('.figure-viewer-sheet__handle')).toBeNull();
    expect(screen.getByText('Original Character')).toBeInTheDocument();
    expect(screen.getByText('Distributor')).toBeInTheDocument();
  });

  it('asks for its image with crossorigin anonymous, a CORS request (src/sw.ts)', () => {
    const rem = FIXTURE_FIGURES.find((f) => f._id === 'fx-rem')!;
    const { container } = renderWithProviders(<DetailPane figure={rem} index={0} total={7} onClose={() => {}} />);
    expect(container.querySelector('.detail-pane__image')).toHaveAttribute('crossorigin', 'anonymous');
  });

  it('draws the placeholder when the image fails to load', async () => {
    const rem = FIXTURE_FIGURES.find((f) => f._id === 'fx-rem')!;
    const { container } = renderWithProviders(<DetailPane figure={rem} index={0} total={7} onClose={() => {}} />);
    expect(container.querySelector('.detail-pane__placeholder')).toBeNull();
    fireEvent.error(container.querySelector('.detail-pane__image')!);
    await waitFor(() => expect(container.querySelector('.detail-pane__placeholder')).not.toBeNull());
    expect(container.querySelector('.detail-pane__image')).toBeNull();
  });

  // CARD-VIEW-1 (Ross 10-25: "not every card view had zoom available"): the pane's picture zooms as the viewer's does
  it('its picture zooms: a visible zoom control, and its X stays at the top-right', async () => {
    const user = userEvent.setup();
    const rem = FIXTURE_FIGURES.find((f) => f._id === 'fx-rem')!;
    const { container } = renderWithProviders(<DetailPane figure={rem} index={0} total={7} onClose={() => {}} />);
    const frame = container.querySelector('.detail-pane .zoomable') as HTMLElement;
    expect(frame).not.toBeNull();
    expect(frame.querySelector('img.detail-pane__image')).not.toBeNull();
    await user.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(JSON.parse(frame.dataset.zoom!).k).toBe(2);
    expect(screen.getByRole('button', { name: 'Close detail' })).toBeVisible();
  });

  // CARD-VIEW-1 part 3: the pane's card carries Go to; going leaves the pane open (its host decides: Collection)
  it('carries Go to for the figure it shows, and its reason when it has nowhere to go', async () => {
    const user = userEvent.setup();
    const goTo = vi.fn();
    const rem = FIXTURE_FIGURES.find((f) => f._id === 'fx-rem')!;
    const onClose = vi.fn();
    const { rerender } = renderWithProviders(<DetailPane figure={rem} index={0} total={7} onClose={onClose} goTo={goTo} goToBlocked={() => null} />);
    await user.click(screen.getByRole('button', { name: 'Go to' }));
    expect(goTo).toHaveBeenCalledWith(rem);
    expect(onClose).not.toHaveBeenCalled();
    rerender(<DetailPane figure={rem} index={0} total={7} onClose={onClose} goTo={goTo} goToBlocked={() => 'Not on a shelf'} />);
    expect(screen.getByRole('button', { name: 'Go to' })).toBeDisabled();
  });

  it('calls onClose when the close button is tapped', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const rem = FIXTURE_FIGURES.find((f) => f._id === 'fx-rem')!;
    renderWithProviders(<DetailPane figure={rem} index={0} total={7} onClose={onClose} />);
    await user.click(screen.getByRole('button', { name: /close detail/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Esc closes it, and so does Back: it opens a history entry (SHEETS-FB1 6c)', async () => {
    const rem = FIXTURE_FIGURES.find((f) => f._id === 'fx-rem')!;
    const onClose = vi.fn();
    const { unmount } = renderWithProviders(<DetailPane figure={rem} index={0} total={7} onClose={onClose} />);
    fireEvent.keyDown(document, { key: 'Enter' });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();
    await new Promise((r) => setTimeout(r, 30));
    const onBack = vi.fn();
    renderWithProviders(<DetailPane figure={rem} index={0} total={7} onClose={onBack} />);
    history.back();
    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
  });

  // SIDE-RAIL-1 (Ross 10-18): the same rail of the figure card's sections, at the pane's right edge
  it('carries the figure sections on a right rail: Details, Photos, Copies and Stores, 24 px in, the pane leaving it room', () => {
    const rem = FIXTURE_FIGURES.find((f) => f._id === 'fx-rem')!;
    const { container } = renderWithProviders(<DetailPane figure={rem} index={0} total={7} onClose={() => {}} />);
    const rail = container.querySelector('.detail-pane .side-rail') as HTMLElement;
    expect(rail.getAttribute('aria-label')).toBe('Figure sections');
    expect(Array.from(rail.querySelectorAll('button')).map((b) => b.textContent)).toEqual(['Details', 'Photos', 'Copies', 'Stores']);
    expect(screen.getByRole('button', { name: 'Details' })).toHaveAttribute('aria-current', 'true');
    const css = Array.from(document.querySelectorAll('style')).map((s) => s.textContent ?? '').join('\n');
    expect(css).toMatch(/\.detail-pane__rail\s*\{[^}]*right:\s*calc\(24px \+ var\(--safe-area-right/);
    expect(css).toMatch(/\.detail-pane\s*\{[^}]*padding-right:\s*calc\(24px \+ 60px \+ 8px/);
  });

  // GALLERY-1: Photos opens the figure's photos over the pane
  it('Photos opens the figure\'s photos; a figure with no local item has none, so the tab is disabled', async () => {
    const user = userEvent.setup();
    const rem = FIXTURE_FIGURES.find((f) => f._id === 'fx-rem')!;
    const bare = renderWithProviders(<DetailPane figure={rem} index={0} total={7} onClose={() => {}} />);
    expect(screen.getByRole('button', { name: 'Photos' })).toBeDisabled();
    bare.unmount();
    const local = { ...rem, local: { headId: 'h9', kind: 'owned', sync: 'known', asOf: null, copies: [] } } as never;
    renderWithProviders(<DetailPane figure={local} index={0} total={7} onClose={() => {}} />);
    expect(screen.queryByRole('dialog', { name: 'Photos' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Photos' }));
    expect(await screen.findByRole('dialog', { name: 'Photos' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Close photos' }));
    expect(screen.queryByRole('dialog', { name: 'Photos' })).toBeNull();
  });

  // PRC-1: Stores opens the figure's store prices over the pane
  it('Stores opens the figure\'s store prices; a figure with no local item has no head to ask, so the tab is disabled', async () => {
    const user = userEvent.setup();
    const rem = FIXTURE_FIGURES.find((f) => f._id === 'fx-rem')!;
    const bare = renderWithProviders(<DetailPane figure={rem} index={0} total={7} onClose={() => {}} />);
    expect(screen.getByRole('button', { name: 'Stores' })).toBeDisabled();
    bare.unmount();
    const local = { ...rem, local: { headId: 'h9', kind: 'owned', sync: 'known', asOf: null, copies: [], gtin14s: [] } } as never;
    renderWithProviders(<DetailPane figure={local} index={0} total={7} onClose={() => {}} />);
    expect(screen.queryByRole('dialog', { name: 'Stores' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Stores' }));
    expect(await screen.findByRole('dialog', { name: 'Stores' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Close stores' }));
    expect(screen.queryByRole('dialog', { name: 'Stores' })).toBeNull();
  });

  it('Copies opens the figure\'s full page; a figure with no local item has none to open', async () => {
    const user = userEvent.setup();
    const rem = { ...FIXTURE_FIGURES.find((f) => f._id === 'fx-rem')!, local: { headId: 'h9', kind: 'owned', sync: 'known', asOf: null } } as never;
    const { currentPath, unmount } = renderWithProviders(<DetailPane figure={rem} index={0} total={7} onClose={() => {}} />);
    await user.click(screen.getByRole('button', { name: 'Copies' }));
    expect(currentPath()).toBe('/figure/h9');
    unmount();
    renderWithProviders(<DetailPane figure={FIXTURE_FIGURES[0]!} index={0} total={7} onClose={() => {}} />);
    expect(screen.getByRole('button', { name: 'Copies' })).toBeDisabled();
  });

  it('Details brings the fields into view', async () => {
    const user = userEvent.setup();
    const rem = FIXTURE_FIGURES.find((f) => f._id === 'fx-rem')!;
    const { container } = renderWithProviders(<DetailPane figure={rem} index={0} total={7} onClose={() => {}} />);
    const fields = container.querySelector('.figure-viewer-sheet__more') as HTMLElement;
    const into = vi.fn();
    fields.scrollIntoView = into;
    await user.click(screen.getByRole('button', { name: 'Details' }));
    expect(into).toHaveBeenCalledTimes(1);
  });
});

// PHOTOS-FIND-1 (Ross 10-31: "only one picture per figure"): the pane's picture says how many photos its figure has when it
// has more than the one shown, at its bottom-left (the zoom control has the right), and a tap opens them
describe('DetailPane: the photos chip', () => {
  const rem = FIXTURE_FIGURES.find((f) => f._id === 'fx-rem')!;
  const local = { ...rem, local: { headId: rem._id, kind: 'owned', sync: 'known', asOf: null, copies: [] } } as never;
  const fixturePhotos = (count: number) => {
    setFixtureMode(true);
    window.history.pushState({}, '', `/?fxphotos=1&fxphotocount=${count}`);
  };
  afterEach(() => {
    setFixtureMode(false);
    window.history.pushState({}, '', '/');
  });

  it('stands on the picture for a figure with five photos, says 5 photos, and opens all five', async () => {
    fixturePhotos(5);
    const user = userEvent.setup();
    renderWithProviders(<DetailPane figure={local} index={0} total={7} onClose={() => {}} />);
    const chip = await screen.findByRole('button', { name: '5 photos' });
    expect(chip.closest('.detail-pane .zoomable')).not.toBeNull();
    expect(chip).toHaveClass('detail-pane__photos');
    await user.click(chip);
    const sheet = await screen.findByRole('dialog', { name: 'Photos' });
    expect(within(sheet).getAllByRole('button', { name: /^Photo \d/ })).toHaveLength(5);
  });

  it('a tap on it neither zooms the picture nor counts toward a double-tap', async () => {
    fixturePhotos(3);
    const user = userEvent.setup();
    const { container } = renderWithProviders(<DetailPane figure={local} index={0} total={7} onClose={() => {}} />);
    const chip = await screen.findByRole('button', { name: '3 photos' });
    await user.dblClick(chip);
    expect(JSON.parse((container.querySelector('.zoomable') as HTMLElement).dataset.zoom!).k).toBe(1);
  });

  // PHOTOS-FIND-1 item 6: the photo picked in the sheet is the pane's picture until the sheet closes
  it('a photo picked in the sheet is the pane\'s picture, by tap or by Next; closing puts the figure\'s own back', async () => {
    fixturePhotos(5);
    const user = userEvent.setup();
    const { container } = renderWithProviders(<DetailPane figure={local} index={0} total={7} onClose={() => {}} />);
    const shown = () => container.querySelector('.detail-pane__image')?.getAttribute('src');
    expect(shown()).toBe(rem.imageUrl);
    await user.click(await screen.findByRole('button', { name: '5 photos' }));
    const sheet = await screen.findByRole('dialog', { name: 'Photos' });
    await user.click(within(sheet).getAllByRole('button', { name: /^Photo \d/ })[2]!);
    const photoUrl = (c: string) => `https://images.figurecollecting.com/d/${c.repeat(64)}`;
    expect(shown()).toBe(photoUrl('c'));
    await user.click(within(sheet).getByRole('button', { name: 'Next photo' }));
    expect(shown()).toBe(photoUrl('0'));
    await user.click(screen.getByRole('button', { name: 'Close photos' }));
    expect(shown()).toBe(rem.imageUrl);
  });

  // IMG-S1-D: the picked photo by size, as ZoomableImage shows it (zoomableSizes.test.tsx); the figure's own picture never is
  it('while the server has copies, a picked photo starts with its tile\'s copy; the pane\'s own picture stays the file it is, picked or not', async () => {
    fixturePhotos(5);
    pictureSizes.value = true;
    try {
      const user = userEvent.setup();
      const own = { ...(local as object), imageUrl: `https://images.figurecollecting.com/d/${'a'.repeat(64)}` } as never;
      const { container } = renderWithProviders(<DetailPane figure={own} index={0} total={7} onClose={() => {}} />);
      const shown = () => container.querySelector('.detail-pane__image')?.getAttribute('src');
      const photoUrl = (c: string) => `https://images.figurecollecting.com/d/${c.repeat(64)}`;
      expect(shown()).toBe(photoUrl('a'));
      await user.click(await screen.findByRole('button', { name: '5 photos' }));
      const tiles = within(await screen.findByRole('dialog', { name: 'Photos' })).getAllByRole('button', { name: /^Photo \d/ });
      await user.click(tiles[1]!);
      expect(shown()).toBe(`${photoUrl('b')}/512`);
      await user.click(tiles[0]!);
      expect(shown()).toBe(photoUrl('a'));
    } finally {
      pictureSizes.value = false;
    }
  });

  it('a picked photo whose sharper files failed is asked for again when its own tile is tapped again', async () => {
    fixturePhotos(5);
    pictureSizes.value = true;
    vi.stubGlobal('devicePixelRatio', 2);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 400, bottom: 400, width: 400, height: 400, toJSON: () => ({}) } as DOMRect);
    const asked: string[] = [];
    Object.defineProperty(HTMLImageElement.prototype, 'decode', { configurable: true, value(this: HTMLImageElement) { asked.push(this.src); return Promise.reject(new DOMException('no', 'EncodingError')); } });
    try {
      const user = userEvent.setup();
      renderWithProviders(<DetailPane figure={local} index={0} total={7} onClose={() => {}} />);
      await user.click(await screen.findByRole('button', { name: '5 photos' }));
      const third = within(await screen.findByRole('dialog', { name: 'Photos' })).getAllByRole('button', { name: /^Photo \d/ })[2]!;
      const c = `https://images.figurecollecting.com/d/${'c'.repeat(64)}`;
      await user.click(third);
      await waitFor(() => expect(asked).toHaveLength(2));
      expect(asked).toEqual([`${c}/1024`, c]);
      await user.click(third);
      await waitFor(() => expect(asked).toHaveLength(4));
      expect(asked.slice(2)).toEqual([`${c}/1024`, c]);
    } finally {
      pictureSizes.value = false;
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
      delete (HTMLImageElement.prototype as Partial<HTMLImageElement>).decode;
    }
  });

  // PHOTOS-ZOOM U2 item 4 (pane): with the sheet at its strip, a swipe across the pane's picture steps the PHOTO; closed, a
  // swipe does nothing (the pane has no figures to step)
  it('U2: with the sheet open, a swipe across the picture steps the photos; closed, a swipe changes nothing', async () => {
    fixturePhotos(5);
    const user = userEvent.setup();
    const { container } = renderWithProviders(<DetailPane figure={local} index={0} total={7} onClose={() => {}} />);
    const shown = () => container.querySelector('.detail-pane__image')?.getAttribute('src');
    const frame = () => container.querySelector('.detail-pane .zoomable') as HTMLElement;
    const photoUrl = (c: string) => `https://images.figurecollecting.com/d/${c.repeat(64)}`;
    const swipe = (dx: number) => {
      fireEvent.pointerDown(frame(), { pointerId: 1, clientX: 200, clientY: 200, button: 0 });
      fireEvent.pointerMove(frame(), { pointerId: 1, clientX: 200 + dx, clientY: 200, button: 0 });
      fireEvent.pointerUp(frame(), { pointerId: 1, clientX: 200 + dx, clientY: 200, button: 0 });
    };
    swipe(-80);
    expect(shown()).toBe(rem.imageUrl);
    await user.click(await screen.findByRole('button', { name: '5 photos' }));
    const sheet = await screen.findByRole('dialog', { name: 'Photos' });
    swipe(-80);
    expect(shown()).toBe(photoUrl('b'));
    expect(within(sheet).getAllByRole('button', { name: /^Photo \d/ })[1]).toHaveAttribute('aria-pressed', 'true');
    swipe(90);
    expect(shown()).toBe(photoUrl('a'));
  });

  // DESK1: the sheet tries a failed tile again when it is picked; the pane's picture of it is tried again with it
  it('a photo the pane failed to draw is tried again when it is picked again; one it drew is left as it is', async () => {
    fixturePhotos(5);
    const user = userEvent.setup();
    const { container } = renderWithProviders(<DetailPane figure={local} index={0} total={7} onClose={() => {}} />);
    const shown = () => container.querySelector('.detail-pane__image') as HTMLImageElement | null;
    const plate = () => container.querySelector('.detail-pane__placeholder');
    await user.click(await screen.findByRole('button', { name: '5 photos' }));
    const sheet = await screen.findByRole('dialog', { name: 'Photos' });
    const photoUrl = (c: string) => `https://images.figurecollecting.com/d/${c.repeat(64)}`;
    await user.click(within(sheet).getAllByRole('button', { name: /^Photo \d/ })[2]!);
    fireEvent.error(shown()!);
    await waitFor(() => expect(plate()).not.toBeNull());
    await user.click(within(sheet).getAllByRole('button', { name: /^Photo \d/ })[2]!);
    expect(plate()).toBeNull();
    expect(shown()?.getAttribute('src')).toBe(photoUrl('c'));
    // drawn now: picked again, the same <img> stays (nothing asked again)
    const img = shown();
    await user.click(within(sheet).getAllByRole('button', { name: /^Photo \d/ })[2]!);
    expect(shown()).toBe(img);
    // it fails again: the plate again; Next and back (a step onto it) tries it once more
    fireEvent.error(shown()!);
    await waitFor(() => expect(plate()).not.toBeNull());
    await user.click(within(sheet).getByRole('button', { name: 'Next photo' }));
    await user.click(within(sheet).getByRole('button', { name: 'Previous photo' }));
    expect(plate()).toBeNull();
    expect(shown()?.getAttribute('src')).toBe(photoUrl('c'));
  });

  it('says nothing for a figure with one photo', async () => {
    fixturePhotos(1);
    renderWithProviders(<DetailPane figure={local} index={0} total={7} onClose={() => {}} />);
    await act(flushAll);
    expect(screen.queryByRole('button', { name: /photos$/ })).toBeNull();
  });
});
