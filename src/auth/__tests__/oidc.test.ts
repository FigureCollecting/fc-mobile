import { beforeAll, describe, expect, it } from 'vitest';
import { SignJWT, generateKeyPair } from 'jose';
import {
  authorizeUrl,
  endSessionUrl,
  exchangeCode,
  IdTokenError,
  idTokenClaims,
  refreshGrant,
  sameIdentity,
  signOutUrl,
  TokenError,
} from '../oidc';
import { NetworkError } from '../errors';
import { oidcConfig } from '../config';
import { FakeIdp, FakeNet, IDP_ORIGIN, SUB_A, SUB_B, T0 } from './fakes';

const cfg = oidcConfig(IDP_ORIGIN);

describe('authorize URL', () => {
  it('asks for a code with PKCE S256, the full scope, state and nonce', () => {
    const url = new URL(
      authorizeUrl(cfg, {
        redirectUri: 'https://app.test/callback',
        state: 'st',
        challenge: 'ch',
        nonce: 'no',
      }),
    );
    expect(`${url.origin}${url.pathname}`).toBe(cfg.authorizationEndpoint);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: 'code',
      client_id: 'fc-coordinator',
      redirect_uri: 'https://app.test/callback',
      scope: 'openid profile email offline_access',
      state: 'st',
      nonce: 'no',
      code_challenge: 'ch',
      code_challenge_method: 'S256',
    });
    const hinted = new URL(
      authorizeUrl(cfg, { redirectUri: 'https://app.test/callback', state: 's', challenge: 'c', nonce: 'n', loginHint: 'b@x' }),
    );
    expect(hinted.searchParams.get('login_hint')).toBe('b@x');
  });
});

describe('end-session URL', () => {
  it('names the registered post-logout URI exactly, with the id_token hint when there is one', () => {
    const url = new URL(endSessionUrl(cfg, { postLogoutRedirectUri: 'https://app.test/', idTokenHint: 'idt' }));
    expect(`${url.origin}${url.pathname}`).toBe(cfg.endSessionEndpoint);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'fc-coordinator',
      post_logout_redirect_uri: 'https://app.test/',
      id_token_hint: 'idt',
    });
  });

  it('without a hint names no return address: the sign-in server answers one with an error page', () => {
    const url = new URL(endSessionUrl(cfg, { postLogoutRedirectUri: 'https://app.test/' }));
    expect(Object.fromEntries(url.searchParams)).toEqual({ client_id: 'fc-coordinator' });
  });
});

