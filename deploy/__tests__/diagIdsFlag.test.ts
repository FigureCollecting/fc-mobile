import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// LG-M1: diagnostic ids are on in the shipped build. The flag (VITE_DIAG_IDS, src/config/features.ts) is on only when
// it is exactly "true", and .env.production is the one place that sets it: the image build loads .env.production
// (the Dockerfile runs a plain `npm run build`, mode production), so the web image has ids on. Nothing else sets it:
// no other env file, not the Dockerfile, not a workflow. .env.test, .env.development and .env.stack leave it unset,
// so the off path (the #115 gate, now the switch-off path) stays what the unit and e2e suites test by default;
// src/test/diagIdsBuild.ts stubs it on where a suite tests the on path.
const ROOT = path.resolve(__dirname, '../..');
const read = (f: string) => readFileSync(path.join(ROOT, f), 'utf8');
const FLAG = /VITE_DIAG_IDS/;
const SETS_FLAG = /^\s*(export\s+)?VITE_DIAG_IDS\s*=/m;

describe('VITE_DIAG_IDS: set to "true" by .env.production alone', () => {
  it('.env.production sets it once, to exactly "true"', () => {
    const lines = read('.env.production')
      .split('\n')
      .filter((l) => FLAG.test(l) && !/^\s*#/.test(l));
    expect(lines).toEqual(['VITE_DIAG_IDS=true']);
  });

  it('no other env file the image build or a test run reads sets it (the .local ones are dockerignored)', () => {
    const envFiles = readdirSync(ROOT).filter((f) => /^\.env(\.|$)/.test(f) && !f.endsWith('.local'));
    expect(envFiles).toEqual(expect.arrayContaining(['.env.production', '.env.test', '.env.development', '.env.stack']));
    for (const f of envFiles.filter((e) => e !== '.env.production')) expect(read(f), f).not.toMatch(SETS_FLAG);
  });

  it('the Dockerfile neither takes nor sets it, so .env.production decides', () => {
    expect(read('Dockerfile')).not.toMatch(FLAG);
  });

  it('no workflow passes it, but stack.yml for its ids-on stack test build (dist-stack, never an image)', () => {
    const dir = path.join(ROOT, '.github/workflows');
    const workflows = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
    expect(workflows).toEqual(expect.arrayContaining(['web-image.yml', 'build.yml', 'stack.yml']));
    for (const f of workflows.filter((w) => w !== 'stack.yml')) expect(readFileSync(path.join(dir, f), 'utf8'), f).not.toMatch(FLAG);
    // CHAL1 S3: stack.yml sets it on exactly two lines, the stack build and the region spec's run, both of the ids-on step.
    const lines = readFileSync(path.join(dir, 'stack.yml'), 'utf8').split('\n').filter((l) => FLAG.test(l) && !/^\s*#/.test(l));
    expect(lines.map((l) => l.trim())).toEqual([
      'run: VITE_DIAG_IDS=true npm run build:stack',
      'run: VITE_DIAG_IDS=true npx playwright test -c playwright.stack.config.ts e2e/sync/diag-ids-region.spec.ts --project=sync-chromium-fold8-cover',
    ]);
  });
});
