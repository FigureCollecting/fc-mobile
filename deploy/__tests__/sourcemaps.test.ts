import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SourceMapGenerator } from 'source-map';
import type { UserConfig } from 'vite';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import config from '../../vite.config';

// LGMOB-2 U3a (M12): the build writes hidden source maps (no sourceMappingURL comment in any chunk), the web image
// gets none of them, and CI keeps them as an artifact named by the build id, for scripts/symbolicate.mjs to turn a
// report's frames back into source positions. The repo is public, so the maps protect nothing; keeping them out of
// the image keeps what nginx serves the same as before.
const ROOT = path.resolve(__dirname, '../..');
const read = (f: string) => readFileSync(path.join(ROOT, f), 'utf8');

describe('vite builds hidden source maps', () => {
  it('build.sourcemap is "hidden" in every mode', () => {
    for (const mode of ['production', 'test', 'stack']) {
      const resolved = (config as (e: { mode: string; command: 'build' }) => UserConfig)({ mode, command: 'build' });
      expect(resolved.build?.sourcemap, mode).toBe('hidden');
    }
  });
});

describe('the Dockerfile keeps the maps out of the web image', () => {
  const docker = read('Dockerfile');
  const stages = [...docker.matchAll(/^FROM\s+\S+\s+AS\s+(\S+)/gm)].map((m) => m[1]);

  it('the build stage moves every map out of dist after the build, and fails if one is left', () => {
    const build = docker.slice(docker.indexOf('AS build'), docker.indexOf('AS sourcemaps'));
    const afterBuild = build.slice(build.indexOf('RUN npm run build'));
    expect(afterBuild).toContain("find dist -name '*.map' -exec mv {} /app/maps/ \\;");
    expect(afterBuild).toMatch(/test -z "\$\(find dist -name '\*\.map'\)"/);
  });

  it('a sourcemaps stage holds only the maps, and the web image stays the last (default) stage', () => {
    expect(stages).toEqual(['build', 'sourcemaps', 'fc-prev', 'carry', 'web']);
    expect(docker).toMatch(/^FROM scratch AS sourcemaps$/m);
    const maps = docker.slice(docker.indexOf('AS sourcemaps'), docker.indexOf('AS fc-prev'));
    expect(maps.match(/^COPY .*/gm)).toEqual(['COPY --from=build /app/maps /']);
    const web = docker.slice(docker.indexOf('AS web'));
    // dist after the carry stage (carryAssets.ts), which adds only older builds' files
    expect(web).toContain('COPY --from=carry --chown=root:root /app/dist /usr/share/nginx/html');
    expect(web).not.toMatch(/\/app\/maps|sourcemaps/);
  });
});

describe('CI: no map in the image, the maps kept as an artifact named by the build id', () => {
  type Step = { name?: string; id?: string; run?: string; uses?: string; with?: Record<string, unknown>; env?: Record<string, unknown> };
  const wf = parse(read('.github/workflows/web-image.yml')) as { jobs: Record<string, { steps: Step[] }> };
  const steps = wf.jobs['image']!.steps;
  const at = (name: string) => steps.findIndex((s) => s.name === name);

  it('exports the maps of image N from its build cache, with no token, right after the image builds', () => {
    const i = at('Export the source maps of image N');
    expect(i).toBe(at('Build image N and N+1') + 1);
    const step = steps[i]!;
    expect(step.id).toBe('maps');
    expect(step.env).toBeUndefined();
    expect(step.run).toContain('build_id="sha-${GITHUB_SHA::7}"');
    expect(step.run).toContain('--target sourcemaps');
    expect(step.run).toContain('--build-arg "VITE_BUILD_ID=${build_id}"');
    expect(step.run).toContain('--output "type=local,dest=${RUNNER_TEMP}/sourcemaps"');
    expect(step.run).toContain('echo "build_id=${build_id}" >> "$GITHUB_OUTPUT"');
    expect(step.run).not.toMatch(/NODE_AUTH_TOKEN|--secret/);
  });

  it('uploads them named sourcemaps-<build id>', () => {
    const up = steps[at('Upload the source maps')]!;
    expect(up.uses).toBe('actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9');
    expect(up.with).toMatchObject({ name: 'sourcemaps-${{ steps.maps.outputs.build_id }}', path: '${{ runner.temp }}/sourcemaps', 'if-no-files-found': 'error' });
  });

  it('fails the job if the image serves a map', () => {
    const run = steps[at('Verify the image bundle signs in through OIDC only')]!.run!;
    expect(run).toContain('test -z "$(find "${RUNNER_TEMP}/html" -name \'*.map\')"');
    const published = wf.jobs['verify-published']!.steps.find((s) => s.name === 'Verify the PUBLISHED image bundle signs in through OIDC only')!.run!;
    expect(published).toContain('test -z "$(find "${RUNNER_TEMP}/published-html" -name \'*.map\')"');
  });
});

describe('scripts/symbolicate.mjs', () => {
  it("maps a report's frames back to source positions with the build's maps", () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'symbolicate-'));
    try {
      const gen = new SourceMapGenerator({ file: 'index-CytBImef.js' });
      gen.addMapping({ generated: { line: 1, column: 3898 }, original: { line: 42, column: 7 }, source: '../src/sync/engine.ts', name: 'pass' });
      writeFileSync(path.join(dir, 'index-CytBImef.js.map'), gen.toString());
      const frames = JSON.stringify([
        { asset: 'assets/index-CytBImef.js', line: 1, col: 3899 },
        { asset: 'assets/missing-AAAAAAAA.js', line: 1, col: 1 },
      ]);
      const out = execFileSync(process.execPath, [path.join(ROOT, 'scripts/symbolicate.mjs'), dir, frames], { encoding: 'utf8' });
      expect(out.trim().split('\n')).toEqual([
        'assets/index-CytBImef.js:1:3899 -> ../src/sync/engine.ts:42:8 (pass)',
        'assets/missing-AAAAAAAA.js:1:1 -> no map',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
