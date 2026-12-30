// PHOTO-USABLE: a figure the server says has no photo says "No photo yet" in the case, in the pane, in the full-screen viewer and on
// its page, and no picture is asked for. The words are said of nothing else: not of a list still on its way, not out of reach, not
// when the server did not answer, not of a photo that did not come or failed to load, and not of one listed that is not shown here.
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
    options: { dataSource: { html?: string }[] };
    constructor(options: { dataSource: { html?: string }[] }) {
      this.options = options;
      slides.last = options.dataSource;
    }
    refreshSlideContent() {}
    updateSize() {}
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
import { tellOneWithoutPhoto } from '../../hooks/withoutPhoto';
import { OWNED_SYNC_CHANNEL } from '../../hooks/imageAnswers';
import { readImageLists, syncKeptImages } from '../../media/keptImages';
import { __resetPhotoChoices, setPhotoChoice } from '../../media/photoChoice';
import { headOf } from '../../sync/__tests__/engineSupport';
import { fakeCaches, type FakeCaches } from '../../test/fakeCaches';

const WORDS = 'No photo yet';
const url = (c: string) => `https://images.figurecollecting.com/d/${c.repeat(64)}`;
const image = (c: string, over: object = {}) => ({ derivativeId: c.repeat(64), role: 'gallery', primary: true, url: url(c), width: 600, height: 800, ...over });
type Lists = Record<string, object[]>;
let storage: FakeCaches;
/** What becomes of a picture asked for. */
let fetched: (address: string) => Promise<Response> | Response;

/** The server's lists by head, as `lists` says at each call; a head it does not name has no product. */
const serve = (r: LocalRig, lists: (asked: string[]) => Lists) =>
  r.clients.getProductImages.mockImplementation(async (req: { headIds: string[] }) =>
    create(GetProductImagesResponseSchema, { products: Object.entries(lists(req.headIds)).map(([headId, images]) => ({ headId, images })) }),
  );
/** Figure 0 has a photo, figure 1 none. */
const answer = (r: LocalRig) => serve(r, (asked) => (asked.includes(headOf(0)) ? { [headOf(0)]: [image('a')] } : {}));
const inCase = (name: string) => document.querySelector<HTMLElement>(`.cab-figure[aria-label^="${name}"]`);
const label = (name: string) => inCase(name)?.getAttribute('aria-label');
const localFigure = (i: number) => ({ _id: headOf(i), name: `F${i}`, local: { headId: headOf(i), kind: 'owned', copies: [], gtin14s: [] } }) as unknown as Figure;
const wait = (ms: number) => act(() => new Promise((go) => setTimeout(go, ms)));

beforeEach(() => {
  fetched = () => new Response('img');
  storage = fakeCaches(async (request) => fetched(request.url));
  vi.stubGlobal('caches', storage);
  vi.stubGlobal('fetch', storage.fetch);
  __resetPhotoChoices();
});
afterEach(() => {
  cleanup();
  act(() => void window.dispatchEvent(new Event('online')));
  vi.unstubAllGlobals();
  localStorage.clear();
  __resetPhotoChoices();
  localSession.value = undefined;
  window.history.pushState({}, '', '/');
});

