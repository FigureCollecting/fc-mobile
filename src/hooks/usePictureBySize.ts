// IMG-S1-D: which file of a photo the large picture shows. The tile's copy at once, then the smallest that covers what is
// drawn, the photo itself only when a zoom (or a large, dense screen) asks for more than its largest copy has. A sharper file
// is loaded and decoded aside and only then shown: one that does not come leaves the picture that stands (with srcset the
// browser would take it away: measured), and no frame is ever empty. It never goes back to a softer one while the photo is shown.
import { useEffect, useState } from 'preact/hooks';
import { pictureSizes } from '../config/serverFeatures';
import { firstFile, nextFile, sizesOf, type PictureSize, type SizedPicture } from '../media/sizes';

/** The photo picked in the Photos sheet, as a host's large picture: its address, and the photo itself where it is shown by size. */
export interface Aimed {
  url: string;
  photo?: SizedPicture;
}
/**
 * A picked photo is shown by size while the server has copies and its list says how large it is. The figure's own picture
 * (`own`) never is: its whole file stands already.
 */
export function aimedAt(photo: SizedPicture | undefined, own: string | undefined): Aimed | undefined {
  if (photo === undefined) return undefined;
  const bySize = pictureSizes.value && photo.url !== own && sizesOf(photo).length > 0;
  // each pick an object of its own, the same photo's too: what failed is then asked for again (usePictureBySize)
  return bySize ? { url: photo.url, photo: { ...photo } } : { url: photo.url };
}

export interface PictureBySize {
  /** The file to show now; none without a photo. */
  src: string | undefined;
  /** The shown file did not load: the photo itself is shown instead, or (false) it was the photo itself. */
  failed: () => boolean;
}

/** How long a photo is drawn along its long edge, in screen px. Of that photo only: the next one starts whole, whatever this one was zoomed to. */
export interface Drawn {
  photo: string;
  px: number;
}
/** From CSS px; a hair over a whole number is a rounding, not a need for another file. */
export const drawnAt = (photo: SizedPicture, cssPx: number): Drawn => ({ photo: photo.url, px: Math.ceil(cssPx * devicePixelRatio - 0.01) });

const wholeFile = ({ url, width, height }: SizedPicture): PictureSize => ({ url, px: Math.max(width, height) });

/** `cors`: how the host's <img> asks, so a file loaded aside is the same request. */
export function usePictureBySize(photo: SizedPicture | undefined, drawn: Drawn | undefined, cors = true): PictureBySize {
  const neededPx = drawn !== undefined && drawn.photo === photo?.url ? drawn.px : 0;
  const [shown, setShown] = useState<{ photo: string; file: PictureSize }>();
  // the files that did not come: not asked for again until the network is back or a photo is picked, this one again too
  const [missed, setMissed] = useState<readonly string[]>([]);
  const file = photo === undefined ? undefined : shown?.photo === photo.url ? shown.file : firstFile(photo);
  const next = photo === undefined || file === undefined ? undefined : nextFile(photo, file.px, neededPx);
  // for a copy that did not come, the photo itself: the picture is not left softer than its whole file would be
  const wanted = photo === undefined || next === undefined ? undefined : [next, wholeFile(photo)].find(({ url }) => !missed.includes(url));

  useEffect(() => {
    if (photo === undefined || wanted === undefined) return;
    let over = false;
    const aside = new Image();
    if (cors) aside.crossOrigin = 'anonymous';
    aside.src = wanted.url;
    aside.decode().then(
      () => void (over || setShown({ photo: photo.url, file: wanted })),
      () => void (over || setMissed((was) => [...was, wanted.url])),
    );
    return () => {
      over = true;
    };
    // a photo and a file are what their addresses say
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photo?.url, wanted?.url]);

  useEffect(() => {
    const anew = () => setMissed((was) => (was.length === 0 ? was : []));
    anew();
    window.addEventListener('online', anew);
    return () => window.removeEventListener('online', anew);
  }, [photo]);

  return {
    src: file?.url,
    failed: () => {
      if (photo === undefined || file === undefined || file.url === photo.url) return false;
      setShown({ photo: photo.url, file: wholeFile(photo) });
      return true;
    },
  };
}
