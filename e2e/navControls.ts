// NAV-FLOAT: the case's floating controls, for the e2e specs. One place names them, so a spec says "the hat" or "the Z
// rail" and never binds to their markup (they were `.tab-bar__add[data-jog]` and `.depth-rocker` in the centre cluster).
import type { Locator, Page } from '@playwright/test';

/** The right XY hat: hold and drag moves the Free camera (sideways and up or down). */
export const hat = (page: Page): Locator => page.locator('[data-nav="hat"]');
/** The left Z rail: hold and push up moves the Free camera closer, down backs it away. */
export const depth = (page: Page): Locator => page.locator('[data-nav="depth"]');
/** The Log-Pose orb above the Z rail: a tap turns tilt-to-look on or off (shown only where a sensor gives samples). */
export const orb = (page: Page): Locator => page.locator('[data-nav="orb"]');
/** NAV-EYE: the eye on the hat's upper-left shoulder: a tap latches the hat Move <-> Look (aria-pressed: Look). */
export const eye = (page: Page): Locator => page.locator('[data-nav="eye"]');
/** NAV-1127 N2: the depth latch on the hat's lower-left shoulder: pressed and slid onto the hat, the hat drives depth while held. */
export const latch = (page: Page): Locator => page.locator('[data-nav="latch"]');
/** How many [data-nav] parts float with a Free camera case: the Z rail, the hat, and the eye and the depth latch on the hat. */
export const NAV_PARTS = 4;
/** Every floating control: what a scene screenshot masks, so its baseline is the scene's alone. */
export const navControls = (page: Page): Locator => page.locator('[data-nav]');

export interface Point {
  x: number;
  y: number;
}

/** The centre of a control's box (CSS px in the viewport). */
export async function centreOf(control: Locator): Promise<Point> {
  const b = (await control.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

/** The hat's hit circle: its centre and radius. */
export async function hatCircle(page: Page): Promise<Point & { r: number }> {
  const b = (await hat(page).boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2, r: b.width / 2 };
}
