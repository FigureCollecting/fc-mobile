import { describe, it, expect } from 'vitest';
import { IKEA_DETOLF, IKEA_KLINGSBO, OPEN_STEEL_RACK } from '../cabinetPresets';
import { lensFocalPx } from '../caseCamera';
import { wallLayout } from '../packCabinets';
import { NAV_KEEP_BELOW_PX } from '../navTuning';
import { MAX_DRAWN_CABINETS } from '../caseCull';
import { NO_KEEP, capSpanMm, deepestFrontMm, frameCase, frameLeftPx, keepOf, wallCamera, type FramingInput } from '../caseFraming';

/**
 * NAVCOVER (option A): on a short scene the camera's frame stands between the floating controls' columns (the Z rail's
 * at the left, the hat's with its eye and latch at the right): the CF1 crop, its lens, height and distance kept, so no
 * figure drawn lies under a control and none is drawn smaller. From NAV_KEEP_BELOW_PX of scene height up, no keep-out.
 */
const KLINGSBOS = wallLayout(Array(20).fill(IKEA_KLINGSBO));
const MIXED = wallLayout(Array.from({ length: 30 }, (_, i) => [IKEA_KLINGSBO, IKEA_DETOLF, OPEN_STEEL_RACK][i % 3]));
const COLUMNS = { left: 70, right: 191 };
const SIDEWAYS = { width: 616, height: 217 };

function input(patch: Partial<FramingInput> = {}): FramingInput {
  return { frame: SIDEWAYS, wall: KLINGSBOS, headroomMm: Array(20).fill(300), view: 'wall', focus: 0, level: true, ...patch };
}

describe('keepOf: the keep-out in force for a scene', () => {
  it(`below ${NAV_KEEP_BELOW_PX} px of height the columns as measured; at it and above none`, () => {
    expect(keepOf({ width: 616, height: NAV_KEEP_BELOW_PX - 1 }, COLUMNS)).toEqual(COLUMNS);
    expect(keepOf({ width: 616, height: NAV_KEEP_BELOW_PX }, COLUMNS)).toEqual(NO_KEEP);
    expect(keepOf({ width: 616, height: NAV_KEEP_BELOW_PX + 1 }, COLUMNS)).toEqual(NO_KEEP);
  });

  it('none measured (the scene before its columns are read): none', () => {
    expect(keepOf(SIDEWAYS, undefined)).toEqual(NO_KEEP);
  });
});

describe('wallCamera: the frame cropped between the columns on a short scene (NAVCOVER A)', () => {
  it('the frame is the width between the columns (whole px), its height, lens, distance and aim kept', () => {
    const plain = wallCamera(input());
    const kept = wallCamera(input({ keep: COLUMNS }));
    expect(kept.camera.frame).toEqual({ width: SIDEWAYS.width - COLUMNS.left - COLUMNS.right, height: SIDEWAYS.height });
    // AC11: the lens is the panel's (lensFocalPx of the whole scene), never the narrower box's
    expect(kept.camera.focalPx).toBe(lensFocalPx(SIDEWAYS));
    expect(kept.camera.focalPx).toBe(plain.camera.focalPx);
    expect({ ...kept.camera, frame: plain.camera.frame }).toEqual(plain.camera);
    expect(kept.lookY).toBe(plain.lookY);
  });

  it('the cabinets drawn are as many as the cropped frame shows fronts (CF1 on its width), never the whole scene\'s', () => {
    const plain = wallCamera(input());
    const kept = wallCamera(input({ keep: COLUMNS }));
    expect(plain.drawCap).toBeGreaterThan(MAX_DRAWN_CABINETS);
    expect(kept.drawCap).toBeLessThan(plain.drawCap);
    expect(kept.drawCap).toBeGreaterThanOrEqual(MAX_DRAWN_CABINETS);
    // the least cap whose span covers what the cropped frame spans at its deepest
    const needs = (kept.camera.frame.width * deepestFrontMm(kept.camera)) / kept.camera.focalPx;
    expect(capSpanMm(KLINGSBOS, kept.drawCap)).toBeGreaterThanOrEqual(needs);
    if (kept.drawCap > MAX_DRAWN_CABINETS) expect(capSpanMm(KLINGSBOS, kept.drawCap - 1)).toBeLessThan(needs);
  });

  it('a fractional column crops to whole px, never wider than the space between them', () => {
    const kept = wallCamera(input({ keep: { left: 70.4, right: 190.9 } }));
    expect(kept.camera.frame.width).toBe(Math.floor(SIDEWAYS.width - 70.4 - 190.9));
  });

  it(`at ${NAV_KEEP_BELOW_PX} px of height and above, the columns change nothing: the same camera as with none`, () => {
    for (const height of [NAV_KEEP_BELOW_PX, NAV_KEEP_BELOW_PX + 1, 701]) {
      const frame = { width: 616, height };
      expect(wallCamera(input({ frame, keep: COLUMNS }))).toEqual(wallCamera(input({ frame })));
      expect(frameCase(input({ frame, keep: COLUMNS }))).toEqual(frameCase(input({ frame })));
    }
  });

  it(`one px under ${NAV_KEEP_BELOW_PX}, the crop applies`, () => {
    const frame = { width: 616, height: NAV_KEEP_BELOW_PX - 1 };
    expect(wallCamera(input({ frame, keep: COLUMNS })).camera.frame.width).toBe(616 - COLUMNS.left - COLUMNS.right);
  });

  it('with the CF1 cap crop also in force (a short, wide desktop frame): the narrower of the two', () => {
    const frame = { width: 1536, height: 200 };
    const capped = wallCamera(input({ frame, wall: MIXED, headroomMm: Array(30).fill(300) }));
    // the cap alone crops this frame
    expect(capped.camera.frame.width).toBeLessThan(frame.width);
    // columns that leave more than the cap: the cap's width stands
    const wideRoom = wallCamera(input({ frame, wall: MIXED, headroomMm: Array(30).fill(300), keep: COLUMNS }));
    expect(wideRoom.camera.frame.width).toBe(Math.min(capped.camera.frame.width, frame.width - COLUMNS.left - COLUMNS.right));
    // columns that leave less: their width stands
    const wide = { left: 300, right: 900 };
    const narrow = wallCamera(input({ frame, wall: MIXED, headroomMm: Array(30).fill(300), keep: wide }));
    expect(narrow.camera.frame.width).toBe(frame.width - wide.left - wide.right);
    expect(narrow.camera.focalPx).toBe(capped.camera.focalPx);
  });

  it('columns wider than the scene leave a frame one px wide, never none or a negative one', () => {
    expect(wallCamera(input({ keep: { left: 400, right: 400 } })).camera.frame.width).toBe(1);
  });
});

