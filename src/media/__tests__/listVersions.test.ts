// IMG-LIST-VERSION U2d: the client half of LIST VERSIONS (fc-api-contract catalog.proto). A kept list is stored with the
// version its list came with, in the same put; the versions the device holds go back in `known`, read under the sync's Web
// Lock from the snapshot the diff reads; a head the server names unchanged keeps the list the device holds as its fresh
// list; absence is never unchanged; a protocol fault fails the sync before anything is touched.
import { create, type MessageInitShape } from '@bufbuild/protobuf';
import { ProductImageSchema, type ProductImage } from '@figurecollecting/fc-api-contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeCaches } from '../../test/fakeCaches';
import { installFakeLocks } from '../../test/fakeLocks';
import {
  CLIENT_PROJECTION_VERSION,
  IMAGE_LISTS_CACHE,
  IMAGE_SYNC_CACHE,
  ImageListFaultError,
  keepListless,
  keptImages,
  lastWithoutPhoto,
  LIST_VERSION_HEADER,
  OWNED_MEDIA_CACHE,
  readImageLists,
  syncKeptImages,
  syncMark,
  toCachedImages,
  withheldAddresses,
  type ImageListClient,
  type ListsReader,
} from '../keptImages';

const D = 'https://images.figurecollecting.com/d';
const addr = (n: number) => `${D}/${n.toString(16).padStart(64, '0')}`;
const img = (n: number, over: MessageInitShape<typeof ProductImageSchema> = {}): ProductImage =>
  create(ProductImageSchema, { derivativeId: n.toString(16).padStart(64, '0'), role: 'gallery', primary: false, url: addr(n), width: 600, height: 800, ...over });
const mask = (n: number) => ({ maskId: n.toString(16).padStart(64, '0'), contentType: 'image/png', url: addr(n) });
const listUrl = (head: string) => new URL(`/__fc/image-list/${encodeURIComponent(head)}`, self.location.href).href;

/** A tiny stable hash: the stub server's version of a list as sent (opaque to the client). */
function versionOf(images: readonly ProductImage[]): string {
  const text = images.map((i) => `${i.derivativeId}|${i.primary ? 1 : 0}|${i.mask?.url ?? ''}|${i.width}x${i.height}|${i.role}|${i.bottomMarginFrac ?? ''}`).join(',');
  let h = 0x811c9dc5;
  for (let k = 0; k < text.length; k++) h = Math.imul(h ^ text.charCodeAt(k), 0x01000193) >>> 0;
  return `1.${h.toString(16)}.${images.length}`;
}

interface Asked {
  headIds: string[];
  pageToken?: string;
  known?: { headId: string; version: string }[];
}
interface ServerOptions {
  /** false: an old coordinator (before 0.11.0): it ignores known and sends no version. */
  current?: boolean;
  /** false: answers every list in full though it issues versions (what a sync answered with full identical lists sees). */
  honourKnown?: boolean;
  /** Image rows per page when the request carries no known (cut mid-head, as the coordinator cuts them). */
  rowsPerPage?: number;
  /** Appended to every version it computes (what the server sends changed in a way the client does not keep, e.g. tiers). */
  salt?: () => string;
  /** Change the answer of each call (a faulty server). */
  tamper?: (res: { products: { headId: string; images: ProductImage[]; version?: string }[]; nextPageToken: string; unchangedHeadIds?: string[] }, call: number) => void;
}
/** A coordinator holding `lists` (mutable), answering GetProductImages as LIST VERSIONS says. */
function coordinator(lists: Map<string, ProductImage[]>, opts: ServerOptions = {}) {
  const asked: Asked[] = [];
  const client: ImageListClient = {
    async getProductImages(req) {
      asked.push({ headIds: [...req.headIds], ...(req.pageToken === undefined ? {} : { pageToken: req.pageToken }), ...(req.known === undefined ? {} : { known: req.known.map((k) => ({ ...k })) }) });
      const current = opts.current !== false;
      const known = new Map(current && opts.honourKnown !== false ? (req.known ?? []).map((k) => [k.headId, k.version]) : []);
      const versioned = current && (req.known ?? []).length > 0;
      const unchangedHeadIds: string[] = [];
      const rows: { headId: string; image: ProductImage }[] = [];
      for (const head of req.headIds) {
        const images = lists.get(head) ?? [];
        if (images.length === 0) continue;
        if (known.get(head) === versionOf(images) + (opts.salt?.() ?? '')) unchangedHeadIds.push(head);
        else for (const image of images) rows.push({ headId: head, image });
      }
      const size = versioned || opts.rowsPerPage === undefined ? Infinity : opts.rowsPerPage;
      const offset = req.pageToken === undefined || req.pageToken === '' ? 0 : Number(req.pageToken);
      const page = rows.slice(offset, offset + size);
      const products: { headId: string; images: ProductImage[]; version?: string }[] = [];
      for (const { headId, image } of page) {
        if (products.at(-1)?.headId !== headId) products.push({ headId, images: [] });
        products.at(-1)!.images.push(image);
      }
      if (current) for (const p of products) if (p.images.length === lists.get(p.headId)!.length) p.version = versionOf(p.images) + (opts.salt?.() ?? '');
      const res = { products, nextPageToken: offset + size < rows.length ? String(offset + size) : '', ...(current && offset === 0 ? { unchangedHeadIds } : {}) };
      opts.tamper?.(res, asked.length);
      return res;
    },
  };
  const reader: ListsReader = (heads, onBatch, order, known) => readImageLists(client, heads, { ...(onBatch === undefined ? {} : { onBatch }), ...(order === undefined ? {} : { order }), ...(known === undefined ? {} : { known }) });
  return { client, asked, reader };
}

