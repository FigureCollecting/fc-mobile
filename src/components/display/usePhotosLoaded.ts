/**
 * NAV-SHADE cast: which photos have loaded. A masked photo is drawn as a CSS background, which tells nobody when its photo
 * never comes (withheld, gone, offline): its mask alone would cast the shadow of a figure nobody sees. So each photo is
 * asked for once as a plain image too, in the background's own request mode: the browser answers both from one fetch.
 */
import { useEffect, useRef, useState } from 'preact/hooks';

/** Photos landing within this long of the first one not yet told are told together: one render, not one per photo. */
export const PHOTO_LANDING_BATCH_MS = 100;

/** The photos of `urls`, and of every list before it since the case opened, that have loaded. */
export function usePhotosLoaded(urls: readonly string[]): ReadonlySet<string> {
  const loaded = useRef(new Set<string>());
  const asked = useRef(new Map<string, HTMLImageElement>());
  const batch = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [, told] = useState(0);
  useEffect(() => {
    for (const url of urls) {
      if (asked.current.has(url)) continue;
      const img = new Image();
      asked.current.set(url, img);
      img.onload = () => {
        loaded.current.add(url);
        batch.current ??= setTimeout(() => {
          batch.current = undefined;
          told((n) => n + 1);
        }, PHOTO_LANDING_BATCH_MS);
      };
      img.src = url;
    }
  }, [urls.join('\n')]);
  useEffect(
    () => () => {
      clearTimeout(batch.current);
      for (const img of asked.current.values()) img.onload = null;
    },
    [],
  );
  return loaded.current;
}
