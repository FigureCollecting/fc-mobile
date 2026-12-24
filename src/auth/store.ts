// Auth state in the v2 local store, never localStorage. The `auth` store holds the
// in-flight login (keyed by state), tokens per sub and the current sub; the
// `device_key` store holds one key per sub.
import type { LocalDb } from '../storage/localDb';
import { readTx, runTx, runTxWithin } from '../storage/tx';
import type { DeviceKeyRecord } from './deviceKey';

export interface PendingLogin {
  state: string;
  verifier: string;
  nonce: string;
  redirectUri: string;
  returnTo: string;
  createdAt: number;
}

export interface TokenRecord {
  sub: string;
  accessToken: string;
  /** Device-clock ms; a steady skew cancels out because it is compared with the same clock. */
  expiresAt: number;
  refreshToken?: string;
  idToken?: string;
  scope: string;
  /** The refresh token was refused: only an interactive sign-in can continue. */
  reauth?: boolean;
}

const pendingKey = (state: string): string => `pending:${state}`;
const tokensKey = (sub: string): string => `tokens:${sub}`;
const CURRENT = 'current';
const IMAGES = 'images';
/** The `auth` key of the image caches' owner record (getImagesOwner), for a reader inside another transaction. */
export const IMAGES_OWNER_KEY = IMAGES;
/** SC-MOBILE-PREFS PR-4 (D2): the `auth` key naming the first account the device's kept theme and look went to. */
export const LEGACY_PREFS_CLAIM_KEY = 'legacy_prefs';

/** The key of the tokens that go with a CURRENT row. */
const ownTokens = (current: unknown): string | undefined => {
  const sub = (current as { sub: string } | undefined)?.sub;
  return sub === undefined ? undefined : tokensKey(sub);
};

/** Every token row but `keep`. */
async function deleteTokenRows(auth: { getAllKeys(): Promise<IDBValidKey[]>; delete(key: string): Promise<void> }, keep?: string): Promise<void> {
  for (const key of (await auth.getAllKeys()).map(String)) if (key.startsWith(tokensKey('')) && key !== keep) await auth.delete(key);
}

export class AuthStore {
  private readonly db: LocalDb;

  constructor(db: LocalDb) {
    this.db = db;
  }

  async putPending(p: PendingLogin): Promise<void> {
    await this.db.put('auth', p, pendingKey(p.state));
  }

  /** Read and delete in one transaction: a state is good for one callback only. */
  async takePending(state: string): Promise<PendingLogin | undefined> {
    const tx = this.db.transaction('auth', 'readwrite');
    // Watched from the start: a transaction the browser aborts must not leave an unhandled rejection.
    tx.done.catch(() => {});
    const found = (await tx.store.get(pendingKey(state))) as PendingLogin | undefined;
    if (found !== undefined) await tx.store.delete(pendingKey(state));
    await tx.done;
    return found;
  }

  async getTokens(sub: string): Promise<TokenRecord | undefined> {
    return (await this.db.get('auth', tokensKey(sub))) as TokenRecord | undefined;
  }

  /** `sub`'s tokens and the current account, both as of one moment. */
  getTokensAndCurrent(sub: string): Promise<{ tokens: TokenRecord | undefined; current: string | undefined }> {
    return readTx(this.db, ['auth'], async (tx) => {
      const auth = tx.objectStore('auth');
      const [tokens, current] = await Promise.all([auth.get(tokensKey(sub)), auth.get(CURRENT)]);
      return { tokens: tokens as TokenRecord | undefined, current: (current as { sub: string } | undefined)?.sub };
    });
  }

  /**
   * A finished sign-in, whole or not at all: its tokens, the current account and the image caches' owner, and every
   * other account's tokens deleted. The device never holds two people's tokens.
   */
  async signInAs(rec: TokenRecord): Promise<void> {
    await runTx(this.db, ['auth'], async (tx) => {
      const auth = tx.objectStore('auth');
      await deleteTokenRows(auth, tokensKey(rec.sub));
      await auth.put(rec, tokensKey(rec.sub));
      await auth.put({ sub: rec.sub }, IMAGES);
      await auth.put({ sub: rec.sub }, CURRENT);
    });
  }

  /**
   * Nobody is signed in from here. Returns the tokens the current account held. Their row goes first, alone in its
   * transaction: on a full disk Chromium commits one small delete where it refuses several together. That one decides:
   * it rejects, with everything still there, when it fails or is not done in `ms`. The rest is dropStrayTokens' work:
   * the caller goes on with the sign-out first.
   */
  takeSignedIn(ms: number): Promise<TokenRecord | undefined> {
    return runTxWithin(this.db, ['auth'], ms, async (tx) => {
      const auth = tx.objectStore('auth');
      const key = ownTokens(await auth.get(CURRENT));
      const held = key === undefined ? undefined : ((await auth.get(key)) as TokenRecord | undefined);
      if (key !== undefined && held !== undefined) await auth.delete(key);
      return held;
    });
  }

