// SC-PASS-QUIET: every open document of the app (two tabs, the installed app beside a tab) runs its own sync engine over the
// one per-account store. A document re-reads the store only when its engine says the screens' data changed (shownChanges),
// so a change another document made to that store is told here: one BroadcastChannel, carrying the account's sub and the
// sending document's random id, never itself. Each engine hearing its own account re-reads; any other account is ignored.
// Where the browser has no BroadcastChannel there is no peer to hear, and the engine re-reads after every pass instead.

export const SHOWN_CHANNEL = 'fc-shown-v1';

/** What an engine needs of the other open documents. */
export interface ShownPeers {
  /** Tell the other documents that `sub`'s store changed what the screens read. */
  post(sub: string): void;
  /** Hear another document's post; returns the stop. */
  listen(heard: (sub: string) => void): () => void;
}

interface ChannelLike {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', fn: (event: MessageEvent) => void): void;
  removeEventListener(type: 'message', fn: (event: MessageEvent) => void): void;
}

type ChannelCtor = new (name: string) => ChannelLike;

/** The page's peers over SHOWN_CHANNEL, or undefined where the browser has none (or will not make one). */
export function browserShownPeers(make: ChannelCtor | null = (globalThis.BroadcastChannel as ChannelCtor | undefined) ?? null): ShownPeers | undefined {
  if (typeof make !== 'function') return undefined;
  let channel: ChannelLike;
  try {
    channel = new make(SHOWN_CHANNEL);
  } catch {
    return undefined;
  }
  // Node's channel (tests) holds its process open; a browser's has no unref
  (channel as { unref?: () => void }).unref?.();
  const self = crypto.randomUUID();
  return {
    post: (sub) => {
      try {
        channel.postMessage({ sub, from: self });
      } catch {
        // a closed channel: nobody to tell
      }
    },
    listen: (heard) => {
      const onMessage = (event: MessageEvent): void => {
        const data = event.data as { sub?: unknown; from?: unknown } | null;
        if (data === null || typeof data !== 'object' || typeof data.sub !== 'string' || data.from === self) return;
        heard(data.sub);
      };
      channel.addEventListener('message', onMessage);
      return () => channel.removeEventListener('message', onMessage);
    },
  };
}
