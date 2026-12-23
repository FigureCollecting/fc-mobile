// The shipped CSP and the build's default IdP live in two files; this ties them,
// so moving the IdP without the CSP (or the reverse) fails here, not on a phone.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { NGINX_CONF, parseCsp, readNginxHeaders } from '../../../deploy/securityHeaders';
import { configuredOidc, DEFAULT_IDP_ORIGIN, oidcConfig, PREVIOUS_IDP_ORIGIN } from '../config';
import { signOutUrl } from '../oidc';

describe('the shipped CSP and the default IdP', () => {
  const csp = parseCsp(readNginxHeaders(readFileSync(NGINX_CONF, 'utf8'))['Content-Security-Policy'] as string);

  it("lets the page call the default IdP's token endpoint", () => {
    // The page fetches only the token endpoint; authorize and end-session are navigations.
    expect(csp['connect-src']).toContain(new URL(oidcConfig(DEFAULT_IDP_ORIGIN).tokenEndpoint).origin);
  });

  it('still lets an app from before the move call the previous host', () => {
    expect(csp['connect-src']).toContain(PREVIOUS_IDP_ORIGIN);
  });

  it('lets the sign-out leave through the cancel address: a top-level navigation on the IdP origin no directive limits', () => {
    const leave = new URL(signOutUrl(oidcConfig(DEFAULT_IDP_ORIGIN), { postLogoutRedirectUri: 'https://app.test/' })!);
    expect(leave.origin).toBe(new URL(DEFAULT_IDP_ORIGIN).origin);
    expect(leave.pathname).toBe('/flows/-/cancel/');
    // navigate-to never shipped in browsers and is not set; form-action limits form posts only, and the sign-out
    // assigns the address, it posts no form; frame-src is for frames, the sign-out is the top-level page
    expect(Object.keys(csp)).not.toContain('navigate-to');
    expect(csp['form-action']).toEqual(["'self'"]);
    expect(csp['frame-src']).toEqual(["'none'"]);
  });

  it('is the IdP a build without VITE_OIDC_ORIGIN uses', () => {
    expect(configuredOidc({})).toEqual(oidcConfig(DEFAULT_IDP_ORIGIN));
    expect(new URL(configuredOidc({}).tokenEndpoint).origin).toBe(new URL(DEFAULT_IDP_ORIGIN).origin);
  });
});