/** Every cache of the device: each key, body and list-version header, in order. */
async function dump(storage: ReturnType<typeof fakeCaches>): Promise<string[]> {
  const out: string[] = [];
  for (const name of [...storage.stores.keys()].sort()) {
    if (name === IMAGE_SYNC_CACHE) continue;
    for (const [key, res] of [...storage.stores.get(name)!].sort(([a], [b]) => a.localeCompare(b))) {
      out.push(`${name} ${key} ${res.headers.get(LIST_VERSION_HEADER) ?? '-'} ${await res.clone().text()}`);
    }
  }
  return out;
}
const header = (storage: ReturnType<typeof fakeCaches>, head: string) => storage.stores.get(IMAGE_LISTS_CACHE)?.get(listUrl(head))?.headers.get(LIST_VERSION_HEADER) ?? null;
const body = async (storage: ReturnType<typeof fakeCaches>, head: string) => storage.stores.get(IMAGE_LISTS_CACHE)?.get(listUrl(head))?.clone().text();
const knownOf = (a: Asked[]) => a.flatMap((c) => c.known ?? []);

function device() {
  const storage = fakeCaches();
  vi.stubGlobal('fetch', storage.fetch);
  return storage;
}

let uninstall: () => void = () => {};
beforeEach(() => {
  uninstall = installFakeLocks();
});
afterEach(() => {
  uninstall();
  vi.unstubAllGlobals();
});

const three = () =>
  new Map<string, ProductImage[]>([
    ['h1', [img(1, { primary: true, mask: mask(101) }), img(2)]],
    ['h2', [img(3, { primary: true })]],
    ['h3', [img(4, { primary: true }), img(5)]],
  ]);

describe('1. a list is stored with its version, in the same put (X-FC-List-Version)', () => {
  it('a new figure\'s list (written as its batch is read): the header carries the projection version and the server version', async () => {
    const storage = device();
    const lists = three();
    const { reader } = coordinator(lists);
    await syncKeptImages(['h1', 'h2', 'h3'], reader, { storage });
    for (const head of ['h1', 'h2', 'h3']) {
      expect(header(storage, head)).toBe(`${CLIENT_PROJECTION_VERSION}:${versionOf(lists.get(head)!)}`);
      // the body is the list as before: an older build reads it as it always did
      expect(await body(storage, head)).toBe(JSON.stringify(toCachedImages(lists.get(head)!)));
    }
  });

  it('every write path puts the list and its header in ONE put: a changed list, a replaced list, a re-listed one', async () => {
    const storage = device();
    const lists = three();
    const { reader } = coordinator(lists);
    await syncKeptImages(['h1', 'h2', 'h3'], reader, { storage });
    const puts: string[] = [];
    const open = storage.open.bind(storage);
    storage.open = async (name: string) => {
      const cache = await open(name);
      if (name !== IMAGE_LISTS_CACHE) return cache;
      return Object.assign(Object.create(cache) as Cache, {
        put: async (req: RequestInfo | URL, res: Response) => {
          puts.push(`${typeof req === 'string' ? req : req instanceof URL ? req.href : req.url} ${res.headers.get(LIST_VERSION_HEADER) ?? '-'}`);
          return cache.put(req, res);
        },
      });
    };
    // h1: an image added (the rest of the lists); h3: its second image withheld (a replaced list)
    lists.set('h1', [...lists.get('h1')!, img(6)]);
    lists.set('h3', [img(4, { primary: true })]);
    await syncKeptImages(['h1', 'h2', 'h3'], reader, { storage });
    expect(puts.sort()).toEqual([`${listUrl('h1')} ${CLIENT_PROJECTION_VERSION}:${versionOf(lists.get('h1')!)}`, `${listUrl('h3')} ${CLIENT_PROJECTION_VERSION}:${versionOf(lists.get('h3')!)}`].sort());
    expect(await withheldAddresses(storage)).toEqual(new Set([addr(5)]));
  });

  it('a list read again for a figure that had none (keepListless) carries its version', async () => {
    const storage = device();
    const lists = new Map<string, ProductImage[]>([['h1', [img(1, { primary: true })]]]);
    const { client } = coordinator(lists);
    lists.set('h2', [img(7, { primary: true })]);
    await keepListless(['h2'], (h) => readImageLists(client, h), { storage });
    expect(header(storage, 'h2')).toBe(`${CLIENT_PROJECTION_VERSION}:${versionOf(lists.get('h2')!)}`);
  });

  it('a version the server sends that is not 1-64 printable ASCII characters is not stored', async () => {
    for (const bad of ['', 'x'.repeat(65), 'has space', 'tab\t', 'é']) {
      const storage = device();
      const { reader } = coordinator(three(), { tamper: (res) => res.products.forEach((p) => (p.version = bad)) });
      await syncKeptImages(['h1'], reader, { storage });
      expect(header(storage, 'h1'), JSON.stringify(bad)).toBeNull();
    }
    const storage = device();
    const { reader } = coordinator(three(), { tamper: (res) => res.products.forEach((p) => (p.version = '~'.repeat(64))) });
    await syncKeptImages(['h1'], reader, { storage });
    expect(header(storage, 'h1')).toBe(`${CLIENT_PROJECTION_VERSION}:${'~'.repeat(64)}`);
  });
});

