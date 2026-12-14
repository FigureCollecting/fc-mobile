// When a queued edit's origin_trace may leave the phone (LGMOB M2), in one place. The sync engine applies it to
// the Push it is about to send, and the DPoP fetch applies it again to the body of every attempt it makes (a
// use_dpop_nonce retry, a replay after a token refresh), because the switch can go off while a call is in flight.
// A Push without its ids is still the same Push to the coordinator: C3 leaves origin_trace out of replay identity.
// An error report's traces (LGMOB-2, ReportService/Submit) are the same ids and are stripped the same way.
import { clone, fromJsonString, toJsonString } from '@bufbuild/protobuf';
import { PushRequestSchema, ReportService, SubmitRequestSchema, SyncService, type PushRequest } from '@figurecollecting/fc-api-contract';
import { diagIdsClearPending, diagIdsOn } from './diagIds';

/** Ids may leave only while the switch is on and no off's device-wide clear is still owed. */
export function originTracesMayLeave(): boolean {
  return diagIdsOn() && diagIdsClearPending() === undefined;
}

/** The request with every event's origin_trace taken off. */
export function withoutOriginTraces(request: PushRequest): PushRequest {
  const copy = clone(PushRequestSchema, request);
  for (const event of copy.events) delete event.originTrace;
  return copy;
}

const PUSH_PATH = `/${SyncService.typeName}/${SyncService.method.push.name}`;
const SUBMIT_PATH = `/${ReportService.typeName}/${ReportService.method.submit.name}`;

function readable(body: BodyInit | null | undefined, what: string): string {
  if (!ArrayBuffer.isView(body) && typeof body !== 'string') {
    throw new Error(`a ${what} body that cannot be read for diagnostic ids is not sent while they are off`);
  }
  return typeof body === 'string' ? body : new TextDecoder().decode(body);
}

/**
 * The body one DPoP attempt sends to `url`: a Push's Connect JSON body without origin_trace, and a report Submit's
 * without its traces, while ids may not leave; else the body as given. Such a body it cannot read then is refused,
 * not sent.
 */
export function attemptBody(url: URL, body: BodyInit | null | undefined): BodyInit | null | undefined {
  if (originTracesMayLeave()) return body;
  if (url.pathname.endsWith(PUSH_PATH)) {
    const text = readable(body, 'Push');
    return new TextEncoder().encode(toJsonString(PushRequestSchema, withoutOriginTraces(fromJsonString(PushRequestSchema, text))));
  }
  if (url.pathname.endsWith(SUBMIT_PATH)) {
    const request = fromJsonString(SubmitRequestSchema, readable(body, 'report'));
    if (request.report !== undefined) request.report.traces = [];
    return new TextEncoder().encode(toJsonString(SubmitRequestSchema, request));
  }
  return body;
}
