// SC-PASS-QUIET B1: the open documents of the app tell each other, over one BroadcastChannel, that an account's store
// changed what the screens read.
import { describe, expect, it, vi } from 'vitest';
import { SHOWN_CHANNEL, browserShownPeers } from '../shownPeers';

/** A BroadcastChannel stand-in: every instance on a name hears the others' posts, never its own, as a browser's does. */
function fakeChannels() {
  const open: FakeChannel[] = [];
  class FakeChannel {
    readonly listeners = new Set<(e: MessageEvent) => void>();
    closed = false;
    readonly name: string;
    constructor(name: string) {
      this.name = name;
      open.push(this);
    }
    postMessage(data: unknown): void {
      if (this.closed) throw new DOMException('closed', 'InvalidStateError');
      for (const c of open) if (c !== this && c.name === this.name) for (const l of c.listeners) l({ data } as MessageEvent);
    }
    addEventListener(_type: 'message', fn: (e: MessageEvent) => void): void {
      this.listeners.add(fn);
    }
    removeEventListener(_type: 'message', fn: (e: MessageEvent) => void): void {
      this.listeners.delete(fn);
    }
    /** What another document (or a stray page) might post on the channel. */
    deliver(data: unknown): void {
      for (const l of this.listeners) l({ data } as MessageEvent);
    }
  }
  return { FakeChannel, open };
}

describe('browserShownPeers', () => {
  it('is undefined where the browser has no BroadcastChannel, or will not make one', () => {
    expect(browserShownPeers(null)).toBeUndefined();
    const refusing = class {
      constructor() {
        throw new DOMException('denied', 'SecurityError');
      }
    };
    expect(browserShownPeers(refusing as never)).toBeUndefined();
  });

  it('tells the other documents the sub, on the one channel; each hears the others, never itself', () => {
    const { FakeChannel, open } = fakeChannels();
    const a = browserShownPeers(FakeChannel as never)!;
    const b = browserShownPeers(FakeChannel as never)!;
    expect(open.map((c) => c.name)).toEqual([SHOWN_CHANNEL, SHOWN_CHANNEL]);
    const heardA = vi.fn();
    const heardB = vi.fn();
    a.listen(heardA);
    b.listen(heardB);
    a.post('user-a');
    expect(heardB).toHaveBeenCalledWith('user-a');
    expect(heardA).not.toHaveBeenCalled();
  });

  it("ignores its own id (the same document's echo), what carries no sub, and anything that is not a message of ours", () => {
    const { FakeChannel, open } = fakeChannels();
    const a = browserShownPeers(FakeChannel as never)!;
    const mine = open[0]!;
    const sent = vi.spyOn(mine, 'postMessage');
    a.post('x');
    const self = (sent.mock.calls[0]![0] as { from: unknown }).from;
    expect(sent.mock.calls[0]![0]).toEqual({ sub: 'x', from: self });
    const heard = vi.fn();
    a.listen(heard);
    mine.deliver({ sub: 'user-a', from: self });
    mine.deliver(null);
    mine.deliver('changed');
    mine.deliver({ sub: 7, from: 'other' });
    mine.deliver({ from: 'other' });
    expect(heard).not.toHaveBeenCalled();
    mine.deliver({ sub: 'user-a', from: 'other' });
    expect(heard).toHaveBeenCalledWith('user-a');
  });

  it('stops hearing once the listen is stopped, and a post on a closed channel throws nothing', () => {
    const { FakeChannel, open } = fakeChannels();
    const a = browserShownPeers(FakeChannel as never)!;
    const b = browserShownPeers(FakeChannel as never)!;
    const heard = vi.fn();
    const stop = b.listen(heard);
    stop();
    a.post('user-a');
    expect(heard).not.toHaveBeenCalled();
    open[0]!.closed = true;
    expect(() => a.post('user-a')).not.toThrow();
  });

  it("works over the runtime's own BroadcastChannel", async () => {
    const a = browserShownPeers()!;
    const b = browserShownPeers()!;
    expect(a).toBeDefined();
    const heard = new Promise<string>((resolve) => b.listen(resolve));
    a.post('user-real');
    await expect(heard).resolves.toBe('user-real');
  });
});