describe('2. known: read under the Web Lock from the snapshot the diff reads; none without Web Locks', () => {
  it('the second sync sends every kept head\'s version, the same known on every page, only of the heads of its batch', async () => {
    const storage = device();
    const lists = three();
    const { reader, asked } = coordinator(lists);
    await syncKeptImages(['h1', 'h2', 'h3'], reader, { storage });
    expect(knownOf(asked)).toEqual([]);
    asked.length = 0;
    await syncKeptImages(['h1', 'h2', 'h3'], reader, { storage });
    expect(knownOf(asked).sort((a, b) => a.headId.localeCompare(b.headId))).toEqual(['h1', 'h2', 'h3'].map((h) => ({ headId: h, version: versionOf(lists.get(h)!) })));
    for (const call of asked) for (const k of call.known ?? []) expect(call.headIds).toContain(k.headId);
  });

  it('over several batches each batch sends only its own heads\' versions (rule F)', async () => {
    const storage = device();
    const many = new Map(Array.from({ length: 60 }, (_, i): [string, ProductImage[]] => [`h${i}`, [img(i + 1, { primary: true })]]));
    const { reader, asked } = coordinator(many);
    const heads = [...many.keys()];
    await syncKeptImages(heads, reader, { storage });
    asked.length = 0;
    await syncKeptImages(heads, reader, { storage });
    expect(asked.length).toBeGreaterThan(1);
    for (const call of asked) {
      expect(call.known?.length).toBe(call.headIds.length);
      for (const k of call.known ?? []) expect(call.headIds).toContain(k.headId);
    }
    expect(knownOf(asked)).toHaveLength(60);
  });

  it('a head no longer kept is named in no known, though its list is still held', async () => {
    const storage = device();
    const { reader, asked } = coordinator(three());
    await syncKeptImages(['h1', 'h2', 'h3'], reader, { storage });
    asked.length = 0;
    await syncKeptImages(['h1', 'h2'], reader, { storage });
    expect(knownOf(asked).map((k) => k.headId).sort()).toEqual(['h1', 'h2']);
  });

  it('known is read before the first call, from the lists as held then', async () => {
    const storage = device();
    const lists = three();
    const { client, asked } = coordinator(lists);
    await syncKeptImages(['h1', 'h2', 'h3'], (h, b, o, k) => readImageLists(client, h, { ...(b ? { onBatch: b } : {}), ...(o ? { order: o } : {}), ...(k ? { known: k } : {}) }), { storage });
    asked.length = 0;
    let seen: ReadonlyMap<string, string> | undefined;
    await syncKeptImages(['h1', 'h2', 'h3'], async (h, b, o, k) => {
      seen = k;
      return readImageLists(client, h, { ...(b ? { onBatch: b } : {}), ...(o ? { order: o } : {}), ...(k ? { known: k } : {}) });
    }, { storage });
    expect([...(seen ?? new Map())].sort()).toEqual(['h1', 'h2', 'h3'].map((h) => [h, versionOf(lists.get(h)!)]));
  });

  it('where the browser has no Web Locks, no known is sent: every list comes in full', async () => {
    uninstall();
    const storage = device();
    const { reader, asked } = coordinator(three());
    await syncKeptImages(['h1', 'h2', 'h3'], reader, { storage });
    asked.length = 0;
    const again = await syncKeptImages(['h1', 'h2', 'h3'], reader, { storage });
    expect(knownOf(asked)).toEqual([]);
    expect(again.quiet).toBe(true);
    uninstall = installFakeLocks();
  });
});

