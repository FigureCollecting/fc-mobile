/**
 * The floating controls' sizes as custom properties on the page's root (FloatingNav places the controls by them, the
 * scene's chips and NAVCOVER's keep-out columns measure by them). Both FloatingNav and the scene hold this sheet (one
 * sheet, Style counts its holders), so the scene's columns never change when the controls go (a card over the case).
 */
import { CASE_TABS_HEIGHT_PX } from './CaseTabs';
import { JOG_FULL_PX } from './casePose';
import { EYE_HIT, LATCH_OVERHANG } from './navEyeShape';
import { DEPTH_RAIL_PX, HAT_KNOB_PX, HAT_RING_PX, NAV_EDGE_PX, NAV_KEEP_BELOW_PX, NAV_KEEP_GAP_PX, NAV_LIFT_PX, NAV_MOUSE_SCALE, THUMB_EDGE_PX } from './navTuning';

export const NAV_ROOT_CSS = `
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
`;

/** The Z rail's target reaches this far right of the rail's drawn left edge (px at --nav-k 1): the left column's control edge. */
export const KEEP_LEFT_REACH_PX = DEPTH_RAIL_PX.hitWidth - (DEPTH_RAIL_PX.hitWidth - DEPTH_RAIL_PX.width) / 2;
/** How far left of the hat's box (a share of its size) its eye's and its latch's hit areas reach: the right column's control edge. */
export const KEEP_RIGHT_OVERHANG = Math.max(LATCH_OVERHANG, -EYE_HIT.box.x) / 100;

/**
 * NAVCOVER (option A): the controls' two columns, as two empty boxes in the scene the scene reads the widths of: the Z
 * rail's target from the scene's left (the orb above it lies inside it) and the hat with its eye and latch from its right,
 * each plus NAV_KEEP_GAP_PX. Their holder is the size container: from NAV_KEEP_BELOW_PX of scene height up, both are 0.
 * The holder is 0 px wide and first in the scene (under the picture), so it overlaps nothing drawn: a box over the 3D
 * scene changed what Chromium drew of it (e2e/case-depth-occl).
 */
export const NAV_KEEP_CSS = `
  .cabinet-scene__keep {
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    width: 0;
    container-type: size;
    visibility: hidden;
    pointer-events: none;
  }
  .cabinet-scene__keep-l, .cabinet-scene__keep-r { position: absolute; top: 0; height: 0; }
  .cabinet-scene__keep-l { left: 0; width: calc(var(--safe-area-left, 0px) + ${NAV_EDGE_PX}px + ${KEEP_LEFT_REACH_PX}px * var(--nav-k) + ${NAV_KEEP_GAP_PX}px); }
  .cabinet-scene__keep-r { left: 0; width: calc(var(--safe-area-right, 0px) + var(--hat-right) + var(--hat-size) * ${(1 + KEEP_RIGHT_OVERHANG).toFixed(4)} + ${NAV_KEEP_GAP_PX}px); }
  @container (min-height: ${NAV_KEEP_BELOW_PX}px) {
    .cabinet-scene__keep-l, .cabinet-scene__keep-r { width: 0; }
  }
`;
