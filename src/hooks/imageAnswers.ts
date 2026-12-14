// ADDR-1: what an image sync (src/hooks/useCollectionImages.ts) that read the lists does to the image
// answers of the case view's hook (useCollectionImages) and the figure page's (useProductImage), in every
// open document of the app, however it ends. Each document (a tab, the installed window) has its own
// QueryClient over the same caches, which hears other documents' syncs from its first image answer on.
// The one that ran the sync drops its earlier answers but the sync's own, and tells every other one on
// a BroadcastChannel (never itself); each other one drops all of its earlier answers when told. A sync
// that completes with every image fetched is told as synced: a case view open in a document told
// answers again from what that sync kept, without a sync of its own, so two open case views never sync
// each other. One that ends any other way (its case view gone, an image left unfetched: abandoned on a
// stalled link, refused; a write the device refused, its first record's too) is told as stopped, its
// case view open or not: a case view of the told document inside its own sync (waiting for the lock,
// or holding it) is then left to finish it, reading the lists itself, neither stopped nor asked again.
// A sync whose read of the lists fails, or whose case view goes away before they arrive, tells nothing.
// Where the browser has no BroadcastChannel, no other document is told.
// Every answer that names an address the sync withheld, that case view's too, and the sync's own
// (the answer its case view's going away reverted it to), shown or opened while the drop reads the
// record, stops naming it once the record is read, before the drop asks it again (the figure page
// answers the plate; the case view drops that figure, or only its mask), so none waits on the
// coordinator's answer, which a stalled link can hold back for as long as the ask's deadline, nor on
// that case view's own sync. An answer that stops naming an address stays as stale as before: a case
// view gone before its sync ends answers, opened again, the answer without the address, and syncs as
// it would have. src/hooks/__tests__/imageAnswersAfterSync.test.tsx; in Chromium, e2e/pwa (b) another tab.
import { hashKey, type QueryClient, type QueryKey } from '@tanstack/react-query';
import { withheldAmong, type CachedImage } from '../media/keptImages';
import type { ProductPhotos } from './useProductPhotos';

/** The channel every document of the app hears another's completed sync on: one name across builds (so still 'owned'). */
export const OWNED_SYNC_CHANNEL = 'fc-owned-images';

// SEARCH-THUMB-1: a search row's photo (src/hooks/useSearchThumbs.ts) joins them, a map of figures to photos as the case view's is
const isImageAnswer = (key: QueryKey): boolean =>
  key[0] === 'local' && (key[1] === 'kept-images' || key[1] === 'image' || key[1] === 'photos' || key[1] === 'search-thumbs');
const channels = new WeakMap<QueryClient, BroadcastChannel>();
/** Per QueryClient, the case views (query hashes) told to answer again from what another document's sync kept. */
const toldOfSync = new WeakMap<QueryClient, Set<string>>();
/** Per QueryClient, each run of a case view (its query hash) inside its own sync. */
const inOwnSync = new WeakMap<QueryClient, Set<{ hash: string }>>();
/**
 * What a document tells the others of its sync once it read the lists: it completed with every image fetched, or it ended any
 * other way (stopped). IMG-FRESH-PERSIST F12: or it completed and changed nothing the device keeps (quiet): no case view's
 * answer changes, so none is answered again (no repaint), but every other image answer is asked again as after any sync, as
 * it may come from the coordinator and name what the coordinator now withholds. An earlier build hears it as synced.
 */
export type KeptSyncEnd = 'synced' | 'stopped' | 'quiet';
const isCaseView = (key: QueryKey): boolean => key[0] === 'local' && key[1] === 'kept-images';

/** The addresses an image answer names: the figure page's image; each of its photos and their masks (GALLERY-1; ProductPhotos); each of the case view's images and masks. */
function addressesIn(key: QueryKey, data: unknown): string[] {
  if (data === undefined || data === null) return [];
  if (key[1] === 'image') return [(data as { url: string }).url];
  if (key[1] === 'photos') return (data as ProductPhotos).photos.flatMap((i) => (i.maskUrl === undefined ? [i.url] : [i.url, i.maskUrl]));
  return [...(data as ReadonlyMap<string, CachedImage>).values()].flatMap((i) => (i.maskUrl === undefined ? [i.url] : [i.url, i.maskUrl]));
}

/** The answer without a withheld address: the figure page's is the plate; the case view loses a figure whose image is withheld, and a withheld mask. */
function without(key: QueryKey, data: unknown, withheld: ReadonlySet<string>): unknown {
  if (key[1] === 'image') return null;
  if (key[1] === 'photos') {
    const answer = data as ProductPhotos;
    const photos = answer.photos.filter((i) => !withheld.has(i.url)).map((i) => {
      if (i.maskUrl === undefined || !withheld.has(i.maskUrl)) return i;
      const { maskUrl: _withheld, ...rest } = i;
      return rest;
    });
    return { ...answer, photos };
  }
  const out = new Map<string, CachedImage>();
  for (const [head, image] of data as ReadonlyMap<string, CachedImage>) {
    if (withheld.has(image.url)) continue;
    if (image.maskUrl !== undefined && withheld.has(image.maskUrl)) {
      const { maskUrl: _withheld, ...rest } = image;
      out.set(head, rest);
    } else out.set(head, image);
  }
  return out;
}

