// SZ1-FIT (12-29): the listed height is the height drawn. Only a picture over twice as wide as any view of the listed footprint
// (its diagonal) shows something else than the figure alone, and is drawn to the listed width.
import { describe, expect, it } from 'vitest';
import { drawnHeight, photoFitNote, photoFitOf } from '../photoFit';

/** A listed height of 200 mm and what is listed beside it, the picture `photoWidthMm` wide at that height. */
const at200 = (photoWidthMm: number, widthMm: number, depthMm?: number, heightEstimated = false) => drawnHeight({ heightMm: 200, heightEstimated, photoWidthMm, widthMm, depthMm });

describe('drawnHeight', () => {
  // the footprint 30 x 40 has a diagonal of 50: the limit is 100
  it.each([
    ['narrower than the footprint', 10],
    ['as wide as listed', 30],
    ['wider than listed, under the limit', 70],
    ['just under twice the diagonal', 99.9],
    ['exactly twice the diagonal', 100],
  ])('the listed height, whatever the picture says: %s', (_name, photo) => {
    expect(at200(photo, 30, 40)).toEqual({ heightMm: 200, by: 'height' });
  });

  it('just over twice the diagonal: down to the listed width', () => {
    const r = at200(100.1, 30, 40);
    expect(r.by).toBe('width');
    expect(r.heightMm).toBeCloseTo((200 * 30) / 100.1, 9);
  });

  it.each([undefined, 0, -5, NaN])('no listed depth (%s): the depth counts as 0.65 of the width', (depth) => {
    const limit = 2 * Math.hypot(100, 65);
    expect(at200(limit - 0.1, 100, depth)).toEqual({ heightMm: 200, by: 'height' });
    expect(at200(limit + 0.1, 100, depth).by).toBe('width');
  });

  it('a height that is only an estimate gives way to the listed width at once, as before', () => {
    expect(at200(31, 30, 40, true)).toEqual({ heightMm: (200 * 30) / 31, by: 'width' });
    expect(at200(30, 30, 40, true)).toEqual({ heightMm: 200, by: 'height' });
    expect(at200(20, 30, 40, true)).toEqual({ heightMm: 200, by: 'height' });
  });

  it('never above the height it is given, over a grid of footprints and pictures', () => {
    for (const widthMm of [20, 100, 190, 335, 520]) {
      for (const depthMm of [undefined, 20, 223, 600]) {
        for (let photoWidthMm = 5; photoWidthMm < 3000; photoWidthMm *= 1.17) {
          for (const heightEstimated of [false, true]) expect(at200(photoWidthMm, widthMm, depthMm, heightEstimated).heightMm).toBeLessThanOrEqual(200);
        }
      }
    }
  });
});

describe('what the Size row says', () => {
  it('a picture wider or narrower than listed: by how much, and that the listed height counts', () => {
    expect(photoFitNote(photoFitOf(139, 100)!)).toBe('photo 39 % wider than listed: drawn at the listed height');
    expect(photoFitNote(photoFitOf(79, 100)!)).toBe('photo 21 % narrower than listed: drawn at the listed height');
  });

  it('a picture drawn to the listed width: why', () => {
    expect(photoFitNote({ ...photoFitOf(305, 100)!, by: 'width' })).toBe('the picture probably does not show the whole figure alone: drawn to the listed width');
  });
});
