/**
 * NAV-FLOAT (handoff FINAL 11-17; plan section 3): the floating controls' tuning, in one place. These are starting values
 * to tune on the Fold, not finished constants: the tests name them, never their figures. The drives' own constants (the
 * jog's JOG_*, the depth's DEPTH_*) are not here and do not change with these.
 */

/** The one blue every ring, rail, knob and arrow is drawn in (an HSL triple: never white, never gold). */
export const NAV_BLUE = '205 65% 60%';

/**
 * How opaque each part is (Ross 11-17: at rest largely transparent, so no figure is hidden; in use, still muted): the
 * shell's fill, the ring and the rail's outline, the knob and the arrows, and the knob while a thumb holds it.
 */
export const NAV_OPACITY = { fill: 0.14, line: 0.25, knob: 0.55, active: 0.8, look: 0.75 } as const;
/** The knob's glyph (NAV-EYE: cross for Move, turning arrow for Look): a dark blue on the knob, never white. */
export const NAV_GLYPH = 'hsl(205 60% 12% / 0.75)';

/**
 * The hat's ring (CSS px across): compact, and wide once the case's SHORTER side is `wideFrom` px or more (not the width
 * alone: a wide but short scene keeps the compact ring). Its hit shape is the ring's circle.
 */
export const HAT_RING_PX = { compact: 104, wide: 120, wideFrom: 600 } as const;
/** The hat's knob (px across): at full reach (JOG_FULL_PX of thumb travel) its edge touches the ring's. */
export const HAT_KNOB_PX = 36;
/** Where on the ring the eye sits (NAV-EYE), degrees anticlockwise from the right: its upper-left, inboard shoulder. */
export const EYE_SLOT_DEG = 135;
/**
 * NAV-EYE shape (Ross 11-22, "fused"): the eye's bubble, wholly outside the ring but for where it fuses: its centre `at`
 * ring radii out from the hat's centre (at EYE_SLOT_DEG), its radius `r` ring radii. The eye's hit area is the bubble
 * outside the ring, padded outward (navEyeShape's EYE_HIT). The eye glyph is `glyph` of the bubble's width across. A
 * share of the ring, so it grows and shrinks with it.
 */
export const EYE_BUBBLE = { at: 1.21, r: 0.465, glyph: 0.32 } as const;
/**
 * NAV-1127 N2 (Ross 11-27): where on the ring the temporary depth latch sits, degrees anticlockwise from the right: the
 * hat's lower-left shoulder, the eye's bubble mirrored down (F10: "with the same thumb"). Chosen by measurement (the B1a
 * premise probe): the mirror, 225, puts its padded hit area 9 px into the case tabs; 205 to 215 leave it 12 to 0.6 px
 * above them, inside Chromium's touch adjustment (ORB_PX.clear); 200 leaves 18 px.
 */
export const LATCH_SLOT_DEG = 200;
/**
 * NAV-1127 N2: the clear space (px) between the latch's hit area and the Reset chip's 48 px target beside it: Chromium's
 * touch adjustment reach (ORB_PX.clear), so a touch on either edge never goes to the other.
 */
export const LATCH_CLEAR_PX = 16;
/** NAV-1127 N2: the refused cue's colour (an HSL triple; NAV_OPACITY.look): the latch and the Z overlay while refused. */
export const NAV_REFUSED = '0 60% 62%';
/** The eye's hit area is at least this much across (px) each way on the compact touch ring: across, and from the ring out. */
export const EYE_HIT_PX = 48;
/** A tap on the eye: at most this much travel (px) and this long (ms) from press to lift. */
export const EYE_TAP = { slopPx: 10, ms: 500 } as const;
/**
 * NAV-1127 N1 (was NAVLOOK 3b's toggle): a double tap on the hat's centre resets the view: each tap at most `tapMs` long
 * and still (inside the jog's dead zone: a tap that starts a jog never counts), the second pressed at most `gapMs` after
 * the first lifted.
 */
export const HAT_DOUBLE_TAP = { tapMs: 400, gapMs: 300 } as const;
/**
 * NAV-1127 N1: the hat's centre, where a double tap resets (px from the knob's centre, at --nav-k 1): the knob's radius.
 * Scaled with the knob as drawn (the mouse scale draws both smaller).
 */
