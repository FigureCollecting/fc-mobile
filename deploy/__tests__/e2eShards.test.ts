import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { NOT_IN_CI, listedTests, projectOf, shardProblems } from '../e2eShards';

const ROOT = path.resolve(__dirname, '../..');

interface Job {
  name: string;
  if?: string;
  needs?: string | string[];
  strategy?: { 'fail-fast'?: boolean; matrix: Record<string, unknown[]> };
  'continue-on-error'?: unknown;
  permissions?: Record<string, string>;
  steps: { name?: string; run?: string; if?: unknown; 'continue-on-error'?: unknown; with?: Record<string, unknown> }[];
}
type Jobs = Record<string, Job>;
const load = (file: string): Jobs => (parse(readFileSync(path.join(ROOT, '.github/workflows', file), 'utf8')) as { jobs: Jobs }).jobs;
const stepOf = (jobs: Jobs, job: string, name: string): string => jobs[job]?.steps.find((s) => s.name === name)?.run ?? '';
/** The tests a `playwright test` command would run. */
const list = (command: string): string[] =>
  listedTests(execFileSync('bash', ['-c', `${command} --list`], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, FORCE_COLOR: '0' }, maxBuffer: 2 ** 26 }));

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

/** Each sharded workflow: its matrix job and step, the command for every test there is, and the job that sums it up. */
const SPLITS = [
  { file: 'build.yml', job: 'browser-tests', step: 'Run e2e tests', every: 'npx playwright test', leftOut: NOT_IN_CI, atLeast: 1000, gate: 'build-application', check: 'Build Application' },
  { file: 'stack.yml', job: 'stack-browser', step: 'Run e2e tests on the stack', every: 'npx playwright test -c playwright.stack.config.ts', leftOut: [], atLeast: 100, gate: 'stack-harness', check: 'Stack harness' },
];

describe.each(SPLITS)('the browser test shards of $file', ({ file, job, step, every, leftOut, atLeast }) => {
  const jobs = load(file);
  const shards = (jobs[job]?.strategy?.matrix.shard ?? []) as number[];
  /** What the step runs for one leg. */
  const leg = (shard: number): string =>
    stepOf(jobs, job, step).replaceAll('${{ matrix.shard }}', String(shard)).replaceAll('${{ strategy.job-total }}', String(shards.length));
  let all: string[] = [];

  beforeAll(() => {
    all = list(every);
  }, 60_000);

  it('are numbered 1 to n, on one Node version, and one failing leg does not stop the others', () => {
    expect(shards.length).toBeGreaterThan(1);
    expect(shards).toEqual(shards.map((_, i) => i + 1));
    expect(Object.keys(jobs[job].strategy!.matrix)).toEqual(['shard']);
    expect(jobs[job].strategy!['fail-fast']).toBe(false);
  });

  it('run every test of every project once, those left out by name aside', () => {
    expect(leg(1)).not.toContain('${{');
    const expected = all.filter((test) => !leftOut.includes(projectOf(test)));
    expect(expected.length).toBeGreaterThan(atLeast);
    expect(shardProblems(expected, shards.map((shard) => list(leg(shard))))).toEqual([]);
  }, 180_000);

  it('leave out only projects that exist', () => {
    const projects = new Set(all.map(projectOf));
    expect(leftOut.filter((name) => !projects.has(name))).toEqual([]);
  });
});

describe('the one e2e test of the webkit project that CI runs', () => {
  const jobs = load('stack.yml');
  const name = 'Run the end-of-load test in WebKit';

  it('runs in the job that installs WebKit', () => {
    expect(stepOf(jobs, 'stack-browser', 'Install Playwright Chromium and WebKit')).toContain('webkit');
  });

  it('is that test alone', () => {
    const tests = list(stepOf(jobs, 'stack-browser', name));
    expect(tests).toHaveLength(1);
    expect(tests[0]).toMatch(/^\[webkit\] › loadbolt-end\.spec\.ts:/);
  }, 60_000);
});

