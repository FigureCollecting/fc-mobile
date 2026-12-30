// PHOTO-USABLE: the figures the server has no photo of, by its last answer for each: what "No photo yet" is said from, in the case,
// the viewer, the pane and on the figure page. One set, written by whoever hears an answer: the image sync (its lists once
// read whole, its record, its recheck, the lists kept at its end) and a figure's own photos (useProductPhotos). Told apart from the pictures: an answer
// may change this and no picture, or list a photo that does not come. For the session that asked, and told to it only.
import { signal } from '@preact/signals';
import { localSession } from '../local/session';

const NO_HEADS: ReadonlySet<string> = new Set();
const withoutPhoto = signal<{ session: unknown; heads: ReadonlySet<string> }>({ session: undefined, heads: NO_HEADS });

export const headsWithoutPhoto = (): ReadonlySet<string> => (withoutPhoto.value.session === localSession.value ? withoutPhoto.value.heads : NO_HEADS);

/** Every figure the server has no photo of, as all the lists were just read. */
export function tellWithoutPhoto(session: unknown, heads: ReadonlySet<string>): void {
  // an answer that comes after its session ended says nothing of the one that stands
  if (session !== localSession.peek()) return;
  const was = withoutPhoto.peek();
  // the same figures again: nothing is drawn again for it
  if (was.session === session && was.heads.size === heads.size && [...heads].every((h) => was.heads.has(h))) return;
  withoutPhoto.value = { session, heads };
}

/** What an answer for one figure said: that it has no photo, or not; every other stays as told. */
export function tellOneWithoutPhoto(session: unknown, head: string, none: boolean): void {
  const heads = new Set(headsWithoutPhoto());
  if (none) heads.add(head);
  else heads.delete(head);
  tellWithoutPhoto(session, heads);
}
