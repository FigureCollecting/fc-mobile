import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../..');
const read = (f: string) => readFileSync(path.join(ROOT, f), 'utf8');
const SCRIPT = path.join(ROOT, 'deploy/nginx/45-fc-features.sh');

describe('deploy/nginx/45-fc-features.sh', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  /** The body /features.json gets with `env`, and what the script said. */
  function run(env: Record<string, string>) {
    const dir = mkdtempSync(path.join(tmpdir(), 'fc-mode-'));
    dirs.push(dir);
    const result = spawnSync('sh', [SCRIPT], { env: { PATH: process.env.PATH ?? '', FC_MODE_DIR: dir, ...env }, encoding: 'utf8' });
    const conf = readFileSync(path.join(dir, 'features.conf'), 'utf8');
    const body = /^location = \/features\.json \{ default_type application\/json; return 200 '([^']*)'; \}\n$/.exec(conf)?.[1];
    return { ...result, conf, body: JSON.parse(body ?? 'null') as unknown };
  }

  it('is executable, because nginx runs only executable files in /docker-entrypoint.d', () => {
    expect(statSync(SCRIPT).mode & 0o111).not.toBe(0);
  });

  it('SIGN_OUT_EVERYWHERE=1 offers it', () => {
    const r = run({ SIGN_OUT_EVERYWHERE: '1' });
    expect(r.status).toBe(0);
    expect(r.body).toEqual({ signOutEverywhere: true, pictureSizes: false });
    expect(r.stdout).toContain('SIGN_OUT_EVERYWHERE is on');
  });

  it('PICTURE_SIZES=1 lets the app ask for photos by size, each switch on its own', () => {
    const r = run({ PICTURE_SIZES: '1' });
    expect(r.status).toBe(0);
    expect(r.body).toEqual({ signOutEverywhere: false, pictureSizes: true });
    expect(r.stdout).toContain('PICTURE_SIZES is on');
    expect(run({ PICTURE_SIZES: '1', SIGN_OUT_EVERYWHERE: '1' }).body).toEqual({ signOutEverywhere: true, pictureSizes: true });
  });

  it.each([[{ PICTURE_SIZES: '' }], [{ PICTURE_SIZES: '0' }], [{ PICTURE_SIZES: 'true' }], [{ PICTURE_SIZES: "1'; }" }]])('any other PICTURE_SIZES is off: %j', (env) => {
    const r = run(env);
    expect(r.status).toBe(0);
    expect(r.body).toEqual({ signOutEverywhere: false, pictureSizes: false });
    expect(r.stdout).toContain('PICTURE_SIZES is off');
  });

  it.each([[{}], [{ SIGN_OUT_EVERYWHERE: '' }], [{ SIGN_OUT_EVERYWHERE: '0' }], [{ SIGN_OUT_EVERYWHERE: 'true' }], [{ SIGN_OUT_EVERYWHERE: "1'; }" }]])(
    'anything else is off, and the app is served all the same: %j',
    (env) => {
      const r = run(env);
      expect(r.status).toBe(0);
      expect(r.body).toEqual({ signOutEverywhere: false, pictureSizes: false });
      expect(r.stdout).toContain('SIGN_OUT_EVERYWHERE is off');
    },
  );
});

describe('the image wires it in', () => {
  const dockerfile = read('Dockerfile');
  const web = dockerfile.slice(dockerfile.indexOf(' AS web'));

  it('installs the script, executable, before the image drops to uid 101, and is off by default', () => {
    const copy = 'COPY --chown=root:root --chmod=0755 deploy/nginx/45-fc-features.sh /docker-entrypoint.d/45-fc-features.sh';
    expect(web).toContain(copy);
    expect(web.indexOf(copy)).toBeLessThan(web.indexOf('USER 101'));
    expect(web).toMatch(/^ENV SIGN_OUT_EVERYWHERE=0$/m);
    expect(web).toMatch(/^ENV PICTURE_SIZES=0$/m);
  });
});