describe('sign-out address: the cancel address first, then the end-session', () => {
  const APP = 'https://app.test/';
  /** The end-session path and query endSessionUrl names, byte for byte. */
  const endPathAndQuery = (c: typeof cfg, p: Parameters<typeof endSessionUrl>[1]): string => {
    const end = new URL(endSessionUrl(c, p));
    return `${end.pathname}${end.search}`;
  };
  /** What a server's query parser hands its view: next, decoded once. */
  const parsed = (href: string) => {
    const u = new URL(href);
    return { origin: u.origin, path: u.pathname, keys: [...u.searchParams.keys()], next: u.searchParams.get('next'), hash: u.hash };
  };
  const token = (bytes: number): string => {
    const alphabet = 'abcXYZ019.-_';
    let out = '';
    for (let i = 0; out.length < bytes; i += 1) out += alphabet[(i * 7) % alphabet.length];
    return out;
  };

  it('is exactly <issuer origin>/flows/-/cancel/?next=<end-session path and query, encoded once>', () => {
    expect(signOutUrl(cfg, { postLogoutRedirectUri: APP, idTokenHint: 'a.b-c_d' })).toBe(
      'https://idp.test/flows/-/cancel/?next=%2Fapplication%2Fo%2Ffc-coordinator%2Fend-session%2F%3Fclient_id%3Dfc-coordinator' +
        '%26post_logout_redirect_uri%3Dhttps%253A%252F%252Fapp.test%252F%26id_token_hint%3Da.b-c_d',
    );
  });

  it.each<[string, { postLogoutRedirectUri: string; idTokenHint?: string }]>([
    ['a 1 KB id_token_hint', { postLogoutRedirectUri: APP, idTokenHint: token(1024) }],
    ['a 4 KB id_token_hint', { postLogoutRedirectUri: APP, idTokenHint: token(4096) }],
    ['a post-logout URI with its own query and percent signs', { postLogoutRedirectUri: 'https://app.test/?a=1&b=%25x+y', idTokenHint: 'h' }],
    ['no id_token_hint', { postLogoutRedirectUri: APP }],
  ])('decoded once, next gives back the end-session path and query byte for byte: %s', (_, p) => {
    const via = parsed(signOutUrl(cfg, p)!);
    expect(via).toEqual({ origin: IDP_ORIGIN, path: '/flows/-/cancel/', keys: ['next'], next: endPathAndQuery(cfg, p), hash: '' });
    // and the end-session it names carries every parameter unchanged
    const end = new URL(via.next!, IDP_ORIGIN);
    expect(`${end.origin}${end.pathname}`).toBe(cfg.endSessionEndpoint);
    expect(end.searchParams.get('post_logout_redirect_uri')).toBe(p.idTokenHint === undefined ? null : p.postLogoutRedirectUri);
    expect(end.searchParams.get('client_id')).toBe('fc-coordinator');
    expect(end.searchParams.get('id_token_hint')).toBe(p.idTokenHint ?? null);
  });

  it('next starts with one "/", never "//" or "/\\"', () => {
    const next = parsed(signOutUrl(cfg, { postLogoutRedirectUri: APP })!).next!;
    expect(next).toMatch(/^\/[^/\\]/);
  });

  it.each([
    'https://idp.test/\\evil.test/end-session/',
    'https://idp.test/\\\\evil.test/end-session/',
    'https://idp.test/a\\b/end-session/',
    'https://idp.test/application/o/fc-coordinator/end-session\\',
    'http://127.0.0.1:8481/\\x/end-session/',
  ])('reads every "\\" in the http(s) end-session endpoint %s as "/", so next never holds one', (endSessionEndpoint) => {
    expect(new URL(endSessionEndpoint).pathname).not.toContain('\\');
    const local = endSessionEndpoint.startsWith('http://') ? oidcConfig('http://127.0.0.1:8481') : cfg;
    const href = signOutUrl({ ...local, endSessionEndpoint }, { postLogoutRedirectUri: APP, idTokenHint: 'h' });
    if (href !== undefined) expect(parsed(href).next).not.toContain('\\');
    else expect(new URL(endSessionEndpoint).pathname).toMatch(/^\/\//);
  });

  it('keeps the loopback http stand-in of the local stack, on its own origin', () => {
    const local = oidcConfig('http://127.0.0.1:8481');
    expect(parsed(signOutUrl(local, { postLogoutRedirectUri: APP })!).origin).toBe('http://127.0.0.1:8481');
    expect(parsed(signOutUrl(oidcConfig('http://localhost:8481'), { postLogoutRedirectUri: APP })!).origin).toBe(
      'http://localhost:8481',
    );
  });

  it.each([
    ['not https', 'http://idp.test/application/o/fc-coordinator/end-session/'],
    ['with credentials', 'https://user:pw@idp.test/application/o/fc-coordinator/end-session/'],
    ['with a user name only', 'https://user@idp.test/application/o/fc-coordinator/end-session/'],
    ['on another origin than the issuer', 'https://other.test/application/o/fc-coordinator/end-session/'],
    ['on another port than the issuer', 'https://idp.test:8443/application/o/fc-coordinator/end-session/'],
    ['with a path that starts "//"', 'https://idp.test//evil.test/end-session/'],
    ['with a path written "/\\", which the URL parser reads as "//"', 'https://idp.test/\\evil.test/end-session/'],
    ['not a URL', 'not a url'],
  ])('names no address for an end-session endpoint %s', (_, endSessionEndpoint) => {
    expect(signOutUrl({ ...cfg, endSessionEndpoint }, { postLogoutRedirectUri: APP, idTokenHint: 'h' })).toBeUndefined();
  });

  it('names no address for a plain http sign-in server off this machine, though issuer and endpoint agree', () => {
    expect(signOutUrl(oidcConfig('http://idp.test'), { postLogoutRedirectUri: APP })).toBeUndefined();
    expect(signOutUrl(oidcConfig('http://localhost.idp.test'), { postLogoutRedirectUri: APP })).toBeUndefined();
  });

  it('names no address when the issuer is not a URL', () => {
    expect(signOutUrl({ ...cfg, issuer: 'nope' }, { postLogoutRedirectUri: APP })).toBeUndefined();
  });
});

describe('token endpoint', () => {
  let idp: FakeIdp;
  let net: FakeNet;

  beforeAll(async () => {
    idp = await FakeIdp.create();
    net = new FakeNet();
    net.route(IDP_ORIGIN, idp.handler);
  });

  const codeFor = async (verifier: string): Promise<string> => {
    const { sha256Base64url } = await import('../pkce');
    const cb = idp.authorize(
      authorizeUrl(cfg, { redirectUri: 'https://app.test/callback', state: 's', challenge: await sha256Base64url(verifier), nonce: 'n' }),
    );
    return new URL(cb).searchParams.get('code')!;
  };

  it('exchanges a code with its verifier, then refreshes with rotation', async () => {
    const verifier = 'v'.repeat(43);
    const tokens = await exchangeCode(cfg, net.fetch, {
      code: await codeFor(verifier),
      verifier,
      redirectUri: 'https://app.test/callback',
    });
    expect(tokens).toMatchObject({ token_type: 'Bearer', expires_in: 600 });
    expect(tokens.refresh_token).toMatch(/^rt-/);
    const next = await refreshGrant(cfg, net.fetch, tokens.refresh_token!);
    expect(next.refresh_token).not.toBe(tokens.refresh_token);
    const reuse = await refreshGrant(cfg, net.fetch, tokens.refresh_token!).catch((e: unknown) => e);
    expect(reuse).toBeInstanceOf(TokenError);
    expect(reuse).toMatchObject({ error: 'invalid_grant', status: 400 });
  });

  it('reports a wrong verifier as invalid_grant', async () => {
    const code = await codeFor('a'.repeat(43));
    await expect(
      exchangeCode(cfg, net.fetch, { code, verifier: 'b'.repeat(43), redirectUri: 'https://app.test/callback' }),
    ).rejects.toMatchObject({ error: 'invalid_grant' });
  });

  it('turns a dropped connection into a NetworkError and a 5xx into a TokenError', async () => {
    net.offline = true;
    await expect(refreshGrant(cfg, net.fetch, 'rt-x')).rejects.toBeInstanceOf(NetworkError);
    net.offline = false;
    idp.failNextWith = 503;
    await expect(refreshGrant(cfg, net.fetch, 'rt-x')).rejects.toMatchObject({ error: 'server_error', status: 503 });
  });

  it('treats a non-JSON or tokenless reply as a server error', async () => {
    const html = async (): Promise<Response> => new Response('<html>', { status: 502 });
    await expect(refreshGrant(cfg, html, 'rt-x')).rejects.toMatchObject({ error: 'server_error', status: 502 });
    const empty = async (): Promise<Response> => Response.json({}, { status: 200 });
    await expect(refreshGrant(cfg, empty, 'rt-x')).rejects.toMatchObject({ error: 'server_error', status: 200 });
  });
});

describe('ID token claims', () => {
  let sign: (claims: Record<string, unknown>) => Promise<string>;
  const nowSeconds = Math.floor(T0 / 1000);

  beforeAll(async () => {
    const { privateKey } = await generateKeyPair('RS256');
    sign = (claims) => new SignJWT(claims).setProtectedHeader({ alg: 'RS256' }).sign(privateKey);
  });

  const good = { iss: cfg.issuer, aud: 'fc-coordinator', sub: SUB_A, exp: nowSeconds + 600, iat: nowSeconds, nonce: 'n' };

  it('returns the subject of a token for this client and this login', async () => {
    expect(idTokenClaims(cfg, await sign(good), { nonce: 'n', nowSeconds }).sub).toBe(SUB_A);
    expect(idTokenClaims(cfg, await sign({ ...good, aud: ['other', 'fc-coordinator'] }), { nowSeconds }).sub).toBe(SUB_A);
  });

  it.each([
    ['issuer', { iss: 'https://evil.test/' }],
    ['audience', { aud: 'other' }],
    ['audience list', { aud: ['other'] }],
    ['expiry', { exp: nowSeconds - 301 }],
    ['nonce', { nonce: 'other' }],
    ['subject', { sub: '' }],
  ])('refuses a wrong %s', async (_name, patch) => {
    expect(() => idTokenClaims(cfg, '', { nowSeconds })).toThrow(IdTokenError);
    const token = await sign({ ...good, ...patch });
    expect(() => idTokenClaims(cfg, token, { nonce: 'n', nowSeconds })).toThrow(IdTokenError);
  });

  it('judges expiry only against a server-corrected clock, but always wants one', async () => {
    const stale = await sign({ ...good, exp: nowSeconds - 3600 });
    expect(idTokenClaims(cfg, stale, { nonce: 'n' }).sub).toBe(SUB_A);
    expect(() => idTokenClaims(cfg, stale, { nonce: 'n', nowSeconds })).toThrow(IdTokenError);
    const { exp: _exp, ...noExp } = good;
    const unbounded = await sign(noExp);
    expect(() => idTokenClaims(cfg, unbounded, { nonce: 'n' })).toThrow(IdTokenError);
  });

  it('checks only who a token names, never its expiry, for sameIdentity', async () => {
    expect(sameIdentity(cfg, await sign({ ...good, exp: nowSeconds - 3600 }), SUB_A)).toBe(true);
    expect(sameIdentity(cfg, await sign(good), SUB_B)).toBe(false);
    expect(sameIdentity(cfg, await sign({ ...good, iss: 'https://evil.test/' }), SUB_A)).toBe(false);
    expect(sameIdentity(cfg, await sign({ ...good, aud: 'other' }), SUB_A)).toBe(false);
    expect(sameIdentity(cfg, 'not-a-jwt', SUB_A)).toBe(false);
  });

  it('tolerates a device clock within five minutes of the IdP', async () => {
    expect(idTokenClaims(cfg, await sign({ ...good, exp: nowSeconds - 299 }), { nowSeconds }).sub).toBe(SUB_A);
  });
});
