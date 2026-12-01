import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { STACK_ROOT } from '../src/paths.js';

// GHSA-g3hv-75wg-m249: minimatch >= 7.0.0 < 11.0.1 (globparts amplification DoS).
const lock = JSON.parse(readFileSync(path.join(STACK_ROOT, 'package-lock.json'), 'utf8')) as {
  packages: Record<string, { version?: string }>;
};

const major = (v: string): number => Number(v.split('.')[0]);
const atLeast = (v: string, min: readonly [number, number, number]): boolean => {
  const [a = 0, b = 0, c = 0] = v.split('.').map(Number);
  return a !== min[0] ? a > min[0] : b !== min[1] ? b > min[1] : c >= min[2];
};

describe('lockfile has no vulnerable minimatch (GHSA-g3hv-75wg-m249)', () => {
  const copies = Object.entries(lock.packages).filter(([key]) => key.endsWith('node_modules/minimatch'));

  it('finds the minimatch copies', () => {
    expect(copies.length).toBeGreaterThan(0);
  });

  it.each(copies)('%s is outside the vulnerable range', (_key, pkg) => {
    const v = pkg.version as string;
    const vulnerable = major(v) >= 7 && !atLeast(v, [11, 0, 1]);
    expect(vulnerable, `minimatch ${v}`).toBe(false);
  });
});

describe('the glob that testcontainers archives with still matches files', () => {
  // glob 10 with minimatch 11 returns no matches at all, silently; archiver-utils must get a glob built for it.
  it('expands a wildcard to the real files', () => {
    const req = createRequire(import.meta.url);
    const archiverFile = createRequire(req.resolve('archiver-utils/package.json'))('./file.js') as {
      expand: (options: { cwd: string }, pattern: string) => string[];
    };
    expect(archiverFile.expand({ cwd: STACK_ROOT }, 'package*.json').sort()).toEqual(['package-lock.json', 'package.json']);
  });
});
