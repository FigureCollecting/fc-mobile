// The image's SIGN_OUT_EVERYWHERE switch, against the image as production runs it: /features.json, which the app reads
// while it runs (src/config/serverFeatures.ts). The same image answers either way.
import { expect, test } from '../fixtures';
import { requireImage, runWeb } from './web';

const IMAGE = requireImage('FC_WEB_IMAGE');

for (const [env, offered] of [
  [{}, false],
  [{ SIGN_OUT_EVERYWHERE: '0' }, false],
  [{ SIGN_OUT_EVERYWHERE: 'yes' }, false],
  [{ SIGN_OUT_EVERYWHERE: '1' }, true],
  [{ SIGN_OUT_EVERYWHERE: '1', HOLDING: '1' }, true],
] as [Record<string, string>, boolean][]) {
  test(`${JSON.stringify(env)}: /features.json says ${offered}, uncached, with the shared headers`, async ({ request }) => {
    const web = await runWeb(IMAGE, env);
    try {
      const res = await request.get(`${web.url}/features.json`, { headers: { accept: '*/*', 'sec-fetch-mode': 'cors' } });
      expect(res.status()).toBe(200);
      expect(await res.json()).toEqual({ signOutEverywhere: offered });
      expect(res.headers()['content-type']).toBe('application/json');
      expect(res.headers()['cache-control']).toBe('no-cache');
      expect(res.headers()['x-content-type-options']).toBe('nosniff');
    } finally {
      web.stop();
    }
  });
}