describe('3. an unchanged head keeps the list the device holds as its fresh list (F3)', () => {
  it('its addresses stay: nothing tombstoned, nothing evicted, its list not written again, the sync quiet', async () => {
    const storage = device();
    const { reader, asked } = coordinator(three());
    await syncKeptImages(['h1', 'h2', 'h3'], reader, { storage });
    const before = await dump(storage);
    const puts: string[] = [];
    const open = storage.open.bind(storage);
    storage.open = async (name: string) => {
      const cache = await open(name);
      if (name === IMAGE_SYNC_CACHE) return cache;
      return Object.assign(Object.create(cache) as Cache, {
        put: async (req: RequestInfo | URL, res: Response) => {
          puts.push(name);
          return cache.put(req, res);
        },
      });
    };
    asked.length = 0;
    const again = await syncKeptImages(['h1', 'h2', 'h3'], reader, { storage, mark: await syncMark('user-a', ['h1', 'h2', 'h3'], '') });
    expect(again).toMatchObject({ quiet: true, evicted: 0, failed: 0, added: 0, figures: 3 });
    expect(puts).toEqual([]);
    expect(await dump(storage)).toEqual(before);
    expect(await withheldAddresses(storage)).toEqual(new Set());
    // the record of a completed sync is written
    expect(storage.stores.get(IMAGE_SYNC_CACHE)?.size).toBe(1);
  });

  it('an unchanged head\'s missing bytes are fetched from its held list (in the early pass as in the last)', async () => {
    const storage = device();
    const { reader } = coordinator(three());
    await syncKeptImages(['h1', 'h2', 'h3'], reader, { storage });
    await (await storage.open(OWNED_MEDIA_CACHE)).delete(addr(101));
    await (await storage.open(OWNED_MEDIA_CACHE)).delete(addr(3));
    const again = await syncKeptImages(['h1', 'h2', 'h3'], reader, { storage, first: () => ['h2'] });
    expect(again).toMatchObject({ added: 2, evicted: 0, failed: 0 });
    expect([...storage.stores.get(OWNED_MEDIA_CACHE)!.keys()].sort()).toEqual([addr(1), addr(101), addr(3), addr(4)].sort());
  });

  it('LOAD2: an unchanged head of the first batch has its missing bytes fetched while a later batch is still read', async () => {
    const storage = device();
    const many = new Map(Array.from({ length: 30 }, (_, i): [string, ProductImage[]] => [`h${i}`, [img(i + 1, { primary: true })]]));
    const { client } = coordinator(many);
    const heads = [...many.keys()];
    const plain: ListsReader = (h, b, o, k) => readImageLists(client, h, { ...(b ? { onBatch: b } : {}), ...(o ? { order: o } : {}), ...(k ? { known: k } : {}) });
    await syncKeptImages(heads, plain, { storage });
    await (await storage.open(OWNED_MEDIA_CACHE)).delete(addr(1));
    storage.added.length = 0;
    let fetchedFirst = false;
    const slow: ImageListClient = {
      async getProductImages(req, o) {
        if (req.headIds.includes('h29')) {
          for (let i = 0; i < 50 && !storage.added.some((r) => r.url === addr(1)); i++) await new Promise((res) => setTimeout(res, 2));
          fetchedFirst = storage.added.some((r) => r.url === addr(1));
        }
        return client.getProductImages(req, o);
      },
    };
    const again = await syncKeptImages(heads, (h, b, o, k) => readImageLists(slow, h, { ...(b ? { onBatch: b } : {}), ...(o ? { order: o } : {}), ...(k ? { known: k } : {}) }), { storage, first: () => ['h0'] });
    expect(again).toMatchObject({ added: 1, evicted: 0 });
    expect(fetchedFirst).toBe(true);
  });

  // PROPERTY: for random held lists and random server lists, a sync answered `unchanged` where it may be leaves caches
  // byte-identical to a sync answered with every list in full (the same lists, the same versions).
  it('property: answered unchanged = answered in full with the identical lists, byte for byte', async () => {
    let seed = 0x2d2d;
    const rand = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = (n: number) => Math.floor(rand() * n);
    const randomList = (): ProductImage[] => {
      const n = pick(4);
      const out: ProductImage[] = [];
      for (let i = 0; i < n; i++) out.push(img(1 + pick(30), { primary: i === 0 && rand() < 0.8, ...(rand() < 0.3 ? { mask: mask(200 + pick(10)) } : {}), ...(rand() < 0.2 ? { bottomMarginFrac: 0.1 } : {}) }));
      return out.filter((x, i) => out.findIndex((y) => y.url === x.url) === i);
    };
    for (let round = 0; round < 60; round++) {
      const heads = Array.from({ length: 1 + pick(6) }, (_, i) => `h${i}`);
      const held = new Map(heads.map((h) => [h, randomList()]));
      const next = new Map([...held].map(([h, l]) => [h, rand() < 0.5 ? l : randomList()]));
      const kept = heads.filter(() => rand() < 0.85);
      const a = device();
      const b = fakeCaches();
      const serverA = coordinator(held);
      const serverB = coordinator(held);
      vi.stubGlobal('fetch', a.fetch);
      await syncKeptImages(heads, serverA.reader, { storage: a });
      vi.stubGlobal('fetch', b.fetch);
      await syncKeptImages(heads, serverB.reader, { storage: b });
      expect(await dump(a)).toEqual(await dump(b));
      for (const [h, l] of next) held.set(h, l);
      vi.stubGlobal('fetch', a.fetch);
      const ra = await syncKeptImages(kept, serverA.reader, { storage: a });
      vi.stubGlobal('fetch', b.fetch);
      const full = coordinator(held, { honourKnown: false });
      const rb = await syncKeptImages(kept, full.reader, { storage: b });
      expect(await dump(a), `round ${round}`).toEqual(await dump(b));
      expect(ra, `round ${round}`).toEqual(rb);
    }
  });
});

describe('4. a head absent from a complete answer is withheld as today, whatever version it holds (F2(a))', () => {
  it('every image of a known head now withheld: absent from products and unchanged, its addresses tombstoned and its list gone', async () => {
    const storage = device();
    const lists = three();
    const { reader, asked } = coordinator(lists);
    await syncKeptImages(['h1', 'h2', 'h3'], reader, { storage });
    lists.set('h1', []);
    asked.length = 0;
    const again = await syncKeptImages(['h1', 'h2', 'h3'], reader, { storage });
    expect(knownOf(asked).map((k) => k.headId)).toContain('h1');
    expect(await withheldAddresses(storage)).toEqual(new Set([addr(1), addr(101), addr(2)]));
    expect(storage.stores.get(IMAGE_LISTS_CACHE)?.has(listUrl('h1'))).toBe(false);
    expect(storage.stores.get(OWNED_MEDIA_CACHE)?.has(addr(1))).toBe(false);
    expect(again.figures).toBe(2);
  });
});

