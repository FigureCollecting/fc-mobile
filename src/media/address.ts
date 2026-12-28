// ADDR-1: the ONE public image address. Every derivative and mask a client is sent lives at
// <MEDIA_PUBLIC_BASE_URL>/<64 lowercase hex> (the hex is the SHA-256 of the bytes), on its own
// origin and the same in every phase, because a ProductImage.url is cached forever and replayed
// offline (fc-infra nodes/fc-app-01/edge/README.md "The public image address"). The coordinator
// sends only urls of this form; this check keeps anything else out of the caches.

export const DEFAULT_MEDIA_PUBLIC_BASE_URL = 'https://images.figurecollecting.com/d';

/** The build's address (VITE_MEDIA_PUBLIC_BASE_URL), trimmed, else the production one. */
export function resolveMediaBase(raw: string | undefined): string {
  const value = (raw ?? '').trim().replace(/\/+$/, '');
  return value === '' ? DEFAULT_MEDIA_PUBLIC_BASE_URL : value;
}

export const MEDIA_PUBLIC_BASE_URL = resolveMediaBase(import.meta.env.VITE_MEDIA_PUBLIC_BASE_URL as string | undefined);
export const MEDIA_ORIGIN = new URL(MEDIA_PUBLIC_BASE_URL).origin;

const HEX64 = /^[0-9a-f]{64}$/;
/** IMG-S1-D: the names of a picture's smaller copies, each its long edge in px: `<the picture's address>/<name>`. */
export const PICTURE_SIZES = [128, 256, 512, 1024, 2048] as const;
const SIZE_NAME = new RegExp(`/(?:${PICTURE_SIZES.join('|')})$`);

/** Exactly <base>/<64 lowercase hex>: no other path, no query, no fragment. */
export function isMediaUrl(url: string | URL, base: string = MEDIA_PUBLIC_BASE_URL): boolean {
  const text = typeof url === 'string' ? url : url.href;
  const prefix = `${base}/`;
  return text.startsWith(prefix) && HEX64.test(text.slice(prefix.length));
}

/** Exactly a photo's or a mask's address with one of PICTURE_SIZES behind it. Never a photo: isMediaUrl refuses it, so no list, choice or kept record names one. */
export function isSizeUrl(url: string | URL, base: string = MEDIA_PUBLIC_BASE_URL): boolean {
  const text = typeof url === 'string' ? url : url.href;
  return SIZE_NAME.test(text) && isMediaUrl(text.replace(SIZE_NAME, ''), base);
}

/** The picture an address is of: a size's photo or mask; any other address is its own. */
export function photoOf(address: string): string {
  return isSizeUrl(address) ? address.replace(SIZE_NAME, '') : address;
}
