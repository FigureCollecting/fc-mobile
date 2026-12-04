/**
 * CASE-BLANK-RETURN: a figure that comes into view, or back into it, is a new element, and the browser may not have its
 * picture, read or drawn before: it keeps one only while something draws it. The picture is fetched again then, and until it
 * is in its place is empty. Holding the pictures of figures out of view is what the case must not do
 * (e2e/screens/case-memory), so a figure whose picture has still not loaded after a short wait stands as its plate until it is
 * decoded, as one still being read does. A framed one needs none of this: its mat is drawn without its photo.
 */
import { useLayoutEffect, useState } from 'preact/hooks';
import type { RefObject } from 'preact';
import type { FigureArt } from './figureArt';

/**
 * The plate comes after both: one that came and went within a few frames would be seen more than the gap. Measured on the
 * kept images (Fold8 cover, CPU 4x slower, 1,450 returns): no gap in view at the median, 6 frames at the worst. Frames
 * too, not time alone: after one long frame a picture may be in and not yet told.
 */
export const PLATE_AFTER_MS = 150;
export const PLATE_AFTER_FRAMES = 10;

/** A picture CSS draws, which says nothing of its loading, asked for as CSS asks: a mask by CORS, a background without. */
function asked(url: string, cors: boolean): HTMLImageElement {
  const img = new Image();
  if (cors) img.crossOrigin = 'anonymous';
  img.src = url;
  return img;
}

/** In, and a picture: one that failed is complete too, of no width. */
const loaded = (img: HTMLImageElement) => img.complete && img.naturalWidth > 0;

/**
 * Whether a figure whose alpha was read (`read`) before this element was made has waited PLATE_AFTER_MS for its picture, and
 * waits still. `box`: the element the picture is drawn in; `late`: its picture was made anew, its photo loaded after failing
 * (asked again then).
 */
export function useReturningPicture(art: FigureArt, read: boolean, late: boolean, box: RefObject<HTMLElement>): boolean {
  const [waiting, setWaiting] = useState(false);
  useLayoutEffect(() => {
    if (!read || (art.kind !== 'masked' && art.kind !== 'cutout')) return;
    let pictures = art.kind === 'masked' ? [asked(art.url!, false), asked(art.maskUrl!, true)] : [box.current!.querySelector('img')!];
    if (pictures.every((img) => img.complete)) return;
    const made = performance.now();
    let frames = 0;
    const onFrame = () => {
      if (++frames < PLATE_AFTER_FRAMES || performance.now() - made < PLATE_AFTER_MS) {
        next = requestAnimationFrame(onFrame);
        return;
      }
      // loaded is enough: its decode() may wait behind the browser's own drawing, and a plate would cover a picture drawn
      if (!pictures.every(loaded)) setWaiting(true);
      // let go: this effect lives as long as its figure is drawn (e2e/screens/case-memory counts what it holds)
      pictures = [];
    };
    let next = requestAnimationFrame(onFrame);
    let current = true;
    const done = () => {
      if (!current) return;
      current = false;
      pictures = [];
      cancelAnimationFrame(next);
      setWaiting(false);
    };
    // one that fails gets its plate, and keeps it
    Promise.all(pictures.map((img) => img.decode())).then(done, () => {});
    return done;
  }, [art.kind, art.url, art.maskUrl, late]);
  return waiting;
}
