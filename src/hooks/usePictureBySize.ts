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
  return bySize ? { url: photo.url, photo } : { url: photo.url };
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

/** `cors`: how the host's <img> asks, so a file loaded aside is the same request. */
export function usePictureBySize(photo: SizedPicture | undefined, drawn: Drawn | undefined, cors = true): PictureBySize {
  const neededPx = drawn !== undefined && drawn.photo === photo?.url ? drawn.px : 0;
  const [shown, setShown] = useState<{ photo: string; file: PictureSize }>();
  // the file that did not come: not asked for again until the network is back
  const [missed, setMissed] = useState<string>();
  const file = photo === undefined ? undefined : shown?.photo === photo.url ? shown.file : firstFile(photo);
  const next = photo === undefined || file === undefined ? undefined : nextFile(photo, file.px, neededPx);
  const wanted = next?.url === missed ? undefined : next;

  useEffect(() => {
    if (photo === undefined || wanted === undefined) return;
    let over = false;
    const aside = new Image();
    if (cors) aside.crossOrigin = 'anonymous';
    aside.src = wanted.url;
    aside.decode().then(
      () => void (over || setShown({ photo: photo.url, file: wanted })),
      () => void (over || setMissed(wanted.url)),
    );
    return () => {
      over = true;
    };
    // a photo and a file are what their addresses say
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photo?.url, wanted?.url]);

  useEffect(() => {
    if (missed === undefined) return;
    const back = () => setMissed(undefined);
    window.addEventListener('online', back);
    return () => window.removeEventListener('online', back);
  }, [missed]);

  return {
    src: file?.url,
    failed: () => {
      if (photo === undefined || file === undefined || file.url === photo.url) return false;
      setShown({ photo: photo.url, file: { url: photo.url, px: Math.max(photo.width, photo.height) } });
      return true;
    },
  };
}
