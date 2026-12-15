// LGMOB-2: which script files are the app's own chunks, loaded by this page from its own origin (report.proto SHAPE
// LIMITS: a frame's asset only from the client's own emitted files). Light on purpose: capture reads it at the moment
// of a failure, from the boot chunk; the stack parsing that uses it is a lazy chunk (build.ts).

/** The bundler's emitted chunk name (report.proto frames.asset). */
export const ASSET = /^assets\/[A-Za-z0-9_]{1,30}-[A-Za-z0-9_-]{8}\.js$/;

/** A URL of one of the app's own chunks, in its one canonical form (origin + path), or undefined for anything else. */
export function ownChunk(raw: string, origin: string): string | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (url.origin !== origin || url.search !== '' || url.hash !== '' || !/^https?:$/.test(url.protocol)) return undefined;
  return ASSET.test(url.pathname.slice(1)) ? `${url.origin}${url.pathname}` : undefined;
}

/**
 * The scripts this page loaded from its own origin: its script elements, its modulepreload links (Vite adds one for
 * every chunk of the module graph and of each dynamic import), and the resource entries the browser started from a
 * script or a link. Chromium labels a static module import "other" and WebKit "link" (P5); both are preloaded too.
 */
export function loadedScripts(doc: Document, perf: Performance | undefined, origin: string): Set<string> {
  const urls: string[] = [];
  for (const s of Array.from(doc.scripts)) if (s.src) urls.push(s.src);
  for (const l of Array.from(doc.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"]'))) if (l.href) urls.push(l.href);
  try {
    for (const e of perf?.getEntriesByType('resource') ?? []) {
      const t = (e as PerformanceResourceTiming).initiatorType;
      if (t === 'script' || t === 'link') urls.push(e.name);
    }
  } catch {
    // no resource timing: the elements alone
  }
  const out = new Set<string>();
  for (const u of urls) {
    const chunk = ownChunk(u, origin);
    if (chunk !== undefined) out.add(chunk);
  }
  return out;
}
