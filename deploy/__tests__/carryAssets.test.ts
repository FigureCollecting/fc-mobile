import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { HISTORY, PREV_ASSETS, carryAssets, main } from '../carryAssets';

// VERSION-SKEW: the web image also serves the /assets files of the previous builds, so a page still on build N can
// load N's lazy chunks after N+1 is deployed. The files come from the previous image (mounted at prevRoot); its
// history (build id, file) says which build each file belongs to, newest first, and bounds how many builds are kept.
let root: string;
let prev: string;
let dist: string;
let historyOut: string;

const put = (dir: string, files: Record<string, string>) => {
  mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(files)) writeFileSync(path.join(dir, name), body);
};
const prevImage = (assets: Record<string, string>, history?: string[][]) => {
  put(path.join(prev, PREV_ASSETS), assets);
  if (history) writeFileSync(path.join(prev, HISTORY), `# comment\n${history.map((l) => l.join('\t')).join('\n')}\n`);
};
const own = (assets: Record<string, string>) => put(path.join(dist, 'assets'), assets);
const assets = () => readdirSync(path.join(dist, 'assets')).sort();
const history = () => readFileSync(historyOut, 'utf8').trim().split('\n').filter((l) => !l.startsWith('#')).map((l) => l.split('\t'));
const run = (keepBuilds = 20, buildId = 'sha-new') => carryAssets({ prevRoot: prev, dist, buildId, keepBuilds, historyOut });

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'carry-'));
  prev = path.join(root, 'prev');
  dist = path.join(root, 'dist');
  historyOut = path.join(root, 'asset-history.tsv');
  mkdirSync(prev);
  own({ 'index-new.js': 'new', 'shared-x.js': 'shared' });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('carryAssets', () => {
  it('no previous image (an empty mount): carries nothing and the history lists only this build', () => {
    const r = run();
    expect(r).toMatchObject({ source: 'none', carried: [], builds: [] });
    expect(assets()).toEqual(['index-new.js', 'shared-x.js']);
    expect(history()).toEqual([['sha-new', 'index-new.js'], ['sha-new', 'shared-x.js']]);
  });

  it('a previous image without a history (the first roll): carries all its assets as one build', () => {
    prevImage({ 'index-old.js': 'old', 'shared-x.js': 'shared' });
    const r = run();
    expect(r).toMatchObject({ source: 'unlisted', carried: ['index-old.js'], builds: ['unlisted'], bytes: 3 });
    expect(assets()).toEqual(['index-new.js', 'index-old.js', 'shared-x.js']);
    expect(readFileSync(path.join(dist, 'assets', 'index-old.js'), 'utf8')).toBe('old');
    expect(history()).toEqual([
      ['sha-new', 'index-new.js'],
      ['sha-new', 'shared-x.js'],
      ['unlisted', 'index-old.js'],
      ['unlisted', 'shared-x.js'],
    ]);
  });

  it('keeps the newest keepBuilds builds of the history and drops older ones', () => {
    prevImage({ 'a.js': 'a', 'b.js': 'b', 'c.js': 'c', 'shared-x.js': 'shared' }, [
      ['sha-3', 'a.js'],
      ['sha-3', 'shared-x.js'],
      ['sha-2', 'b.js'],
      ['sha-1', 'c.js'],
    ]);
    const r = run(2);
    expect(r).toMatchObject({ source: 'history', carried: ['a.js', 'b.js'], builds: ['sha-3', 'sha-2'], dropped: ['sha-1'] });
    expect(assets()).toEqual(['a.js', 'b.js', 'index-new.js', 'shared-x.js']);
    expect(history().map((l) => l[0])).toEqual(['sha-new', 'sha-new', 'sha-3', 'sha-3', 'sha-2']);
  });

  it('a file two kept builds share is copied and counted once', () => {
    prevImage({ 'a.js': 'aa' }, [
      ['sha-2', 'a.js'],
      ['sha-1', 'a.js'],
    ]);
    expect(run()).toMatchObject({ carried: ['a.js'], bytes: 2, builds: ['sha-2', 'sha-1'] });
  });

  it('a file kept by a newer build stays even when an older build that also had it is dropped', () => {
    prevImage({ 'a.js': 'a' }, [
      ['sha-2', 'a.js'],
      ['sha-1', 'a.js'],
    ]);
    expect(run(1)).toMatchObject({ carried: ['a.js'], dropped: ['sha-1'] });
  });

  it('keepBuilds 0 (the switch) carries nothing, so old files can be dropped at once', () => {
    prevImage({ 'a.js': 'a' }, [['sha-1', 'a.js']]);
    expect(run(0)).toMatchObject({ carried: [], builds: [], dropped: ['sha-1'] });
    expect(assets()).toEqual(['index-new.js', 'shared-x.js']);
    expect(history().map((l) => l[0])).toEqual(['sha-new', 'sha-new']);
  });

  it('a rebuild of the same build id drops the previous entry for it, so it is not counted as an older build', () => {
    prevImage({ 'a.js': 'a', 'b.js': 'b' }, [
      ['sha-new', 'a.js'],
      ['sha-1', 'b.js'],
    ]);
    expect(run(1)).toMatchObject({ carried: ['b.js'], builds: ['sha-1'] });
  });

  it('fails the build on a same-name file with different bytes, and never overwrites the new one', () => {
    prevImage({ 'shared-x.js': 'CHANGED' }, [['sha-1', 'shared-x.js']]);
    expect(() => run()).toThrow(/shared-x\.js.*differ/);
    expect(readFileSync(path.join(dist, 'assets', 'shared-x.js'), 'utf8')).toBe('shared');
  });

  it('fails when the history names a file the previous image does not have', () => {
    prevImage({}, [['sha-1', 'gone.js']]);
    expect(() => run()).toThrow(/gone\.js/);
  });

  it('rejects a history line that is not a plain file name, or malformed', () => {
    prevImage({ 'a.js': 'a' }, [['sha-1', '../../etc/passwd']]);
    expect(() => run()).toThrow(/history line/);
    writeFileSync(path.join(prev, HISTORY), 'sha-1\ta.js\textra\n');
    expect(() => run()).toThrow(/history line/);
    writeFileSync(path.join(prev, HISTORY), '\ta.js\n');
    expect(() => run()).toThrow(/history line/);
  });

  it('rejects a subdirectory under assets (the build and the copy only handle flat files)', () => {
    prevImage({}, undefined);
    mkdirSync(path.join(prev, PREV_ASSETS, 'nested'));
    expect(() => run()).toThrow(/not a file/);
  });

  it('rejects a bad keepBuilds or build id', () => {
    expect(() => run(-1)).toThrow(/keepBuilds/);
    expect(() => run(1.5)).toThrow(/keepBuilds/);
    expect(() => run(1, '')).toThrow(/build id/);
    expect(() => run(1, 'a\tb')).toThrow(/build id/);
  });
});

