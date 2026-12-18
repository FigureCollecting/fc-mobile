/**
 * NAV-FLOAT (handoff FINAL 11-17): the case's two floating controls: the left Z rail (NavDepth) and the right XY hat
 * (NavHat), where the centre cluster was (the depth rocker in the tabs' Reserved slot and the tab bar's raised + as the
 * jog). Shown only while a Free camera case offers its jog (stores/jog). They sit in document.body, like the case tabs:
 * the scene never sees a pointer of theirs, so two thumbs on the two controls are never its pinch. Their wrapper has
 * no box; only the hat's circle and the rail's box, each fixed by itself, take a touch: a figure beside either is tapped.
 * They float lower-left and lower-right, above the pull-up tabs and inside the safe area, over the column the case is in
 * (`within`: beside an open Info pane the hat stays over the case). Drawn in one subdued blue, largely transparent at
 * rest (navTuning), with no backdrop-filter and no shadow: they composite over a scene near its GPU budget.
 */
import { createPortal } from 'preact/compat';
import { useLayoutEffect, useRef } from 'preact/hooks';
import type { RefObject } from 'preact';
import { useJogStore } from '../../stores/jog';
import { Style } from '../../styles/Style';
import { CASE_TABS_HEIGHT_PX } from './CaseTabs';
import { NavDepth } from './NavDepth';
import { NavHat } from './NavHat';
import { NavHint } from './NavHint';
import { NavOrb } from './NavOrb';
import { EYE, EYE_GLYPH_BOX, EYE_HIT, LATCH, LATCH_HIT, LATCH_OVERHANG } from './navEyeShape';
import { DEPTH_RAIL_PX, HAT_KNOB_PX, HAT_RING_PX, LATCH_CLEAR_PX, NAV_BLUE, NAV_CHIP_GAP_PX, NAV_EDGE_PX, NAV_GLYPH, NAV_LIFT_PX, NAV_MOUSE_SCALE, NAV_OPACITY, NAV_REFUSED, NAV_TEAL, THUMB_EDGE_PX } from './navTuning';
import { JOG_FULL_PX } from './casePose';

interface FloatingNavProps {
  /** The column the case is drawn in: the controls keep inside its left and right edges. Absent: the window's. */
  within?: RefObject<HTMLElement>;
  /**
   * A card or list of the page's own lies over the case (the View card, the do-not-fit list): the controls go while it does, or
   * they would float over it (they are in document.body, above the page) and take its touches. A drive held then stops.
   */
  hidden?: boolean;
}

export function FloatingNav({ within, hidden = false }: FloatingNavProps) {
  const offered = useJogStore((s) => s.target);
  const target = hidden ? null : offered;
  const layer = useRef<HTMLDivElement>(null);
  const shown = target !== null;

  // the column's insets from the window's sides, kept as it resizes (the Info pane opening beside it) and as the window does;
  // and the hat's ring, chosen by the column's SHORTER side: a wide but short scene (the cover held sideways, the open
  // panel) keeps the compact ring, which lies over fewer of its figures. On the page's root, where the scene's own chips
  // read --hat-size too.
  useLayoutEffect(() => {
    const column = within?.current;
    const node = layer.current;
    if (!shown || !column || !node) return;
    const root = document.documentElement;
    const place = () => {
      const box = column.getBoundingClientRect();
      node.style.setProperty('--nav-left', `${Math.max(0, box.left)}px`);
      node.style.setProperty('--nav-right', `${Math.max(0, root.clientWidth - box.right)}px`);
      const ring = Math.min(box.width, box.height) >= HAT_RING_PX.wideFrom ? HAT_RING_PX.wide : HAT_RING_PX.compact;
      root.style.setProperty('--hat-ring', `${ring}px`);
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(column);
    window.addEventListener('resize', place);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      root.style.removeProperty('--hat-ring');
    };
  }, [shown, within]);

  if (target === null) return null;
  return createPortal(
    <div class="floating-nav" ref={layer} role="region" aria-label="Camera controls">
      {target.tilt && <NavOrb tilt={target.tilt} />}
      {target.depth && <NavDepth depth={target.depth} />}
      <NavHat jog={target} />
      {target.reset && <NavHint />}
      <Style css={styles} />
    </div>,
    document.body,
  );
}

