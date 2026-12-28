// What the running server offers, asked while the app runs, so it is switched without a new build: /features.json, written
// by the web image at container start (deploy/nginx/45-fc-features.sh). Whatever is not a plain yes is a no.
import { signal } from '@preact/signals';
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';

const ANSWER_MS = 3_000;

interface Features {
  signOutEverywhere?: unknown;
  pictureSizes?: unknown;
}

const askTheServer: typeof fetch = (...args) => fetch(...args);

/** What the server says now; undefined without a clear answer in 3 seconds (no connection, an error, a page). Never rejects. */
async function askFeatures(fetchFn: typeof fetch): Promise<Features | undefined> {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      abort.abort();
      resolve(undefined);
    }, ANSWER_MS);
  });
  const ask = async (): Promise<Features | undefined> => {
    const res = await fetchFn('/features.json', { cache: 'no-store', redirect: 'error', signal: abort.signal });
    if (res.status !== 200) return undefined;
    const said = (await res.json()) as unknown;
    return typeof said === 'object' && said !== null && !Array.isArray(said) ? said : undefined;
  };
  try {
    return await Promise.race([ask().catch(() => undefined), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Whether "Sign Out Everywhere" is offered now. Never rejects; no clear answer is a no. */
export async function signOutEverywhereOffered(fetchFn: typeof fetch = askTheServer): Promise<boolean> {
  return (await askFeatures(fetchFn))?.signOutEverywhere === true;
}

/** This device's memory of the server's last yes to pictureSizes. */
export const PICTURE_SIZES_KEY = 'fc-picture-sizes';
/** Whether the server's last clear answer, now or before, was a yes. */
export function rememberedPictureSizes(): boolean {
  try {
    return localStorage.getItem(PICTURE_SIZES_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * IMG-S1-D: whether photos may be asked for by size (src/media/sizes.ts). Off until the server says yes. Unlike the one above,
 * only a clear answer changes it, and a yes is remembered: offline, the sizes on the phone are still found by their addresses.
 */
export const pictureSizes = signal(rememberedPictureSizes());
let asks = 0;
export async function askPictureSizes(fetchFn: typeof fetch = askTheServer): Promise<void> {
  const mine = ++asks;
  const said = await askFeatures(fetchFn);
  if (said === undefined || mine !== asks) return;
  pictureSizes.value = said.pictureSizes === true;
  try {
    if (pictureSizes.value) localStorage.setItem(PICTURE_SIZES_KEY, '1');
    else localStorage.removeItem(PICTURE_SIZES_KEY);
  } catch {
    // a device that keeps nothing asks at each start
  }
}

/** Asked as the app opens and each time the person comes back to it. Returns the way to stop. */
export function watchPictureSizes(fetchFn: typeof fetch = askTheServer): () => void {
  pictureSizes.value = rememberedPictureSizes();
  const look = (): void => {
    if (document.visibilityState === 'visible') void askPictureSizes(fetchFn);
  };
  look();
  document.addEventListener('visibilitychange', look);
  return () => document.removeEventListener('visibilitychange', look);
}

/**
 * The same for a page: a no until the server says yes, asked as the page opens and each time the person comes back to the
 * app. `ask` asks once more, for a press, and brings the page up to date as well.
 */
export function useSignOutEverywhere(): { offered: boolean; ask: () => Promise<boolean> } {
  const [offered, setOffered] = useState(false);
  const last = useRef(0);
  const ask = useCallback(async () => {
    const mine = ++last.current;
    const now = await signOutEverywhereOffered();
    if (mine === last.current) setOffered(now);
    return now;
  }, []);
  useEffect(() => {
    const look = (): void => {
      if (document.visibilityState === 'visible') void ask();
    };
    look();
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  }, [ask]);
  return { offered, ask };
}
