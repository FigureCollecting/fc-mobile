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

/** The address of the smallest copy whose long edge has at least `neededPx` (or all the photo has); the photo's own when none does. */
export function sizeFor(picture: SizedPicture, neededPx: number): string {
  const enough = Math.min(neededPx, Math.max(picture.width, picture.height));
  return sizesOf(picture).find((size) => size.px >= enough)?.url ?? picture.url;
}
