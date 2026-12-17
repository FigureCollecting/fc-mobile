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
    io.log(`::notice::carrying the assets of ${found.from} (${found.context.replace('fc-prev=docker-image://', '')})`);
  } else {
    io.log(`::warning::no previous published image found: the build carries no older assets (${found.notes.join('; ')})`);
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main({
    git: () => execFileSync('git', ['rev-list', '--first-parent', '--skip=1', `--max-count=${SEARCH}`, 'HEAD'], { encoding: 'utf8' }),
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
