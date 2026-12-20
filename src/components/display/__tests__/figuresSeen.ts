/**
 * NEAR-STOP R1 (S2): an oracle for NAV-EMPTY that shares nothing with the wall check (caseWallView): how many reference
 * figures (realFiguresOn's: real sizes, three rows deep on every surface, the top's included) a camera's frame shows.
 * A figure counts when its upright rectangle stands wholly in front of the camera and its projection overlaps the frame
 * with some area. Owner 11-22: the frame must never become "the backcolor/empty room": no figure at all.
 */
import { project, type Camera } from '../caseCamera';
import type { WallLayout } from '../packCabinets';
import type { BudgetFigure } from '../caseBudget';
import { realFiguresOn } from './freeDrivesScene';

const cache = new WeakMap<WallLayout, readonly BudgetFigure[]>();

/** Every surface of the wall filled (realFiguresOn), once per wall. */
export function referenceFigures(wall: WallLayout): readonly BudgetFigure[] {
  let figures = cache.get(wall);
  if (!figures) cache.set(wall, (figures = realFiguresOn(wall, 100_000)));
  return figures;
}

export function figuresSeen(camera: Camera, wall: WallLayout): number {
  const { width, height } = camera.frame;
  let n = 0;
  for (const f of referenceFigures(wall)) {
    const corners = [
      project(camera, [f.x0, f.y0, f.z]),
      project(camera, [f.x1, f.y0, f.z]),
      project(camera, [f.x0, f.y1, f.z]),
      project(camera, [f.x1, f.y1, f.z]),
    ];
    if (corners.some((c) => !(c.depth > 0))) continue;
    const xs = corners.map((c) => c.x);
    const ys = corners.map((c) => c.y);
    if (Math.min(...xs) < width && Math.max(...xs) > 0 && Math.min(...ys) < height && Math.max(...ys) > 0) n++;
  }
  return n;
}
