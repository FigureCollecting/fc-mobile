import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// LGMOB-2 U3a (M11): error reports ship behind VITE_ERROR_REPORTS (src/config/features.ts), on only when it is
// exactly "true", and nothing sets it yet: no env file the image build or a test run reads, not the Dockerfile, not a
// workflow. The consent screens (U3b) turn it on in .env.production; until then a web roll of other work ships no
// capture, no draft and no Submit. An e2e run sets it in its own environment to test the on path.
const ROOT = path.resolve(__dirname, '../..');
const read = (f: string) => readFileSync(path.join(ROOT, f), 'utf8');
const FLAG = /VITE_ERROR_REPORTS/;

describe('VITE_ERROR_REPORTS: set nowhere in this unit', () => {
  it('no env file sets it, .env.production included', () => {
    const envFiles = readdirSync(ROOT).filter((f) => /^\.env(\.|$)/.test(f) && !f.endsWith('.local'));
    expect(envFiles).toEqual(expect.arrayContaining(['.env.production', '.env.test', '.env.development', '.env.stack']));
    for (const f of envFiles) expect(read(f), f).not.toMatch(FLAG);
  });

  it('the Dockerfile neither takes nor sets it', () => {
    expect(read('Dockerfile')).not.toMatch(FLAG);
  });

  it('no workflow passes it', () => {
    const dir = path.join(ROOT, '.github/workflows');
    for (const f of readdirSync(dir).filter((w) => /\.ya?ml$/.test(w))) expect(readFileSync(path.join(dir, f), 'utf8'), f).not.toMatch(FLAG);
  });
});
