// LGMOB-2: an error becomes a ClientReport (report.proto). NO FREE TEXT: every field is an enum, a bounded number,
// a bool or one of four fixed shapes, and each is taken from where the contract's SHAPE LIMITS say it may be:
//   report_id  mintReportId() only;
//   build_id   the build constant (VITE_BUILD_ID) only;
//   frames     error-stack-parser on the error's stack, keeping a frame only when its file is one of the app's own
//              chunks THIS page loaded from its own origin (loadedScripts), under /assets/, with no query or hash, in
//              the bundler's name shape; never a function name, a message, a URL or anything else of the stack;
//   traces     only the ids the page minted itself for the signed-in account (traces.ts), given by the caller.
// The error's message, its name's text, its cause's text and any URL are read for nothing but the class below.
import { create } from '@bufbuild/protobuf';
import { ConnectError } from '@connectrpc/connect';
import {
  ClientReportSchema,
  MAX_REPORT_FRAMES,
  mintReportId,
  ReportConnectCode,
  ReportDevice,
  ReportErrorClass,
  ReportFrameSchema,
  ReportRoute,
  type ClientReport,
  type ReportFrame,
  type ReportKind,
} from '@figurecollecting/fc-api-contract';
import ErrorStackParser from 'error-stack-parser';

/** The bundler's emitted chunk name (report.proto frames.asset). */
const ASSET = /^assets\/[A-Za-z0-9_]{1,30}-[A-Za-z0-9_-]{8}\.js$/;
const MAX_POSITION = 9_999_999;

export interface BuildContext {
  kind: ReportKind;
  now: number;
  /** location.pathname at the failure. */
  pathname: string;
  /** location.origin of the page. */
  origin: string;
  /** The page's own loaded chunks (loadedScripts). */
  loaded: ReadonlySet<string>;
  traces: readonly string[];
  /** VITE_BUILD_ID, as built. */
  buildId: string;
  online: boolean;
  userAgent: string;
  maxTouchPoints: number;
  /** For tests; a fresh mintReportId() otherwise. */
  reportId?: string;
}

/** The whole report: never throws on any thrown value. */
export function buildReport(error: unknown, ctx: BuildContext): ClientReport {
  return create(ClientReportSchema, {
    reportId: ctx.reportId ?? mintReportId(),
    kind: ctx.kind,
    ...errorClassOf(error),
    route: routeOf(ctx.pathname),
    frames: framesOf(error, ctx.origin, ctx.loaded),
    traces: [...ctx.traces],
    buildId: ctx.buildId,
    online: ctx.online,
    device: deviceOf(ctx.userAgent, ctx.maxTouchPoints),
    minute: Math.floor(ctx.now / 60_000),
    repeats: 0,
  });
}

/** The app's own error classes, by the name each sets (auth/errors.ts, the sync engine's ProtocolError). */
const APP_CLASSES: ReadonlyMap<string, ReportErrorClass> = new Map([
  ['AuthRequiredError', ReportErrorClass.AUTH_REQUIRED_ERROR],
  ['ReloadRequiredError', ReportErrorClass.RELOAD_REQUIRED_ERROR],
  ['NetworkError', ReportErrorClass.NETWORK_ERROR],
  ['LoginError', ReportErrorClass.LOGIN_ERROR],
  ['EnrolmentError', ReportErrorClass.ENROLMENT_ERROR],
  ['ProtocolError', ReportErrorClass.PROTOCOL_ERROR],
]);

/** The built-in classes, most specific first: a subclass of TypeError reports as TYPE_ERROR. */
const BUILT_IN: readonly [new (...args: never[]) => Error, ReportErrorClass][] = [
  [TypeError, ReportErrorClass.TYPE_ERROR],
  [RangeError, ReportErrorClass.RANGE_ERROR],
  [ReferenceError, ReportErrorClass.REFERENCE_ERROR],
  [SyntaxError, ReportErrorClass.SYNTAX_ERROR],
  [EvalError, ReportErrorClass.EVAL_ERROR],
  [URIError, ReportErrorClass.URI_ERROR],
  [AggregateError, ReportErrorClass.AGGREGATE_ERROR],
];

function classOf(err: unknown): ReportErrorClass {
  if (typeof DOMException !== 'undefined' && err instanceof DOMException) return ReportErrorClass.DOM_EXCEPTION;
  if (!(err instanceof Error)) return ReportErrorClass.OTHER;
  const app = APP_CLASSES.get(err.name);
  if (app !== undefined) return app;
  for (const [type, cls] of BUILT_IN) if (err instanceof type) return cls;
  return ReportErrorClass.ERROR;
}

/** The status an app error carries (EnrolmentError), when it is a real HTTP status. */
function statusOf(err: unknown): number {
  const status = (err as { status?: unknown } | null)?.status;
  return err instanceof Error && err.name === 'EnrolmentError' && Number.isInteger(status) && (status as number) >= 100 && (status as number) <= 599
    ? (status as number)
    : 0;
}

/**
 * error_class, connect_code and http_status. A ConnectError reports its code by number; its class is the app class of
 * its cause when it has one (the transport wraps every DPoP fetch failure with the original as cause), else CONNECT_ERROR.
 */
