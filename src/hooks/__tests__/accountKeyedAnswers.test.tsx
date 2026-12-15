// ACCT-SWITCH A8 (the image answers): each reads the account's kept caches (the kept lists, the withheld addresses, the
// photo choices), so an answer asked as one account is never shown to the next in the same document: it is asked again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/preact';
import { create } from '@bufbuild/protobuf';
import { GetProductImagesResponseSchema } from '@figurecollecting/fc-api-contract';
import { useProductImage } from '../useProductImage';
import { useProductPhotos } from '../useProductPhotos';
import { useSearchThumbs } from '../useSearchThumbs';
import { useOnlineStatus } from '../useOnlineStatus';
import { localRig, queryWrapper } from '../../local/__tests__/localHarness';
import { localSession } from '../../local/session';
import { headOf } from '../../sync/__tests__/engineSupport';
import { fakeCaches } from '../../test/fakeCaches';
import { PHOTO_CHOICES_KEY, __resetPhotoChoices, usePhotoChoices } from '../../media/photoChoice';

const url = (c: string) => `https://images.figurecollecting.com/d/${c.repeat(64)}`;
const images = () =>
  create(GetProductImagesResponseSchema, {
    products: [{ headId: headOf(0), images: [{ derivativeId: 'a'.repeat(64), role: 'gallery', primary: true, url: url('a'), width: 600, height: 800 }] }],
  });

beforeEach(() => {
  const storage = fakeCaches();
  vi.stubGlobal('caches', storage);
  vi.stubGlobal('fetch', storage.fetch);
  renderHook(() => useOnlineStatus());
});
afterEach(() => {
  vi.unstubAllGlobals();
  localSession.value = undefined;
});

const HOOKS: [string, () => unknown][] = [
  ["['local', 'image']", () => useProductImage(headOf(0)).data],
  ["['local', 'photos']", () => useProductPhotos(headOf(0)).data],
  ["['local', 'search-thumbs']", () => {
    const thumbs = useSearchThumbs([headOf(0)]);
    return thumbs.size === 0 ? undefined : thumbs;
  }],
];

describe('ACCT-SWITCH A8: the image answers are keyed by the account they were asked as', () => {
  it.each(HOOKS)('%s asked as A is asked again as B, never shown to B at once', async (_name, read) => {
    const r = await localRig();
    let sub = 'user-a';
    localSession.value = { ...r.session, sub: () => sub };
    r.clients.getProductImages.mockImplementation(async () => images());
    const wrapper = queryWrapper();
    const a = renderHook(read, { wrapper });
    await waitFor(() => expect(a.result.current).toBeDefined());
    const askedAsA = r.clients.getProductImages.mock.calls.length;
    a.unmount();
    sub = 'user-b';
    const b = renderHook(read, { wrapper });
    const shownAtOnce = b.result.current !== undefined;
    await waitFor(() => expect(b.result.current).toBeDefined());
    expect({ askedAsB: r.clients.getProductImages.mock.calls.length - askedAsA, shownAtOnce }).toEqual({ askedAsB: 1, shownAtOnce: false });
  });

  it("['local', 'image'] with the same photo chosen by both accounts is asked again as B too", async () => {
    // what the earlier tests' reads left held in this document goes, so the choices come from storage
    __resetPhotoChoices();
    for (const who of ['user-a', 'user-b']) localStorage.setItem(PHOTO_CHOICES_KEY(who), JSON.stringify({ [headOf(0)]: url('a') }));
    try {
      const r = await localRig();
      let sub = 'user-a';
      localSession.value = { ...r.session, sub: () => sub };
      r.clients.getProductImages.mockImplementation(async () => images());
      const wrapper = queryWrapper();
      const read = () => ({ data: useProductImage(headOf(0)).data, chosen: usePhotoChoices().get(headOf(0)) });
      const a = renderHook(read, { wrapper });
      await waitFor(() => expect(a.result.current.data).toBeDefined());
      expect(a.result.current.chosen).toBe(url('a'));
      const askedAsA = r.clients.getProductImages.mock.calls.length;
      a.unmount();
      sub = 'user-b';
      const b = renderHook(read, { wrapper });
      const shownAtOnce = b.result.current.data !== undefined;
      await waitFor(() => expect(b.result.current.data).toBeDefined());
      expect(b.result.current.chosen).toBe(url('a'));
      expect({ askedAsB: r.clients.getProductImages.mock.calls.length - askedAsA, shownAtOnce }).toEqual({ askedAsB: 1, shownAtOnce: false });
    } finally {
      for (const who of ['user-a', 'user-b']) localStorage.removeItem(PHOTO_CHOICES_KEY(who));
      __resetPhotoChoices();
    }
  });
});
