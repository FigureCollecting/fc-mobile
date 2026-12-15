// LGMOB-2 U3a: an error becomes a ClientReport of enums, bounded numbers and fixed shapes (report.proto NO FREE TEXT).
// M2 (canaries never reach a report), M3 (only frames of the app's own loaded chunks) and the field mapping.
import { create, toJsonString } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import {
  ClientReportSchema,
  ReportConnectCode,
  ReportDevice,
  ReportErrorClass,
  ReportKind,
  ReportRoute,
  validateClientReport,
} from '@figurecollecting/fc-api-contract';
import canaryFile from '@figurecollecting/fc-api-contract/golden/report-canaries.json';
import fc from 'fast-check';
import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AuthRequiredError, EnrolmentError, LoginError, NetworkError, ReloadRequiredError } from '../../auth/errors';
import { buildReport, deviceOf, errorClassOf, framesOf, loadedScripts, routeOf, type BuildContext } from '../build';
import { propertySeed } from '../../test/propertySeed';

const ORIGIN = 'https://app.example.test';
const INDEX = `${ORIGIN}/assets/index-CytBImef.js`;
const STORE = `${ORIGIN}/assets/store-BZpk2O-P.js`;
const LOADED = new Set([INDEX, STORE]);
const NOW = 1_797_249_600_000;
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

const ctx = (over: Partial<BuildContext> = {}): BuildContext => ({
  kind: ReportKind.WINDOW_ERROR,
  now: NOW,
  pathname: '/',
  origin: ORIGIN,
  loaded: LOADED,
  traces: [TRACE],
  buildId: 'sha-e774239',
  online: true,
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5 Mobile/15E148 Safari/604.1',
  maxTouchPoints: 5,
  reportId: 'R7K2M9QX4',
  ...over,
});

/** An error whose stack is exactly `lines` under its own first line (V8 or WebKit form). */
function withStack(lines: string[], err: Error = new Error('boom')): Error {
  Object.defineProperty(err, 'stack', { value: [`${err.name}: ${err.message}`, ...lines].join('\n'), configurable: true });
  return err;
}

