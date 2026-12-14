// ADD-SEARCH U2: a figure the catalogue has no product for, created by its owner (sync.proto rule 6
// LABELS and REFERENCES, fc-api-contract 0.10.0). Its head and its copy are minted here: UUIDv5s under
// the user's own namespace, named by the form that made them, so a second submit of one form names the
// same head and copy, and every other form a new figure. A version-5 uuid is never a spine product id
// (those are gen_random_uuid, version 4). Links are kept as written, NEVER fetched.
import type { FigureLabel } from '../local/figures';

/** The root namespace of every created entry's ids (a fixed random v4, minted for ADD-SEARCH U2). */
export const LABEL_ROOT_NS = '08f61ed1-a7dc-4403-a929-21a9b343bbe2';

/** The contract's bounds, in Unicode code points (uf-label, uf-refs and uf-note schemas). */
export const ENTRY_LIMITS = { name: 200, maker: 100, series: 100, scale: 20, edition: 100, links: 10, url: 2000, note: 10_000 } as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EDGE_SPACE = /^\p{White_Space}+|\p{White_Space}+$/gu;
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
/** uf-refs.schema.json's url pattern: RFC 3986 characters only. */
const URL_RE = /^https?:\/\/[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]+$/;
const UNSAFE = /[^A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]/g;

const hex = (bytes: Uint8Array): string => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

/** RFC 9562 UUIDv5: SHA-1 of the namespace's bytes and the name's UTF-8, version 5, RFC variant. */
export async function uuidV5(namespace: string, name: string): Promise<string> {
  if (!UUID.test(namespace)) throw new TypeError(`not a lowercase dashed uuid: ${JSON.stringify(namespace)}`);
  const ns = Uint8Array.from(namespace.replaceAll('-', '').match(/../g)!.map((b) => parseInt(b, 16)));
  const text = new TextEncoder().encode(name);
  const input = new Uint8Array(ns.length + text.length);
  input.set(ns);
  input.set(text, ns.length);
  const b = new Uint8Array(await crypto.subtle.digest('SHA-1', input)).slice(0, 16);
  b[6] = (b[6]! & 0x0f) | 0x50;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = hex(b);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const userNs = (sub: string): Promise<string> => uuidV5(LABEL_ROOT_NS, `user:${sub}`);

/**
 * The head one create form makes: a new figure per form, whatever its name (CHAL1 B1: two figures named
 * alike are two figures; adding a copy of one already held is the duplicate guard's job), and the same
 * head however often that form is submitted.
 */
export async function entryHeadId(sub: string, draftId: string): Promise<string> {
  return uuidV5(await userNs(sub), `head:${draftId}`);
}

/** The copy one create form makes: the same however often that form is submitted. */
export async function entryCopyId(sub: string, draftId: string): Promise<string> {
  return uuidV5(await userNs(sub), `copy:${draftId}`);
}

/** A typed web link in the contract's characters, any length; null when it is no http(s) link. */
function webLink(input: string): string | null {
  const text = input.replace(EDGE_SPACE, '');
  if (text === '') return null;
  let url: URL;
  try {
    url = new URL(HAS_SCHEME.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  // N3: a user name or password in a link is never stored or synced.
  url.username = '';
  url.password = '';
  // The URL standard leaves a few ASCII characters (| ^ ` { in a query) as typed: encode them too.
  const href = url.href.replace(UNSAFE, (c) => encodeURIComponent(c));
  return URL_RE.test(href) ? href : null;
}

/** A typed link as the contract stores it (http or https, RFC 3986 characters, at most 2000), or null. */
export function linkUrl(input: string): string | null {
  const href = webLink(input);
  return href !== null && href.length <= ENTRY_LIMITS.url ? href : null;
}

// S1: what shows as nothing. White space, Unicode's default-ignorable code points (ZWSP, joiners, BOM,
// soft hyphen, bidi controls, the Hangul fillers), controls (NUL), lone surrogates and marks with no base,
// plus U+2800 BRAILLE PATTERN BLANK, the one blank Unicode files as a symbol.
const INVISIBLE = /[\p{White_Space}\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cs}\p{M}⠀]/gu;

/** The name has at least one character that shows. */
const visible = (name: string): boolean => name.replace(INVISIBLE, '') !== '';

export interface EntryDraft {
  name: string;
  maker?: string;
  series?: string;
  scale?: string;
  edition?: string;
  links?: readonly string[];
  note?: string;
}

export interface Entry {
  label: FigureLabel;
  links: { url: string }[];
  note?: string;
}

export interface EntryProblem {
  field: keyof EntryDraft;
  index?: number;
  message: string;
}

const points = (s: string): number => [...s].length;
const LABEL_FIELDS = ['maker', 'series', 'scale', 'edition'] as const;

/** The draft as the contract carries it, or what stops it: nothing over a limit is ever sent. */
export function checkEntry(draft: EntryDraft): { entry?: Entry; problems: EntryProblem[] } {
  const problems: EntryProblem[] = [];
  const name = draft.name.replace(EDGE_SPACE, '');
  if (!visible(name)) problems.push({ field: 'name', message: 'Give the figure a name.' });
  else if (points(name) > ENTRY_LIMITS.name) problems.push({ field: 'name', message: `At most ${ENTRY_LIMITS.name} characters.` });
  const label: FigureLabel = { name };
  for (const field of LABEL_FIELDS) {
    const value = (draft[field] ?? '').replace(EDGE_SPACE, '');
    if (value === '') continue;
    if (points(value) > ENTRY_LIMITS[field]) problems.push({ field, message: `At most ${ENTRY_LIMITS[field]} characters.` });
    label[field] = value;
  }
  const note = (draft.note ?? '').replace(EDGE_SPACE, '');
  if (points(note) > ENTRY_LIMITS.note) problems.push({ field: 'note', message: `At most ${ENTRY_LIMITS.note} characters.` });
  const links: { url: string }[] = [];
  (draft.links ?? []).forEach((typed, index) => {
    if (typed.replace(EDGE_SPACE, '') === '') return;
    const url = webLink(typed);
    if (url === null) problems.push({ field: 'links', index, message: 'Only a web link (http or https).' });
    else if (url.length > ENTRY_LIMITS.url) problems.push({ field: 'links', index, message: `At most ${ENTRY_LIMITS.url} characters.` });
    else if (!links.some((l) => l.url === url)) links.push({ url });
  });
  if (links.length > ENTRY_LIMITS.links) problems.push({ field: 'links', message: `At most ${ENTRY_LIMITS.links} links.` });
  if (problems.length > 0) return { problems };
  return { entry: { label, links, ...(note !== '' && { note }) }, problems };
}
