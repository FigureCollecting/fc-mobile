/**
 * NAV-EYE (handoff FINAL 11-17 B, ref 02): the eye fused to the hat's upper-left, inboard shoulder, wholly outside its
 * ring in a bubble of the hat's outline (navEyeShape, Ross 11-22). One tap (EYE_TAP: little travel, quickly lifted)
 * latches the hat Move <-> Look; Enter or Space on it does too. Its hit area (navEyeShape's EYE_HIT) is the bubble
 * outside the ring, padded outward: a press inside the ring is the hat's (chal2 SHOULD-1). NAVLOOK 2a: pressed and
 * slid off it onto the hat, the hat takes the finger (`onSlide`) as a temporary Look until it lifts. A press that slides
 * anywhere else, or is held, is nothing.
 */
import { useRef } from 'preact/hooks';
import { EYE_GLYPH_VIEWBOX } from './navEyeShape';
import { EYE_TAP } from './navTuning';

interface Press {
  readonly id: number;
  readonly x0: number;
  readonly y0: number;
  readonly t0: number;
  travel: number;
}

interface NavEyeProps {
  /** Look is latched. */
  pressed: boolean;
  /** A temporary Look (the slide) has the hat. */
  held: boolean;
  /** The tap: Move <-> Look. */
  onToggle(): void;
  /** The finger has slid onto the hat, clear of the eye: the hat takes it (true) or is busy with another (false). */
  onSlide(e: PointerEvent): boolean;
}

/**
 * Is (x, y) on the hat's disc and clear of a bubble's whole circle (the eye's, or NAV-1127 N2's depth latch's): where a
 * slide from it becomes the hat's. Past the bubble, not just past the seam, so a tap that jitters across the seam is
 * still a tap.
 */
export function onHat(bubble: HTMLElement, x: number, y: number): boolean {
  const h = bubble.parentElement!.getBoundingClientRect();
  const e = bubble.getBoundingClientRect();
  const inHat = Math.hypot(x - (h.left + h.width / 2), y - (h.top + h.height / 2)) <= h.width / 2;
  const inEye = Math.hypot(x - (e.left + e.width / 2), y - (e.top + e.height / 2)) <= e.width / 2;
  return inHat && !inEye;
}

export function NavEye({ pressed, held, onToggle, onSlide }: NavEyeProps) {
  const press = useRef<Press | null>(null);

  const mine = (e: PointerEvent) => {
    // the eye's pointers are its own: none reaches the hat it sits on
    e.stopPropagation();
    const p = press.current;
    return p !== null && p.id === e.pointerId ? p : null;
  };
  // a pointercancel or the capture lost (the browser's, or the hat's when it took the slide): no tap
  const drop = (e: PointerEvent) => {
    if (mine(e)) press.current = null;
  };

  return (
    <button
      type="button"
      class="nav-eye"
      data-nav="eye"
      aria-label="Look mode"
      aria-pressed={pressed ? 'true' : 'false'}
      data-held={held ? '' : undefined}
      onPointerDown={(e) => {
        e.stopPropagation();
        if (press.current) return;
        try {
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        } catch {
          /* a synthetic pointer cannot be captured */
        }
        // the input's own time, not the handler's: a busy frame runs handlers late and must not stretch a tap
        press.current = { id: e.pointerId, x0: e.clientX, y0: e.clientY, t0: e.timeStamp, travel: 0 };
      }}
      onPointerMove={(e) => {
        const p = mine(e);
        if (!p) return;
        p.travel = Math.max(p.travel, Math.hypot(e.clientX - p.x0, e.clientY - p.y0));
        if (onHat(e.currentTarget as HTMLElement, e.clientX, e.clientY) && onSlide(e)) press.current = null;
      }}
      onPointerUp={(e) => {
        const p = mine(e);
        if (!p) return;
        press.current = null;
        if (p.travel <= EYE_TAP.slopPx && e.timeStamp - p.t0 <= EYE_TAP.ms) onToggle();
      }}
      onPointerCancel={drop}
      onLostPointerCapture={drop}
      // a pointer's tap toggled at its lift; a keyboard's Enter or Space is a click with no pointer (detail 0)
      onClick={(e) => {
        e.stopPropagation();
        if (e.detail === 0) onToggle();
      }}
    >
      <svg class="nav-eye__glyph" viewBox={EYE_GLYPH_VIEWBOX} fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z" />
        <circle cx="12" cy="12" r="3" />
      </svg>
    </button>
  );
}