describe('buildReport: every field from the error and the page, never from its text', () => {
  it('builds a report the contract validator accepts, with the given id, build, traces and minute', () => {
    const err = withStack([`    at y (${STORE}:1:3899)`, `    at te (${INDEX}:1:8185)`]);
    const r = buildReport(err, ctx());
    expect(validateClientReport(r, NOW)).toBeNull();
    expect(r.reportId).toBe('R7K2M9QX4');
    expect(r.kind).toBe(ReportKind.WINDOW_ERROR);
    expect(r.errorClass).toBe(ReportErrorClass.ERROR);
    expect(r.connectCode).toBe(ReportConnectCode.NONE);
    expect(r.httpStatus).toBe(0);
    expect(r.route).toBe(ReportRoute.COLLECTION);
    expect(r.frames.map(({ asset, line, col }) => ({ asset, line, col }))).toEqual([
      { asset: 'assets/store-BZpk2O-P.js', line: 1, col: 3899 },
      { asset: 'assets/index-CytBImef.js', line: 1, col: 8185 },
    ]);
    expect(r.traces).toEqual([TRACE]);
    expect(r.buildId).toBe('sha-e774239');
    expect(r.online).toBe(true);
    expect(r.device).toBe(ReportDevice.IOS_SAFARI);
    expect(r.minute).toBe(Math.floor(NOW / 60_000));
    expect(r.repeats).toBe(0);
  });

  it('mints a fresh report id from the contract when none is given', () => {
    const { reportId: _, ...rest } = ctx();
    const a = buildReport(new Error('x'), rest);
    const b = buildReport(new Error('x'), rest);
    expect(a.reportId).toMatch(/^R[0-9A-HJKMNP-TV-Z]{8}$/);
    expect(a.reportId).not.toBe(b.reportId);
  });

  it('parses the WebKit stack form as well as V8', () => {
    const err = withStack([`y@${STORE}:1:3915`, `te@${INDEX}:1:8186`, 'global code@', '@web-inspector://bootstrap.js:1036:20']);
    expect(buildReport(err, ctx()).frames.map((f) => f.col)).toEqual([3915, 8186]);
  });

  it('keeps at most 10 frames, the innermost first', () => {
    const err = withStack(Array.from({ length: 14 }, (_, i) => `    at f${i} (${INDEX}:1:${i + 1})`));
    expect(buildReport(err, ctx()).frames.map((f) => f.col)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('a value with no stack, a thrown string and a stack it cannot parse give no frames, never a throw', () => {
    expect(buildReport('a thrown string', ctx()).frames).toEqual([]);
    expect(buildReport({ stack: 42 }, ctx()).frames).toEqual([]);
    expect(buildReport(withStack(['not a frame at all']), ctx()).frames).toEqual([]);
    // an empty stack makes the parser throw: caught
    expect(buildReport({ stack: '' }, ctx()).frames).toEqual([]);
    expect(buildReport(null, ctx()).errorClass).toBe(ReportErrorClass.OTHER);
  });
});

describe('M3 frames: only the app own chunks, loaded by this page from its own origin', () => {
  const kept = (line: string) => framesOf(withStack([line]), ORIGIN, LOADED).length;

  it('keeps a frame of a loaded chunk', () => {
    expect(kept(`    at a (${INDEX}:1:2)`)).toBe(1);
  });

  it.each([
    ['a foreign origin', `    at a (https://cdn.example.test/assets/index-CytBImef.js:1:2)`],
    ['the same host on http', `    at a (http://app.example.test/assets/index-CytBImef.js:1:2)`],
    ['a browser extension', `    at a (chrome-extension://abcdefghijklmnop/assets/index-CytBImef.js:1:2)`],
    ['a blob', `    at a (blob:${ORIGIN}/5b0c7c7e-2f1d-4c1e-9a1b-3c4d5e6f7a8b:1:2)`],
    ['a query', `    at a (${INDEX}?q=rem:1:2)`],
    ['a hash', `    at a (${INDEX}#x:1:2)`],
    ['not under /assets/', `    at a (${ORIGIN}/index-CytBImef.js:1:2)`],
    ['a nested path', `    at a (${ORIGIN}/assets/x/index-CytBImef.js:1:2)`],
    ['a name the bundler would not emit', `    at a (${ORIGIN}/assets/workbox-window.prod.es5-Bd17z0YL.js:1:2)`],
    ['an /assets/ name this page never loaded', `    at a (${ORIGIN}/assets/collector_example_com-ABCDEFGH.js:1:2)`],
    ['an eval with a sourceURL', '    at eval (rem-wedding.js:1:2)'],
    ['line 0', `    at a (${INDEX}:0:2)`],
    ['a line past 9,999,999', `    at a (${INDEX}:10000000:2)`],
  ])('drops %s', (_name, line) => {
    expect(kept(line)).toBe(0);
  });

  it('loadedScripts reads the page scripts, its modulepreload links and script/link resource entries of its own origin', () => {
    document.head.innerHTML = '';
    const s = document.createElement('script');
    s.src = INDEX;
    document.head.append(s);
    const foreign = document.createElement('script');
    foreign.src = 'https://cdn.example.test/assets/lib-AAAAAAAA.js';
    document.head.append(foreign);
    const l = document.createElement('link');
    l.rel = 'modulepreload';
    l.href = STORE;
    document.head.append(l);
    const style = document.createElement('link');
    style.rel = 'stylesheet';
    style.href = `${ORIGIN}/assets/index-AAAAAAAA.css`;
    document.head.append(style);
    const perf = {
      getEntriesByType: () => [
        { name: `${ORIGIN}/assets/OidcSession-bPDBxjhQ.js`, initiatorType: 'script' },
        { name: `${ORIGIN}/assets/auth-CUSRfLd2.js`, initiatorType: 'link' },
        { name: `${ORIGIN}/assets/data-AAAAAAAA.js`, initiatorType: 'fetch' },
        { name: `${ORIGIN}/assets/img-AAAAAAAA.js`, initiatorType: 'img' },
        { name: `${ORIGIN}/assets/q-AAAAAAAA.js?x=1`, initiatorType: 'script' },
      ],
    } as unknown as Performance;
    expect([...loadedScripts(document, perf, ORIGIN)].sort()).toEqual(
      [INDEX, STORE, `${ORIGIN}/assets/OidcSession-bPDBxjhQ.js`, `${ORIGIN}/assets/auth-CUSRfLd2.js`].sort(),
    );
    document.head.innerHTML = '';
  });

  it('loadedScripts survives a browser with no resource timing', () => {
    document.head.innerHTML = '';
    expect(loadedScripts(document, undefined, ORIGIN).size).toBe(0);
    expect(loadedScripts(document, { getEntriesByType: () => { throw new Error('no'); } } as unknown as Performance, ORIGIN).size).toBe(0);
  });
});

describe('the error class, the Connect code and the HTTP status', () => {
  it.each([
    [new Error('x'), ReportErrorClass.ERROR],
    [new TypeError('x'), ReportErrorClass.TYPE_ERROR],
    [new RangeError('x'), ReportErrorClass.RANGE_ERROR],
    [new ReferenceError('x'), ReportErrorClass.REFERENCE_ERROR],
    [new SyntaxError('x'), ReportErrorClass.SYNTAX_ERROR],
    [new EvalError('x'), ReportErrorClass.EVAL_ERROR],
    [new URIError('x'), ReportErrorClass.URI_ERROR],
    [new AggregateError([], 'x'), ReportErrorClass.AGGREGATE_ERROR],
    [new AuthRequiredError('reauth'), ReportErrorClass.AUTH_REQUIRED_ERROR],
    [new ReloadRequiredError(), ReportErrorClass.RELOAD_REQUIRED_ERROR],
    [new NetworkError(new Error('x')), ReportErrorClass.NETWORK_ERROR],
    [new LoginError('storage'), ReportErrorClass.LOGIN_ERROR],
    [new EnrolmentError(409), ReportErrorClass.ENROLMENT_ERROR],
    [Object.assign(new Error('x'), { name: 'ProtocolError' }), ReportErrorClass.PROTOCOL_ERROR],
    [new DOMException('full', 'QuotaExceededError'), ReportErrorClass.DOM_EXCEPTION],
    [new ConnectError('x', Code.Internal), ReportErrorClass.CONNECT_ERROR],
    [Object.assign(new TypeError('x'), { name: 'SomeSubclass' }), ReportErrorClass.TYPE_ERROR],
    [Object.assign(new Error('x'), { name: 'LocalWriteError' }), ReportErrorClass.ERROR],
    ['a string', ReportErrorClass.OTHER],
    [{ name: 'TypeError' }, ReportErrorClass.OTHER],
    [undefined, ReportErrorClass.OTHER],
  ])('%s → class %s', (err, cls) => {
    expect(errorClassOf(err).errorClass).toBe(cls);
  });

  it('a ConnectError carries its code by number, and the app class of its cause when it has one', () => {
    expect(errorClassOf(new ConnectError('x', Code.Internal))).toEqual({
      errorClass: ReportErrorClass.CONNECT_ERROR,
      connectCode: ReportConnectCode.INTERNAL,
      httpStatus: 0,
    });
    for (let code = 1; code <= 16; code++) expect(errorClassOf(new ConnectError('x', code)).connectCode).toBe(code);
    const wrapped = new ConnectError('x', Code.Unknown, undefined, undefined, new EnrolmentError(409));
    expect(errorClassOf(wrapped)).toEqual({
      errorClass: ReportErrorClass.ENROLMENT_ERROR,
      connectCode: ReportConnectCode.UNKNOWN,
      httpStatus: 409,
    });
    // a cause that is not one of the app's classes leaves CONNECT_ERROR
    const plain = new ConnectError('x', Code.Internal, undefined, undefined, new Error('inner'));
    expect(errorClassOf(plain).errorClass).toBe(ReportErrorClass.CONNECT_ERROR);
  });

  it('an EnrolmentError status outside 100-599 is sent as 0', () => {
    expect(errorClassOf(new EnrolmentError(0)).httpStatus).toBe(0);
    expect(errorClassOf(new EnrolmentError(600)).httpStatus).toBe(0);
    expect(errorClassOf(new EnrolmentError(503)).httpStatus).toBe(503);
    expect(errorClassOf(new Error('x')).connectCode).toBe(ReportConnectCode.NONE);
  });
});

describe('the screen and the device', () => {
  it.each([
    ['/', ReportRoute.COLLECTION],
    ['/discover', ReportRoute.DISCOVER],
    ['/stats', ReportRoute.STATS],
    ['/profile', ReportRoute.PROFILE],
    ['/settings', ReportRoute.SETTINGS],
    ['/import', ReportRoute.IMPORT],
    ['/review', ReportRoute.REVIEW],
    ['/privacy', ReportRoute.PRIVACY],
    ['/callback', ReportRoute.CALLBACK],
    ['/figure/5b0c7c7e-2f1d-4c1e-9a1b-3c4d5e6f7a8b', ReportRoute.FIGURE],
    ['/settings/', ReportRoute.SETTINGS],
    ['/prices', ReportRoute.OTHER],
    ['/rem wedding', ReportRoute.OTHER],
    ['', ReportRoute.OTHER],
  ])('%s → %s', (path, route) => {
    expect(routeOf(path)).toBe(route);
  });

  it.each([
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5 Mobile/15E148 Safari/604.1', 5, ReportDevice.IOS_SAFARI],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5 Safari/605.1.15', 5, ReportDevice.IOS_SAFARI],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/151.0 Mobile/15E148 Safari/604.1', 5, ReportDevice.OTHER],
    ['Mozilla/5.0 (Linux; Android 15; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Mobile Safari/537.36', 5, ReportDevice.ANDROID_CHROME],
    ['Mozilla/5.0 (Linux; Android 15; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/151.0.0.0 Mobile Safari/537.36', 5, ReportDevice.OTHER],
    ['Mozilla/5.0 (Android 15; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0', 5, ReportDevice.OTHER],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.7922.34 Safari/537.36', 0, ReportDevice.DESKTOP],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5 Safari/605.1.15', 0, ReportDevice.DESKTOP],
  ])('%s → %s', (ua, touch, device) => {
    expect(deviceOf(ua, touch)).toBe(device);
  });
});

describe('M2 canaries: user data in an error never reaches the report', () => {
  const canaries: string[] = (canaryFile as { canaries: { value: string; repeat?: number }[] }).canaries.map((c) => c.value.repeat(c.repeat ?? 1));

  /** Every place an error can carry text: message, name-free function names, URLs, queries, the cause, a sourceURL. */
  function hostileError(canary: string, pick: number): unknown {
    const enc = encodeURIComponent(canary);
    const fit = canary.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 30) || 'x';
    const lines = [
      `    at ${canary} (${INDEX}:1:2)`,
      `    at Object.${canary} [as go] (${ORIGIN}/assets/${fit}-ABCDEFGH.js:1:2)`,
      `    at f (${INDEX}?q=${enc}:3:4)`,
      `    at f (${ORIGIN}/figure/123?q=${enc}:3:4)`,
      `    at eval (eval at g (${INDEX}:1:9), ${canary}.js:1:1)`,
      `    at h (https://${fit}.example.test/assets/index-CytBImef.js:5:6)`,
      `${canary}@${STORE}:7:8`,
      `    at ${STORE}:9:10`,
    ];
    const kinds = [
      () => withStack(lines, new Error(canary)),
      () => withStack(lines, new TypeError(`Cannot read ${canary}`, { cause: canary })),
      () => new ConnectError(canary, Code.Internal, undefined, undefined, withStack(lines, new Error(canary))),
      () => Object.assign(withStack(lines), { name: canary }),
      () => canary,
      () => ({ message: canary, stack: lines.join('\n') }),
    ];
    return kinds[pick % kinds.length]!();
  }

  it('fast-check, 1000 seeded runs: the stored report JSON carries no canary and passes the contract validator', () => {
    const out: string[] = [];
    fc.assert(
      fc.property(fc.constantFrom(...canaries), fc.nat(), fc.constantFrom('/', '/figure/123', `/discover?q=x`), (canary, pick, path) => {
        const r = buildReport(hostileError(canary, pick), ctx({ pathname: path }));
        const bytes = toJsonString(ClientReportSchema, r);
        out.push(bytes);
        for (const c of canaries) expect(bytes).not.toContain(c);
        expect(validateClientReport(r, NOW)).toBeNull();
        // not vacuous: the real frames of loaded chunks survive beside the hostile ones
        // (the ConnectError's own stack is this test's, and a string has none)
        if ([0, 1, 3, 5].includes(pick % 6)) expect(r.frames.length).toBeGreaterThan(0);
      }),
      { numRuns: 1000, seed: propertySeed() },
    );
    // the LGMOB-2 harness (H4) hands these bytes to the contract's validator as well
    const file = process.env['REPORT_M2_OUT'];
    if (file) writeFileSync(file, `${out.join('\n')}\n`);
  });

  it('a report is never built with a field outside the contract', () => {
    const r = buildReport(new Error('x'), ctx());
    expect(Object.keys(JSON.parse(toJsonString(ClientReportSchema, create(ClientReportSchema, r), { alwaysEmitImplicit: true }))).sort()).toEqual(
      ['buildId', 'connectCode', 'device', 'errorClass', 'frames', 'httpStatus', 'kind', 'minute', 'online', 'repeats', 'reportId', 'route', 'traces'],
    );
  });
});
