// What the device remembers of ended sign-ins (AuthStore), and how a token set names its sign-in.
import { IDBFactory } from 'fake-indexeddb';
import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { openLocalDb } from '../../storage/localDb';
import { generateDeviceKey } from '../deviceKey';
import { fullSignInMaxAge, signInClaims } from '../oidc';
import { AuthStore } from '../store';
import { SUB_A, SUB_B } from './fakes';

const newStore = async (): Promise<AuthStore> => new AuthStore(await openLocalDb({ factory: new IDBFactory() }));
const jwt = (claims: Record<string, unknown>): Promise<string> => new SignJWT(claims).setProtectedHeader({ alg: 'HS256' }).sign(new Uint8Array(32));

describe('the ended sign-ins of an account', () => {
  it('one the coordinator knows of is not owed again, one still owed becomes known', async () => {
    const store = await newStore();
    await store.putEnd(SUB_A, { authTime: 20, owed: true });
    await store.putEnd(SUB_A, { authTime: 10, owed: false });
    await store.putEnd(SUB_A, { authTime: 10, owed: true });
    expect(await store.getEnds(SUB_A)).toEqual([{ authTime: 10, owed: false }, { authTime: 20, owed: true }]);
    await store.putEnd(SUB_A, { authTime: 20, owed: false });
    expect((await store.getEnds(SUB_A)).filter((e) => e.owed)).toEqual([]);
    expect(await store.getEnds(SUB_B)).toEqual([]);
  });

  it('keeps the newest 20 it told, and every one it still owes', async () => {
    const store = await newStore();
    await store.putEnd(SUB_A, { authTime: 1, owed: true });
    for (let at = 2; at <= 30; at++) await store.putEnd(SUB_A, { authTime: at, owed: false });
    const ends = await store.getEnds(SUB_A);
    expect(ends.filter((e) => e.owed)).toEqual([{ authTime: 1, owed: true }]);
    expect(ends.filter((e) => !e.owed).map((e) => e.authTime)).toEqual(Array.from({ length: 20 }, (_, i) => i + 11));
  });

  it('asks for a full sign-in from a sign-out to the next sign-in of anybody, whatever is still owed', async () => {
    const store = await newStore();
    const full = async (): Promise<boolean> => (await store.beforeSignIn()).full;
    const as = (sub: string, more = {}): Promise<void> => store.signInAs({ sub, accessToken: 'a', expiresAt: 0, scope: '', ...more });
    expect(await full()).toBe(false);
    await store.putEnd(SUB_A, { authTime: 1, owed: true });
    expect(await full()).toBe(false);
    await as(SUB_A);
    await store.takeSignedIn(1_000, () => 2);
    expect(await full()).toBe(true);
    await as(SUB_B);
    expect(await full()).toBe(false);
    expect((await store.getEnds(SUB_A)).map((e) => e.owed)).toEqual([true, true]);
    // a sign-in that names no time is signed out all the same
    await store.takeSignedIn(1_000, () => undefined);
    expect(await full()).toBe(true);
    expect(await store.getEnds(SUB_B)).toEqual([]);
    await as(SUB_B, { reauth: true, full: true });
    expect(await full()).toBe(true);
    await store.dropEnd(SUB_A, 2);
    expect(await store.getEnds(SUB_A)).toEqual([{ authTime: 1, owed: true }]);
  });

  it('a late note of a sign-out asks nothing of the person signed in by then', async () => {
    const store = await newStore();
    await store.noteSignOut(SUB_A, 1);
    expect((await store.beforeSignIn()).full).toBe(true);
    await store.signInAs({ sub: SUB_B, accessToken: 'a', expiresAt: 0, scope: '' });
    await store.noteSignOut(SUB_A, 2);
    expect((await store.beforeSignIn()).full).toBe(false);
    expect((await store.getEnds(SUB_A)).map((e) => e.authTime)).toEqual([1, 2]);
  });

  it('knows the latest ended sign-in of anybody, and whether the key that counts is live', async () => {
    const store = await newStore();
    expect(await store.beforeSignIn()).toEqual({ full: false, lastEnded: undefined, liveKey: false });
    await store.putEnd(SUB_A, { authTime: 7, owed: false });
    await store.putEnd(SUB_B, { authTime: 9, owed: false });
    const key = { ...(await generateDeviceKey(SUB_A, 0)) };
    await store.putDeviceKey(key);
    expect(await store.beforeSignIn()).toEqual({ full: false, lastEnded: 9, liveKey: false });
    await store.putDeviceKey({ ...key, deviceId: 'd' });
    expect((await store.beforeSignIn()).liveKey).toBe(true);
    // somebody else is signed in: their key counts, not A's
    await store.signInAs({ sub: SUB_B, accessToken: 'a', expiresAt: 0, scope: '' });
    expect((await store.beforeSignIn()).liveKey).toBe(false);
  });
});

it('fullSignInMaxAge stays under the age of the sign-in to be replaced, from 10 to 60 seconds; an age that cannot be is none', () => {
  expect([undefined, 3_600, 62, 61, 20, 12, 11, 3, 0, -40].map((age) => fullSignInMaxAge(age))).toEqual([60, 60, 60, 59, 18, 10, 10, 10, 10, 60]);
});

describe('signInClaims', () => {
  it('reads the access token, else the ID token', async () => {
    const [access, id] = [await jwt({ auth_time: 5, signin_ok: false }), await jwt({ auth_time: 6, signin_ok: true })];
    expect(signInClaims({ accessToken: access, idToken: id })).toEqual({ authTime: 5, ended: true });
    expect(signInClaims({ accessToken: 'opaque', idToken: id })).toEqual({ authTime: 6, ended: false });
    expect(signInClaims({ accessToken: await jwt({}), idToken: id })).toEqual({ authTime: 6, ended: false });
  });

  it('calls nothing ended that does not say so, and takes only whole seconds for a time', async () => {
    expect(signInClaims({ idToken: await jwt({ auth_time: 5 }) })).toEqual({ authTime: 5, ended: false });
    expect(signInClaims({ idToken: await jwt({ auth_time: 5, signin_ok: 'false' }) })).toEqual({ authTime: 5, ended: false });
    for (const auth_time of [1.5, '5', null]) expect(signInClaims({ idToken: await jwt({ auth_time, signin_ok: false }) })).toEqual({ ended: false });
    expect(signInClaims({})).toEqual({ ended: false });
  });
});
