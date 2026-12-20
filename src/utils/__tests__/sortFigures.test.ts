import { describe, it, expect } from 'vitest';
import { sortFigures } from '../sortFigures';
import type { Figure } from '@figurecollecting/fc-shared';

const figs = [
  { _id: 'b', name: 'Beta', createdAt: '2026-02-01' },
  { _id: 'a', name: 'alpha', createdAt: '2026-03-01' },
  { _id: 'c', name: 'Gamma', createdAt: '2026-01-01' },
] as Figure[];

describe('sortFigures', () => {
  it('sorts by name case-insensitively', () => {
    expect(sortFigures(figs, 'name', 'asc').map((f) => f._id)).toEqual(['a', 'b', 'c']);
  });

  it('sorts by activity (createdAt) descending', () => {
    expect(sortFigures(figs, 'activity', 'desc').map((f) => f._id)).toEqual(['a', 'b', 'c']);
  });

  it('does not mutate the input list', () => {
    const before = figs.map((f) => f._id);
    sortFigures(figs, 'name', 'desc');
    expect(figs.map((f) => f._id)).toEqual(before);
  });

  describe('by price (HL-APP A3, A5)', () => {
    const priced = (_id: string, usdFrom?: string, usdTo?: string) => ({ _id, name: _id, local: usdFrom === undefined ? {} : { price: { usdFrom, usdTo, freshUntil: 0, asOf: '' } } }) as unknown as Figure;
    const ids = (list: Figure[], order: 'asc' | 'desc') => sortFigures(list, 'price', order).map((f) => f._id);

    it('low to high and high to low by the amount, not its text; no price is last in both, in the order they came', () => {
      const list = [priced('none-1'), priced('100', '100.00'), priced('9', '9.99'), { _id: 'fixture' } as Figure, priced('20', '20'), priced('none-2')];
      expect(ids(list, 'asc')).toEqual(['9', '20', '100', 'none-1', 'fixture', 'none-2']);
      expect(ids(list, 'desc')).toEqual(['100', '20', '9', 'none-1', 'fixture', 'none-2']);
    });

    it('a range stands at its lowest price both ways, and equal prices keep the order they came in', () => {
      const list = [priced('wide', '50.00', '900.00'), priced('mid', '85.33'), priced('same', '85.330')];
      expect(ids(list, 'asc')).toEqual(['wide', 'mid', 'same']);
      expect(ids(list, 'desc')).toEqual(['mid', 'same', 'wide']);
      // whichever side of the comparison the range is on
      expect(ids([list[1]!, list[0]!], 'asc')).toEqual(['wide', 'mid']);
      expect(ids([list[0]!, list[1]!], 'asc')).toEqual(['wide', 'mid']);
    });

    it('orders amounts a float cannot tell apart', () => {
      expect(ids([priced('b', '99999999999999999.99'), priced('a', '99999999999999999.98')], 'asc')).toEqual(['a', 'b']);
    });
  });
});
