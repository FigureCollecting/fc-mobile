// PHOTO-USABLE: a figure the server says has no photo says "No photo yet" in the case, in the pane, in the full-screen viewer and on
// its page, and no picture is asked for. The words are said of nothing else: not of a list still on its way, not out of reach, not
// when the server did not answer, and not of a photo that failed to load.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, renderHook, waitFor } from '@testing-library/preact';
import { Code, ConnectError } from '@connectrpc/connect';
import { create } from '@bufbuild/protobuf';
import { GetProductImagesResponseSchema } from '@figurecollecting/fc-api-contract';
import type { Figure } from '@figurecollecting/fc-shared';

vi.mock('framer-motion', () => import('../../test/framerMotionMock'));
const slides = vi.hoisted(() => ({ last: [] as { html?: string }[] }));
vi.mock('photoswipe', () => ({
  default: class {
    constructor(options: { dataSource: { html?: string }[] }) {
      slides.last = options.dataSource;
    }
    on() {}
    init() {}
    destroy() {}
  },
}));
vi.mock('photoswipe/style.css', () => ({}));

import { Collection } from '../Collection';
import { FigureDetail } from '../FigureDetail';
import { DetailPane } from '../../components/display/DetailPane';
import { flushAll, renderWithProviders } from '../../test/testUtils';
import { localRig, type LocalRig } from '../../local/__tests__/localHarness';
import { seedFigures } from '../../local/__tests__/seedFigures';
import { localSession } from '../../local/session';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';
import { headOf } from '../../sync/__tests__/engineSupport';
import { fakeCaches, type FakeCaches } from '../../test/fakeCaches';

const WORDS = 'No photo yet';
const url = (c: string) => `https://images.figurecollecting.com/d/${c.repeat(64)}`;
let storage: FakeCaches;

/** Figure 0 has a photo, figure 1 none. */
const answer = (r: LocalRig) =>
  r.clients.getProductImages.mockImplementation(async (req: { headIds: string[] }) =>
    create(GetProductImagesResponseSchema, {
      products: req.headIds.filter((h) => h === headOf(0)).map((headId) => ({ headId, images: [{ derivativeId: 'a'.repeat(64), role: 'gallery', primary: true, url: url('a'), width: 600, height: 800 }] })),
    }),
  );
const inCase = (name: string) => document.querySelector<HTMLElement>(`.cab-figure[aria-label^="${name}"]`);
const localFigure = (i: number) => ({ _id: headOf(i), name: `F${i}`, local: { headId: headOf(i), kind: 'owned', copies: [], gtin14s: [] } }) as unknown as Figure;

beforeEach(() => {
  storage = fakeCaches();
  vi.stubGlobal('caches', storage);
  vi.stubGlobal('fetch', storage.fetch);
});
afterEach(() => {
  cleanup();
  act(() => void window.dispatchEvent(new Event('online')));
  vi.unstubAllGlobals();
  localStorage.clear();
  localSession.value = undefined;
  window.history.pushState({}, '', '/');
});