describe('in the case and the full-screen viewer', () => {
  it('the figure with none says so, above its name and to a screen reader too; the one with a photo does not', async () => {
    const r = await localRig();
    answer(r);
    await seedFigures(r, [{ title: 'F0' }, { title: 'F1' }]);
    renderWithProviders(<Collection />, { initialPath: '/?layout=case' });
    await waitFor(() => expect(inCase('F1')?.textContent).toBe(`${WORDS}F1`), { timeout: 8000 });
    expect(label('F1')).toBe('F1, no photo yet');
    expect(inCase('F1')!.querySelector('img')).toBeNull();
    expect(label('F0')).toBe('F0');
    expect(inCase('F0')!.textContent).not.toContain(WORDS);
    fireEvent.click(inCase('F1')!);
    await waitFor(() => expect(slides.last.filter((s) => s.html?.includes(WORDS))).toHaveLength(1));
  }, 20_000);

  it('a made-up figure (the dev fixtures, which no server lists) says so when it has no picture, and only then', async () => {
    localStorage.setItem('fc-fixture-mode', 'on');
    for (const [query, said] of [['&fxbranch=silhouette', true], ['', false]] as const) {
      window.history.pushState({}, '', `/?layout=case${query}`);
      renderWithProviders(<Collection />, { initialPath: `/?layout=case${query}` });
      await waitFor(() => expect(document.querySelectorAll('.cab-figure').length).toBeGreaterThan(0), { timeout: 8000 });
      const labels = [...document.querySelectorAll('.cab-figure')].map((b) => b.getAttribute('aria-label')!);
      expect(labels.every((l) => l.endsWith(', no photo yet') === said)).toBe(true);
      cleanup();
    }
  }, 20_000);

  it('is said though the sync changes no picture: the same answer as before stands, and only the words are new', async () => {
    const r = await localRig();
    serve(r, () => ({}));
    await seedFigures(r, [{ title: 'F0' }, { title: 'F1' }]);
    renderHook(() => useOnlineStatus());
    // opened out of reach: the case answers from what the device kept (nothing), then the link comes back
    act(() => void window.dispatchEvent(new Event('offline')));
    renderWithProviders(<Collection />, { initialPath: '/?layout=case' });
    await waitFor(() => expect(inCase('F1')).not.toBeNull(), { timeout: 8000 });
    await flushAll();
    expect(label('F1')).toBe('F1');
    act(() => void window.dispatchEvent(new Event('online')));
    await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalled(), { timeout: 8000 });
    await waitFor(() => expect(label('F1')).toBe('F1, no photo yet'), { timeout: 4000 });
    expect(label('F0')).toBe('F0, no photo yet');
  }, 25_000);

  it('a server that does not answer: the plate has the name only', async () => {
    const r = await localRig();
    r.clients.getProductImages.mockRejectedValue(new ConnectError('down', Code.Unavailable));
    await seedFigures(r, [{ title: 'F0' }, { title: 'F1' }]);
    renderWithProviders(<Collection />, { initialPath: '/?layout=case' });
    await waitFor(() => expect(r.clients.getProductImages).toHaveBeenCalled(), { timeout: 8000 });
    await waitFor(() => expect(inCase('F1')).not.toBeNull(), { timeout: 8000 });
    await flushAll();
    expect(label('F1')).toBe('F1');
    expect(document.body.textContent).not.toContain(WORDS);
  }, 20_000);

  it('the app opened again soon after, with no sync of its own: still said, from what the last sync read', async () => {
    const r = await localRig();
    answer(r);
    await seedFigures(r, [{ title: 'F0' }, { title: 'F1' }]);
    renderWithProviders(<Collection />, { initialPath: '/?layout=case' });
    await waitFor(() => expect(label('F1')).toBe('F1, no photo yet'), { timeout: 8000 });
    await flushAll();
    cleanup();
    // another document of the same account: nothing told in this one yet
    const session = localSession.value!;
    localSession.value = { ...session };
    const calls = r.clients.getProductImages.mock.calls.length;
    renderWithProviders(<Collection />, { initialPath: '/?layout=case' });
    await waitFor(() => expect(label('F1')).toBe('F1, no photo yet'), { timeout: 8000 });
    expect(r.clients.getProductImages.mock.calls.length).toBe(calls);
  }, 25_000);

  describe('a photo listed since', () => {
    /** First F1 has none; then the server lists it a photo, and a choice changed for F0 makes the case sync again. */
    const start = async (count = 2) => {
      const r = await localRig();
      let now: Lists = { [headOf(0)]: [image('a'), image('c', { primary: false })] };
      serve(r, () => now);
      await seedFigures(r, Array.from({ length: count }, (_, i) => ({ title: `${i < 2 ? 'F' : 'G'}${i}` })));
      renderWithProviders(<Collection />, { initialPath: '/?layout=case' });
      await waitFor(() => expect(label('F1')).toBe('F1, no photo yet'), { timeout: 8000 });
      now = { ...now, [headOf(1)]: [image('b')] };
      return { r, lists: () => now, more: (images: object[]) => (now = { ...now, [headOf(1)]: images }), sync: () => act(() => setPhotoChoice('user-a', headOf(0), url('c'))) };
    };

    it('its picture comes: it is drawn, without the words', async () => {
      const { sync } = await start();
      sync();
      await waitFor(() => expect(inCase('F1')?.querySelector('img')?.getAttribute('src')).toBe(url('b')), { timeout: 8000 });
      expect(label('F1')).toBe('F1');
    }, 25_000);

    it('its picture does not come (500): the words go all the same', async () => {
      const { sync } = await start();
      fetched = (u) => (u.startsWith(url('b')) ? new Response('no', { status: 500 }) : new Response('img'));
      sync();
      await waitFor(() => expect(storage.added.some((q) => q.url.startsWith(url('b')))).toBe(true), { timeout: 8000 });
      await wait(2500);
      expect(label('F1')).toBe('F1');
      expect(inCase('F1')!.querySelector('img')).toBeNull();
    }, 25_000);

    it('its figure opened in the viewer, which asks its photos: the words go there and in the case, with no sync', async () => {
      const { more } = await start();
      more([image('b'), image('d', { primary: false })]);
      // no picture of it comes: only the words can change
      fetched = () => new Response('no', { status: 500 });
      fireEvent.click(inCase('F1')!);
      await waitFor(() => expect([...document.querySelectorAll('button')].some((b) => b.textContent === '2 photos')).toBe(true), { timeout: 8000 });
      await waitFor(() => expect(label('F1')).toBe('F1'));
      await waitFor(() => expect(slides.last.filter((s) => s.html?.includes(WORDS))).toHaveLength(0));
    }, 25_000);

    it('another tab\'s sync was told of it, its picture did not come: the words go here too', async () => {
      const { r } = await start();
      fetched = (u) => (u.startsWith(url('b')) ? new Response('no', { status: 500 }) : new Response('img'));
      // the other tab: the same caches, a sync of its own, then its word (stopped: a picture left unfetched)
      const synced = await syncKeptImages([headOf(0), headOf(1)], (h, onBatch) => readImageLists(r.clients as never, h, onBatch === undefined ? {} : { onBatch }));
      expect(synced.failed).toBe(1);
      const other = new BroadcastChannel(OWNED_SYNC_CHANNEL);
      other.postMessage('stopped');
      await waitFor(() => expect(label('F1')).toBe('F1'), { timeout: 8000 });
      other.close();
    }, 25_000);

    it('its picture is shown while other lists are still read, and fails to draw: no words', async () => {
      const { r, lists, sync } = await start(100);
      let release = () => {};
      const held = new Promise<void>((go) => (release = go));
      // the lists come in several calls, 25 heads, then 50, then the rest: those after F1's stay on their way, so the sync cannot tell yet
      let listed = false;
      let waiting = 0;
      r.clients.getProductImages.mockImplementation(async (req: { headIds: string[] }) => {
        if (listed) {
          waiting += 1;
          await held;
        }
        listed ||= req.headIds.includes(headOf(1));
        return create(GetProductImagesResponseSchema, { products: Object.entries(lists()).filter(([h]) => req.headIds.includes(h)).map(([headId, images]) => ({ headId, images })) as never });
      });
      sync();
      await waitFor(() => expect(waiting).toBeGreaterThan(0), { timeout: 8000 });
      await waitFor(() => expect(inCase('F1')?.querySelector('img')).not.toBeNull(), { timeout: 8000 });
      expect(label('F1')).toBe('F1');
      fireEvent.error(inCase('F1')!.querySelector('img')!);
      await waitFor(() => expect(inCase('F1')!.querySelector('img')).toBeNull());
      expect(label('F1')).toBe('F1');
      release();
    }, 25_000);
  });

  describe('a photo the server lists, though none can be shown here', () => {
    const OTHER = '0f000000-0000-4000-8000-00000000000f';
    it.each<[string, Lists]>([
      ['under the figure it was merged into', { [OTHER]: [image('b')] }],
      ['at an address the app may not show', { [headOf(1)]: [image('b', { url: 'https://elsewhere.example/x.jpg' })] }],
      ['with no address yet', { [headOf(1)]: [image('b', { url: '' })] }],
    ])('%s: no words, in the case as on the page', async (_what, ofF1) => {
      const r = await localRig();
      serve(r, () => ({ [headOf(0)]: [image('a')], ...ofF1 }));
      await seedFigures(r, [{ title: 'F0' }, { title: 'F1' }]);
      renderWithProviders(<Collection />, { initialPath: '/?layout=case' });
      await waitFor(() => expect(inCase('F0')?.dataset.art).toBe('framed'), { timeout: 8000 });
      await waitFor(() => expect(inCase('F1')).not.toBeNull(), { timeout: 8000 });
      await wait(1500);
      expect(label('F1')).toBe('F1');
      cleanup();
      renderWithProviders(<FigureDetail />, { initialPath: `/figure/${headOf(1)}` });
      await waitFor(() => expect(document.querySelector('h1')).not.toBeNull());
      await wait(300);
      expect(document.body.textContent).not.toContain(WORDS);
    }, 25_000);
  });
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

  it('a photo listed since its own answer (a sync heard of it): the words go, and nothing of another session is heard', async () => {
    answer(await localRig());
    renderWithProviders(<DetailPane figure={localFigure(1)} index={0} total={1} onClose={() => {}} />);
    await waitFor(() => expect(words()).toBe(WORDS));
    act(() => tellOneWithoutPhoto({}, headOf(1), false));
    expect(words()).toBe(WORDS);
    act(() => tellOneWithoutPhoto(localSession.value, headOf(1), false));
    expect(words()).toBe('');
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
