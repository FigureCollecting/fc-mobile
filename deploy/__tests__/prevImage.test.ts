import { describe, expect, it } from 'vitest';
import { REPO, findPrevious, main, type Inspected } from '../prevImage';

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

  it('no ancestor with an image: an empty context (the build carries nothing)', () => {
    expect(findPrevious([sha('a')], () => undefined)).toEqual({ context: '', notes: ['sha-aaaaaaa: no image'] });
    expect(findPrevious([], () => undefined)).toEqual({ context: '', notes: [] });
  });
});

describe('main (the workflow step)', () => {
  const run = (git: () => string, inspect: (ref: string) => string) => {
    const out: string[] = [];
    const log: string[] = [];
    main({ git, inspect, out: (l) => out.push(l), log: (l) => log.push(l) });
    return { out, log };
  };
  const json = (d: string, rev: string) => JSON.stringify({ name: 'x', manifest: { digest: d }, image: { config: { Labels: { 'org.opencontainers.image.revision': rev } } } });

  it('writes context= and from= for $GITHUB_OUTPUT and a notice naming the image', () => {
    const r = run(() => `${sha('a')}\n`, (ref) => {
      expect(ref).toBe(`${REPO}:sha-aaaaaaa`);
      return json(digest('d'), sha('a'));
    });
    expect(r.out).toEqual([`context=fc-prev=docker-image://${REPO}@${digest('d')}`, 'from=sha-aaaaaaa']);
    expect(r.log).toEqual([`::notice::carrying the assets of sha-aaaaaaa (${REPO}@${digest('d')})`]);
  });

  it('a missing image, unreadable output or a failing git all end in an empty context and a warning, never an error', () => {
    const missing = run(() => sha('a'), () => {
      throw new Error('not found');
    });
    expect(missing.out).toEqual(['context=']);
    expect(missing.log).toEqual(['::warning::no previous published image found: the build carries no older assets (sha-aaaaaaa: no image)']);
    expect(run(() => sha('a'), () => 'not json').out).toEqual(['context=']);
    expect(run(() => sha('a'), () => JSON.stringify({ image: { 'linux/amd64': {} } })).out).toEqual(['context=']);
    const git = run(() => {
      throw new Error('shallow');
    }, () => '');
    expect(git.out).toEqual(['context=']);
    expect(git.log[0]).toMatch(/^::warning::.*shallow/);
  });
});
