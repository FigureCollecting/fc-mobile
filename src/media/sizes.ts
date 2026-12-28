// IMG-S1-D: which smaller copy of a photo to ask for. The copies are named under the photo's own address (address.ts), so the
// app works them out from the width and height its list carries. One the server has not made yet is a 404, and the worker then
// answers the photo itself (src/sw.ts). Asked for only while the server says so (src/config/serverFeatures.ts pictureSizes).
import { isMediaUrl, PICTURE_SIZES } from './address';

/** A photo as its list names it: its address, and its own size in px (0 where the list does not know it). */
export interface SizedPicture {
  url: string;
  width: number;
  height: number;
}

export interface PictureSize {
  url: string;
  /** The copy's long edge. */
  px: number;
}

/**
 * The copies a photo has, smallest first: every name below its long edge, and the smallest at or over it, which is the photo's
 * own size. None for a photo of unknown size, or an address that is no photo of ours.
 */
export function sizesOf({ url, width, height }: SizedPicture): PictureSize[] {
  const long = Math.max(width, height);
  if (!(width > 0 && height > 0) || !Number.isFinite(long) || !isMediaUrl(url)) return [];
  const largest = PICTURE_SIZES.findIndex((name) => name >= long);
  return PICTURE_SIZES.slice(0, largest === -1 ? undefined : largest + 1).map((name) => ({ url: `${url}/${name}`, px: Math.min(name, long) }));
}

/** The long edge a Photos tile's copy must have, in px: the largest tile (some 170 px tall) at a phone's density of 3. */
export const TILE_PX = 512;

/** Every file of a photo, smallest first: its copies, and itself where the largest copy has fewer pixels. */
function filesOf(picture: SizedPicture): PictureSize[] {
  const sizes = sizesOf(picture);
  const long = Math.max(picture.width, picture.height);
  return sizes.at(-1)?.px === long ? sizes : [...sizes, { url: picture.url, px: long }];
}

/** The file the large picture starts with: the tile's copy, on the phone already where the photo was picked from its tile. */
export function firstFile(picture: SizedPicture): PictureSize {
  const files = filesOf(picture);
  return files.find((file) => file.px >= TILE_PX) ?? files.at(-1)!;
}

/**
 * The sharper file the large picture needs next, drawn `neededPx` along its long edge (screen px) from a file of `havePx`: the
 * smallest that covers it, or none. The photo itself, often many MB, comes only after its largest copy stands.
 */
export function nextFile(picture: SizedPicture, havePx: number, neededPx: number): PictureSize | undefined {
  const files = filesOf(picture);
  const enough = files.find((file) => file.px >= neededPx) ?? files.at(-1)!;
  if (enough.px <= havePx) return undefined;
  const largestCopy = files.at(-2);
  return enough.url === picture.url && largestCopy !== undefined && largestCopy.px > havePx ? largestCopy : enough;
}

/** The address of the smallest copy whose long edge has at least `neededPx` (or all the photo has); the photo's own when none does. */
export function sizeFor(picture: SizedPicture, neededPx: number): string {
  const enough = Math.min(neededPx, Math.max(picture.width, picture.height));
  return sizesOf(picture).find((size) => size.px >= enough)?.url ?? picture.url;
}
