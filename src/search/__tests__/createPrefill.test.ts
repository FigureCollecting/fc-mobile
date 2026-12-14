import { describe, expect, it } from 'vitest';
import { createPrefill } from '../createPrefill';

describe('createPrefill: the create form from what the field holds', () => {
  it.each([
    ['text goes to the name', '  Hatsune Miku Coreful ', { name: 'Hatsune Miku Coreful' }],
    ['a link goes to the links', 'https://shop.example/item/9?ref=x', { name: '', links: ['https://shop.example/item/9?ref=x'] }],
    ['a www. link with no scheme too', 'www.shop.example/item/9', { name: '', links: ['https://www.shop.example/item/9'] }],
    ['a dotted name with a slash stays the name, as the field reads it', 'shop.example/item/9', { name: 'shop.example/item/9' }],
    ['an MFC item link with no scheme is kept as a link', 'myfigurecollection.net/item/1144', { name: '', links: ['https://myfigurecollection.net/item/1144'] }],
    ['an MFC item link is kept as a link', 'https://myfigurecollection.net/item/1144', { name: '', links: ['https://myfigurecollection.net/item/1144'] }],
    ['an MFC id with no link goes to the note', 'mfc:1144', { name: '', note: 'MFC item 1144' }],
    ['a JAN goes to the note', '4580-4169-40986', { name: '', note: 'Barcode 4580416940986' }],
    ['a GTIN-14 stays 14 digits', '14580416940983', { name: '', note: 'Barcode 14580416940983' }],
    ['nothing gives an empty form', '   ', { name: '' }],
  ])('%s', (_, input, draft) => {
    expect(createPrefill(input)).toEqual(draft);
  });

  it('cuts a long name to the contract limit, in code points', () => {
    expect([...createPrefill('😀'.repeat(250)).name]).toHaveLength(200);
  });
});
