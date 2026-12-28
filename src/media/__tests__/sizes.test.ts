// IMG-S1-D: the sizes of a photo are names under its own address, worked out here from its width and height.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { isMediaUrl, isSizeUrl, photoOf, PICTURE_SIZES } from '../address';
import { firstFile, nextFile, sizeFor, sizesOf } from '../sizes';

const PHOTO = `https://images.figurecollecting.com/d/${'ab'.repeat(32)}`;
const photo = (width: number, height: number) => ({ url: PHOTO, width, height });
const names = (width: number, height: number) => sizesOf(photo(width, height)).map((s) => s.url.slice(PHOTO.length));

describe('the address of a size', () => {
  it('is the photo\'s own with one of five names behind it, and nothing else', () => {
    for (const size of PICTURE_SIZES) {
      expect(isSizeUrl(`${PHOTO}/${size}`)).toBe(true);
      expect(isSizeUrl(new URL(`${PHOTO}/${size}`))).toBe(true);
      expect(photoOf(`${PHOTO}/${size}`)).toBe(PHOTO);
    }
    for (const other of ['', '/', '/0', '/64', '/0512', '/512/', '/512?x', '/512#x', '/4096', '/128/256', '/ 512']) expect(isSizeUrl(`${PHOTO}${other}`), other).toBe(false);
    expect(isSizeUrl(`https://images.figurecollecting.com/d/${'AB'.repeat(32)}/512`)).toBe(false);
    expect(isSizeUrl(`https://elsewhere.example/d/${'ab'.repeat(32)}/512`)).toBe(false);
  });

  it('is no photo\'s address: a list, a choice and a kept record name photos only', () => {
    for (const size of PICTURE_SIZES) expect(isMediaUrl(`${PHOTO}/${size}`)).toBe(false);
  });

  it('a photo, or anything that is no size, is its own photo', () => {
    for (const address of [PHOTO, `${PHOTO}/4096`, '/art/x.png', 'https://elsewhere.example/a/512', '']) expect(photoOf(address)).toBe(address);
  });
});

describe('the sizes a photo has', () => {
  it('every name below its long edge, and the smallest at or over it, which has the photo\'s own size', () => {
    expect(names(4267, 6400)).toEqual(['/128', '/256', '/512', '/1024', '/2048']);
    expect(names(1500, 1125)).toEqual(['/128', '/256', '/512', '/1024', '/2048']);
    expect(names(450, 600)).toEqual(['/128', '/256', '/512', '/1024']);
    expect(names(512, 300)).toEqual(['/128', '/256', '/512']);
    expect(names(100, 90)).toEqual(['/128']);
    expect(sizesOf(photo(450, 600)).map((s) => s.px)).toEqual([128, 256, 512, 600]);
  });

  it.each([[0, 0], [0, 800], [600, 0], [-1, 800], [Number.NaN, 800], [Infinity, 800]])('none for a photo of unknown size (%s x %s): its full file', (w, h) => {
    expect(sizesOf(photo(w, h))).toEqual([]);
    expect(sizeFor(photo(w, h), 512)).toBe(PHOTO);
  });

  it('none for an address that is no photo of ours (a fixture\'s own art)', () => {
    expect(sizesOf({ url: '/art/x.png', width: 600, height: 800 })).toEqual([]);
    expect(sizeFor({ url: '/art/x.png', width: 600, height: 800 }, 512)).toBe('/art/x.png');
  });
});

describe('the large picture\'s files, one after another', () => {
  const big = photo(4800, 6400);
  const px = (f: { px: number } | undefined) => f?.px;

  it('first the tile\'s copy, which is on the phone already; the photo itself where it has none', () => {
    expect(firstFile(big)).toEqual({ url: `${PHOTO}/512`, px: 512 });
    expect(firstFile(photo(300, 400))).toEqual({ url: `${PHOTO}/512`, px: 400 });
    expect(firstFile(photo(0, 0))).toEqual({ url: PHOTO, px: 0 });
  });

  it('then the smallest that covers what is drawn, and nothing where the one here does', () => {
    expect(px(nextFile(big, 512, 400))).toBeUndefined();
    expect(px(nextFile(big, 512, 900))).toBe(1024);
    expect(px(nextFile(big, 512, 1665))).toBe(2048);
    expect(px(nextFile(big, 2048, 900))).toBeUndefined();
    expect(px(nextFile(photo(450, 600), 512, 5000))).toBe(600);
    expect(px(nextFile(photo(450, 600), 600, 5000))).toBeUndefined();
    expect(nextFile(photo(0, 0), 0, 5000)).toBeUndefined();
  });

  it('the photo itself only past the largest copy, and that copy first', () => {
    expect(nextFile(big, 512, 2447)).toEqual({ url: `${PHOTO}/2048`, px: 2048 });
    expect(nextFile(big, 2048, 2447)).toEqual({ url: PHOTO, px: 6400 });
    expect(nextFile(big, 6400, 20_000)).toBeUndefined();
  });

  it('from any start ends sharp enough, never steps down, and in at most two steps', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 15_000 }), fc.integer({ min: 1, max: 15_000 }), fc.integer({ min: 0, max: 60_000 }), (w, h, need) => {
        const p = photo(w, h);
        let has = firstFile(p).px;
        let steps = 0;
        for (let next = nextFile(p, has, need); next !== undefined; next = nextFile(p, has, need)) {
          if (next.px <= has || ++steps > 2) return false;
          has = next.px;
        }
        return has >= Math.min(need, Math.max(w, h));
      }),
    );
  });
});

describe('the size for a need', () => {
  it('is the smallest with at least so many pixels, else the full file', () => {
    expect(sizeFor(photo(4800, 6400), 512)).toBe(`${PHOTO}/512`);
    expect(sizeFor(photo(4800, 6400), 513)).toBe(`${PHOTO}/1024`);
    expect(sizeFor(photo(4800, 6400), 2048)).toBe(`${PHOTO}/2048`);
    expect(sizeFor(photo(4800, 6400), 2049)).toBe(PHOTO);
    // a photo has no more pixels than its own: the size as large as itself is enough for any need
    expect(sizeFor(photo(450, 600), 5000)).toBe(`${PHOTO}/1024`);
    expect(sizeFor(photo(300, 400), 512)).toBe(`${PHOTO}/512`);
  });

  it('never has fewer pixels than were needed, or than the photo has', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 15_000 }), fc.integer({ min: 1, max: 15_000 }), fc.integer({ min: 1, max: 20_000 }), (w, h, need) => {
        const long = Math.max(w, h);
        const got = sizeFor(photo(w, h), need);
        const px = got === PHOTO ? long : sizesOf(photo(w, h)).find((s) => s.url === got)!.px;
        return px >= Math.min(need, long);
      }),
    );
  });
});
