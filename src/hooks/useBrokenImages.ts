// ADDR-1: an image that fails to load (an address whose origin does not serve it yet, a figure whose
// bytes are gone while offline) is drawn as the figure's plate, never as a blank tile. Remembered per
// address for as long as the component lives.
import { useCallback, useState } from 'preact/hooks';

export interface BrokenImages {
  /** Whether this address failed to load here. */
  broken(src: string | undefined): boolean;
  /** An <img>'s onError for this address. */
  failed(src: string): void;
  /** DESK1: forget that this address failed, so the next <img> for it is tried again. */
  retry(src: string): void;
  /** OFFLINE-O8: forget every failed address (the network came back), so each is tried once more. */
  retryAll(): void;
}

export function useBrokenImages(): BrokenImages {
  const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set());
  const failed = useCallback((src: string) => setSeen((s) => (s.has(src) ? s : new Set([...s, src]))), []);
  const retry = useCallback((src: string) => setSeen((s) => (s.has(src) ? new Set([...s].filter((x) => x !== src)) : s)), []);
  const retryAll = useCallback(() => setSeen((s) => (s.size === 0 ? s : new Set())), []);
  const broken = useCallback((src: string | undefined) => src !== undefined && seen.has(src), [seen]);
  return { broken, failed, retry, retryAll };
}
