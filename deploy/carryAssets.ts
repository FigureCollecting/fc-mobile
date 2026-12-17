// VERSION-SKEW: the web image also serves the /assets files of the previous builds, so a page still on build N keeps
// loading N's hashed lazy chunks after N+1 is deployed (a 404 there replaced the whole app with the error screen).
// Run by the Dockerfile's carry stage AFTER vite build, so the carried files are only served: they never enter this
// build's sw.js precache manifest or index.html. The previous image is mounted at prevRoot (empty when there is none);
// its asset-history.tsv names the build each of its files belongs to, newest build first, and this build writes its
// own: its files first, then the kept builds' lines. Plain node (type stripping), no dependencies.
import { copyFileSync, existsSync, lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Paths inside an image root. The history sits outside the web root, so nginx never serves it. */
export const PREV_ASSETS = 'usr/share/nginx/html/assets';
export const HISTORY = 'usr/share/nginx/asset-history.tsv';

/** A previous image that predates the history: all its assets count as one build. */
const UNLISTED = 'unlisted';
const PLAIN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export interface CarryOptions {
  /** The previous image's root filesystem (an empty directory when there is no previous image). */
  prevRoot: string;
  /** This build's output (vite's dist); carried files are copied into dist/assets. */
  dist: string;
  buildId: string;
  /** How many previous builds to keep serving; 0 drops all old files (the switch for a security fix). */
  keepBuilds: number;
  /** Where to write this build's history. */
  historyOut: string;
}

export interface CarryResult {
  source: 'off' | 'none' | 'unlisted' | 'history';
  carried: string[];
  bytes: number;
  builds: string[];
  dropped: string[];
}

/** Regular files only, never followed through a link: a link in the previous image would resolve inside the carry stage. */
function files(dir: string): string[] {
  return readdirSync(dir)
    .map((name) => {
      if (!lstatSync(path.join(dir, name)).isFile()) throw new Error(`${path.join(dir, name)} is not a file`);
      return name;
    })
    .sort();
}

/** A name nginx should serve from /assets: plain, no dotfile, never a source map. */
function checkServable(name: string): void {
  if (!PLAIN_NAME.test(name) || name.endsWith('.map')) throw new Error(`${JSON.stringify(name)} is not a name the web image serves`);
}

/** The previous image's builds, newest first: [build id, its files]. */
function previousBuilds(prevRoot: string, prevAssets: string): Map<string, string[]> {
  const builds = new Map<string, string[]>();
  const historyFile = path.join(prevRoot, HISTORY);
  if (!existsSync(historyFile)) {
    builds.set(UNLISTED, files(prevAssets));
    return builds;
  }
  for (const line of readFileSync(historyFile, 'utf8').split('\n')) {
    if (line === '' || line.startsWith('#')) continue;
    const cols = line.split('\t');
    const [build, name] = cols;
    if (cols.length !== 2 || !build || !name || !PLAIN_NAME.test(name)) throw new Error(`bad history line: ${JSON.stringify(line)}`);
    builds.set(build, [...(builds.get(build) ?? []), name]);
  }
  return builds;
}

export function carryAssets(o: CarryOptions): CarryResult {
  if (!Number.isInteger(o.keepBuilds) || o.keepBuilds < 0) throw new Error(`keepBuilds must be a whole number >= 0, got ${o.keepBuilds}`);
  if (o.buildId === '' || /\s/.test(o.buildId)) throw new Error(`bad build id: ${JSON.stringify(o.buildId)}`);
  const ownDir = path.join(o.dist, 'assets');
  const own = files(ownDir);
  const ownSet = new Set(own);
  const lines: string[][] = own.map((f) => [o.buildId, f]);
  const result: CarryResult = { source: 'none', carried: [], bytes: 0, builds: [], dropped: [] };

  const prevAssets = path.join(o.prevRoot, PREV_ASSETS);
  if (o.keepBuilds === 0) {
    // The switch reads nothing of the previous image, so it also gets a build past a broken one.
    result.source = 'off';
  } else if (existsSync(prevAssets)) {
    const builds = previousBuilds(o.prevRoot, prevAssets);
    result.source = builds.has(UNLISTED) ? 'unlisted' : 'history';
    builds.delete(o.buildId);
    const carried = new Set<string>();
    for (const [build, names] of builds) {
      if (result.builds.length >= o.keepBuilds) {
        result.dropped.push(build);
        continue;
      }
      result.builds.push(build);
      for (const name of names) {
        checkServable(name);
        const from = path.join(prevAssets, name);
        const stat = lstatSync(from, { throwIfNoEntry: false });
        if (stat === undefined) throw new Error(`the previous image's history lists ${name} (${build}), but it has no such file`);
        if (!stat.isFile()) throw new Error(`${from} is not a file`);
        lines.push([build, name]);
        if (ownSet.has(name)) {
          if (!readFileSync(from).equals(readFileSync(path.join(ownDir, name)))) {
            throw new Error(`${name}: the previous build's file and this build's differ under the same name`);
          }
          continue;
        }
        if (carried.has(name)) continue;
        carried.add(name);
        copyFileSync(from, path.join(ownDir, name));
        result.bytes += stat.size;
      }
    }
    result.carried = [...carried].sort();
  }
  writeFileSync(o.historyOut, `# fc-mobile-web /assets per build, newest first (deploy/carryAssets.ts)\n${lines.map((l) => l.join('\t')).join('\n')}\n`);
  return result;
}

/** node deploy/carryAssets.ts <prevRoot> <dist> <buildId> <keepBuilds> <historyOut> */
export function main(argv: string[], log: (line: string) => void): number {
  try {
    if (argv.length !== 5) throw new Error('usage: carryAssets.ts <prevRoot> <dist> <buildId> <keepBuilds> <historyOut>');
    const [prevRoot, dist, buildId, keep, historyOut] = argv as [string, string, string, string, string];
    const r = carryAssets({ prevRoot, dist, buildId, keepBuilds: /^\d+$/.test(keep) ? Number(keep) : Number.NaN, historyOut });
    log(
      r.source === 'off'
        ? 'carry-assets: FC_CARRY_BUILDS=0: the previous image is not read; carried nothing'
        : r.source === 'none'
        ? 'carry-assets: no previous image: carried nothing'
        : `carry-assets: carried ${r.carried.length} file(s), ${r.bytes} bytes, from ${r.builds.length} build(s): ${r.builds.join(' ')}; dropped ${r.dropped.length}`,
    );
    return 0;
  } catch (e) {
    log(`carry-assets: ${(e as Error).message}`);
    log('usage: carryAssets.ts <prevRoot> <dist> <buildId> <keepBuilds> <historyOut>');
    return 1;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(main(process.argv.slice(2), (l) => console.log(l)));
