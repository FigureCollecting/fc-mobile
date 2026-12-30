// PHOTO-USABLE: the figure page says "No photo yet" of a figure when its own question to the server was answered with no photo at
// all. It says so of nothing else: not of a list on its way, not out of reach, not when the server did not answer, not of a photo
// that failed to load, and not of one listed that is not shown here. The case, the viewer and the pane never say it: they are
// drawn from the image sync, which cannot tell.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, renderHook, waitFor } from '@testing-library/preact';
import { QueryClient } from '@tanstack/react-query';
import { Code, ConnectError } from '@connectrpc/connect';
import { create } from '@bufbuild/protobuf';
import { GetProductImagesResponseSchema } from '@figurecollecting/fc-api-contract';

vi.mock('framer-motion', () => import('../../test/framerMotionMock'));

import { Collection } from '../Collection';
import { FigureDetail } from '../FigureDetail';
import { flushAll, renderWithProviders } from '../../test/testUtils';
import { localRig, queryWrapper, type LocalRig } from '../../local/__tests__/localHarness';
import { seedFigures } from '../../local/__tests__/seedFigures';
import { localSession } from '../../local/session';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';
import { useProductPhotos } from '../../hooks/useProductPhotos';
import { headOf } from '../../sync/__tests__/engineSupport';
import { fakeCaches, type FakeCaches } from '../../test/fakeCaches';

const WORDS = 'No photo yet';
const OTHER = '0f000000-0000-4000-8000-00000000000f';
const url = (c: string) => `https://images.figurecollecting.com/d/${c.repeat(64)}`;
const image = (c: string, over: object = {}) => ({ derivativeId: c.repeat(64), role: 'gallery', primary: true, url: url(c), width: 600, height: 800, ...over });
let storage: FakeCaches;

/** What the server lists, by head; a head it does not name has no product. */
const serve = (r: LocalRig, lists: Record<string, object[]>) =>
  r.clients.getProductImages.mockImplementation(async () => create(GetProductImagesResponseSchema, { products: Object.entries(lists).map(([headId, images]) => ({ headId, images })) }));
const plate = () => document.querySelector('.figure-detail__plate');
const open = async (prepare: (r: LocalRig) => void, online = true) => {
  const r = await localRig();
  prepare(r);
  await seedFigures(r, [{ title: 'F0' }]);
  // (someone has to listen before the event comes)
  renderHook(() => useOnlineStatus());
  if (!online) act(() => void window.dispatchEvent(new Event('offline')));
  renderWithProviders(<FigureDetail />, { initialPath: `/figure/${headOf(0)}` });
  await waitFor(() => expect(document.querySelector('h1')).not.toBeNull());
  await flushAll();
  return r;
};

beforeEach(() => {
  storage = fakeCaches();
  vi.stubGlobal('caches', storage);
  vi.stubGlobal('fetch', storage.fetch);
});
afterEach(() => {
  // before the page goes, while someone still listens: the next test starts in reach
  act(() => void window.dispatchEvent(new Event('online')));
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  localSession.value = undefined;
  window.history.pushState({}, '', '/');
});

