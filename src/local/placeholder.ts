// IMPORT-FILL U6a: a placeholder head. fc-coordinator holds an imported MFC row the catalogue has no card for yet under a
// head it mints from the MFC id, ph('mfc', id): a UUIDv8 with the tag fc1d0001, version 8, variant 10 and the id in 56
// bits, and asks MFC for the figure. A spine product id is v4 and a head this app mints is v5, so neither can match.
// The app reads the head itself (no contract field yet): such a figure is shown as queued for lookup, not as the
// member's own entry, and asked about again like a head whose card is on its way.

/** The tag every placeholder head starts with. */
export const PLACEHOLDER_TAG = 'fc1d0001-';

const PLACEHOLDER = /^fc1d0001-([0-9a-f]{4})-8([0-9a-f]{3})-8([0-9a-f]{3})-00000000([0-9a-f]{4})$/;
/** MFC ids the coordinator queues: 1 to 16 digits, no leading zero (its DEMAND_ID_SHAPE). */
const MAX_ID = 10n ** 16n;

/** The MFC id a placeholder head stands for, or null for any other head. */
export function placeholderMfcId(head: string): string | null {
  const m = PLACEHOLDER.exec(head);
  if (m === null) return null;
  const id = BigInt(`0x${m[1]}${m[2]}${m[3]}${m[4]}`);
  return id >= 1n && id < MAX_ID ? id.toString() : null;
}

/** Whether `head` is a placeholder head: an imported MFC row being looked up. */
export function isPlaceholderHead(head: string): boolean {
  return placeholderMfcId(head) !== null;
}
