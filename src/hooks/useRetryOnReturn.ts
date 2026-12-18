// OFFLINE-O8 (fix round 1, B3): photo tiles that failed while offline come back by themselves, without reopening.
//
// A retry is spent only on a CONFIRMED return: a check of our image host (a HEAD for one of the failed photos, no-cors,
// never from a cache) that gets an answer, whatever its status. A "maybe back" (the online event, a hint, the engine
// reaching the server: src/net/reachHints.ts) only starts that check. The online event can come before the network
// really works (the radio or a VPN still warming), so a check that gets no answer is repeated CHECK_FIRST_MS later,
// doubling up to CHECK_MAX_MS, CHECK_TRIES checks per signal. At most one check is out at a time (given up after CHECK_TIMEOUT_MS), and none starts
// within CHECK_FIRST_MS of the last. Nothing is asked while the browser says offline.
// The photo list is asked again when reachability flips, so at the moment of the signal the failed tiles may not be
// listed yet: a signal that finds none is kept for CHECK_MAX_MS and checked as soon as failed tiles are listed.
// Each tile gets at most AUTO_RETRIES automatic retries per offline episode; then only a tap (DESK1) retries it. The
// episode ends when the tile loads, or when the browser says offline again.
import { useEffect, useRef } from 'preact/hooks';
import { onMaybeBack } from '../net/reachHints';

export const AUTO_RETRIES = 2;
export const CHECK_FIRST_MS = 1_000;
export const CHECK_MAX_MS = 30_000;
export const CHECK_TRIES = 6;
export const CHECK_TIMEOUT_MS = 5_000;

/**
 * Whether our image host answers at all: any HTTP answer is a yes, a network error a no, and so is no answer within
 * CHECK_TIMEOUT_MS (a stalled connection would otherwise hold every later check).
 */
export function imageHostAnswers(url: string): Promise<boolean> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), CHECK_TIMEOUT_MS);
  return fetch(url, { method: 'HEAD', mode: 'no-cors', cache: 'no-store', credentials: 'omit', signal: abort.signal })
    .then(
      () => true,
      () => false,
    )
    .finally(() => clearTimeout(timer));
}

export interface RetryOnReturn {
  /** The tile's photo loaded: its episode is over. */
  drawn(url: string): void;
}

/** `failed`: the addresses whose tiles failed now; `retry`: try one again (useBrokenImages' retry). */
export function useRetryOnReturn(failed: readonly string[], retry: (url: string) => void): RetryOnReturn {
  const failedRef = useRef(failed);
  failedRef.current = failed;
  const retryRef = useRef(retry);
  retryRef.current = retry;
  const spent = useRef(new Map<string, number>());
  const listed = useRef<() => void>(() => undefined);

  useEffect(() => {
    let closed = false;
    let busy = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let checks = 0;
    let lastStart = Number.NEGATIVE_INFINITY;
    // a signal that found no failed tile listed, kept until then (or CHECK_MAX_MS)
    let waitingSince = Number.NEGATIVE_INFINITY;
    const eligible = () => failedRef.current.filter((url) => (spent.current.get(url) ?? 0) < AUTO_RETRIES);
    const schedule = (ms: number) => {
      clearTimeout(timer);
      timer = undefined;
      if (ms <= 0) check();
      else timer = setTimeout(check, ms);
    };
    const check = () => {
      timer = undefined;
      if (navigator.onLine === false) return;
      const first = eligible()[0];
      if (first === undefined) {
        waitingSince = performance.now();
        return;
      }
      waitingSince = Number.NEGATIVE_INFINITY;
      busy = true;
      checks += 1;
      lastStart = performance.now();
      void imageHostAnswers(first).then((answered) => {
        busy = false;
        if (closed) return;
        if (answered) {
          for (const url of eligible()) {
            spent.current.set(url, (spent.current.get(url) ?? 0) + 1);
            retryRef.current(url);
          }
        } else if (checks < CHECK_TRIES) {
          schedule(Math.min(CHECK_MAX_MS, CHECK_FIRST_MS * 2 ** Math.max(0, checks - 1)));
        }
      });
    };
    const signal = () => {
      checks = 0;
      if (!busy) schedule(lastStart + CHECK_FIRST_MS - performance.now());
    };
    listed.current = () => {
      if (performance.now() - waitingSince < CHECK_MAX_MS && eligible().length > 0) signal();
    };
    const offline = () => {
      spent.current.clear();
      waitingSince = Number.NEGATIVE_INFINITY;
    };
    const stop = onMaybeBack(signal);
    window.addEventListener('offline', offline);
    return () => {
      closed = true;
      clearTimeout(timer);
      listed.current = () => undefined;
      stop();
      window.removeEventListener('offline', offline);
    };
  }, []);

  const key = failed.join('\n');
  useEffect(() => listed.current(), [key]);

  return { drawn: (url) => void spent.current.delete(url) };
}