export const HAT_CENTRE_PX = HAT_KNOB_PX / 2;
/**
 * NAV-1127 N1 (b), R7 (Ross, open): the reset's cue on the hat (NavHatFace): (a) the knob carries the reset arrow and the
 * ring's arrows show the mode, or (b) the knob keeps the mode's glyph with a small reset arrow at its centre.
 */
export type HatResetGlyph = 'a' | 'b';
export const HAT_RESET_GLYPH: HatResetGlyph = 'a';
/**
 * NAV-1127 N1 hint (Ross 11-27): "Double-tap the centre to reset" shows once the view has stood zoomed or off-front this
 * long (ms) with no finger down, for `showMs` (fading in and out), at most `times` times on a device (R6 a).
 */
export const NAV_HINT = { afterMs: 3000, showMs: 4000, times: 3 } as const;
/** Look's accent (an HSL triple; NAV_OPACITY.look): a thin outline on the eye and the ring while the hat drives Look. */
export const NAV_TEAL = '172 55% 50%';

/** The Z rail (px): what is drawn, the larger box that takes the thumb, the knob, and how far the knob shows full reach. */
export const DEPTH_RAIL_PX = { width: 28, height: 92, hitWidth: 56, hitHeight: 132, knob: 24, travel: 34 } as const;

/**
 * NAV-LOGPOSE: the Log-Pose orb (px): what is drawn, the round target that takes the thumb, and the clear space between
 * that target and the Z rail's target below it (handoff: smaller than the sextant concepts, visibly detached). `clear`
 * is Chromium's touch adjustment reach: a touch is retargeted to a button within half its 32 DIP adjustment area, so
 * with less a push begun in the rail's top would go to the orb (measured: with a figure under the orb, 4 px lost touches
 * begun up to 10 px inside the rail's target; 16 px lost none).
 */
export const ORB_PX = { size: 34, hit: 48, clear: 16 } as const;
/**
 * NAV-LOGPOSE, NAV-1127 N6 (Ross's "Phone tilt"): the orb's colours (HSL triples): its dark translucent dial, the thin
 * teal outer ring (quiet OFF, brighter with a soft glow ON), and the pale phone and arcs (teal ON); never gold.
 */
export const ORB_GLOBE = '200 30% 12%';
export const ORB_TEAL = '172 55% 50%';
export const ORB_PALE = '205 15% 82%';

/** Each control's drawn edge, in from the safe area's side (px). */
export const NAV_EDGE_PX = 20;
/**
 * NAV-1127 N7 (Ross 11-27): what a thumb loses at the screen's right edge (px): its contact's centre stops short of the
 * edge, and the phone may reject a touch right at it. The hat's centre stands JOG_FULL_PX (a drag's full speed) plus
 * this in from the safe area's right, so a right drag reaches the top speed a left drag does (FloatingNav's
 * --hat-right). A starting value: the H0 device capture (D11) retunes it.
 */
export const THUMB_EDGE_PX = 24;
/** Each control's drawn bottom, above the case's pull-up tabs (px). */
export const NAV_LIFT_PX = 16;
/** The gap (px) the scene's own low chips keep from a control beside them. */
export const NAV_CHIP_GAP_PX = 12;
/** A mouse-only desktop draws both controls this much smaller (the thumb's travel is the same px). */
export const NAV_MOUSE_SCALE = 0.85;
/**
 * NAVCOVER (option A): a scene shorter than this (px) keeps the camera's frame out of the controls' columns (the controls
 * take a fixed band of about 133 px at its bottom: on a short scene they lay wholly over figures; measured: every scene
 * 335 px tall or less had some, every one 418 px or taller none). The rule holds at the Fold8's widths (443 to 870 px)
 * and on landscape phones; a wider touch panel with a 400 to 500 px scene (a 1024 x 600 tablet: 2 of 106) still has
 * some, as at develop: a width-aware rule is the follow-up NAVCOVER-WIDE.
 */
export const NAV_KEEP_BELOW_PX = 400;
/** NAVCOVER: the gap (px) the camera's frame keeps from each control's column (its hit area's edge). */
export const NAV_KEEP_GAP_PX = 8;
