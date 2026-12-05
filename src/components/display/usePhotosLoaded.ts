/**
 * NAV-SHADE cast: which photos have loaded. A masked photo is drawn as a CSS background, which tells nobody when its photo
 * never comes (withheld, gone, offline): its mask alone would cast the shadow of a figure nobody sees. So each photo is
 * asked for once as a plain image too, in the background's own request mode: the browser answers both from one fetch.
 * One that fails is asked for again only when something happened: the link came back, the app was shown again, an image
 * sync started, ended or stored it (what CabinetScene reads a failed mask again on), or its figure came back into view
 * (the browser asks for its background again then too). Never of itself: a dead photo costs one request each time.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { onImageKept } from '../../media/keptImages';

/** Photos landing within this long of the first one not yet told are told together: one render, not one per photo. */
export const PHOTO_LANDING_BATCH_MS = 100;

/**
 * The photos of `urls`, and of every list before it since the case opened, that have loaded; each `true` where it loaded only
 * after failing in view: a background whose photo failed stays blank until its element is made anew. `imagesComplete`: no
 * image sync is under way.
 */
export function usePhotosLoaded(urls: readonly string[], imagesComplete: boolean): ReadonlyMap<string, boolean> {
  const loaded = useRef(new Map<string, boolean>());
  /** Asked for and not answered yet. An image is held no longer: a long walk passes thousands (e2e/screens/case-memory). */
  const inFlight = useRef(new Map<string, HTMLImageElement>());
  /** Of the photos now in view, those that failed and were not asked for since. */
  const failed = useRef(new Set<string>());
  const batch = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const inView = useRef(urls);
  inView.current = urls;
  const [, told] = useState(0);
  const ask = (url: string, again = false) => {
    const img = new Image();
    inFlight.current.set(url, img);
    const answered = () => {
      img.onload = img.onerror = null;
      inFlight.current.delete(url);
    };
    img.onload = () => {
      answered();
      loaded.current.set(url, again);
      batch.current ??= setTimeout(() => {
        batch.current = undefined;
        told((n) => n + 1);
      }, PHOTO_LANDING_BATCH_MS);
    };
    img.onerror = () => {
      answered();
      if (inView.current.includes(url)) failed.current.add(url);
    };
    img.src = url;
  };
  const askAgain = (url: string) => {
    if (failed.current.delete(url)) ask(url, true);
  };
  useEffect(() => {
    for (const url of [...failed.current]) if (!urls.includes(url)) failed.current.delete(url);
    for (const url of urls) if (![loaded, inFlight, failed].some((r) => r.current.has(url))) ask(url);
  }, [urls.join('\n')]);
  useEffect(() => {
    const again = () => [...failed.current].forEach(askAgain);
    const shown = () => {
      if (document.visibilityState === 'visible') again();
    };
    const unkept = onImageKept(askAgain);
    again();
    window.addEventListener('online', again);
    document.addEventListener('visibilitychange', shown);
    return () => {
      unkept();
      window.removeEventListener('online', again);
      document.removeEventListener('visibilitychange', shown);
    };
  }, [imagesComplete]);
  useEffect(
    () => () => {
      clearTimeout(batch.current);
      for (const img of inFlight.current.values()) img.onload = img.onerror = null;
    },
    [],
  );
  return loaded.current;
}
