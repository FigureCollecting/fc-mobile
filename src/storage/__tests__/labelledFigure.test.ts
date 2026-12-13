import { describe, expect, it } from 'vitest';
import { ENTRY_LIMITS, LABEL_ROOT_NS, checkEntry, entryCopyId, labelHeadId, linkUrl, uuidV5 } from '../labelledFigure';

const UUID_V5 = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('uuidV5 (RFC 9562)', () => {
  it('matches the RFC 9562 A.4 vector', async () => {
    expect(await uuidV5('6ba7b810-9dad-11d1-80b4-00c04fd430c8', 'www.example.com')).toBe('2ed6657d-e927-568b-95e1-2665a8aea6a2');
  });

  it('refuses a namespace that is not a lowercase dashed uuid', async () => {
    await expect(uuidV5('6BA7B810-9DAD-11D1-80B4-00C04FD430C8', 'x')).rejects.toThrow(TypeError);
    await expect(uuidV5('not-a-uuid', 'x')).rejects.toThrow(TypeError);
  });
});

describe('labelHeadId: the head a created entry is held under', () => {
  const label = { name: 'Hatsune Miku Coreful', maker: 'Taito' };

  it('is a version-5 RFC variant uuid, so never a spine product id (gen_random_uuid = version 4)', async () => {
    const head = await labelHeadId('user-a', label);
    expect(head).toMatch(UUID_V5);
    // fc-aggregation migrations/0001_aggregation_base.sql:194: product.id DEFAULT gen_random_uuid() (version 4).
    expect(head[14]).not.toBe('4');
    expect(LABEL_ROOT_NS).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  });

  it('is the same on a re-run, case, width and edge spaces folded', async () => {
    const a = await labelHeadId('user-a', label);
    expect(await labelHeadId('user-a', { name: '  hatsune miku COREFUL ', maker: 'ＴＡＩＴＯ' })).toBe(a);
  });

  it('differs per user, per field and per field boundary', async () => {
    const a = await labelHeadId('user-a', label);
    expect(await labelHeadId('user-b', label)).not.toBe(a);
    expect(await labelHeadId('user-a', { ...label, edition: 'Luxury ver' })).not.toBe(a);
    expect(await labelHeadId('user-a', { name: 'Hatsune Miku Coreful Taito' })).not.toBe(a);
    expect(await labelHeadId('user-a', { name: 'Hatsune Miku Coreful', series: 'Taito' })).not.toBe(a);
  });

  it('mints the copy from the form, so a second submit of one form names the same copy', async () => {
    const one = await entryCopyId('user-a', 'draft-1');
    expect(one).toMatch(UUID_V5);
    expect(await entryCopyId('user-a', 'draft-1')).toBe(one);
    expect(await entryCopyId('user-a', 'draft-2')).not.toBe(one);
    expect(await entryCopyId('user-b', 'draft-1')).not.toBe(one);
  });
});

describe('linkUrl: a typed link as the contract stores it', () => {
  it.each([
    ['https://example.com/a?b=1#c', 'https://example.com/a?b=1#c'],
    ['http://example.com', 'http://example.com/'],
    ['  example.com/item/12  ', 'https://example.com/item/12'],
    ['https://例え.jp/パス', 'https://xn--r8jz45g.jp/%E3%83%91%E3%82%B9'],
    ['https://myfigurecollection.net/item/1144', 'https://myfigurecollection.net/item/1144'],
  ])('%s -> %s', (input, href) => {
    expect(linkUrl(input)).toBe(href);
  });

  it.each([['javascript:alert(1)'], ['ftp://example.com/x'], ['data:text/html,x'], ['not a link'], [''], [`https://example.com/${'a'.repeat(2000)}`]])('refuses %s', (input) => {
    expect(linkUrl(input)).toBeNull();
  });
});

describe('checkEntry: the form as the contract carries it', () => {
  it('trims, drops empty optional fields and keeps the user case', () => {
    const { entry, problems } = checkEntry({ name: '  Yor Forger ', maker: ' Atlas Studio', series: '  ', scale: '1/6', edition: '', links: ['', ' gkloot.com/_p1.html '], note: ' ' });
    expect(problems).toEqual([]);
    expect(entry).toEqual({ label: { name: 'Yor Forger', maker: 'Atlas Studio', scale: '1/6' }, links: [{ url: 'https://gkloot.com/_p1.html' }] });
  });

  it('keeps a note when there is one', () => {
    expect(checkEntry({ name: 'x', note: ' Barcode 4580416940986 ' }).entry).toEqual({ label: { name: 'x' }, links: [], note: 'Barcode 4580416940986' });
  });

  it('needs a name', () => {
    expect(checkEntry({ name: '   ' })).toEqual({ problems: [{ field: 'name', message: 'Give the figure a name.' }] });
  });

  it('counts code points, not UTF-16 units, at every limit', () => {
    const emoji = '😀';
    expect(checkEntry({ name: emoji.repeat(ENTRY_LIMITS.name) }).problems).toEqual([]);
    expect(checkEntry({ name: emoji.repeat(ENTRY_LIMITS.name + 1) }).problems).toEqual([{ field: 'name', message: 'At most 200 characters.' }]);
    expect(checkEntry({ name: 'x', maker: 'm'.repeat(101), series: 's'.repeat(101), scale: '1'.repeat(21), edition: 'e'.repeat(101), note: 'n'.repeat(10_001) }).problems.map((p) => p.field)).toEqual([
      'maker',
      'series',
      'scale',
      'edition',
      'note',
    ]);
  });

  it('allows up to 10 distinct links and names a bad one', () => {
    const ten = Array.from({ length: 10 }, (_, i) => `https://example.com/${i}`);
    expect(checkEntry({ name: 'x', links: ten }).entry?.links).toHaveLength(10);
    expect(checkEntry({ name: 'x', links: [...ten, 'https://example.com/10'] }).problems).toEqual([{ field: 'links', message: 'At most 10 links.' }]);
    expect(checkEntry({ name: 'x', links: ['https://a.example/', 'https://a.example'] }).entry?.links).toEqual([{ url: 'https://a.example/' }]);
    expect(checkEntry({ name: 'x', links: ['https://ok.example/', 'javascript:alert(1)'] }).problems).toEqual([{ field: 'links', index: 1, message: 'Only a web link (http or https).' }]);
  });
});