describe('5. a protocol fault fails the sync and touches nothing (F6)', () => {
  const faults: [string, ServerOptions['tamper']][] = [
    ['unchanged names a head the request named in no known', (res) => res.unchangedHeadIds?.push('h4')],
    ['unchanged names a head the request did not ask for', (res) => res.unchangedHeadIds?.push('elsewhere')],
    ['a head both sent and unchanged', (res) => res.products.push({ headId: 'h2', images: [img(3, { primary: true })] })],
    [
      'a head unchanged on one page and sent on another',
      (res, call) => {
        if (call === 1) res.nextPageToken = 'more';
        else {
          res.products = [{ headId: 'h2', images: [img(3, { primary: true })] }];
          res.unchangedHeadIds = [];
          res.nextPageToken = '';
        }
      },
    ],
  ];
  it.each(faults)('%s', async (_label, tamper) => {
    const storage = device();
    const lists = three();
    lists.set('h4', [img(9, { primary: true })]);
    const { reader } = coordinator(lists);
    await syncKeptImages(['h1', 'h2', 'h3'], reader, { storage });
    const m = await syncMark('user-a', ['h1', 'h2', 'h3', 'h4'], '');
    await syncKeptImages(['h1', 'h2', 'h3'], reader, { storage, mark: m });
    const before = await dump(storage);
    const record = await storage.stores.get(IMAGE_SYNC_CACHE)?.get(new URL('/__fc/image-sync', self.location.href).href)?.clone().text();
    expect(record).toBeDefined();
    // h3 changed meanwhile: a sync that went through would replace its list and withhold its second image
    lists.set('h3', [img(4, { primary: true })]);
    const faulty = coordinator(lists, { ...(tamper === undefined ? {} : { tamper }) });
    await expect(syncKeptImages(['h1', 'h2', 'h3', 'h4'], faulty.reader, { storage, mark: m })).rejects.toBeInstanceOf(ImageListFaultError);
    expect(await dump(storage)).toEqual(before);
    expect(await storage.stores.get(IMAGE_SYNC_CACHE)?.get(new URL('/__fc/image-sync', self.location.href).href)?.clone().text()).toBe(record);
  });

  it('a reader that answers unchanged for a head the sync sent no version for fails the sync too, before any change', async () => {
    const storage = device();
    const { reader } = coordinator(three());
    await syncKeptImages(['h1', 'h2'], reader, { storage });
    const before = await dump(storage);
    const lying: ListsReader = async () => ({ lists: new Map([['h1', three().get('h1')!]]), versions: new Map(), unchanged: new Set(['h3']) });
    await expect(syncKeptImages(['h1', 'h2', 'h3'], lying, { storage })).rejects.toBeInstanceOf(ImageListFaultError);
    expect(await dump(storage)).toEqual(before);
  });

  it('a head named unchanged in one batch and sent in another is no fault: the sent list and its version win (rule D is per batch)', async () => {
    const storage = device();
    const { reader } = coordinator(three());
    await syncKeptImages(['h1', 'h2'], reader, { storage });
    const sent = [img(1, { primary: true })];
    const both: ListsReader = async () => ({ lists: new Map([['h1', sent], ['h2', three().get('h2')!]]), versions: new Map([['h1', 'v2']]), unchanged: new Set(['h1']) });
    await syncKeptImages(['h1', 'h2'], both, { storage });
    expect(JSON.parse((await body(storage, 'h1'))!)).toEqual(toCachedImages(sent));
    expect(header(storage, 'h1')).toBe(`${CLIENT_PROJECTION_VERSION}:v2`);
    expect(await withheldAddresses(storage)).toEqual(new Set([addr(2), addr(101)]));
  });

  it('the fault is told no batch: readImageLists throws before onBatch', async () => {
    const lists = three();
    const { client } = coordinator(lists, { tamper: (res) => (res.unchangedHeadIds = ['h1']) });
    const onBatch = vi.fn();
    await expect(readImageLists(client, ['h1', 'h2'], { onBatch, known: new Map([['h2', 'v']]) })).rejects.toBeInstanceOf(ImageListFaultError);
    expect(onBatch).not.toHaveBeenCalled();
  });
});

describe('6. no header, or one of another projection, sends no known for that head (F8)', () => {
  it.each([
    ['no header (a list kept before versions)', null],
    ['another projection version', 'p0:1.abc.1'],
    ['a header with no projection version', '1.abc.1'],
    ['an empty server version', `${CLIENT_PROJECTION_VERSION}:`],
    // the coordinator answers INVALID_ARGUMENT for the whole batch on a known version it would not issue
    ['a server version over 64 characters', `${CLIENT_PROJECTION_VERSION}:${'a'.repeat(65)}`],
    ['a server version with a space', `${CLIENT_PROJECTION_VERSION}:has space`],
    ['a server version with a character outside printable ASCII', `${CLIENT_PROJECTION_VERSION}:é`],
  ])('%s', async (_label, value) => {
    const storage = device();
    const lists = three();
    const { reader, asked } = coordinator(lists);
    await syncKeptImages(['h1', 'h2', 'h3'], reader, { storage });
    const records = storage.stores.get(IMAGE_LISTS_CACHE)!;
    const text = await records.get(listUrl('h2'))!.clone().text();
    records.set(listUrl('h2'), new Response(text, { headers: value === null ? {} : { [LIST_VERSION_HEADER]: value } }));
    asked.length = 0;
    await syncKeptImages(['h1', 'h2', 'h3'], reader, { storage });
    expect(knownOf(asked).map((k) => k.headId).sort()).toEqual(['h1', 'h3']);
    // answered in full, the list is stored with this build's header again
    expect(header(storage, 'h2')).toBe(`${CLIENT_PROJECTION_VERSION}:${versionOf(lists.get('h2')!)}`);
  });
});

