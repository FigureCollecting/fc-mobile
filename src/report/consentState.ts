// LGMOB-2 U3b: what the screens read of error-report consent, and their words. Small and in the main bundle: the
// sheet (ReportPrompt) and the Settings switch read `reportConsent`, which start.ts sets once its lazy chunk has made
// the controller (consent.ts); in a build without VITE_ERROR_REPORTS it stays undefined and neither is drawn.
import { signal, type ReadonlySignal } from '@preact/signals';

/**
 * The words (Ross's Q1 a, 12-14; Q2 a: never "anonymous"). `pause` is F-5: a pause the sender keeps after a limit or a
 * missing route holds a tapped Send too.
 */
export const REPORT_TEXT = {
  ask: 'Something went wrong. Send us a report? It has nothing you typed.',
  send: 'Send',
  notNow: 'Not now',
  always: 'Always send (you can turn this off any time in your profile)',
  see: 'See what is sent',
  number: (id: string) => `Report number ${id}`,
  sent: 'Sent.',
  waiting: 'Not sent yet. It stays on this phone and goes when it can.',
  pause: 'Sending pauses for 1 hour after too many reports, and for 24 hours if our server is not taking them yet. A report you send waits for the pause too.',
  notSent: 'Not sent. It was deleted from this phone.',
  close: 'Done',
  settingsLabel: 'Error reports: always send',
  settingsNote: 'When this is off, the app asks before it sends an error report. It applies to the account signed in now.',
} as const;

/**
 * What the sheet shows: `ask` waits for an answer; `sending` while a tapped Send runs; then `sent`, `waiting` (kept on
 * the device: offline, a backoff or a pause) or `not-sent` (the server refused it and it was deleted).
 */
export type ReportAskState = 'ask' | 'sending' | 'sent' | 'waiting' | 'not-sent';

export interface ReportAsk {
  /** The report id, shown as its number. */
  id: string;
  /** The Submit request body exactly as the transport sends it (compact Connect JSON, trace ids already stripped). */
  body: string;
  state: ReportAskState;
}

export interface ReportConsent {
  /** The draft the sheet asks about now, or the result of its Send until closed. */
  readonly ask: ReadonlySignal<ReportAsk | undefined>;
  /** The signed-in account's Always send; undefined while nobody is signed in. */
  readonly always: ReadonlySignal<boolean | undefined>;
  /** Send (with Always turned on first when `always`), or Not now. */
  answer(send: boolean, always?: boolean): Promise<void>;
  /** Closes a running Send (it goes on; its result is not shown) or the result of a Send. */
  close(): void;
  /** The Settings switch: the signed-in account's Always send. */
  setAlways(on: boolean): Promise<void>;
}

/** Set by start.ts in a build with error reports. */
export const reportConsent = signal<ReportConsent | undefined>(undefined);
