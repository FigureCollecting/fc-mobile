/**
 * CASE-BLANK-RETURN: a figure that comes into view, or back into it, is a new element, and the browser may not have its
 * picture, read or drawn before: it keeps one only while something draws it. The picture is fetched again then, and until it
 * is in its place is empty. Holding the pictures of figures out of view is what the case must not do
 * (e2e/screens/case-memory), so a figure whose picture has still not loaded after a short wait stands as its plate until it
 * has, as one still being read does. A framed one needs none of this: its mat is drawn without its photo.
 *
 * A masked figure's photo and mask are drawn by CSS, which says nothing of their loading, and whose request, once its figure
 * has left, ends only when the browser next collects garbage (seconds on: a walk over a slow link fetched what it had passed).
 * So here they are asked for by two images alone, CSS draws them once they are in, and a figure that leaves ends its requests.
 */
import { useLayoutEffect, useState } from 'preact/hooks';
import type { RefObject } from 'preact';
import type { FigureArt } from './figureArt';

/**
 * The plate comes after both: one that came and went within a few frames would be seen more than the gap. Measured on the
 * kept images (Fold8 cover, CPU 4x slower, 3,083 returns): no gap in view at the median, 2 frames at the worst. Frames
 * too, not time alone: after one long frame a picture may be in and not yet told.
 */
export const PLATE_AFTER_MS = 150;
export const PLATE_AFTER_FRAMES = 10;

/** `asked`: a masked picture not in yet, CSS not to draw it; `plate`: the wait is over, or it failed; `in`: drawn. */
export type ReturningPicture = 'asked' | 'plate' | 'in';

/**
 * Asked for as CSS asks, so that it finds it: a mask by CORS, a background without. The browser raises what CSS draws in view;
 * an image in no document it leaves last, at most six at a time from one host, unless told.
 */
function asked(url: string, cors: boolean): HTMLImageElement {
  const img = new Image();
  img.fetchPriority = 'high';
  if (cors) img.crossOrigin = 'anonymous';
  img.src = url;
  return img;
}

/** In, and a picture: one that failed is complete too, of no width. */
const loaded = (img: HTMLImageElement) => img.complete && img.naturalWidth > 0;

/**
 * Where the picture of a figure whose alpha was read (`read`) before this element was made stands. `box`: the element it is
 * drawn in; `late`: its picture was made anew, its photo loaded after failing (asked again then).
 */
export function useReturningPicture(art: FigureArt, read: boolean, late: boolean, box: RefObject<HTMLElement>): ReturningPicture {
  const [state, setState] = useState<ReturningPicture>(read && art.kind === 'masked' ? 'asked' : 'in');
  useLayoutEffect(() => {
    if (!read || (art.kind !== 'masked' && art.kind !== 'cutout')) return;
    const own = art.kind === 'masked';
    let pictures = own ? [asked(art.url!, false), asked(art.maskUrl!, true)] : [box.current!.querySelector('img')!];
    let next = 0;
    /** Nothing is held from here (this effect lives as long as its figure is drawn), and no request of its own goes on. */
    const letGo = () => {
      cancelAnimationFrame(next);
      if (own) for (const img of pictures) if (!img.complete) img.removeAttribute('src');
      pictures = [];
    };
    const isIn = () => {
      cancelAnimationFrame(next);
      setState('in');
      // held until CSS has them: it asks at the next frame's style, after that frame's callbacks
      next = requestAnimationFrame(() => (next = requestAnimationFrame(letGo)));
    };
    if (pictures.every((img) => img.complete)) isIn();
    else {
      const made = performance.now();
      let frames = 0;
      const onFrame = () => {
        if (++frames < PLATE_AFTER_FRAMES || performance.now() - made < PLATE_AFTER_MS) next = requestAnimationFrame(onFrame);
        else if (!pictures.every(loaded)) setState('plate');
      };
      next = requestAnimationFrame(onFrame);
      for (const img of pictures) {
        // load, not decode(): that waits behind every picture passed on the way, a plate over one loaded long since
        img.addEventListener('load', () => {
          if (pictures.length > 0 && pictures.every(loaded)) isIn();
        });
        img.addEventListener('error', () => {
          if (pictures.length === 0) return;
          letGo();
          setState('plate');
        });
      }
    }
    return () => {
      letGo();
      setState('in');
    };
  }, [art.kind, art.url, art.maskUrl, late]);
  return state;
}