/**
 * No earlier image answer of this client stands but `own` and the `spare`d ones (a case view inside its
 * own sync, told of a stopped one): one still being read is stopped, so it is read again; one a view
 * shows is asked again; any other is dropped, so a view that opens later asks. A spared answer is
 * neither stopped nor asked again: its own sync answers next. Every answer, shown or not, `own` and
 * spared ones too, that names an address the sync recorded as withheld stops naming it as soon as the
 * record is read, before this asks it again (the re-ask of a figure page online is a coordinator round
 * trip); so does one a view opens while the record is read, even one already asking, and the answer a
 * case view's going away reverted its stopped sync to. It keeps its dataUpdatedAt, so an answer
 * reverted to it later stays as stale as before.
 */
export async function dropImageAnswers(client: QueryClient, own?: QueryKey, spare: ReadonlySet<string> = new Set()): Promise<void> {
  const ownHash = own === undefined ? undefined : hashKey(own);
  const predicate = (q: { queryKey: QueryKey; queryHash: string }) => q.queryHash !== ownHash && !spare.has(q.queryHash) && isImageAnswer(q.queryKey);
  await client.cancelQueries({ fetchStatus: 'fetching', predicate });
  const answers = client.getQueryCache().findAll({ predicate: (q) => isImageAnswer(q.queryKey) });
  const withheld = await withheldAmong(answers.flatMap((q) => addressesIn(q.queryKey, q.state.data)));
  for (const q of answers) {
    if (addressesIn(q.queryKey, q.state.data).some((u) => withheld.has(u))) {
      client.setQueryData(q.queryKey, without(q.queryKey, q.state.data, withheld), { updatedAt: q.state.dataUpdatedAt });
    }
  }
  client.removeQueries({ type: 'inactive', predicate });
  await client.invalidateQueries({ predicate });
}

/**
 * Another document's sync, past its read of the lists, completed or stopped: drop every image answer,
 * an open case view answering from what that sync kept. Told of a stopped sync, a case view
 * inside its own sync is left to finish it: it reads the lists after the other let go of the lock, its
 * answer meanwhile naming nothing the record withholds.
 */
async function toldOfAnotherSync(client: QueryClient, end: KeptSyncEnd): Promise<void> {
  if (end === 'quiet') {
    const caseViews = client.getQueryCache().findAll({ predicate: (q) => isCaseView(q.queryKey) });
    await dropImageAnswers(client, undefined, new Set(caseViews.map((q) => q.queryHash)));
    return;
  }
  const syncing = new Set(end === 'stopped' ? [...(inOwnSync.get(client) ?? [])].map((run) => run.hash) : []);
  const open = client
    .getQueryCache()
    .findAll({ type: 'active', predicate: (q) => q.queryKey[0] === 'local' && q.queryKey[1] === 'kept-images' })
    .map((q) => q.queryHash);
  const told = toldOfSync.get(client) ?? new Set<string>();
  toldOfSync.set(client, told);
  for (const h of open) told.add(h);
  try {
    await dropImageAnswers(client, undefined, syncing);
  } finally {
    for (const h of open) told.delete(h);
  }
}

/**
 * This client's channel, opened the first time it answers an image: from then on it hears every other
 * document's completed sync. Undefined where the browser has no BroadcastChannel.
 */
export function hearKeptSyncs(client: QueryClient): BroadcastChannel | undefined {
  if (typeof BroadcastChannel === 'undefined') return undefined;
  let channel = channels.get(client);
  if (channel === undefined) {
    channel = new BroadcastChannel(OWNED_SYNC_CHANNEL);
    channel.onmessage = (e: MessageEvent) => void toldOfAnotherSync(client, e.data === 'stopped' || e.data === 'quiet' ? e.data : 'synced');
    channels.set(client, channel);
  }
  return channel;
}

/** Tell every other document a sync completed or stopped, on this client's own channel, which never hears its own message. */
export function tellKeptSync(client: QueryClient, end: KeptSyncEnd): void {
  hearKeptSyncs(client)?.postMessage(end);
}

/** Run this case view's own sync, marked as inside it (toldOfAnotherSync) until it settles. */
export async function duringOwnSync<T>(client: QueryClient, key: QueryKey, sync: () => Promise<T>): Promise<T> {
  const run = { hash: hashKey(key) };
  const runs = inOwnSync.get(client) ?? new Set<{ hash: string }>();
  inOwnSync.set(client, runs);
  runs.add(run);
  try {
    return await sync();
  } finally {
    runs.delete(run);
  }
}

/** Whether this case view answers again from what another document's sync kept, without a sync of its own. */
export function answersFromKept(client: QueryClient, key: QueryKey): boolean {
  return toldOfSync.get(client)?.has(hashKey(key)) === true;
}
