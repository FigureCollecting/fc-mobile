// ADD-SEARCH U1: the one search field's classifier, on the shared vectors (classifyQuery.vectors.json).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { classifyQuery, toGtin14, type Intent } from '../classifyQuery';

interface Case {
  note: string;
  input: string;
  intents: Intent[];
}

const vectors = JSON.parse(readFileSync(path.resolve(__dirname, '../classifyQuery.vectors.json'), 'utf8')) as { cases: Case[] };

describe('classifyQuery: the shared vectors', () => {
  it.each(vectors.cases.map((c) => [c.note, c] as const))('%s', (_note, c) => {
    expect(classifyQuery(c.input)).toEqual(c.intents);
  });
});

describe('classifyQuery: bounds', () => {
  it('sends a query of 256 code points, and nothing for 257 (the spine bound)', () => {
    const at = 'あ'.repeat(256);
    expect(classifyQuery(at)).toEqual([{ kind: 'text', query: at }]);
    expect(classifyQuery(`${at}い`)).toEqual([]);
  });

  it('counts code points, not UTF-16 units: 256 astral characters are one query', () => {
    const astral = '𠮷'.repeat(256);
    expect(astral.length).toBe(512);
    expect(classifyQuery(astral)).toEqual([{ kind: 'text', query: astral }]);
  });

  it('reads a URL that will not parse as text, never as a URL', () => {
    expect(classifyQuery('https://exa mple.com/x')).toEqual([{ kind: 'text', query: 'https://exa mple.com/x' }]);
  });

  it('keeps an MFC id within ten digits', () => {
    expect(classifyQuery('mfc:12345678901')).toEqual([{ kind: 'text', query: 'mfc:12345678901' }]);
    expect(classifyQuery('https://myfigurecollection.net/item/12345678901')).toEqual([{ kind: 'url', url: 'https://myfigurecollection.net/item/12345678901' }]);
  });
});

describe('toGtin14', () => {
  it('pads a GTIN-8, UPC-A, JAN-13 or GTIN-14 to 14 digits, whatever its check digit', () => {
    expect(toGtin14('4580416940986')).toBe('04580416940986');
    expect(toGtin14(' 4580-4169-40986 ')).toBe('04580416940986');
    expect(toGtin14('012345678905')).toBe('00012345678905');
    expect(toGtin14('96385074')).toBe('00000096385074');
    expect(toGtin14('04580416940986')).toBe('04580416940986');
    expect(toGtin14('4580416940987')).toBe('04580416940987');
  });

  it('refuses what is not a barcode', () => {
    expect(toGtin14('12345')).toBeNull();
    expect(toGtin14('abc')).toBeNull();
    expect(toGtin14('')).toBeNull();
  });
});
