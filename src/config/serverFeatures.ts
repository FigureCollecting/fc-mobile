// What the running server offers, asked while the app runs, so it is switched without a new build: /features.json, written
// by the web image at container start (deploy/nginx/45-fc-features.sh). Whatever is not a plain yes is a no.
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';

const ANSWER_MS = 3_000;

/** Whether "Sign Out Everywhere" is offered now. Never rejects; no answer in 3 seconds is a no. */
export async function signOutEverywhereOffered(fetchFn: typeof fetch = (...args) => fetch(...args)): Promise<boolean> {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(() => {
      abort.abort();
      resolve(false);
    }, ANSWER_MS);
  });
  const ask = async (): Promise<boolean> => {
    const res = await fetchFn('/features.json', { cache: 'no-store', redirect: 'error', signal: abort.signal });
    if (res.status !== 200) return false;
    const said = (await res.json()) as { signOutEverywhere?: unknown } | null;
    return said?.signOutEverywhere === true;
  };
  try {
    return await Promise.race([ask().catch(() => false), late]);
  } finally {
    clearTimeout(timer);
  }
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
