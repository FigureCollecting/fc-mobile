import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO, REV_LIST, SEARCH, ancestors, carryBuilds, findPrevious, main, type Inspected } from '../prevImage';

// VERSION-SKEW: the publish job builds with the previous published image as fc-prev, pinned by digest, so the new image
// keeps serving the older builds' assets. The previous image is the one of the nearest first-parent ancestor that has
// one, and its revision label must name that commit. Nothing found is not an error: the build then carries nothing.
const sha = (c: string) => c.repeat(40);
const digest = (c: string) => `sha256:${c.repeat(64)}`;
const images = (m: Record<string, Inspected>) => (ref: string) => m[ref];

describe('findPrevious', () => {
  it('takes the nearest ancestor with an image, pinned by its digest', () => {
    const r = findPrevious([sha('a'), sha('b')], images({ [`${REPO}:sha-bbbbbbb`]: { digest: digest('d'), revision: sha('b') } }));
    expect(r).toEqual({ context: `fc-prev=docker-image://${REPO}@${digest('d')}`, from: 'sha-bbbbbbb', notes: ['sha-aaaaaaa: no image'] });
  });

  it('skips an image whose revision label names another commit, or whose digest is malformed', () => {
    const r = findPrevious(
      [sha('a'), sha('b'), sha('c')],
      images({
        [`${REPO}:sha-aaaaaaa`]: { digest: digest('d'), revision: sha('f') },
        [`${REPO}:sha-bbbbbbb`]: { digest: 'sha256:short', revision: sha('b') },
        [`${REPO}:sha-ccccccc`]: { digest: digest('e'), revision: sha('c') },
      }),
    );
    expect(r.from).toBe('sha-ccccccc');
    expect(r.notes).toEqual([`sha-aaaaaaa: revision label ${sha('f')}, not ${sha('a')}`, 'sha-bbbbbbb: bad digest sha256:short']);
  });

  it('never echoes a revision label that is not a commit sha (a label could carry workflow commands)', () => {
    const r = findPrevious([sha('a')], images({ [`${REPO}:sha-aaaaaaa`]: { digest: digest('d'), revision: 'x\n::error::injected' } }));
    expect(r.notes).toEqual(['sha-aaaaaaa: revision label is not a commit sha']);
  });

  it('no ancestor with an image: an empty context (the build carries nothing)', () => {
    expect(findPrevious([sha('a')], () => undefined)).toEqual({ context: '', notes: ['sha-aaaaaaa: no image'] });
    expect(findPrevious([], () => undefined)).toEqual({ context: '', notes: [] });
  });
});

describe('main (the workflow step)', () => {
  const run = (git: () => string, inspect: (ref: string) => string, keepVar?: string) => {
    const out: string[] = [];
    const log: string[] = [];
    main({ git, inspect, keepVar, out: (l) => out.push(l), log: (l) => log.push(l) });
    return { out, log };
  };
  const json = (d: string, rev: string) => JSON.stringify({ name: 'x', manifest: { digest: d }, image: { config: { Labels: { 'org.opencontainers.image.revision': rev } } } });

  it('writes context=, from= and keep= for $GITHUB_OUTPUT and a notice naming the image', () => {
    const r = run(() => `${sha('a')}\n`, (ref) => {
      expect(ref).toBe(`${REPO}:sha-aaaaaaa`);
      return json(digest('d'), sha('a'));
    });
    expect(r.out).toEqual([`context=fc-prev=docker-image://${REPO}@${digest('d')}`, 'from=sha-aaaaaaa', 'keep=20']);
    expect(r.log).toEqual([`::notice::carrying the assets of sha-aaaaaaa (${REPO}@${digest('d')})`]);
  });

  it('warns, naming them, when the parent (or more) had no image: its chunks are then never carried (S2)', () => {
    const r = run(() => `${sha('a')}\n${sha('b')}`, (ref) => {
      if (ref.endsWith('sha-aaaaaaa')) throw new Error('not found');
      return json(digest('d'), sha('b'));
    });
    expect(r.out[1]).toBe('from=sha-bbbbbbb');
    expect(r.log).toEqual([`::warning::carrying the assets of sha-bbbbbbb (${REPO}@${digest('d')}), not of the parent: sha-aaaaaaa: no image`]);
  });

  it('a missing image, unreadable output or a failing git all end in an empty context and a warning, never an error', () => {
    const missing = run(() => sha('a'), () => {
      throw new Error('not found');
    });
    expect(missing.out).toEqual(['context=', 'keep=20']);
    expect(missing.log).toEqual(['::warning::no previous published image found: the build carries no older assets (sha-aaaaaaa: no image)']);
    expect(run(() => sha('a'), () => 'not json').out).toEqual(['context=', 'keep=20']);
    expect(run(() => sha('a'), () => JSON.stringify({ image: { 'linux/amd64': {} } })).out).toEqual(['context=', 'keep=20']);
    const git = run(() => {
      throw new Error('shallow');
    }, () => '');
    expect(git.out).toEqual(['context=', 'keep=20']);
    expect(git.log[0]).toMatch(/^::warning::.*shallow/);
  });
});

// S4: the switch from a repository variable (vars.FC_CARRY_BUILDS), passed on only as digits.
describe('carryBuilds (the FC_CARRY_BUILDS repository variable)', () => {
  it.each([
    [undefined, '20', undefined],
    ['', '20', undefined],
    ['0', '0', undefined],
    ['7', '7', undefined],
    ['020', '20', undefined],
  ])('%j gives keep=%s', (v, keep, note) => {
    expect(carryBuilds(v)).toEqual({ keep, note });
  });

  it.each(['-1', '20 ', '1e1', '0x10', '20\nNPM_CONFIG_REGISTRY=https://evil.example', 'abc', '1000'])(
    '%j is not 0..999: keep=0 (carry nothing) with a warning, never passed on',
    (v) => {
      const r = carryBuilds(v);
      expect(r.keep).toBe('0');
      expect(r.note).toBe('the FC_CARRY_BUILDS variable is not a whole number 0..999: carrying nothing');
    },
  );

  it('main prints the warning and keep=0 for a bad value', () => {
    const out: string[] = [];
    const log: string[] = [];
    main({ git: () => '', inspect: () => '', keepVar: '20\nX=y', out: (l) => out.push(l), log: (l) => log.push(l) });
    expect(out).toEqual(['context=', 'keep=0']);
    expect(log).toContain('::warning::the FC_CARRY_BUILDS variable is not a whole number 0..999: carrying nothing');
  });
});

// S6: the ancestors are the FIRST-PARENT line, HEAD itself left out (a merge commit's other parents never published).
describe('ancestors (git rev-list)', () => {
  it('lists first-parent ancestors of HEAD, newest first, without HEAD and without a merged branch', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'prev-git-'));
    try {
      const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } }).trim();
      git('init', '-q', '-b', 'main');
      const commit = (m: string) => {
        git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', m);
        return git('rev-parse', 'HEAD');
      };
      const c1 = commit('c1');
      const c2 = commit('c2');
      git('checkout', '-q', '-b', 'side');
      const s1 = commit('s1');
      git('checkout', '-q', 'main');
      const c3 = commit('c3');
      git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'merge', '-q', '--no-ff', '-m', 'merge', 'side');
      const lines = ancestors(dir).trim().split('\n');
      expect(lines).toEqual([c3, c2, c1]);
      expect(lines).not.toContain(s1);
      expect(REV_LIST.slice(0, 3)).toEqual(['rev-list', '--first-parent', '--skip=1']);
      expect(REV_LIST).toContain(`--max-count=${SEARCH}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
