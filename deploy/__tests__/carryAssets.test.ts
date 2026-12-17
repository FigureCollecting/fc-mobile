import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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
    expect(run(0)).toMatchObject({ source: 'off', carried: [], builds: [], dropped: [] });
    expect(assets()).toEqual(['index-new.js', 'shared-x.js']);
    expect(history().map((l) => l[0])).toEqual(['sha-new', 'sha-new']);
  });

  it('keepBuilds 0 never reads the previous image, so it is also the way past a broken one (S4)', () => {
    prevImage({ 'a.js': 'a' });
    writeFileSync(path.join(prev, HISTORY), 'b1\ta.js\r\n');
    expect(run(0)).toMatchObject({ source: 'off', carried: [] });
    rmSync(path.join(prev, HISTORY));
    mkdirSync(path.join(prev, PREV_ASSETS, 'sub'));
    symlinkSync('/nonexistent', path.join(prev, PREV_ASSETS, 'dangling.js'));
    expect(run(0)).toMatchObject({ source: 'off', carried: [] });
  });

  // S3: a previous image is data from the registry; a link would be resolved inside the carry stage (FROM build, which
  // holds this build's own hidden source maps), and a .map or dotfile is never ours to serve.
  it('refuses a symlink in the previous image, listed or not, even one that points at a real file', () => {
    const outside = path.join(root, 'outside.js');
    writeFileSync(outside, 'BUILD-STAGE-ONLY');
    prevImage({});
    symlinkSync(outside, path.join(prev, PREV_ASSETS, 'evil.js'));
    expect(() => run()).toThrow(/evil\.js is not a file/);
    writeFileSync(path.join(prev, HISTORY), 'sha-1\tevil.js\n');
    expect(() => run()).toThrow(/evil\.js is not a file/);
    expect(assets()).toEqual(['index-new.js', 'shared-x.js']);
  });

  it.each([
    ['a .map in the history', { 'index-abc.js.map': '{}' }, [['sha-1', 'index-abc.js.map']]],
    ['a .map in an unlisted previous image', { 'index-abc.js.map': '{}' }, undefined],
    ['a dotfile in an unlisted previous image', { '.hidden': 'x' }, undefined],
  ])('refuses %s', (_what, files, hist) => {
    prevImage(files, hist);
    expect(() => run()).toThrow(/not a name the web image serves/);
    expect(assets()).toEqual(['index-new.js', 'shared-x.js']);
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

  const PUBLISHING = "github.event_name == 'push' && github.repository_owner == 'FigureCollecting' && (github.ref_name == 'develop' || github.ref_name == 'main')";
  const squash = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

  it('a job with only the read-only GITHUB_TOKEN (never NODE_AUTH_TOKEN) finds the previous published image', () => {
    const job = wf.jobs['previous']!;
    expect(squash(job.if)).toBe(PUBLISHING);
    expect(job.permissions).toEqual({ contents: 'read', packages: 'read' });
    expect(JSON.stringify(job)).not.toMatch(/NODE_AUTH_TOKEN/);
    expect(job.outputs).toEqual({ context: '${{ steps.prev.outputs.context }}', keep: '${{ steps.prev.outputs.keep }}' });
    expect(named('previous', 'Checkout code').with).toEqual({ 'fetch-depth': 21 });
    const find = named('previous', 'Find the previous published image');
    expect(find).toMatchObject({
      id: 'prev',
      run: 'node deploy/prevImage.ts >> "$GITHUB_OUTPUT"',
      'continue-on-error': true,
      env: { FC_CARRY_BUILDS: '${{ vars.FC_CARRY_BUILDS }}' },
    });
  });

  // S1: the context is '' when `previous` failed, timed out or was skipped, so the build simply carries nothing.
  it('publish runs whatever became of `previous`, but never after a failed image job or a cancelled run', () => {
    expect(wf.jobs['publish']!.needs).toEqual(['image', 'previous']);
    expect(squash(wf.jobs['publish']!.if)).toBe(`\${{ !cancelled() && needs.image.result == 'success' && ${PUBLISHING} }}`);
  });

  it('publish builds with it as fc-prev, and with the switch from the previous job (digits only), 20 by default', () => {
    const w = named('publish', 'Build and push').with!;
    expect(w['build-contexts']).toBe('${{ needs.previous.outputs.context }}');
    expect(String(w['build-args']).trim()).toBe(
      "VITE_BUILD_ID=${{ steps.meta.outputs.version }}\nFC_CARRY_BUILDS=${{ needs.previous.outputs.keep || '20' }}",
    );
  });

  // S2: a run must find its parent's image, so the publishing runs of one branch queue (none is cancelled mid-run);
  // every other run gets a group of its own, so pull requests are never queued behind each other.
  it('publishing runs of one branch queue; other runs are not grouped together', () => {
    const c = (wf as unknown as { concurrency: { group: string; 'cancel-in-progress': boolean } }).concurrency;
    expect(c['cancel-in-progress']).toBe(false);
    expect(squash(c.group)).toBe(`\${{ (${PUBLISHING}) && format('web-image-publish-{0}', github.ref_name) || format('web-image-run-{0}', github.run_id) }}`);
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

  it('says so when there is no previous image, or when the switch is 0', () => {
    const out: string[] = [];
    expect(main([prev, dist, 'sha-new', '20', historyOut], (l) => out.push(l))).toBe(0);
    expect(main([prev, dist, 'sha-new', '0', historyOut], (l) => out.push(l))).toBe(0);
    expect(out).toEqual([
      'carry-assets: no previous image: carried nothing',
      'carry-assets: FC_CARRY_BUILDS=0: the previous image is not read; carried nothing',
    ]);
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
