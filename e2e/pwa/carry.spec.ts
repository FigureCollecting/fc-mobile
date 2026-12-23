// VERSION-SKEW: image N+1 also serves build N's /assets files (Dockerfile carry stage, deploy/carryAssets.ts), so a page
// still on N that asks for one of its lazy chunks after the deploy gets the chunk, not a 404 that replaces the app with
// the error screen. web-image.yml builds N+1 with N as its previous image, as each publish does with the last one.
import { expect, test } from '../fixtures';
import { neverBuilt } from '../neverBuilt';
import { exec, requireImage, runWeb, type WebContainer } from './web';

const N = requireImage('FC_WEB_IMAGE');
const NEXT = requireImage('FC_WEB_IMAGE_NEXT');
const IMMUTABLE = 'public, max-age=31536000, immutable';

const assets = (web: WebContainer): string[] => exec(web, 'ls', '/usr/share/nginx/html/assets').out.trim().split('\n').sort();

/** The image's own build's files, by its history (an image without one: every file it has). */
async function own(web: WebContainer): Promise<Set<string>> {
  const history = exec(web, 'cat', '/usr/share/nginx/asset-history.tsv');
  if (history.code !== 0) return new Set(assets(web));
  const index = await (await fetch(`${web.url}/`)).text();
  const build = /<meta name="fc-build" content="([^"]+)"/.exec(index)?.[1];
  return new Set(history.out.split('\n').filter((l) => l.startsWith(`${build}\t`)).map((l) => l.split('\t')[1]!));
}

test.describe('build N+1 still serves build N\'s assets', () => {
  let n: WebContainer;
  let next: WebContainer;
  test.beforeAll(async () => {
    n = await runWeb(N);
    next = await runWeb(NEXT);
  });
  test.afterAll(() => {
    n?.stop();
    next?.stop();
  });

  test('a chunk only N built answers 200 from N+1 with the same bytes, type and cache header; a made-up name is a 404', async () => {
    const nextOwn = await own(next);
    const onlyN = [...(await own(n))].filter((f) => !nextOwn.has(f));
    expect(onlyN.length, 'N and N+1 differ in their build id, so some chunks differ').toBeGreaterThan(0);
    for (const f of onlyN) {
      const [a, b] = await Promise.all([fetch(`${n.url}/assets/${f}`), fetch(`${next.url}/assets/${f}`)]);
      expect([f, b.status], 'N+1 serves it').toEqual([f, 200]);
      expect(Buffer.from(await b.arrayBuffer()).equals(Buffer.from(await a.arrayBuffer())), `${f}: same bytes`).toBe(true);
      expect(b.headers.get('content-type'), f).toBe(a.headers.get('content-type'));
      expect(b.headers.get('cache-control'), f).toBe(IMMUTABLE);
    }
    const madeUp = neverBuilt(onlyN[0]!);
    expect([...assets(n), ...assets(next)], 'neither image has the made-up name').not.toContain(madeUp);
    const missing = await fetch(`${next.url}/assets/${madeUp}`);
    expect(missing.status).toBe(404);
    expect(missing.headers.get('cache-control')).toBeNull();
  });

  test('the carried files are only served: none is in N+1\'s sw.js or index.html, and the history is not served', async () => {
    const nextOwn = await own(next);
    const carried = assets(next).filter((f) => !nextOwn.has(f));
    expect(carried.length).toBeGreaterThan(0);
    const [sw, index] = await Promise.all([fetch(`${next.url}/sw.js`), fetch(`${next.url}/`)].map(async (r) => (await r).text()));
    for (const f of carried) {
      expect(sw!.includes(f), `${f} in sw.js`).toBe(false);
      expect(index!.includes(f), `${f} in index.html`).toBe(false);
    }
    expect((await fetch(`${next.url}/asset-history.tsv`)).status).toBe(404);
  });
});
