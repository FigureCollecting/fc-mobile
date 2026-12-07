/**
 * NAV-1127 N2 (Ross 11-27): the temporary depth latch, fused to the hat's lower-left shoulder (LATCH_SLOT_DEG) as the eye
 * is to its upper-left, wholly outside the ring in a bubble of the hat's outline. "Like the top-left eye's drag latch but
 * with NO tap toggle": pressed and slid off it onto the hat, the hat takes the finger (`onSlide`) as a temporary depth
 * until it lifts; a tap, a hold or a slide anywhere else is nothing. Its hit area is the bubble outside the ring, padded
 * outward (navEyeShape's LATCH_HIT); a press inside the ring is the hat's. Not a button: it has no action of its own to
 * click or key, and the Z rail is the depth's keyboard-free control beside it.
 */
import { useRef } from 'preact/hooks';
import { onHat } from './NavEye';

interface Press {
  readonly id: number;
}

interface NavLatchProps {
  /** A temporary depth (the slide) has the hat. */
  held: boolean;
  /** The finger has slid onto the hat, clear of the latch: the hat takes it (true) or is busy with another (false). */
  onSlide(e: PointerEvent): boolean;
}

export function NavLatch({ held, onSlide }: NavLatchProps) {
  const press = useRef<Press | null>(null);

  const mine = (e: PointerEvent) => {
    // the latch's pointers are its own: none reaches the hat it sits on
    e.stopPropagation();
    const p = press.current;
    return p !== null && p.id === e.pointerId ? p : null;
  };
  // the lift, a pointercancel or the capture lost (the browser's, or the hat's when it took the slide): nothing
  const drop = (e: PointerEvent) => {
    if (mine(e)) press.current = null;
  };

  return (
    <div
      class="nav-latch"
      data-nav="latch"
      role="img"
      aria-label="Depth latch: press and slide onto the hat to move closer or back"
      data-held={held ? '' : undefined}
      onPointerDown={(e) => {
        e.stopPropagation();
        if (press.current) return;
        try {
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        } catch {
          /* a synthetic pointer cannot be captured */
        }
        press.current = { id: e.pointerId };
      }}
      onPointerMove={(e) => {
        if (!mine(e)) return;
        if (onHat(e.currentTarget as HTMLElement, e.clientX, e.clientY) && onSlide(e)) press.current = null;
      }}
      onPointerUp={drop}
      onPointerCancel={drop}
      onLostPointerCapture={drop}
      onClick={(e) => e.stopPropagation()}
    >
      <ZGlyph class="nav-latch__glyph" />
    </div>
  );
}

/** The Z rail's shape in small (its pill and its two chevrons, up is closer): the latch's glyph. */
function ZGlyph({ class: cls }: { class: string }) {
  return (
    <svg class={cls} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect x="7.5" y="1.5" width="9" height="21" rx="4.5" />
      <polyline points="9.5 8.5 12 6 14.5 8.5" />
      <polyline points="9.5 15.5 12 18 14.5 15.5" />
    </svg>
  );
}
