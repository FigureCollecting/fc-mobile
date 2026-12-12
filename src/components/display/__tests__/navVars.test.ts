import { describe, it, expect } from 'vitest';
import { KEEP_LEFT_REACH_PX, KEEP_RIGHT_OVERHANG, NAV_KEEP_CSS, NAV_ROOT_CSS } from '../navVars';
import { EYE, EYE_HIT, LATCH, LATCH_HIT, LATCH_OVERHANG } from '../navEyeShape';
import { DEPTH_RAIL_PX, NAV_EDGE_PX, NAV_KEEP_BELOW_PX, NAV_KEEP_GAP_PX, ORB_PX } from '../navTuning';

/** The declarations of the first rule whose selector is exactly `selector` in `css`. */
const rule = (css: string, selector: string) => {
  const at = css.replace(/\/\*.*?\*\//gs, '').split('}').find((r) => r.split('{')[0].trim() === selector);
  expect(at, `a rule for ${selector}`).toBeDefined();
  return at!.split('{')[1];
};

describe('NAVCOVER: the controls\' keep-out columns, in CSS from the controls\' own sizes', () => {
  it('the left column reaches past the Z rail\'s target (the orb above it lies inside it), plus the gap', () => {
    // the rail's target: hitWidth wide, centred on the drawn rail, whose left edge is NAV_EDGE_PX in
    expect(KEEP_LEFT_REACH_PX).toBe(DEPTH_RAIL_PX.width / 2 + DEPTH_RAIL_PX.hitWidth / 2);
    expect(DEPTH_RAIL_PX.width / 2 + ORB_PX.hit / 2, 'the orb\'s target ends inside it').toBeLessThanOrEqual(KEEP_LEFT_REACH_PX);
    expect(rule(NAV_KEEP_CSS, '.cabinet-scene__keep-l')).toContain(
      `width: calc(var(--safe-area-left, 0px) + ${NAV_EDGE_PX}px + ${KEEP_LEFT_REACH_PX}px * var(--nav-k) + ${NAV_KEEP_GAP_PX}px);`,
    );
  });

  it('the right column reaches past the hat and the farther of its eye\'s and its latch\'s hit areas, plus the gap', () => {
    expect(KEEP_RIGHT_OVERHANG * 100).toBe(Math.max(LATCH_OVERHANG, -EYE_HIT.box.x));
    // past what is drawn of both bubbles too
    for (const b of [EYE, LATCH]) expect(-(b.x - b.r)).toBeLessThanOrEqual(KEEP_RIGHT_OVERHANG * 100);
    expect(-LATCH_HIT.box.x).toBeLessThanOrEqual(KEEP_RIGHT_OVERHANG * 100);
    expect(rule(NAV_KEEP_CSS, '.cabinet-scene__keep-r')).toContain(
      `width: calc(var(--safe-area-right, 0px) + var(--hat-right) + var(--hat-size) * ${(1 + KEEP_RIGHT_OVERHANG).toFixed(4)} + ${NAV_KEEP_GAP_PX}px);`,
    );
  });

  it(`the holder is the size container, 0 px wide (over nothing drawn), unseen and untouchable; from ${NAV_KEEP_BELOW_PX} px of height both columns are 0`, () => {
    const holder = rule(NAV_KEEP_CSS, '.cabinet-scene__keep');
    for (const d of ['container-type: size;', 'width: 0;', 'visibility: hidden;', 'pointer-events: none;', 'position: absolute;']) expect(holder).toContain(d);
    expect(NAV_KEEP_CSS).toMatch(new RegExp(`@container \\(min-height: ${NAV_KEEP_BELOW_PX}px\\)\\s*\\{\\s*\\.cabinet-scene__keep-l, \\.cabinet-scene__keep-r \\{ width: 0; \\}`));
  });

  it('the sizes the columns read are on the page\'s root in this one sheet (the scene and FloatingNav both hold it)', () => {
    const root = rule(NAV_ROOT_CSS, ':root');
    for (const v of ['--nav-k:', '--hat-size:', '--hat-right:', '--nav-base:', '--hat-reach:']) expect(root).toContain(v);
  });
});
