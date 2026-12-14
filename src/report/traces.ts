// LGMOB-2: the trace ids a report may carry (report.proto SHAPE LIMITS: only ids this app minted itself for the
// signed-in account). An in-memory ring of the last MAX_REPORT_TRACES ids this page put on a request to our API (the
// traceparent, trace.ts) or on a Push event (origin_trace, the sync engine), newest last. Nothing else enters it:
// never an id read from a response, the store or another tab. It is emptied on sign-out and on an account change
// (auth/session.ts), and when the Diagnostic ids switch goes off, here or in another tab (its storage event), and
// read through originTracesMayLeave(), so no id leaves while ids are off or an off's device-wide clear is still owed;
// a read or a note in that state empties it too. It lives in this page only and dies with it.
import { MAX_REPORT_TRACES } from '@figurecollecting/fc-api-contract';
import { DIAG_IDS_CLEAR_KEY, DIAG_IDS_KEY, onDiagIdsOff } from '../auth/diagIds';
import { originTracesMayLeave } from '../auth/originTraceGate';
import { errorReportsEnabled } from '../config/features';

const TRACE_ID = /^[0-9a-f]{32}$/;
let ring: string[] = [];
let listening = false;

onDiagIdsOff(clearTraces);

/** Another tab turned ids off (or owes their clear): this page forgets its ids too. */
function onStorage(e: StorageEvent): void {
  if ((e.key === DIAG_IDS_KEY && e.newValue !== 'on') || (e.key === DIAG_IDS_CLEAR_KEY && e.newValue !== null) || e.key === null) clearTraces();
}

/** An id this page minted and is sending; kept once, newest last. Ignored in a build without reports. */
export function noteTrace(id: string | undefined): void {
  if (id === undefined || !errorReportsEnabled() || !TRACE_ID.test(id)) return;
  if (!originTracesMayLeave()) {
    clearTraces();
    return;
  }
  if (!listening && typeof globalThis.addEventListener === 'function') {
    listening = true;
    globalThis.addEventListener('storage', onStorage);
  }
  ring = ring.filter((t) => t !== id);
  ring.push(id);
  if (ring.length > MAX_REPORT_TRACES) ring = ring.slice(ring.length - MAX_REPORT_TRACES);
}

/** The ids a report built now may carry: none while ids may not leave (and the ring is emptied), else the ring, oldest first. */
export function recentTraces(): string[] {
  if (!originTracesMayLeave()) {
    clearTraces();
    return [];
  }
  return [...ring];
}

/** Sign-out, another account, ids off: the ring forgets every id. */
export function clearTraces(): void {
  ring = [];
}