describe('6. a kept record that is not a list, or gone as it is read: none held, no known for it', () => {
  it.each([
    ['under the Web Lock', true],
    ['without Web Locks', false],
  ])('%s', async (_label, locked) => {
    if (!locked) uninstall();
    const storage = device();
    const lists = three();
    const { reader, asked } = coordinator(lists);
    await syncKeptImages(['h1', 'h2', 'h3'], reader, { storage });
    const records = storage.stores.get(IMAGE_LISTS_CACHE)!;
    records.set(listUrl('h2'), new Response('not a list', { headers: { [LIST_VERSION_HEADER]: `${CLIENT_PROJECTION_VERSION}:${versionOf(lists.get('h2')!)}` } }));
    // h3's record goes between the read of the keys and its own read
    const open = storage.open.bind(storage);
    storage.open = async (name: string) => {
      const cache = await open(name);
      if (name !== IMAGE_LISTS_CACHE) return cache;
      return Object.assign(Object.create(cache) as Cache, {
        match: async (req: RequestInfo | URL, o?: CacheQueryOptions) => ((typeof req === 'string' ? req : req instanceof URL ? req.href : req.url) === listUrl('h3') ? undefined : cache.match(req, o)),
      });
    };
    asked.length = 0;
    const again = await syncKeptImages(['h1', 'h2', 'h3'], reader, { storage });
    storage.open = open;
    expect(knownOf(asked).map((k) => k.headId)).toEqual(locked ? ['h1'] : []);
    expect(again).toMatchObject({ figures: 3, failed: 0 });
    expect(await body(storage, 'h2')).toBe(JSON.stringify(toCachedImages(lists.get('h2')!)));
    if (!locked) uninstall = installFakeLocks();
  });
});

describe('6b. a head whose rows come on more than one page stores no version, even if a page carries one', () => {
  it('split across two pages with a version on the second: stored with none, and the next sync names it in no known', async () => {
    const storage = device();
    const lists = new Map<string, ProductImage[]>([
      ['h1', [img(1, { primary: true }), img(2)]],
      ['h2', [img(3, { primary: true }), img(4), img(5)]],
    ]);
    // an old replica cut page 1 mid-head (h2's first row); a new one versioned the rest of h2 on page 2
    const { reader, asked } = coordinator(lists, {
      rowsPerPage: 3,
      tamper: (res, call) => {
        if (call === 1) for (const p of res.products) delete p.version;
        if (call === 2) for (const p of res.products) p.version = versionOf(lists.get(p.headId)!);
      },
    });
    await syncKeptImages(['h1', 'h2'], reader, { storage });
    expect(asked.map((a) => a.pageToken ?? '')).toEqual(['', '3']);
    expect(header(storage, 'h2')).toBeNull();
    expect(await body(storage, 'h2')).toBe(JSON.stringify(toCachedImages(lists.get('h2')!)));
    asked.length = 0;
    await syncKeptImages(['h1', 'h2'], reader, { storage });
    expect(knownOf(asked).map((k) => k.headId)).not.toContain('h2');
  });

  it('a head named twice on one page is no whole list either', async () => {
    const lists = new Map<string, ProductImage[]>([['h1', [img(1, { primary: true }), img(2)]]]);
    const { client } = coordinator(lists, {
      tamper: (res) => {
        res.products = [
          { headId: 'h1', images: [img(1, { primary: true })], version: 'v1' },
          { headId: 'h1', images: [img(2)], version: 'v1' },
        ];
      },
    });
    const read = await readImageLists(client, ['h1']);
    expect(read.lists.get('h1')).toHaveLength(2);
    expect(read.versions.has('h1')).toBe(false);
  });
});

describe('7. a version-only change rewrites the header but is not a shown change', () => {
  it('the server\'s version changes, the list as kept does not: the header rewritten, the body kept, the sync quiet', async () => {
    const storage = device();
    const lists = three();
    let suffix = '';
    const { reader, asked } = coordinator(lists, { salt: () => suffix });
    await syncKeptImages(['h1', 'h2', 'h3'], reader, { storage });
    const was = await body(storage, 'h1');
    suffix = '.tiers';
    asked.length = 0;
    const again = await syncKeptImages(['h1', 'h2', 'h3'], reader, { storage });
    expect(knownOf(asked)).toHaveLength(3);
    expect(header(storage, 'h1')).toBe(`${CLIENT_PROJECTION_VERSION}:${versionOf(lists.get('h1')!)}.tiers`);
    expect(await body(storage, 'h1')).toBe(was);
    expect(again.quiet).toBe(true);
  });
});

