// ADD-SEARCH U1: what the one search field's text asks for, in priority order. A pure function,
// table-tested on classifyQuery.vectors.json (shared, so a later server-side copy cannot drift).
//   barcode  8/12/13/14 digits (spaces and dashes allowed) with a valid GS1 check digit:
//            CatalogService.GetProducts{gtin14}. A bad check digit falls through to text.
//   mfc      an MFC item URL (any subdomain; http, https or no scheme) or "mfc:<id>", "mfc <id>",
//            "#<id>": GetProducts{source_item{site:"mfc"}}. A bare number is never an MFC id.
//   url      any other http(s) URL, or a "www." one with no scheme. It is PARSED, never fetched, by
//            anything (hands-off; no SSRF). A dotted name with a slash ("S.H.Figuarts/Goku") is text.
//   text     the rest, in the spine's form (catalogQuery): SearchProducts.
// Scale, year and kind words stay inside the text until the contract carries filters (U4).
import { catalogQuery, CATALOG_QUERY_MAX } from '../hooks/catalogSearch';

export type Intent =
  | { kind: 'barcode'; gtin14: string }
  | { kind: 'mfc'; nativeId: string }
  | { kind: 'url'; url: string }
  | { kind: 'text'; query: string };

/** The site key the spine and the import use for MFC (fc-coordinator src/import/resolve.ts). */
export const MFC_SITE = 'mfc';

const GTIN_LENGTHS = new Set([8, 12, 13, 14]);
const EDGE_SPACE = /^\p{White_Space}+|\p{White_Space}+$/gu;
const MFC_ID = /^(?:mfc\s*[:#]?\s*|#)(\d{1,10})$/i;
const MFC_HOST = 'myfigurecollection.net';
const MFC_ITEM_PATH = /^\/item\/(\d{1,10})\/?$/;
const HAS_SCHEME = /^https?:\/\//i;
/**
 * A link with no scheme: one that starts "www.", or an MFC host and a path. Any other dotted word with a slash is a name
 * ("S.H.Figuarts/Goku", "pop.up.parade/miku"), never a link.
 */
const BARE_LINK = /^(?:www\.[^/]+|(?:[a-z0-9-]+\.)*myfigurecollection\.net\.?)\//i;

/** A GTIN-8, UPC-A (12), JAN/EAN-13 or GTIN-14, zero-padded to 14 digits; null for anything else. */
export function toGtin14(input: string): string | null {
  const digits = input.replace(/[\s-]/g, '');
  if (!/^\d+$/.test(digits) || !GTIN_LENGTHS.has(digits.length)) return null;
  return digits.padStart(14, '0');
}

/** GS1 mod-10 over a GTIN-14 (mirror of the spine's classifyGs1 checksum). */
function checkDigitOk(d14: string): boolean {
  let sum = 0;
  for (let i = d14.length - 2, w = 3; i >= 0; i--, w = 4 - w) sum += (d14.charCodeAt(i) - 48) * w;
  return (10 - (sum % 10)) % 10 === d14.charCodeAt(d14.length - 1) - 48;
}

/** A barcode the spine could hold: valid check digit, not a one-digit placeholder (spine rule C1). */
function barcode(text: string): string | null {
  const d14 = toGtin14(text);
  if (d14 === null || /^(\d)\1{12}$/.test(d14.slice(1))) return null;
  return checkDigitOk(d14) ? d14 : null;
}

function asUrl(text: string): URL | null {
  if (/\s/u.test(text)) return null;
  const href = HAS_SCHEME.test(text) ? text : BARE_LINK.test(text) ? `https://${text}` : null;
  if (href === null) return null;
  try {
    return new URL(href);
  } catch {
    return null;
  }
}

/** N1: the spine holds MFC ids without leading zeros ("01144" is 1144; a lone "0" stays). */
const mfcId = (digits: string): string => digits.replace(/^0+(?=\d)/, '');

function mfcItem(url: URL): string | null {
  // N2: a fully qualified host may end in a dot ("myfigurecollection.net.").
  const host = url.hostname.replace(/\.$/, '');
  if (host !== MFC_HOST && !host.endsWith(`.${MFC_HOST}`)) return null;
  const id = MFC_ITEM_PATH.exec(url.pathname)?.[1];
  return id === undefined ? null : mfcId(id);
}

export function classifyQuery(input: string): Intent[] {
  const text = input.normalize('NFKC').replace(EDGE_SPACE, '');
  if ([...text].length > CATALOG_QUERY_MAX) return [];
  const gtin14 = barcode(text);
  if (gtin14 !== null) return [{ kind: 'barcode', gtin14 }];
  const id = MFC_ID.exec(text)?.[1];
  if (id !== undefined) return [{ kind: 'mfc', nativeId: mfcId(id) }];
  const url = asUrl(text);
  if (url !== null) {
    const item = mfcItem(url);
    return [item === null ? { kind: 'url', url: url.href } : { kind: 'mfc', nativeId: item }];
  }
  const query = catalogQuery(text);
  return query === null ? [] : [{ kind: 'text', query }];
}
