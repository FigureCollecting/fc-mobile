import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { waitFor } from '@testing-library/preact';
import { expect } from 'vitest';

/**
 * Wait until a hook's last render shows what the query cache holds now. The cache takes an answer (and isFetching drops
 * to 0) a render before the hook returns it: react-query tells its observers on a later tick, and preact renders after
 * that. A test that reads result.current straight after waiting on the cache can read the answer before; one that waits
 * here reads the cache's own answer object, so a hook that kept an older answer still fails (the wait times out).
 * `read` gives the hook's answer (useCollectionImages: result.current; a useQuery hook: result.current.data); it must be
 * the data object of an active query under `key`.
 */
export async function renderedFromCache(client: QueryClient, key: QueryKey, read: () => unknown, timeout = 3000): Promise<void> {
  await waitFor(
    () => {
      const answers = client.getQueryCache().findAll({ queryKey: key, type: 'active' }).map((q) => q.state.data);
      expect(answers.some((data) => data !== undefined && data === read()), 'the hook shows the answer the cache holds').toBe(true);
    },
    { timeout },
  );
}