describe('9. an old coordinator (ignores known, sends no version): as before versions', () => {
  it('no header is stored, a second sync sends no known, writes nothing and is quiet', async () => {
    const storage = device();
    const { reader, asked } = coordinator(three(), { current: false });
    await syncKeptImages(['h1', 'h2', 'h3'], reader, { storage });
    expect(['h1', 'h2', 'h3'].map((h) => header(storage, h))).toEqual([null, null, null]);
    const before = await dump(storage);
    asked.length = 0;
    const again = await syncKeptImages(['h1', 'h2', 'h3'], reader, { storage });
    expect(knownOf(asked)).toEqual([]);
    expect(again.quiet).toBe(true);
    expect(await dump(storage)).toEqual(before);
  });

  it('rolled back to an old coordinator: known is ignored, every list comes in full, the versions are dropped, the sync quiet', async () => {
    const storage = device();
    const lists = three();
    await syncKeptImages(['h1', 'h2', 'h3'], coordinator(lists).reader, { storage });
    const bodies = await Promise.all(['h1', 'h2', 'h3'].map((h) => body(storage, h)));
    const old = coordinator(lists, { current: false });
    const again = await syncKeptImages(['h1', 'h2', 'h3'], old.reader, { storage });
    expect(knownOf(old.asked)).toHaveLength(3);
    expect(again.quiet).toBe(true);
    expect(['h1', 'h2', 'h3'].map((h) => header(storage, h))).toEqual([null, null, null]);
    expect(await Promise.all(['h1', 'h2', 'h3'].map((h) => body(storage, h)))).toEqual(bodies);
  });
});

describe('5b. a merged loser and its winner, both kept, in different batches: every sync completes (B1)', () => {
  /** The spine and coordinator: each id asked resolves to its head (once per call); versioned when the call sends known. */
  function spine(lists: Map<string, ProductImage[]>, resolve: Map<string, string>) {
    const client: ImageListClient = {
      async getProductImages(req) {
        const known = new Map((req.known ?? []).map((k) => [k.headId, k.version]));
        const seen = new Set<string>();
        const products: { headId: string; images: ProductImage[]; version?: string }[] = [];
        const unchangedHeadIds: string[] = [];
        for (const id of req.headIds) {
          const head = resolve.get(id) ?? id;
          if (seen.has(head)) continue;
          seen.add(head);
          const images = lists.get(head) ?? [];
          if (images.length === 0) continue;
          if (known.size > 0 && known.get(head) === versionOf(images)) unchangedHeadIds.push(head);
          else products.push({ headId: head, images, version: versionOf(images) });
        }
        return { products, nextPageToken: '', unchangedHeadIds };
      },
    };
    const reader: ListsReader = (heads, onBatch, order, known) => readImageLists(client, heads, { ...(onBatch ? { onBatch } : {}), ...(order ? { order } : {}), ...(known ? { known } : {}) });
    return reader;
  }
  // 30 heads, 'a-loser' resolving to 'z-winner': the first batch is 25 heads, so the two are asked in different batches
  const setup = () => {
    const lists = new Map<string, ProductImage[]>();
    const heads = ['a-loser'];
    for (let i = 0; i < 28; i++) {
      const head = `m${String(i).padStart(2, '0')}`;
      heads.push(head);
      lists.set(head, [img(1000 + i, { primary: true }), img(2000 + i)]);
    }
    heads.push('z-winner');
    lists.set('z-winner', [img(9, { primary: true })]);
    return { lists, heads, reader: spine(lists, new Map([['a-loser', 'z-winner']])) };
  };

  it('a later sync that withholds one image completes and tombstones it', async () => {
    const storage = device();
    const { lists, heads, reader } = setup();
    expect((await syncKeptImages(heads, reader, { storage })).failed).toBe(0);
    expect(header(storage, 'z-winner')).toBe(`${CLIENT_PROJECTION_VERSION}:${versionOf(lists.get('z-winner')!)}`);
    lists.set('m03', [img(1003, { primary: true })]);
    await syncKeptImages(heads, reader, { storage });
    expect(await withheldAddresses(storage)).toEqual(new Set([addr(2003)]));
    expect(header(storage, 'z-winner')).toBe(`${CLIENT_PROJECTION_VERSION}:${versionOf(lists.get('z-winner')!)}`);
  });

  it('a withheld primary is no longer answered, sync after sync, and the sync record is written', async () => {
    const storage = device();
    const { lists, heads, reader } = setup();
    await syncKeptImages(heads, reader, { storage });
    expect((await keptImages(['m03'], storage)).get('m03')?.url).toBe(addr(1003));
    lists.set('m03', [img(2003, { primary: true })]);
    const m = await syncMark('user-a', heads, '');
    for (let i = 0; i < 3; i++) await syncKeptImages(heads, reader, { storage, mark: m });
    expect((await keptImages(['m03'], storage)).get('m03')?.url).toBe(addr(2003));
    expect(await withheldAddresses(storage)).toEqual(new Set([addr(1003)]));
    expect(storage.stores.get(IMAGE_SYNC_CACHE)?.has(new URL('/__fc/image-sync', self.location.href).href)).toBe(true);
  });
});