describe('the Dockerfile carries the previous image\'s assets after the build', () => {
  const docker = readFileSync(path.resolve(__dirname, '../../Dockerfile'), 'utf8');
  const stage = (name: string) => {
    const from = docker.search(new RegExp(`^FROM .* AS ${name}$`, 'm'));
    const next = docker.slice(from + 1).search(/^FROM /m);
    return next === -1 ? docker.slice(from) : docker.slice(from, from + 1 + next);
  };

  it('fc-prev is an empty stage unless --build-context fc-prev=docker-image://<image>@<digest> replaces it', () => {
    expect(docker).toMatch(/^FROM scratch AS fc-prev$/m);
  });

  it('the carry stage runs carryAssets.ts on the built dist, with the previous image mounted read-only, keeping 20 builds', () => {
    const carry = stage('carry');
    expect(carry).toMatch(/^FROM build AS carry$/m);
    expect(carry).toMatch(/^ARG FC_CARRY_BUILDS=20$/m);
    expect(carry).toContain(
      'RUN --mount=type=bind,from=fc-prev,target=/prev \\\n    node deploy/carryAssets.ts /prev dist "${VITE_BUILD_ID}" "${FC_CARRY_BUILDS}" /app/asset-history.tsv',
    );
  });

  it('the web image takes dist and the history from the carry stage; the history stays outside the web root', () => {
    const web = stage('web');
    expect(web).toContain('COPY --from=carry --chown=root:root /app/dist /usr/share/nginx/html');
    expect(web).toContain('COPY --from=carry --chown=root:root --chmod=0644 /app/asset-history.tsv /usr/share/nginx/asset-history.tsv');
    expect(web).not.toMatch(/--from=build/);
    expect(HISTORY).toBe('usr/share/nginx/asset-history.tsv');
    expect(PREV_ASSETS).toBe('usr/share/nginx/html/assets');
  });
});