describe('on the figure page', () => {
  it('says so of a figure with none, under its name and to a screen reader too, and draws no picture', async () => {
    await open((r) => serve(r, {}));
    await waitFor(() => expect(plate()).toHaveTextContent(`F0${WORDS}`));
    expect(document.querySelector('.figure-detail__plate-none')!.closest('[aria-hidden]')).toBeNull();
    expect(document.querySelector('.figure-detail__hero img')).toBeNull();
  });

  it.each<[string, (r: LocalRig) => void, boolean]>([
    ['out of reach', (r) => serve(r, {}), false],
    ['the server does not answer', (r) => void r.clients.getProductImages.mockRejectedValue(new ConnectError('down', Code.Unavailable)), true],
    ['the list still on its way', (r) => void r.clients.getProductImages.mockImplementation(() => new Promise(() => {})), true],
    ['a photo under the figure it was merged into', (r) => serve(r, { [OTHER]: [image('b')], [headOf(0)]: [] }), true],
    ['a photo at an address the app may not show', (r) => serve(r, { [headOf(0)]: [image('b', { url: 'https://elsewhere.example/x.jpg' })] }), true],
    ['a photo with no address yet', (r) => serve(r, { [headOf(0)]: [image('b', { url: '' })] }), true],
  ])('%s: the name only', async (_what, prepare, online) => {
    const r = await open(prepare, online);
    await waitFor(() => expect(plate()).not.toBeNull());
    if (online) await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalled());
    await act(() => new Promise((go) => setTimeout(go, 200)));
    if (!online) expect(r.clients.getProductImages).not.toHaveBeenCalled();
    expect(plate()).toHaveTextContent('F0');
    expect(document.body.textContent).not.toContain(WORDS);
  });

  it('a photo that failed to load: the name only', async () => {
    await open((r) => serve(r, { [headOf(0)]: [image('a')] }));
    await waitFor(() => expect(document.querySelector('.figure-detail__hero img')).not.toBeNull());
    fireEvent.error(document.querySelector('.figure-detail__hero img')!);
    await waitFor(() => expect(plate()).not.toBeNull());
    expect(plate()).not.toHaveTextContent(WORDS);
  });

  describe('its list asked minutes before, by the viewer, had none and is kept', () => {
    const openLater = async (prepare: (r: LocalRig) => void) => {
      // kept as the app's own client keeps an answer nobody shows (the test helper's drops it at once)
      const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 5 * 60_000, networkMode: 'always' } } });
      const r = await localRig();
      serve(r, {});
      await seedFigures(r, [{ title: 'F0' }]);
      const { result, unmount } = renderHook(() => useProductPhotos(headOf(0)), { wrapper: queryWrapper(client) });
      await waitFor(() => expect(result.current.data?.none).toBe(true));
      unmount();
      const calls = r.clients.getProductImages.mock.calls.length;
      prepare(r);
      renderWithProviders(<FigureDetail />, { initialPath: `/figure/${headOf(0)}`, queryClient: client });
      // the page's picture has a question of its own
      await waitFor(() => expect(r.clients.getProductImages.mock.calls.length).toBe(calls + 1));
    };

    it('the page is told of a photo since, which fails to load: the name only', async () => {
      await openLater((r) => serve(r, { [headOf(0)]: [image('a')] }));
      await waitFor(() => expect(document.querySelector('.figure-detail__hero img')).not.toBeNull());
      fireEvent.error(document.querySelector('.figure-detail__hero img')!);
      await waitFor(() => expect(plate()).not.toBeNull());
      expect(plate()).not.toHaveTextContent(WORDS);
    });

    it('the question for its picture is still open: the name only', async () => {
      await openLater((r) => void r.clients.getProductImages.mockImplementation(() => new Promise(() => {})));
      await act(() => new Promise((go) => setTimeout(go, 200)));
      expect(plate()).toHaveTextContent('F0');
      expect(plate()).not.toHaveTextContent(WORDS);
    });

    it('its picture asked for, and none as well: said', async () => {
      await openLater(() => {});
      await waitFor(() => expect(plate()).toHaveTextContent(`F0${WORDS}`));
    });
  });
});

it('the case says nothing of it: its plate has the name only', async () => {
  const r = await localRig();
  serve(r, {});
  await seedFigures(r, [{ title: 'F0' }]);
  renderWithProviders(<Collection />, { initialPath: '/?layout=case' });
  await waitFor(() => expect(document.querySelector('.cab-figure[data-art="plate"]')).not.toBeNull(), { timeout: 8000 });
  await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalled(), { timeout: 8000 });
  await flushAll();
  expect(document.querySelector('.cab-figure')).toHaveAttribute('aria-label', 'F0');
  expect(document.body.textContent).not.toContain(WORDS);
}, 20_000);