describe('8. the projection a list is kept in is pinned to CLIENT_PROJECTION_VERSION (F8)', () => {
  it('toCachedImages over a fixed image, beside the projection version', () => {
    const fixture = [
      img(1, {
        primary: true,
        mask: mask(101),
        bottomMarginFrac: 0.125,
        contactBand: { centerXFrac: 0.5, widthFrac: 0.25 },
        dominantColor: '#A1B2C3',
        thumbhash: new Uint8Array([1, 2, 3]),
      }),
      img(2, { role: 'box', url: 'https://elsewhere.example/x.jpg' }),
    ];
    expect(
      { version: CLIENT_PROJECTION_VERSION, projection: toCachedImages(fixture) },
      'a projection change (what toCachedImages keeps of an image) bumps CLIENT_PROJECTION_VERSION, then this golden',
    ).toStrictEqual({
      version: 'p1',
      projection: [
        { url: addr(1), width: 600, height: 800, role: 'gallery', primary: true, maskUrl: addr(101), bottomMarginFrac: 0.125, contactBand: { centerXFrac: 0.5, widthFrac: 0.25 }, dominantColor: '#a1b2c3', thumbhash: 'AQID' },
      ],
    });
  });
});

describe('PHOTO-USABLE: the heads the server has no photo of', () => {
  const answering = (products: { headId: string; images: ProductImage[] }[], unchangedHeadIds: string[] = []): ImageListClient => ({
    getProductImages: async () => ({ products, nextPageToken: '', unchangedHeadIds }),
  });
  const elsewhere = { ...img(1), url: 'https://elsewhere.example/x.jpg' } as ProductImage;

  it('those with no product, or one with no image; not one unchanged, nor one listed a photo that is not shown here', async () => {
    const client = answering([{ headId: 'h1', images: [img(1)] }, { headId: 'h3', images: [] }, { headId: 'h5', images: [elsewhere] }], ['h4']);
    const read = await readImageLists(client, ['h1', 'h2', 'h3', 'h4', 'h5'], { known: new Map([['h4', 'v']]) });
    expect(read.none).toEqual(new Set(['h2', 'h3']));
  });

  it('none of a call that also answered under a head it did not ask for: that may be the figure one of them was merged into', async () => {
    const read = await readImageLists(answering([{ headId: 'winner', images: [img(1)] }]), ['h1', 'h2']);
    expect(read.none).toEqual(new Set());
  });

  it('a sync tells them with the lists, and its record answers them to the next start; a reader that cannot tell leaves it unsaid', async () => {
    const storage = device();
    const mark = await syncMark('user-a', ['h1', 'h2'], '');
    const { reader } = coordinator(new Map([['h1', [img(1, { primary: true })]]]));
    const onListsRead = vi.fn();
    await syncKeptImages(['h1', 'h2'], reader, { storage, mark, onListsRead });
    expect(onListsRead).toHaveBeenCalledWith(new Set(['h2']));
    expect(await lastWithoutPhoto(mark, storage)).toEqual(['h2']);
    expect(await lastWithoutPhoto(await syncMark('user-b', ['h1', 'h2'], ''), storage)).toBeUndefined();
    const plain = device();
    await syncKeptImages(['h1', 'h2'], async () => new Map([['h1', [img(1, { primary: true })]]]), { storage: plain, mark });
    expect(await lastWithoutPhoto(mark, plain)).toBeUndefined();
  });

  it('a list asked about again answers them too', async () => {
    const { client } = coordinator(new Map([['h2', [img(7, { primary: true })]]]));
    const got = await keepListless(['h2', 'h3'], (h) => readImageLists(client, h), { storage: device() });
    expect(got?.none).toEqual(new Set(['h3']));
  });
});

describe('readImageLists', () => {
  it('sends no known when it is given none or none of the batch\'s heads, and answers each batch\'s versions to onBatch', async () => {
    const lists = three();
    const { client, asked } = coordinator(lists);
    const told: [string[], string[], string[]][] = [];
    const read = await readImageLists(client, ['h1', 'h2', 'h3'], {
      onBatch: (b, meta) => told.push([[...b.keys()], [...meta.versions.keys()], [...meta.unchanged]]),
      known: new Map([['elsewhere', 'v']]),
    });
    expect(knownOf(asked)).toEqual([]);
    expect(told.flatMap((t) => t[1]).sort()).toEqual(['h1', 'h2', 'h3']);
    expect([...read.versions.keys()].sort()).toEqual(['h1', 'h2', 'h3']);
    expect(read.unchanged).toEqual(new Set());
  });

  it('answers the unchanged heads, and tells them to onBatch with no images', async () => {
    const lists = three();
    const { client } = coordinator(lists);
    const told: { lists: Map<string, ProductImage[]>; unchanged: Set<string> }[] = [];
    const read = await readImageLists(client, ['h1', 'h2', 'h3'], {
      onBatch: (b, meta) => told.push({ lists: b, unchanged: new Set(meta.unchanged) }),
      known: new Map([['h2', versionOf(lists.get('h2')!)], ['h3', 'stale']]),
    });
    expect(read.unchanged).toEqual(new Set(['h2']));
    expect(read.lists.has('h2')).toBe(false);
    expect(read.lists.has('h3')).toBe(true);
    expect(told[0]!.unchanged).toEqual(new Set(['h2']));
    expect(told[0]!.lists.get('h2')).toEqual([]);
  });

  it('a server that sends neither field: no versions, nothing unchanged', async () => {
    const client: ImageListClient = { getProductImages: async () => ({ products: [{ headId: 'h1', images: [img(1)] }], nextPageToken: '' }) };
    const read = await readImageLists(client, ['h1'], { known: new Map([['h1', 'v']]) });
    expect(read.versions.size).toBe(0);
    expect(read.unchanged.size).toBe(0);
  });
});
