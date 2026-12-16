// IMPORT-FILL U6a: the app knows a coordinator placeholder head (an MFC id the catalogue has no card for yet) by its
// fixed local tag alone, and never takes any other head for one (F12: v4, v5 and garbage heads never read as queued).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PLACEHOLDER_TAG, isPlaceholderHead, placeholderMfcId } from '../placeholder';

interface Vectors {
  placeholders: Array<{ id: string; head: string }>;
  notPlaceholders: Array<{ why: string; head: string }>;
}
const vectors = JSON.parse(readFileSync(path.resolve(__dirname, 'placeholderVectors.json'), 'utf8')) as Vectors;

describe('placeholder heads', () => {
  it('has the coordinator tag', () => {
    expect(PLACEHOLDER_TAG).toBe('fc1d0001-');
  });

  it.each(vectors.placeholders)('reads $head as MFC id $id', ({ id, head }) => {
    expect(isPlaceholderHead(head)).toBe(true);
    expect(placeholderMfcId(head)).toBe(id);
  });

  it.each(vectors.notPlaceholders)('never takes $why for a placeholder', ({ head }) => {
    expect(isPlaceholderHead(head)).toBe(false);
    expect(placeholderMfcId(head)).toBeNull();
  });
});
