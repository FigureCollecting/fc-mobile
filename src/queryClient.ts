import { QueryClient } from '@tanstack/react-query';

/** The app's one QueryClient. It has no persister: answers live in memory only (the Stores section relies on that). */
export const appQueryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
      staleTime: 60_000,
      gcTime: 1000 * 60 * 30, // 30 min garbage collection
      networkMode: 'offlineFirst',
    },
  },
});