describe('web-image.yml passes the previous image', () => {
  type Step = { name?: string; id?: string; run?: string; uses?: string; with?: Record<string, unknown>; env?: unknown; 'continue-on-error'?: boolean };
  type Job = { needs?: unknown; if?: string; permissions?: unknown; outputs?: Record<string, string>; steps: Step[] };
  const wf = parse(readFileSync(path.resolve(__dirname, '../../.github/workflows/web-image.yml'), 'utf8')) as { jobs: Record<string, Job> };
  const named = (job: string, name: string) => wf.jobs[job]!.steps.find((s) => s.name === name)!;

  it('the PWA acceptance image N+1 carries N (the build just before it), and N carries nothing', () => {
    const run = named('image', 'Build image N and N+1').run!;
    expect(run).toContain('prev=()\n');
    expect(run).toContain('"${prev[@]}" \\\n');
    expect(run).toMatch(/-t "\$\{pair%%=\*\}" \.\n\s*prev=\(--build-context "fc-prev=docker-image:\/\/\$\{FC_WEB_IMAGE\}"\)\n\s*done/);
  });

  it('a job with no token finds the previous published image; a failure there never stops the publish', () => {
    const job = wf.jobs['previous']!;
    expect(job.if).toBe(wf.jobs['publish']!.if);
    expect(job.permissions).toEqual({ contents: 'read', packages: 'read' });
    expect(JSON.stringify(job)).not.toMatch(/NODE_AUTH_TOKEN/);
    expect(job.outputs).toEqual({ context: '${{ steps.prev.outputs.context }}' });
    expect(named('previous', 'Checkout code').with).toEqual({ 'fetch-depth': 21 });
    const find = named('previous', 'Find the previous published image');
    expect(find).toMatchObject({ id: 'prev', run: 'node deploy/prevImage.ts >> "$GITHUB_OUTPUT"', 'continue-on-error': true });
  });

  it('publish builds with it as fc-prev', () => {
    expect(wf.jobs['publish']!.needs).toEqual(['image', 'previous']);
    expect(named('publish', 'Build and push').with?.['build-contexts']).toBe('${{ needs.previous.outputs.context }}');
  });
});

describe('main (the Dockerfile entry)', () => {
  it('runs with positional arguments and logs one summary line', () => {
    prevImage({ 'a.js': 'abc' }, [['sha-1', 'a.js']]);
    const out: string[] = [];
    const code = main([prev, dist, 'sha-new', '20', historyOut], (l) => out.push(l));
    expect(code).toBe(0);
    expect(out.join('\n')).toMatch(/carried 1 file\(s\), 3 bytes, from 1 build\(s\): sha-1; dropped 0/);
  });

  it('says so when there is no previous image', () => {
    const out: string[] = [];
    expect(main([prev, dist, 'sha-new', '20', historyOut], (l) => out.push(l))).toBe(0);
    expect(out.join('\n')).toMatch(/no previous image: carried nothing/);
  });

  it('runs as a plain node script (type stripping, as the Dockerfile calls it) and exits 1 on a clash', () => {
    const script = path.resolve(__dirname, '../carryAssets.ts');
    prevImage({ 'a.js': 'a' }, [['sha-1', 'a.js']]);
    const ok = spawnSync(process.execPath, [script, prev, dist, 'sha-new', '20', historyOut], { encoding: 'utf8' });
    expect([ok.status, ok.stdout]).toEqual([0, 'carry-assets: carried 1 file(s), 1 bytes, from 1 build(s): sha-1; dropped 0\n']);
    writeFileSync(path.join(prev, PREV_ASSETS, 'shared-x.js'), 'CHANGED');
    writeFileSync(path.join(prev, HISTORY), 'sha-1\tshared-x.js\n');
    const clash = spawnSync(process.execPath, [script, prev, dist, 'sha-new', '20', historyOut], { encoding: 'utf8' });
    expect(clash.status, clash.stdout).toBe(1);
  });

  it('exits 1 with the reason on a failure or wrong arguments', () => {
    const out: string[] = [];
    expect(main([prev, dist, 'sha-new', 'x', historyOut], (l) => out.push(l))).toBe(1);
    expect(main([prev], (l) => out.push(l))).toBe(1);
    expect(out.join('\n')).toMatch(/keepBuilds[\s\S]*usage/);
  });
});
