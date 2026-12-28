import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { NOT_IN_CI, listedTests, projectOf, shardProblems } from '../e2eShards';

const ROOT = path.resolve(__dirname, '../..');

interface Job {
  if?: string;
  needs?: string | string[];
  strategy?: { 'fail-fast'?: boolean; matrix: Record<string, unknown[]> };
  steps: { name?: string; run?: string }[];
}
const { jobs } = parse(readFileSync(path.join(ROOT, '.github/workflows/build.yml'), 'utf8')) as { jobs: Record<string, Job> };
const step = (job: string, name: string): string => jobs[job]?.steps.find((s) => s.name === name)?.run ?? '';

describe('listedTests and shardProblems', () => {
  const a = '[chromium] › a.spec.ts:1:1 › one';
  const b = '[chromium] › a.spec.ts:2:1 › two';

  it('reads each test of a list, and refuses a list whose total differs', () => {
    expect(listedTests(`Listing tests:\n  ${a}\n  ${b}\nTotal: 2 tests in 1 file\n`)).toEqual([a, b]);
    expect(projectOf(a)).toBe('chromium');
    expect(() => listedTests(`Listing tests:\n  ${a}\nTotal: 2 tests in 1 file\n`)).toThrow('read 1 tests from a list of 2');
    expect(() => listedTests('Error: no tests found')).toThrow('no total');
  });

  it('names a test in no shard, in two shards, and one that is not expected', () => {
    expect(shardProblems([a, b], [[a], [b]])).toEqual([]);
    expect(shardProblems([a, b], [[a], []])).toEqual([`in no shard: ${b}`]);
    expect(shardProblems([a, b], [[a, b], [b]])).toEqual([`2 times: ${b}`]);
    expect(shardProblems([a], [[a], [b]])).toEqual([`not expected: ${b}`]);
  });
});

describe('the browser test shards of build.yml', () => {
  const shards = (jobs['browser-tests']?.strategy?.matrix.shard ?? []) as number[];
  const command = step('browser-tests', 'Run e2e tests');
  /** What the step runs for one leg, listing instead of running. */
  const leg = (shard: number): string =>
    command.replaceAll('${{ matrix.shard }}', String(shard)).replaceAll('${{ strategy.job-total }}', String(shards.length));
  const list = (cmd: string): string[] =>
    listedTests(execFileSync('bash', ['-c', `${cmd} --list`], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, FORCE_COLOR: '0' }, maxBuffer: 2 ** 26 }));
  let all: string[] = [];

  beforeAll(() => {
    all = list('npx playwright test');
  }, 60_000);

  it('are numbered 1 to n, on one Node version, and one failing leg does not stop the others', () => {
    expect(shards.length).toBeGreaterThan(1);
    expect(shards).toEqual(shards.map((_, i) => i + 1));
    expect(Object.keys(jobs['browser-tests'].strategy!.matrix)).toEqual(['shard']);
    expect(jobs['browser-tests'].strategy!['fail-fast']).toBe(false);
  });

  it('run every test of every project once, NOT_IN_CI aside', () => {
    expect(leg(1)).not.toContain('${{');
    const expected = all.filter((test) => !NOT_IN_CI.includes(projectOf(test)));
    expect(expected.length).toBeGreaterThan(1000);
    expect(shardProblems(expected, shards.map((shard) => list(leg(shard))))).toEqual([]);
  }, 180_000);

  it('leave out only projects that exist', () => {
    const projects = new Set(all.map(projectOf));
    expect(NOT_IN_CI.filter((name) => !projects.has(name))).toEqual([]);
  });
});

describe('Build Application', () => {
  const gate = step('build-application', 'Require all legs and shards green');
  const RESULTS = ['success', 'failure', 'cancelled', 'skipped', ''];

  it('needs every other job, and has their push gate', () => {
    const others = Object.keys(jobs).filter((name) => name !== 'build-application');
    expect([jobs['build-application'].needs].flat().sort()).toEqual(others.sort());
    const bare = (s = ''): string => s.replace(/\s+/g, ' ').trim();
    for (const name of others) expect(bare(jobs['build-application'].if)).toBe(`always() && ( ${bare(jobs[name].if)} )`);
  });

  it.each(RESULTS.flatMap((build) => RESULTS.map((browser) => [build, browser])))('build "%s", browser tests "%s"', (build, browser) => {
    const script = gate.replaceAll('${{ needs.build.result }}', build).replaceAll('${{ needs.browser-tests.result }}', browser);
    expect(script).not.toBe('');
    expect(script).not.toContain('${{');
    const { status } = spawnSync('bash', ['-e', '-c', script]);
    expect(status === 0).toBe(build === 'success' && browser === 'success');
  });
});