describe('frameCase: the wall view and the shelf view (Go to) both stand inside the columns', () => {
  it('the wall view: its camera frame is the cropped one, its distance the uncropped', () => {
    const plain = frameCase(input());
    const kept = frameCase(input({ keep: COLUMNS }));
    expect(kept.camera.frame.width).toBe(SIDEWAYS.width - COLUMNS.left - COLUMNS.right);
    expect(kept.camera.z).toBe(plain.camera.z);
    expect(kept.camera.focalPx).toBe(plain.camera.focalPx);
  });

  it('the shelf view (Go to): cropped between the columns too, at the same lens and distance', () => {
    const plain = frameCase(input({ view: 'shelf', shelf: 2, focus: 3 }));
    const kept = frameCase(input({ view: 'shelf', shelf: 2, focus: 3, keep: COLUMNS }));
    expect(kept.camera.frame).toEqual({ width: SIDEWAYS.width - COLUMNS.left - COLUMNS.right, height: SIDEWAYS.height });
    expect({ ...kept.camera, frame: plain.camera.frame }).toEqual(plain.camera);
  });

  it('the shelf view on a tall scene: unchanged by the columns', () => {
    const frame = { width: 443, height: 418 };
    expect(frameCase(input({ frame, view: 'shelf', shelf: 1, keep: COLUMNS }))).toEqual(frameCase(input({ frame, view: 'shelf', shelf: 1 })));
  });
});

describe('frameLeftPx: where the camera frame stands in the scene', () => {
  it('no keep-out: centred (the CF1 crop as it was)', () => {
    expect(frameLeftPx({ width: 870, height: 600 }, 600, undefined)).toBe(135);
    expect(frameLeftPx({ width: 870, height: 600 }, 870, COLUMNS)).toBe(0);
  });

  it('a keep-out: centred between the columns, asymmetric ones too', () => {
    const w = SIDEWAYS.width - COLUMNS.left - COLUMNS.right;
    expect(frameLeftPx(SIDEWAYS, w, COLUMNS)).toBe(COLUMNS.left);
    // a frame narrower still (the cap): centred in the room between them
    expect(frameLeftPx(SIDEWAYS, w - 40, COLUMNS)).toBe(COLUMNS.left + 20);
  });

  it('a keep-out on a tall scene is none: centred in the whole scene', () => {
    expect(frameLeftPx({ width: 616, height: NAV_KEEP_BELOW_PX }, 516, COLUMNS)).toBe(50);
  });
});
