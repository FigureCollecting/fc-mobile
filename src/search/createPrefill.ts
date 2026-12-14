// ADD-SEARCH U2: the "Create an entry" form, filled from what the one search field holds (classifyQuery).
// Text is the name; a link (an MFC item link included) is a link, kept and never fetched; a barcode, or an
// MFC id typed with no link, is a note. The user edits every field before anything is saved.
import { classifyQuery } from './classifyQuery';
import { ENTRY_LIMITS, linkUrl, type EntryDraft } from '../storage/labelledFigure';

/** A GTIN-14 as printed: a JAN/EAN-13 loses its leading zero, a real GTIN-14 stays whole. */
const printed = (gtin14: string): string => (gtin14.startsWith('0') ? gtin14.slice(1) : gtin14);

export function createPrefill(input: string): EntryDraft {
  const intent = classifyQuery(input)[0];
  switch (intent?.kind) {
    case 'text':
      return { name: [...intent.query].slice(0, ENTRY_LIMITS.name).join('') };
    case 'url':
      // As the classifier parsed it; the form's check encodes what the contract needs.
      return { name: '', links: [intent.url] };
    case 'mfc': {
      const link = linkUrl(input.normalize('NFKC'));
      return link === null ? { name: '', note: `MFC item ${intent.nativeId}` } : { name: '', links: [link] };
    }
    case 'barcode':
      return { name: '', note: `Barcode ${printed(intent.gtin14)}` };
    default:
      return { name: '' };
  }
}
