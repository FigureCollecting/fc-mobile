// LOAD-BOLT: a first load on the collection page, the server held back at each step: no moment without a sign from the first
// one to the last picture on the wall, and the case drawn again by its pictures alone, never by the bolt.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, waitFor } from '@testing-library/preact';
import { create } from '@bufbuild/protobuf';
import { GetProductImagesResponseSchema, ProductCardSchema, SyncOp, occFacetKey } from '@figurecollecting/fc-api-contract';

vi.mock('framer-motion', () => import('../../test/framerMotionMock'));
vi.mock('photoswipe', () => ({ default: class {} }));
vi.mock('photoswipe/style.css', () => ({}));

const scene = vi.hoisted(() => ({ renders: 0 }));
vi.mock('../../components/display/CabinetScene', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../components/display/CabinetScene')>();
  return {
    ...real,
    CabinetScene: (props: Parameters<typeof real.CabinetScene>[0]) => {
      scene.renders += 1;
      return <real.CabinetScene {...props} />;
    },
  };
});

import { Collection } from '../Collection';
import { CatalogueLoadBar } from '../../components/sync/CatalogueLoadBar';
import { renderWithProviders } from '../../test/testUtils';
import { localRig, type LocalRig } from '../../local/__tests__/localHarness';
import { localSession } from '../../local/session';
import { setFetchOrder } from '../../hooks/useCollectionImages';
import { PICTURES_BYE_MS, PICTURES_SETTLE_MS, PICTURES_SHOW_AFTER_MS, __resetPicturesLoading, beginPictures } from '../../media/imageLoading';
import { STAMP, headOf, serverVersion, uuid } from '../../sync/__tests__/engineSupport';
import { T0 } from '../../sync/__tests__/harness';
import { fakeCaches } from '../../test/fakeCaches';

const D = 'https://images.figurecollecting.com/d';
const FIGURES = 12;
const photo = (i: number) => `${D}/${i.toString(16).padStart(64, '0')}`;
const indexOf = (head: string) => Number.parseInt(head.slice(1, 8), 16);
/** Not in act(): that holds every render back until it is over, and the page would stand still meanwhile. */
const pause = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));

/** A door the server's answers wait behind. */
function door() {
  let open!: () => void;
  const opened = new Promise<void>((res) => (open = res));
  return { open, opened };
}

function owned(r: LocalRig, n: number): void {
  let counter = 0;
  const events: Parameters<LocalRig['server']['write']>[0] = [];
  for (let i = 0; i < n; i++) {
    const occ = uuid(2000 + i, 'b');
    events.push({ facetKey: occFacetKey(occ, 'head'), version: serverVersion(T0 - 60_000, ++counter), op: SyncOp.UPSERT, payload: JSON.stringify({ head_id: headOf(i), ...STAMP }) });
    events.push({ facetKey: occFacetKey(occ, 'status'), version: serverVersion(T0 - 60_000, ++counter), op: SyncOp.UPSERT, payload: JSON.stringify({ status: 'owned', ...STAMP }) });
    r.server.products.set(headOf(i), create(ProductCardSchema, { headId: headOf(i), requestedAs: [{ ref: { case: 'headId', value: headOf(i) } }], title: { value: `Figure ${i}` } }));
  }
  r.server.write(events);
}