describe.each(SPLITS)('$check', ({ file, gate, check }) => {
  const jobs = load(file);
  const others = Object.keys(jobs).filter((name) => name !== gate);
  const script = stepOf(jobs, gate, 'Require all legs and shards green');
  const RESULTS = ['success', 'failure', 'cancelled', 'skipped', ''];

  it('needs every other job, and has their push gate', () => {
    expect(jobs[gate]?.name).toBe(check);
    expect([jobs[gate].needs].flat().sort()).toEqual([...others].sort());
    const bare = (s = ''): string => s.replace(/\s+/g, ' ').trim();
    for (const name of others) expect(bare(jobs[gate].if)).toBe(`always() && ( ${bare(jobs[name].if)} )`);
  });

  it.each(RESULTS.flatMap((one) => RESULTS.map((other) => [one, other])))('is green only when both are: "%s" and "%s"', (one, other) => {
    expect(others).toHaveLength(2);
    const filled = others.reduce((text, name, i) => text.replaceAll(`\${{ needs.${name}.result }}`, [one, other][i]), script);
    expect(filled).not.toBe('');
    expect(filled).not.toContain('${{');
    const { status } = spawnSync('bash', ['-e', '-c', filled]);
    expect(status === 0).toBe(one === 'success' && other === 'success');
  });
});

describe('nightly.yml', () => {
  const NIGHTLY = path.join(ROOT, '.github/workflows/nightly.yml');
  const read = () => parse(readFileSync(NIGHTLY, 'utf8')) as { on: Record<string, unknown>; permissions?: unknown; jobs: Jobs };
  const STEP = 'Run e2e tests';

  it('runs the shards of build.yml with the same command, on Node 26', () => {
    const night = read().jobs;
    const day = load('build.yml')['browser-tests'];
    expect(Object.keys(night)).toEqual(['browser-tests']);
    expect(night['browser-tests'].strategy).toEqual(day.strategy);
    expect(stepOf(night, 'browser-tests', STEP)).toBe(day.steps.find((s) => s.name === STEP)!.run);
    const names = (job: Job) => job.steps.map((s) => s.name);
    expect(names(night['browser-tests'])).toEqual(names(day));
    expect(night['browser-tests'].steps.find((s) => s.name === 'Setup Node.js')!.with!['node-version']).toBe('26');
  });

  it('runs only by schedule or by hand, only upstream, and only reads', () => {
    const { on, jobs } = read();
    expect(Object.keys(on).sort()).toEqual(['schedule', 'workflow_dispatch']);
    expect(on.schedule).toEqual([{ cron: '21 4 * * *', timezone: 'America/Chicago' }]);
    expect(jobs['browser-tests'].if).toBe("github.repository_owner == 'FigureCollecting'");
    expect(jobs['browser-tests'].permissions).toEqual({ contents: 'read', packages: 'read' });
  });
});

describe('no test is silently left out in CI', () => {
  const workflows = readdirSync(path.join(ROOT, '.github/workflows')).filter((f) => /\.ya?ml$/.test(f));
  const testSteps = workflows.flatMap((file) =>
    Object.entries(load(file)).flatMap(([job, def]) =>
      def.steps.filter((s) => /playwright test|vitest|run test/.test(s.run ?? '')).map((s) => ({ where: `${file} > ${job} > ${String(s.name)}`, def, s })),
    ),
  );

  it('every step that runs tests always runs, and its failure counts', () => {
    expect(testSteps.map(({ where }) => where)).toHaveLength(8);
    for (const { where, def, s } of testSteps) {
      expect([s.if, s['continue-on-error'], def['continue-on-error']], where).toEqual([undefined, undefined, undefined]);
    }
  });

  it.each(['playwright.config.ts', 'playwright.stack.config.ts', 'playwright.pwa.config.ts'])('%s refuses test.only in CI', (config) => {
    // A filter that matches no file: only the config is read (the pwa specs load only beside a running stack).
    const report = execFileSync('npx', ['playwright', 'test', '-c', config, '--list', '--reporter=json', '--pass-with-no-tests', 'no-such-spec'], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, CI: '1' },
    });
    expect((JSON.parse(report) as { config: { forbidOnly: boolean } }).config.forbidOnly).toBe(true);
  }, 60_000);
});

it('stack.yml still runs the diagnostic ids spec, which its shards skip', () => {
  const command = stepOf(load('stack.yml'), 'stack', 'Diagnostic ids on the stack (headers by time zone; Chromium)');
  expect(list(command).every((test) => test.includes('sync/diag-ids-region.spec.ts'))).toBe(true);
}, 60_000);