  /**
   * Delete a current account that has no tokens, and the token rows of everyone else, each in a transaction of its own of
   * `ms` at most. It only reads when there is none: a write waits for every other window's transaction, and this page's
   * reads wait behind it.
   */
  async dropStrayTokens(ms: number): Promise<void> {
    const { keys, held } = await readTx(this.db, ['auth'], async (tx) => {
      const auth = tx.objectStore('auth');
      const [keys, held] = await Promise.all([auth.getAllKeys(), auth.get(CURRENT)]);
      return { keys: keys.map(String), held: held as { sub: string } | undefined };
    });
    const own = ownTokens(held);
    if (own !== undefined && !keys.includes(own)) {
      await runTxWithin(this.db, ['auth'], ms, async (tx) => {
        const auth = tx.objectStore('auth');
        if (ownTokens(await auth.get(CURRENT)) === own && (await auth.get(own)) === undefined) await auth.delete(CURRENT);
      });
    }
    for (const key of keys) {
      if (!key.startsWith(tokensKey('')) || key === own) continue;
      await runTxWithin(this.db, ['auth'], ms, async (tx) => {
        const auth = tx.objectStore('auth');
        // read again: that person may have signed in meanwhile
        if (key !== ownTokens(await auth.get(CURRENT))) await auth.delete(key);
      });
    }
  }

  /**
   * `next` in place of `from`, only while `from` is still what is stored; else false, and nothing is written. A renewal
   * that ends after a sign-out, another person's sign-in or a new sign-in of the same person must not undo it.
   */
  replaceTokens(from: TokenRecord, next: TokenRecord): Promise<boolean> {
    return runTx(this.db, ['auth'], async (tx) => {
      const auth = tx.objectStore('auth');
      const held = (await auth.get(tokensKey(from.sub))) as TokenRecord | undefined;
      if (held === undefined || held.accessToken !== from.accessToken || held.refreshToken !== from.refreshToken) return false;
      await auth.put(next, tokensKey(from.sub));
      return true;
    });
  }

  /**
   * Who is signed in on this device. An account named here without its tokens is nobody: a sign-out deletes them first,
   * and its row can stand a while longer.
   */
  getCurrentSub(): Promise<string | undefined> {
    return readTx(this.db, ['auth'], async (tx) => {
      const auth = tx.objectStore('auth');
      const current = (await auth.get(CURRENT)) as { sub: string } | undefined;
      return current !== undefined && (await auth.get(tokensKey(current.sub))) !== undefined ? current.sub : undefined;
    });
  }

  /**
   * SHOWC-U6a: the account the device's image caches were filled for (src/media/accountImages.ts): null when cleared
   * with nobody signed in since, undefined when never recorded (an earlier build's caches).
   */
  async getImagesOwner(): Promise<string | null | undefined> {
    return ((await this.db.get('auth', IMAGES)) as { sub: string | null } | undefined)?.sub;
  }

  /** `null` (nobody's) is not recorded over an account signed in meanwhile: a sign-out's clear can end that late. */
  async setImagesOwner(sub: string | null): Promise<void> {
    await runTx(this.db, ['auth'], async (tx) => {
      const auth = tx.objectStore('auth');
      const own = sub === null ? ownTokens(await auth.get(CURRENT)) : undefined;
      if (own !== undefined && (await auth.get(own)) !== undefined) return;
      await auth.put({ sub }, IMAGES);
    });
  }

  async getDeviceKey(sub: string): Promise<DeviceKeyRecord | undefined> {
    return (await this.db.get('device_key', sub)) as DeviceKeyRecord | undefined;
  }

  /** First writer wins, so two tabs creating a key at once end up signing with the same one. */
  async addDeviceKey(rec: DeviceKeyRecord): Promise<DeviceKeyRecord> {
    const tx = this.db.transaction('device_key', 'readwrite');
    tx.done.catch(() => {});
    const existing = (await tx.store.get(rec.sub)) as DeviceKeyRecord | undefined;
    if (existing === undefined) await tx.store.add(rec as unknown as { sub: string });
    await tx.done;
    return existing ?? rec;
  }

  async putDeviceKey(rec: DeviceKeyRecord): Promise<void> {
    await this.db.put('device_key', rec as unknown as { sub: string });
  }
}