const bolt = () => document.querySelector<HTMLElement>('.picture-bolt');
const bar = () => document.querySelector('.catalogue-loadbar');
const cut = () => Number(/^inset\(([\d.]+)% /.exec(bolt()!.querySelector<HTMLElement>('.picture-bolt__fill')!.style.clipPath)![1]);
const wall = () => document.querySelector<HTMLElement>('.cabinet-scene');

beforeEach(() => {
  __resetPicturesLoading();
  scene.renders = 0;
});
afterEach(() => {
  __resetPicturesLoading();
  vi.unstubAllGlobals();
  localStorage.clear();
  localSession.value = undefined;
  setFetchOrder([]);
});

describe('LOAD-BOLT: a first load', () => {
  it('has a sign from the first one until the last picture is on the wall, the bolt never shorter, and gone soon after', async () => {
    const [cards, listed, half, rest] = [door(), door(), door(), door()];
    // every other photo is missing (404); the even ones come in two halves
    const storage = fakeCaches(async (request) => {
      const i = Number.parseInt(request.url.slice(-64), 16);
      await (i < FIGURES / 2 ? half : rest).opened;
      return i % 2 === 0 ? new Response('img') : new Response('', { status: 404 });
    });
    vi.stubGlobal('caches', storage);
    vi.stubGlobal('fetch', storage.fetch);
    const r = await localRig();
    const getProducts = r.server.catalog.getProducts.bind(r.server.catalog);
    r.server.catalog.getProducts = async (...asked) => {
      await cards.opened;
      return getProducts(...asked);
    };
    r.clients.getProductImages.mockImplementation(async (req: { headIds: string[] }) => {
      await listed.opened;
      return create(GetProductImagesResponseSchema, {
        products: req.headIds.map((h) => ({ headId: h, images: [{ derivativeId: photo(indexOf(h)).slice(-64), role: 'gallery', url: photo(indexOf(h)), width: 600, height: 800 }] })),
      });
    });
    owned(r, FIGURES);
    renderWithProviders(
      <>
        <CatalogueLoadBar />
        <Collection />
      </>,
      { initialPath: '/' },
    );
    // every state of the page the screen could show, from the first sign on
    const frames: { bar: boolean; bolt: boolean; cut: number | null; final: string | null; at: number }[] = [];
    const look = () => frames.push({ bar: bar() !== null, bolt: bolt() !== null, cut: bolt() && cut(), final: wall()?.dataset.layoutFinal ?? null, at: performance.now() });
    const watcher = new MutationObserver(look);
    watcher.observe(document.body, { subtree: true, childList: true, attributes: true });

    let pass!: Promise<unknown>;
    act(() => void (pass = r.engine.trigger('manual')));
    await waitFor(() => expect(bar()).not.toBeNull(), { timeout: 3000 });
    await waitFor(() => expect(bolt()).not.toBeNull(), { timeout: 1000 });
    const first = frames.findIndex((f) => f.bar);
    cards.open();
    await act(async () => void (await pass));
    await waitFor(() => expect(bar()).toBeNull(), { timeout: 3000 });
    const empty = cut();
    const barGone = frames.findIndex((f, i) => i > first && !f.bar);
    // longer than any wait of the signal's own: nothing has come, and the sign still stands
    await pause(PICTURES_SETTLE_MS + PICTURES_BYE_MS + 200);
    listed.open();
    await pause(300);
    half.open();
    await waitFor(() => expect(cut()).toBeLessThan(empty), { timeout: 4000 });
    await pause(PICTURES_SETTLE_MS + 200);
    expect(bolt()!.dataset.phase).toBe('loading');
    rest.open();
    await waitFor(() => expect(bolt()?.dataset.phase).toBe('complete'), { timeout: 5000 });
    expect(wall()!.dataset.layoutFinal).toBe('1');
    await waitFor(() => expect(bolt()).toBeNull(), { timeout: PICTURES_BYE_MS + 1000 });
    watcher.disconnect();

    // the last frame with a sign, and the one after it: between the first and it none was without (not the first gap: the last)
    const gone = frames.findLastIndex((f) => f.bolt) + 1;
    expect(frames[barGone]).toMatchObject({ bar: false, bolt: true });
    expect(frames.slice(first, gone).filter((f) => !f.bar && !f.bolt)).toEqual([]);
    const cuts = frames.slice(barGone, gone).map((f) => f.cut!);
    expect(cuts).toEqual([...cuts].sort((a, b) => b - a));
    // full means done: never on the screen before the wall's last arrangement
    const full = Math.min(...cuts);
    expect(frames.slice(barGone, gone).filter((f) => f.cut === full && f.final !== '1')).toEqual([]);
    // it begins to go at most 1 s after the wall's last arrangement, and is drawn going for PICTURES_BYE_MS
    const arranged = frames.findIndex((f, i) => i > barGone && f.final === '1');
    expect(frames[gone]!.at - frames[arranged]!.at).toBeLessThan(1000 + PICTURES_BYE_MS);
  }, 30_000);

  it('the case is not drawn once because of the bolt', async () => {
    const storage = fakeCaches();
    vi.stubGlobal('caches', storage);
    vi.stubGlobal('fetch', storage.fetch);
    const r = await localRig();
    owned(r, FIGURES);
    await r.engine.trigger('manual');
    renderWithProviders(<Collection />, { initialPath: '/' });
    await waitFor(() => expect(document.querySelectorAll('button.cab-figure').length).toBe(FIGURES), { timeout: 4000 });
    await pause(PICTURES_SETTLE_MS + 500);
    const before = scene.renders;
    const run = beginPictures(100);
    await pause(PICTURES_SHOW_AFTER_MS + 50);
    expect(bolt()).not.toBeNull();
    for (let i = 1; i <= 100; i++) act(() => run.done(i));
    act(() => run.end('done'));
    await waitFor(() => expect(bolt()?.dataset.phase).toBe('complete'), { timeout: 2000 });
    await waitFor(() => expect(bolt()).toBeNull(), { timeout: PICTURES_BYE_MS + 1000 });
    expect(scene.renders).toBe(before);
  });

  it('in rows it stands beside the title too, with no wall to wait for', async () => {
    const storage = fakeCaches();
    vi.stubGlobal('caches', storage);
    vi.stubGlobal('fetch', storage.fetch);
    const r = await localRig();
    owned(r, 2);
    await r.engine.trigger('manual');
    renderWithProviders(<Collection />, { initialPath: '/?layout=rows' });
    await waitFor(() => expect(document.querySelector('.slim-header')).toHaveTextContent('Collection (2)'));
    await pause(PICTURES_SETTLE_MS + 300);
    const run = beginPictures(2);
    await waitFor(() => expect(document.querySelector('.slim-header__leading .picture-bolt')).not.toBeNull(), { timeout: 2000 });
    act(() => {
      run.done(2);
      run.end('done');
    });
    await waitFor(() => expect(bolt()?.dataset.phase).toBe('complete'), { timeout: PICTURES_SETTLE_MS + 500 });
  });
});
