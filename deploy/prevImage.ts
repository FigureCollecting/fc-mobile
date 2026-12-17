// VERSION-SKEW: which published image the publish job passes as fc-prev (Dockerfile), so the new image keeps serving
// the older builds' /assets. The nearest first-parent ancestor of HEAD that has an image (tag sha-<short>), pinned by the
// digest the registry gives for it now, and only if its revision label names that very commit. Nothing found is never an
// error: the context is empty and the build carries no older assets (a warning says so).
// Usage (web-image.yml): node deploy/prevImage.ts >> "$GITHUB_OUTPUT"   writes context=<build context or empty>, from=<tag>
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const REPO = 'ghcr.io/figurecollecting/fc-mobile-web';
/** How many first-parent ancestors to try (a commit whose publish failed has no image). */
export const SEARCH = 20;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const SHA = /^[0-9a-f]{40}$/;
/** First-parent ancestors of HEAD, HEAD left out: the commits whose images this one follows. */
export const REV_LIST: readonly string[] = ['rev-list', '--first-parent', '--skip=1', `--max-count=${SEARCH}`, 'HEAD'];

export function ancestors(cwd?: string): string {
  return execFileSync('git', REV_LIST, { encoding: 'utf8', cwd });
}

/** Default number of older builds an image keeps serving (Dockerfile ARG FC_CARRY_BUILDS). */
export const DEFAULT_KEEP = '20';

/**
 * The FC_CARRY_BUILDS repository variable as the build-arg the publish passes on: unset or empty = the default; a whole
 * number 0..999 as itself; anything else = 0 with a warning (a set variable means a change was wanted, and carrying
 * nothing is the safe side), so nothing but digits ever reaches build-args.
 */
export function carryBuilds(v: string | undefined): { keep: string; note?: string } {
  if (v === undefined || v === '') return { keep: DEFAULT_KEEP, note: undefined };
  if (/^\d{1,3}$/.test(v)) return { keep: String(Number(v)), note: undefined };
  return { keep: '0', note: 'the FC_CARRY_BUILDS variable is not a whole number 0..999: carrying nothing' };
}

export interface Inspected {
  digest: string;
  revision: string;
}

export interface Found {
  context: string;
  from?: string;
  notes: string[];
}

export function findPrevious(commits: string[], inspect: (ref: string) => Inspected | undefined): Found {
  const notes: string[] = [];
  for (const commit of commits) {
    const tag = `sha-${commit.slice(0, 7)}`;
    const image = inspect(`${REPO}:${tag}`);
    if (image === undefined) notes.push(`${tag}: no image`);
    else if (!SHA.test(image.revision)) notes.push(`${tag}: revision label is not a commit sha`);
    else if (image.revision !== commit) notes.push(`${tag}: revision label ${image.revision}, not ${commit}`);
    else if (!DIGEST.test(image.digest)) notes.push(`${tag}: bad digest ${image.digest}`);
    else return { context: `fc-prev=docker-image://${REPO}@${image.digest}`, from: tag, notes };
  }
  return { context: '', notes };
}

/** docker buildx imagetools inspect --format '{{json .}}' output: the index digest and the revision label. */
function parse(json: string): Inspected | undefined {
  try {
    const d = JSON.parse(json) as { manifest?: { digest?: unknown }; image?: { config?: { Labels?: Record<string, unknown> } } };
    const digest = d.manifest?.digest;
    const revision = d.image?.config?.Labels?.['org.opencontainers.image.revision'];
    return typeof digest === 'string' && typeof revision === 'string' ? { digest, revision } : undefined;
  } catch {
    return undefined;
  }
}

export interface Io {
  /** First-parent ancestors of HEAD, HEAD excluded, one full sha per line. */
  git: () => string;
  /** imagetools inspect JSON of a ref; throws when there is no such image. */
  inspect: (ref: string) => string;
  /** The FC_CARRY_BUILDS repository variable, as the step's env gives it (unset when the variable is not set). */
  keepVar?: string;
  out: (line: string) => void;
  log: (line: string) => void;
}

export function main(io: Io): void {
  let found: Found;
  try {
    const commits = io.git().split('\n').map((l) => l.trim()).filter((l) => l !== '');
    found = findPrevious(commits, (ref) => {
      try {
        return parse(io.inspect(ref));
      } catch {
        return undefined;
      }
    });
  } catch (e) {
    found = { context: '', notes: [(e as Error).message] };
  }
  io.out(`context=${found.context}`);
  if (found.from !== undefined) {
    io.out(`from=${found.from}`);
    const what = `carrying the assets of ${found.from} (${found.context.replace('fc-prev=docker-image://', '')})`;
    // Not the parent's image: the commits skipped are never carried by this image or any later one.
    io.log(found.notes.length === 0 ? `::notice::${what}` : `::warning::${what}, not of the parent: ${found.notes.join('; ')}`);
  } else {
    io.log(`::warning::no previous published image found: the build carries no older assets (${found.notes.join('; ')})`);
  }
  const keep = carryBuilds(io.keepVar);
  io.out(`keep=${keep.keep}`);
  if (keep.note !== undefined) io.log(`::warning::${keep.note}`);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main({
    git: () => ancestors(),
    keepVar: process.env['FC_CARRY_BUILDS'],
    inspect: (ref) =>
      execFileSync('docker', ['buildx', 'imagetools', 'inspect', ref, '--format', '{{json .}}'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 60_000,
      }),
    out: (l) => console.log(l),
    log: (l) => console.error(l),
  });
}
