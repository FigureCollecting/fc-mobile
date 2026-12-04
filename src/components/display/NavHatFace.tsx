/**
 * NAV-1127 N1 (b), R7 (Ross, open): the hat's face, its knob's glyph and the ring's four arrows, in one place so the two
 * options for the reset's cue are one swap (navTuning's HAT_RESET_GLYPH):
 * - (a) the knob always carries the reset arrow (the Reset view chip's symbol); the mode shows on the ring's arrows,
 *   straight chevrons for Move and curved for Look, with Look's teal outline (FloatingNav);
 * - (b) the knob keeps the mode's glyph (Move's cross; Look's is an eye, never the turning arrow the reset is), with a
 *   small reset arrow at its centre; the arrows stay chevrons.
 * Drawn only: nothing here takes a touch.
 */
import type { NavMode } from '../../stores/navMode';
import { HAT_RESET_GLYPH, type HatResetGlyph } from './navTuning';

/** The four arrows, by the way each points (degrees anticlockwise from the right): on the axes, clear of the eye's shoulder. */
const CHEVRONS: readonly (readonly [number, string])[] = [
  [0, '9 6 15 12 9 18'],
  [90, '6 15 12 9 18 15'],
  [180, '15 6 9 12 15 18'],
  [270, '6 9 12 15 18 9'],
];
/** (a) Look's arrows: the same four, bowed. */
const CURVES: readonly (readonly [number, string])[] = [
  [0, 'M9 5.5Q17.5 12 9 18.5'],
  [90, 'M5.5 15Q12 6.5 18.5 15'],
  [180, 'M15 5.5Q6.5 12 15 18.5'],
  [270, 'M5.5 9Q12 17.5 18.5 9'],
];

/** The Reset view chip's own symbol (CabinetScene's ResetChip): a turning arrow back. */
function ResetArrow({ mini = false }: { mini?: boolean }) {
  return (
    <svg class={mini ? 'nav-hat__glyph nav-hat__reset' : 'nav-hat__glyph'} data-glyph={mini ? 'reset-mini' : 'reset'} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width={mini ? 3 : 2.4} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
      <path d="M3 3v5h5" />
    </svg>
  );
}

/** (b) the mode's glyph on the knob: a four-way cross for Move, an eye for Look. */
function ModeGlyph({ mode }: { mode: NavMode }) {
  return (
    <svg class="nav-hat__glyph" data-glyph={mode} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      {mode === 'move' ? (
        <path d="M12 4v16M4 12h16M9 7l3-3 3 3M9 17l3 3 3-3M7 9l-3 3 3 3M17 9l3 3-3 3" />
      ) : (
        <>
          <path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z" />
          <circle cx="12" cy="12" r="3" />
        </>
      )}
    </svg>
  );
}

export function HatFace({ mode, variant = HAT_RESET_GLYPH }: { mode: NavMode; variant?: HatResetGlyph }) {
  const curved = variant === 'a' && mode === 'look';
  return (
    <>
      {(curved ? CURVES : CHEVRONS).map(([deg, shape]) => (
        <svg key={deg} class={`nav-hat__arrow nav-hat__arrow--${deg}`} data-deg={deg} data-shape={curved ? 'curve' : 'chevron'} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          {curved ? <path d={shape} /> : <polyline points={shape} />}
        </svg>
      ))}
      <span class="nav-hat__knob" aria-hidden="true">
        {variant === 'a' ? (
          <ResetArrow />
        ) : (
          <>
            <ModeGlyph mode={mode} />
            <ResetArrow mini />
          </>
        )}
      </span>
    </>
  );
}