describe('in the case and the full-screen viewer', () => {
  it('the figure with none says so, to a screen reader too; the one with a photo does not', async () => {
    const r = await localRig();
    answer(r);
    await seedFigures(r, [{ title: 'F0' }, { title: 'F1' }]);
    renderWithProviders(<Collection />, { initialPath: '/?layout=case' });
    await waitFor(() => expect(inCase('F1')?.textContent).toContain(WORDS), { timeout: 8000 });
    expect(inCase('F1')).toHaveAttribute('aria-label', 'F1, no photo yet');
    expect(inCase('F1')!.querySelector('img')).toBeNull();
    expect(inCase('F0')).toHaveAttribute('aria-label', 'F0');
    expect(inCase('F0')!.textContent).not.toContain(WORDS);
    fireEvent.click(inCase('F1')!);
    await waitFor(() => expect(slides.last.filter((s) => s.html?.includes(WORDS))).toHaveLength(1));
  }, 20_000);

  it('is said though the sync changes no picture: the same answer as before stands, and only the words are new', async () => {
    const r = await localRig();
    r.clients.getProductImages.mockResolvedValue(create(GetProductImagesResponseSchema, {}));
    await seedFigures(r, [{ title: 'F0' }, { title: 'F1' }]);
    renderHook(() => useOnlineStatus());
    // opened out of reach: the case answers from what the device kept (nothing), then the link comes back
    act(() => void window.dispatchEvent(new Event('offline')));
    renderWithProviders(<Collection />, { initialPath: '/?layout=case' });
    await waitFor(() => expect(inCase('F1')).not.toBeNull(), { timeout: 8000 });
    await flushAll();
    expect(inCase('F1')).toHaveAttribute('aria-label', 'F1');
    act(() => void window.dispatchEvent(new Event('online')));
    await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalled(), { timeout: 8000 });
    await waitFor(() => expect(inCase('F1')).toHaveAttribute('aria-label', 'F1, no photo yet'), { timeout: 4000 });
    expect(inCase('F0')).toHaveAttribute('aria-label', 'F0, no photo yet');
  }, 25_000);

  it('a server that does not answer: the plate has the name only', async () => {
    const r = await localRig();
    r.clients.getProductImages.mockRejectedValue(new ConnectError('down', Code.Unavailable));
    await seedFigures(r, [{ title: 'F0' }, { title: 'F1' }]);
    renderWithProviders(<Collection />, { initialPath: '/?layout=case' });
    await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalled(), { timeout: 8000 });
    await waitFor(() => expect(inCase('F1')).not.toBeNull(), { timeout: 8000 });
    await flushAll();
    expect(inCase('F1')).toHaveAttribute('aria-label', 'F1');
    expect(document.body.textContent).not.toContain(WORDS);
  }, 20_000);
});

describe('in the pane', () => {
  const words = () => document.querySelector('.detail-pane__placeholder')?.textContent;

  it('says so of a figure with none, and asks for no picture', async () => {
    answer(await localRig());
    renderWithProviders(<DetailPane figure={localFigure(1)} index={0} total={1} onClose={() => {}} />);
    await waitFor(() => expect(words()).toBe(WORDS));
    expect(document.querySelector('.detail-pane__placeholder')).not.toHaveAttribute('aria-hidden');
    expect(document.querySelector('.detail-pane img')).toBeNull();
  });

  it('a photo that failed to load, and a list that did not come, say nothing', async () => {
    const r = await localRig();
    answer(r);
    const { container } = renderWithProviders(<DetailPane figure={{ ...localFigure(0), imageUrl: url('a') }} index={0} total={1} onClose={() => {}} />);
    fireEvent.error(container.querySelector('.detail-pane__image')!);
    await waitFor(() => expect(words()).toBe(''));
    await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalled());
    await flushAll();
    expect(words()).toBe('');
    cleanup();
    r.clients.getProductImages.mockClear();
    r.clients.getProductImages.mockRejectedValue(new ConnectError('down', Code.Unavailable));
    renderWithProviders(<DetailPane figure={localFigure(1)} index={0} total={1} onClose={() => {}} />);
    await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalled());
    await flushAll();
    expect(words()).toBe('');
  });
});

describe('on the figure page', () => {
  const plate = () => document.querySelector('.figure-detail__plate');
  const open = async (i: number, online = true) => {
    const r = await localRig();
    answer(r);
    await seedFigures(r, [{ title: 'F0' }, { title: 'F1' }]);
    if (!online) act(() => void window.dispatchEvent(new Event('offline')));
    renderWithProviders(<FigureDetail />, { initialPath: `/figure/${headOf(i)}` });
    await waitFor(() => expect(document.querySelector('h1')).not.toBeNull());
    await flushAll();
    return r;
  };

  it('says so of a figure with none, under its name', async () => {
    await open(1);
    await waitFor(() => expect(plate()).toHaveTextContent(`F1${WORDS}`));
    expect(document.querySelector('.figure-detail__plate-none')).not.toHaveAttribute('aria-hidden');
    expect(document.querySelector('.figure-detail__hero img')).toBeNull();
  });

  it('offline it cannot know: the name only', async () => {
    await open(1, false);
    await waitFor(() => expect(plate()).not.toBeNull());
    expect(plate()).not.toHaveTextContent(WORDS);
  });
});