export function errorClassOf(err: unknown): Pick<ClientReport, 'errorClass' | 'connectCode' | 'httpStatus'> {
  if (err instanceof ConnectError) {
    const cause = err.cause;
    const app = cause instanceof Error ? APP_CLASSES.get(cause.name) : undefined;
    return {
      errorClass: app ?? ReportErrorClass.CONNECT_ERROR,
      // ReportConnectCode mirrors Code by number (report.proto)
      connectCode: err.code as number as ReportConnectCode,
      httpStatus: statusOf(cause),
    };
  }
  return { errorClass: classOf(err), connectCode: ReportConnectCode.NONE, httpStatus: statusOf(err) };
}

/** The app screens by their first path segment (components/layout/AppShell.tsx); anything else is OTHER. */
const ROUTES: ReadonlyMap<string, ReportRoute> = new Map([
  ['', ReportRoute.COLLECTION],
  ['discover', ReportRoute.DISCOVER],
  ['stats', ReportRoute.STATS],
  ['profile', ReportRoute.PROFILE],
  ['settings', ReportRoute.SETTINGS],
  ['import', ReportRoute.IMPORT],
  ['review', ReportRoute.REVIEW],
  ['privacy', ReportRoute.PRIVACY],
  ['callback', ReportRoute.CALLBACK],
  ['figure', ReportRoute.FIGURE],
]);

export function routeOf(pathname: string): ReportRoute {
  if (!pathname.startsWith('/')) return ReportRoute.OTHER;
  return ROUTES.get(pathname.split('/')[1] ?? '') ?? ReportRoute.OTHER;
}

/**
 * The kind of device, read from the browser here and never sent as text. iPadOS Safari reports a Mac with touch.
 * Another browser on iOS (CriOS, FxiOS, EdgiOS) or Android (Samsung, Firefox, Edge, Opera) is OTHER.
 */
export function deviceOf(userAgent: string, maxTouchPoints: number): ReportDevice {
  const ios = /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
  if (ios) return /CriOS|FxiOS|EdgiOS|OPiOS/.test(userAgent) ? ReportDevice.OTHER : ReportDevice.IOS_SAFARI;
  if (/Android/.test(userAgent)) {
    return /Chrome\//.test(userAgent) && !/SamsungBrowser|EdgA|OPR|Firefox/.test(userAgent) ? ReportDevice.ANDROID_CHROME : ReportDevice.OTHER;
  }
  return /Mobi|Tablet/.test(userAgent) ? ReportDevice.OTHER : ReportDevice.DESKTOP;
}

/** The one canonical form a chunk URL is compared in: origin + path, no query, no hash. */
const canonical = (url: URL) => `${url.origin}${url.pathname}`;

function ownChunk(raw: string, origin: string): string | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (url.origin !== origin || url.search !== '' || url.hash !== '' || !/^https?:$/.test(url.protocol)) return undefined;
  return ASSET.test(url.pathname.slice(1)) ? canonical(url) : undefined;
}

/**
 * The scripts this page loaded from its own origin: its script elements, its modulepreload links (Vite adds one for
 * every chunk of the module graph and of each dynamic import), and the resource entries the browser started from a
 * script or a link. Chromium labels a static module import "other" and WebKit "link" (P5); both are preloaded too.
 */
export function loadedScripts(doc: Document, perf: Performance | undefined, origin: string): Set<string> {
  const urls: string[] = [];
  for (const s of Array.from(doc.scripts)) if (s.src) urls.push(s.src);
  for (const l of Array.from(doc.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"]'))) if (l.href) urls.push(l.href);
  try {
    for (const e of perf?.getEntriesByType('resource') ?? []) {
      const t = (e as PerformanceResourceTiming).initiatorType;
      if (t === 'script' || t === 'link') urls.push(e.name);
    }
  } catch {
    // no resource timing: the elements alone
  }
  const out = new Set<string>();
  for (const u of urls) {
    const chunk = ownChunk(u, origin);
    if (chunk !== undefined) out.add(chunk);
  }
  return out;
}

const position = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= MAX_POSITION;

/** At most 10 frames, innermost first, each of one of the page's own loaded chunks; no function name, ever. */
export function framesOf(error: unknown, origin: string, loaded: ReadonlySet<string>): ReportFrame[] {
  const stack = (error as { stack?: unknown } | null)?.stack;
  if (typeof stack !== 'string') return [];
  let parsed: ErrorStackParser.StackFrame[];
  try {
    parsed = ErrorStackParser.parse({ stack } as Error);
  } catch {
    return [];
  }
  const frames: ReportFrame[] = [];
  for (const f of parsed) {
    if (frames.length === MAX_REPORT_FRAMES) break;
    const chunk = typeof f.fileName === 'string' ? ownChunk(f.fileName, origin) : undefined;
    if (chunk === undefined || !loaded.has(chunk) || !position(f.lineNumber) || !position(f.columnNumber)) continue;
    frames.push(create(ReportFrameSchema, { asset: chunk.slice(origin.length + 1), line: f.lineNumber, col: f.columnNumber }));
  }
  return frames;
}
