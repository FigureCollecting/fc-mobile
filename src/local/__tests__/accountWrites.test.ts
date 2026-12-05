// SHOWC-U6a F1: the epoch and the mark (src/local/accountWrites.ts), and the session the screens see answering current().
import { afterEach, describe, expect, it, vi } from 'vitest';
import { signal } from '@preact/signals';
import type { AuthStatus } from '../../auth/statusGate';
import type { SyncEngine } from '../../sync/engine';
import { beforeAccountWrite, readAccountEpoch } from '../accountWrites';
import { publishLocalSession } from '../publish';
import { localSession } from '../session';

afterEach(() => {
  localSession.value = undefined;
});

describe('accountWrites', () => {
  it('reads no epoch where localStorage cannot be read', () => {
    const blocked = { getItem: () => { throw new DOMException('blocked', 'SecurityError'); } } as unknown as Storage;
    expect(readAccountEpoch(blocked)).toBeNull();
    expect(readAccountEpoch(undefined)).toBeNull();
  });

  it('the session published to the screens answers current() as the auth session does, and the writers ask it', () => {
    let current = true;
    const session = {
      status: signal<AuthStatus>('signed-in'),
      fetch: vi.fn() as never,
      sub: () => 'user-a',
      current: () => current,
      signIn: vi.fn(),
      signOut: vi.fn(),
    };
    const local = publishLocalSession(session, {} as SyncEngine);
    expect(local.current()).toBe(true);
    expect(beforeAccountWrite()).toBe(true);
    expect(localStorage.getItem('fc-account-writes')).toBe('user-a');
    localStorage.removeItem('fc-account-writes');
    current = false;
    expect(local.current()).toBe(false);
    expect(beforeAccountWrite()).toBe(false);
    expect(localStorage.getItem('fc-account-writes')).toBeNull();
  });
});