const hsl = (alpha: number) => `hsl(${NAV_BLUE} / ${alpha})`;
const rail = DEPTH_RAIL_PX;
/** The rail's larger target reaches this far (px) round what is drawn: at its sides, and above and below. */
const RAIL_PAD_X = (rail.hitWidth - rail.width) / 2;
const RAIL_PAD_Y = (rail.hitHeight - rail.height) / 2;
/** A length in the hat's box (navEyeShape: 100 units across) as a share of it. */
const pct = (units: number) => `${units.toFixed(3)}%`;
/** A length in the hat's units as a share of the eye's box (its bubble, 2 * EYE.r across). */
const eyePct = (units: number) => pct((100 * units) / (2 * EYE.r));
/** A length in the hat's units as a share of the latch's box (its bubble, 2 * LATCH.r across). */
const latchPct = (units: number) => pct((100 * units) / (2 * LATCH.r));
/** The Reset chip's 48 px target reaches this far (px) round its 40 px button (CabinetScene's ::before, inset -4px). */
const CHIP_PAD_PX = 4;
/** How far the eye's bubble reaches above the hat's box, as a share of the hat's size (0 when it does not). */
const EYE_ABOVE = Math.max(0, EYE.r - EYE.y) / 100;

const styles = `
  :root {
    --nav-k: 1;
    --hat-size: calc(var(--hat-ring, ${HAT_RING_PX.compact}px) * var(--nav-k));
    --hat-reach: calc((var(--hat-size) - ${HAT_KNOB_PX}px * var(--nav-k)) / 2);
    --nav-base: calc(var(--bottom-nav-height) + var(--safe-area-bottom, 0px) + ${CASE_TABS_HEIGHT_PX}px + ${NAV_LIFT_PX}px);
    /* NAV-1127 N7: the hat's right edge in from the safe area's: its centre a full-speed drag plus a thumb's edge loss in */
    --hat-right: max(${NAV_EDGE_PX}px, ${JOG_FULL_PX + THUMB_EDGE_PX}px - var(--hat-size) / 2);
  }
  @media (hover: hover) and (pointer: fine) {
    :root { --nav-k: ${NAV_MOUSE_SCALE}; }
  }
  /* no box of its own: each control is fixed by itself, so nothing lies across the scene between them (a box over the
     whole scene changed what Chromium drew of the 3D scene under it: e2e/case-depth-occl) and no touch can land on it */
  .floating-nav {
    display: contents;
    --nav-fill: ${hsl(NAV_OPACITY.fill)};
    --nav-line: ${hsl(NAV_OPACITY.line)};
    --nav-knob: ${hsl(NAV_OPACITY.knob)};
    --nav-active: ${hsl(NAV_OPACITY.active)};
    --nav-teal: hsl(${NAV_TEAL} / ${NAV_OPACITY.look});
  }
  /* will-change: each control is a compositing layer of its own, the size of its box; without it Chromium squashed the
     hat, the rail and the pull-up tabs into one layer the width of the screen, from the rail's top down to the tab bar */
  .nav-hat {
    position: fixed;
    z-index: 98;
    will-change: transform;
    right: calc(max(var(--safe-area-right, 0px), var(--nav-right, 0px)) + var(--hat-right));
    bottom: var(--nav-base);
    width: var(--hat-size);
    height: var(--hat-size);
    box-sizing: border-box;
    border-radius: 50%;
    color: var(--nav-knob);
    pointer-events: auto;
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
  }
  /* NAV-EYE shape (Ross 11-22): the hat's fill and ring are one outline with the eye's bubble (navEyeShape), drawn over
     the hat's box and out past it to the bubble; it takes no touch (the hat's circle and the eye's do) */
  .nav-hat__shell { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; pointer-events: none; }
  .nav-hat__outline { fill: var(--nav-fill); stroke: var(--nav-line); stroke-width: 1.5px; vector-effect: non-scaling-stroke; }
  /* the seam: the ring's arc under the eye, in the ring's own stroke (both references draw it) */
  .nav-hat__seam { fill: none; stroke: var(--nav-line); stroke-width: 1.5px; vector-effect: non-scaling-stroke; }
  /* (5.5 px: where they were inside the 1.5 px border the ring was before it was the outline) */
  .nav-hat__arrow { position: absolute; pointer-events: none; }
  .nav-hat__arrow--0 { right: 5.5px; top: calc(50% - 8px); }
  .nav-hat__arrow--90 { top: 5.5px; left: calc(50% - 8px); }
  .nav-hat__arrow--180 { left: 5.5px; top: calc(50% - 8px); }
  .nav-hat__arrow--270 { bottom: 5.5px; left: calc(50% - 8px); }
  .nav-hat__knob {
    position: absolute;
    left: calc(50% - ${HAT_KNOB_PX / 2}px * var(--nav-k));
    top: calc(50% - ${HAT_KNOB_PX / 2}px * var(--nav-k));
    width: calc(${HAT_KNOB_PX}px * var(--nav-k));
    height: calc(${HAT_KNOB_PX}px * var(--nav-k));
    border-radius: 50%;
    background: var(--nav-knob);
    pointer-events: none;
    transform: translate(calc(var(--hat-x, 0) * var(--hat-reach)), calc(var(--hat-y, 0) * var(--hat-reach)));
  }
  .nav-hat[data-jogging] .nav-hat__knob { background: var(--nav-active); }
  /* the knob's glyph (a cross for Move, a turning arrow for Look): dark on the knob, never white */
  .nav-hat__glyph {
    position: absolute;
    inset: 22%;
    width: 56%;
    height: 56%;
    color: ${NAV_GLYPH};
    pointer-events: none;
  }
  /* NAV-1127 R7 (b) only: the small reset arrow at the knob's centre, on a disc of the knob's own colour over the mode's glyph */
  .nav-hat__glyph.nav-hat__reset { inset: 33%; width: 34%; height: 34%; border-radius: 50%; background: var(--nav-knob); }
  /* NAV-EYE: Look's thin teal outline on the whole fused outline, the ring and the eye's bubble, and the seam */
  .nav-hat[data-mode='look'] .nav-hat__outline, .nav-hat[data-mode='look'] .nav-hat__seam { stroke: var(--nav-teal); }
  /* the eye: its box is its bubble (navEyeShape's EYE), outside the ring at EYE_SLOT_DEG; a share of the hat's box, as
     the outline is. It takes no touch itself: its ::before does */
  .nav-eye {
    position: absolute;
    z-index: 1;
    left: ${pct(EYE.x - EYE.r)};
    top: ${pct(EYE.y - EYE.r)};
    width: ${pct(2 * EYE.r)};
    height: ${pct(2 * EYE.r)};
    margin: 0;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: var(--nav-knob);
    display: grid;
    place-items: center;
    pointer-events: none;
    touch-action: none;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  /* chal2 SHOULD-1 (ruling 11-22): the eye's hit area (navEyeShape's EYE_HIT), drawn nowhere: the bubble outside the ring
     (inside it, the seam's other side, is the hat's), padded outward into the scene; a share of the eye's box */
  .nav-eye::before {
    content: '';
    position: absolute;
    left: ${eyePct(EYE_HIT.box.x - (EYE.x - EYE.r))};
    top: ${eyePct(EYE_HIT.box.y - (EYE.y - EYE.r))};
    width: ${eyePct(EYE_HIT.box.w)};
    height: ${eyePct(EYE_HIT.box.h)};
    clip-path: ${EYE_HIT.clip};
    pointer-events: auto;
    touch-action: none;
    cursor: pointer;
  }
  /* the glyph, centred in the bubble, wholly outside the ring */
  .nav-eye__glyph { position: relative; width: ${pct((100 * EYE_GLYPH_BOX.w) / (2 * EYE.r))}; height: ${pct((100 * EYE_GLYPH_BOX.h) / (2 * EYE.r))}; pointer-events: none; }
  .nav-eye[aria-pressed='true'], .nav-eye[data-held] { color: var(--nav-teal); }
  .nav-eye:focus-visible { outline: 2px solid var(--nav-active); outline-offset: 1px; }
  /* NAV-1127 N2: the depth latch's bubble on the lower-left shoulder: filled under the ring's outline (the ring's stroke
     through it is its seam), its arc outside the ring in the ring's own stroke */
  .nav-hat__latch-fill { fill: var(--nav-fill); stroke: none; }
  .nav-hat__latch-arc { fill: none; stroke: var(--nav-line); stroke-width: 1.5px; vector-effect: non-scaling-stroke; }
  .nav-hat[data-mode='look'] .nav-hat__latch-arc { stroke: var(--nav-teal); }
  /* the latch: its box is its bubble (navEyeShape's LATCH), as the eye's; it takes no touch itself: its ::before does */
  .nav-latch {
    position: absolute;
    z-index: 1;
    left: ${pct(LATCH.x - LATCH.r)};
    top: ${pct(LATCH.y - LATCH.r)};
    width: ${pct(2 * LATCH.r)};
    height: ${pct(2 * LATCH.r)};
    border-radius: 50%;
    color: var(--nav-knob);
    display: grid;
    place-items: center;
    pointer-events: none;
    touch-action: none;
  }
  /* its hit area (LATCH_HIT), drawn nowhere: the bubble outside the ring, padded outward into the scene */
  .nav-latch::before {
    content: '';
    position: absolute;
    left: ${latchPct(LATCH_HIT.box.x - (LATCH.x - LATCH.r))};
    top: ${latchPct(LATCH_HIT.box.y - (LATCH.y - LATCH.r))};
    width: ${latchPct(LATCH_HIT.box.w)};
    height: ${latchPct(LATCH_HIT.box.h)};
    clip-path: ${LATCH_HIT.clip};
    pointer-events: auto;
    touch-action: none;
  }
  .nav-latch__glyph { position: relative; width: 46%; height: 46%; pointer-events: none; }
  .nav-latch[data-held] { color: var(--nav-teal); }
  /* NAV-1127 N2: while the latch holds the hat, the left rail's shape over the dial (its pill and chevrons, its own size,
     scaled with the controls): the up and down meaning; the side arrows go (the drag's sideways is ignored) */
  .nav-hat__zrail {
    position: absolute;
    left: calc(50% - ${rail.width / 2}px * var(--nav-k));
    top: calc(50% - ${rail.height / 2}px * var(--nav-k));
    width: calc(${rail.width}px * var(--nav-k));
    height: calc(${rail.height}px * var(--nav-k));
    color: var(--nav-knob);
    pointer-events: none;
  }
  .nav-hat__zrail::before { content: ''; position: absolute; inset: 0; box-sizing: border-box; border-radius: var(--radius-full); border: 1.5px solid var(--nav-line); }
  .nav-hat__zend { position: absolute; left: calc(50% - 7px); width: 14px; height: 14px; }
  .nav-hat__zend--start { top: 2px; }
  .nav-hat__zend--end { bottom: 2px; }
  .nav-hat[data-mode='depth'] .nav-hat__arrow { visibility: hidden; }
  /* refused (the Z rail already holds the depth): the latch and the overlay turn the refused colour, the overlay struck through */
  .nav-hat[data-refused] .nav-hat__zrail, .nav-hat[data-refused] .nav-latch { color: hsl(${NAV_REFUSED} / ${NAV_OPACITY.look}); }
  .nav-hat[data-refused] .nav-hat__zrail::before { border-color: currentColor; }
  .nav-hat[data-refused] .nav-hat__zrail::after { content: ''; position: absolute; left: 50%; top: 0; height: 100%; border-left: 2px solid currentColor; transform: rotate(35deg); }
  .nav-depth {
    position: fixed;
    z-index: 98;
    will-change: transform;
    left: calc(max(var(--safe-area-left, 0px), var(--nav-left, 0px)) + ${NAV_EDGE_PX}px - ${RAIL_PAD_X}px * var(--nav-k));
    bottom: calc(var(--nav-base) - ${RAIL_PAD_Y}px * var(--nav-k));
    width: calc(${rail.hitWidth}px * var(--nav-k));
    height: calc(${rail.hitHeight}px * var(--nav-k));
    color: var(--nav-knob);
    pointer-events: auto;
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
  }
  .nav-depth::before {
    content: '';
    position: absolute;
    inset: calc(${RAIL_PAD_Y}px * var(--nav-k)) calc(${RAIL_PAD_X}px * var(--nav-k));
    box-sizing: border-box;
    border-radius: var(--radius-full);
    background: var(--nav-fill);
    border: 1.5px solid var(--nav-line);
  }
  .nav-depth__knob {
    position: absolute;
    left: calc(50% - ${rail.knob / 2}px * var(--nav-k));
    top: calc(50% - ${rail.knob / 2}px * var(--nav-k));
    width: calc(${rail.knob}px * var(--nav-k));
    height: calc(${rail.knob}px * var(--nav-k));
    border-radius: 50%;
    background: var(--nav-knob);
    pointer-events: none;
    transform: translateY(calc(var(--depth-k, 0) * ${rail.travel}px * var(--nav-k)));
  }
  .nav-depth[data-rocking] .nav-depth__knob { background: var(--nav-active); }
  .nav-depth__end { position: absolute; left: calc(50% - 7px); pointer-events: none; }
  .nav-depth__end--start { top: calc(${RAIL_PAD_Y}px * var(--nav-k) + 2px); }
  .nav-depth__end--end { bottom: calc(${RAIL_PAD_Y}px * var(--nav-k) + 2px); }
  /* the scene's own low chips (Reset view, the do-not-fit chip) stand inboard of the two controls while they float */
  /* NAV-1127 N2: the Reset chip also clears the depth latch's hit area, LATCH_OVERHANG of the hat's size left of its box,
     by LATCH_CLEAR_PX past its own 4 px target pad (CabinetScene's ::before) */
  .cabinet-scene .cabinet-scene__reset { right: calc(var(--safe-area-right, 0px) + var(--hat-right) + var(--hat-size) * ${(1 + LATCH_OVERHANG / 100).toFixed(4)} + ${LATCH_CLEAR_PX + CHIP_PAD_PX}px); }
  .cabinet-scene .cabinet-scene__misfit { left: calc(var(--safe-area-left, 0px) + ${NAV_EDGE_PX}px + ${rail.width + RAIL_PAD_X}px * var(--nav-k) + ${NAV_CHIP_GAP_PX}px); }
  /* NAV-1218-W: the far cue stands NAV_CHIP_GAP_PX above the hat and its eye bubble (EYE_ABOVE of the hat's size over its
     box), still centred: in the low strip it lay over the depth latch and the hat on a narrow phone (360 and 412 px wide).
     A short scene (the cover held sideways) keeps it in its lower half; it is wide there, so the cue is clear of the hat. */
  .cabinet-scene .cabinet-scene__far-cue { bottom: min(calc(${NAV_LIFT_PX}px + var(--hat-size) * ${(1 + EYE_ABOVE).toFixed(4)} + ${NAV_CHIP_GAP_PX}px), calc(50% - 24px)); }
`;
