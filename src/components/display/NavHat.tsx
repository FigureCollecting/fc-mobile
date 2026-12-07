/**
 * NAV-FLOAT (handoff FINAL 11-17): the right XY hat, floating over the case (FloatingNav). It is the jog the bottom-centre
 * button was (NAV-JOG, Ross 10-28), moved, with nothing of its drive changed: a press that leaves JOG_DEAD_PX starts the
 * jog on offer (once), aims it at the thumb's offset from where it went down at every move, and the lift, a pointercancel
 * or the capture lost stops it. The press is the hat's own (pointer capture), so a thumb dragged far outside the ring
 * keeps control. The knob shows the reach over the ring; the speed is the scene's (jogStep), in the thumb's px.
 *
 * NAV-EYE (handoff B; Ross NAVLOOK 1a 2a 3b): the eye on its upper-left shoulder (NavEye) latches it Move <-> Look
 * (stores/navMode); in Look the same press drives the Look drive (the jog's `look`) instead, through the same dead zone,
 * reach and detents. The mode is read at the press: a toggle while a thumb holds the hat waits for the next press. The
 * eye pressed and slid onto the hat hands the finger over (adopt) as a temporary Look until it lifts (2a).
 *
 * NAV-1127 N1 (Ross 11-27, replacing NAVLOOK 3b's toggle): two short, still taps on the hat's CENTRE (the knob's radius,
 * HAT_CENTRE_PX at the knob's drawn scale) reset the view (the jog's reset: unzoomed and front-facing); the mode is
 * unchanged. A tap that starts a jog never counts, a slide's press never counts, and a still hold does nothing.
 *
 * NAV-1127 N2 (Ross 11-27): the depth latch on its lower-left shoulder (NavLatch), pressed and slid onto the hat, hands
 * the finger over the same way as a temporary depth: the hat's dy drives the jog's `depth` as the Z rail does (its
 * DEPTH_FULL_PX and DEPTH_DEAD, up = closer, dx ignored; the knob moves up and down only), with the rail's shape drawn
 * over the dial. The depth already held (the rail) refuses it: the cue shows (data-refused) until the finger goes. A
 * temporary drive, the eye's or the latch's, also ends when the window loses focus or the page is hidden.
 */
import { useEffect, useRef } from 'preact/hooks';
import { hapticLight } from '../../utils/haptics';
import type { DepthDrive, JogTarget, LookDrive } from '../../stores/jog';
import { navModeNow, setTemp, toggleNavMode, useNavMode, type HatMode, type TempMode } from '../../stores/navMode';
import { DEPTH_DEAD, DEPTH_FULL_PX } from './caseDepth';
import { JOG_DEAD_PX, JOG_FULL_PX, jogDetents, jogSpeed } from './casePose';
import { NavEye } from './NavEye';
import { HatFace } from './NavHatFace';
import { NavLatch } from './NavLatch';
import { FUSED_PATH, LATCH_ARC_PATH, LATCH_FILL_PATH, RING_PATH, SEAM_PATH } from './navEyeShape';
import { HAT_CENTRE_PX, HAT_DOUBLE_TAP, HAT_KNOB_PX } from './navTuning';

/** NAV-2B: a detent passed on the way out ticks again on the way back once the thumb is this much (px) inside it: a wobble on it ticks once. */
const DETENT_SLACK_PX = 4;

/**
 * NAV-2B: how many of the jog's detents (jogDetents) the thumb `d` px out has passed, from `band` passed before: more once
 * jogSpeed there reaches the next; fewer only once it would not even DETENT_SLACK_PX farther out.
 */
function detentBand(d: number, band: number, max: number | undefined): number {
  const levels = jogDetents(max);
  const passed = (at: number) => levels.filter((level) => jogSpeed(at, max) >= level).length;
  const out = passed(d);
  return out >= band ? out : Math.min(band, passed(d + DETENT_SLACK_PX));
}

interface Drive {
  readonly id: number;
  readonly x0: number;
  readonly y0: number;
  /** When it went down (ms): a double tap's taps are short. */
  readonly t0: number;
  /** What this press drives, chosen at the press: the jog (Move), its Look drive, or (N2) its depth. */
  readonly target: LookDrive;
  /** N2: the latch's slide: the depth this press drives instead of `target` (null: the jog or Look). */
  readonly depth: DepthDrive | null;
  /** NAV-2B: the jog's top speed, where its detents tick (Look ticks at the same). */
  readonly max: number | undefined;
  /** NAVLOOK 2a, N2: the finger slid on from the eye (Look) or the latch (depth): a temporary mode, ended with it. */
  readonly temp: TempMode | null;
  /** NAV-1127 N1: it went down on the hat's centre (a double tap's taps both do). */
  readonly centre: boolean;
  moved: boolean;
  on: boolean;
  band: number;
}

const LABEL: Record<HatMode, string> = {
  move: 'Move the camera: hold and drag',
  look: 'Look around: hold and drag',
  depth: 'Move closer or back: drag up or down',
};

/** NAV-1127 N1: whether (x, y) is on the hat's centre: within HAT_CENTRE_PX of the knob at rest, at its drawn scale. */
function onCentre(hat: HTMLElement, x: number, y: number): boolean {
  const k = (hat.querySelector('.nav-hat__knob') as HTMLElement).getBoundingClientRect();
  const r = HAT_CENTRE_PX * (k.width / HAT_KNOB_PX);
  return k.width > 0 && Math.hypot(x - (k.left + k.width / 2), y - (k.top + k.height / 2)) <= r;
}

/** The spring back to the centre: the knob at rest, no drive's cue. */
function rest(el: HTMLElement) {
  delete el.dataset.jogging;
  delete el.dataset.refused;
  el.style.removeProperty('--hat-x');
  el.style.removeProperty('--hat-y');
}

/** A drive's finger has gone: what it started stops, and a slide's temporary mode ends (the latched one again). */
function finish(d: Drive) {
  if (d.on) (d.depth ?? d.target).stop();
  if (d.temp) setTemp(null);
}

export function NavHat({ jog }: { jog: JogTarget }) {
  const drive = useRef<Drive | null>(null);
  const node = useRef<HTMLDivElement>(null);
  /** N1: when the last still, short tap on the centre lifted (ms), waiting for its pair; null: none waiting. */
  const lastTap = useRef<number | null>(null);
  const latched = useNavMode((s) => s.latched);
  const temp = useNavMode((s) => s.temp);
  const look = jog.look;
  const depth = jog.depth;
  const mode: HatMode = depth && temp === 'depth' ? 'depth' : look && (temp === 'look' || latched === 'look') ? 'look' : 'move';

  useEffect(() => {
    // N2: a temporary drive (the eye's Look, the latch's depth) whose finger the page may never hear of again: the window
    // blurred or the page hidden end it here, and the latched mode is back
    const drop = () => {
      const d = drive.current;
      if (!d?.temp) return;
      drive.current = null;
      if (node.current) rest(node.current);
      finish(d);
    };
    const hidden = () => {
      if (document.visibilityState === 'hidden') drop();
    };
    window.addEventListener('blur', drop);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('blur', drop);
      document.removeEventListener('visibilitychange', hidden);
      // withdrawn mid-drag (the case gone): no lift will come, so the drive it started stops here, and a slide's mode ends
      const d = drive.current;
      drive.current = null;
      if (d) finish(d);
    };
  }, []);

  const toggle = () => {
    toggleNavMode();
    hapticLight();
  };

  const begin = (e: PointerEvent, temp: TempMode | null) => {
    const { pointerId: id, clientX: x, clientY: y } = e;
    // the store's mode now, not the last render's: a tap on the eye just before this press counts
    const target = look && (temp === 'look' || (temp === null && navModeNow() === 'look')) ? look : jog;
    const centre = temp === null && onCentre(node.current!, x, y);
    // the input's own time, not the handler's: a busy frame runs handlers late and must not stretch a tap
    drive.current = { id, x0: x, y0: y, t0: e.timeStamp, target, depth: temp === 'depth' ? depth! : null, max: jog.max, temp, centre, moved: false, on: false, band: 0 };
  };

  const end = (e: PointerEvent) => {
    const d = drive.current;
    if (!d || d.id !== e.pointerId) return;
    // (a lost capture that bubbled up from the eye or the latch is theirs)
    if (e.type === 'lostpointercapture' && e.target !== e.currentTarget) return;
    drive.current = null;
    rest(e.currentTarget as HTMLElement);
    finish(d);
    // N1: a short press on the centre that never left the dead zone is a tap; a second within the gap of the first's
    // lift resets the view (the mode is left as it is)
    const now = e.timeStamp;
    const tap = e.type === 'pointerup' && !d.moved && d.centre && jog.reset !== undefined && now - d.t0 <= HAT_DOUBLE_TAP.tapMs;
    if (!tap) lastTap.current = null;
    else if (lastTap.current !== null && d.t0 - lastTap.current <= HAT_DOUBLE_TAP.gapMs) {
      lastTap.current = null;
      jog.reset!();
      hapticLight();
    } else lastTap.current = now;
  };

  /** NAVLOOK 2a, N2: a bubble's finger has slid onto the hat: it is the hat's now (its capture), its mode from where it came on. */
  const adopt = (temp: TempMode) => (e: PointerEvent): boolean => {
    const el = node.current;
    if (drive.current || !el) return false;
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      /* a synthetic pointer cannot be captured */
    }
    lastTap.current = null;
    begin(e, temp);
    setTemp(temp);
    return true;
  };

  /** N2: the latch's finger on the hat: its travel up from where it came on, over the rail's own scale, is the depth's reach. */
  const push = (d: Drive, dz: DepthDrive, e: PointerEvent, el: HTMLElement) => {
    const travel = d.y0 - e.clientY;
    const r = Math.max(-1, Math.min(1, travel / DEPTH_FULL_PX));
    if (!d.moved) {
      if (Math.abs(travel) <= DEPTH_DEAD * DEPTH_FULL_PX) return;
      d.moved = true;
      d.on = dz.start(r);
      // refused (the Z rail holds the depth, or the scene a finger): the cue, never a silent nothing
      if (!d.on) {
        el.dataset.refused = '';
        return;
      }
      el.dataset.jogging = '';
      hapticLight();
    } else if (d.on) dz.rate(r);
    else return;
    // the knob shows the reach up and down only, as the rail's: up is -1
    el.style.setProperty('--hat-y', String(-r));
  };

  const handlers = {
    onPointerDown: (e: PointerEvent) => {
      if (drive.current) return;
      try {
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      } catch {
        /* a synthetic pointer cannot be captured */
      }
      begin(e, null);
    },
    onPointerMove: (e: PointerEvent) => {
      const d = drive.current;
      if (!d || d.id !== e.pointerId) return;
      const el = e.currentTarget as HTMLElement;
      if (d.depth) return push(d, d.depth, e, el);
      const dx = e.clientX - d.x0;
      const dy = e.clientY - d.y0;
      const reach = Math.hypot(dx, dy);
      if (!d.moved) {
        if (reach <= JOG_DEAD_PX) return;
        d.moved = true;
        d.on = d.target.start();
        if (!d.on) return;
        el.dataset.jogging = '';
        hapticLight();
        // the start's tick stands for any detent its first move is already past
        d.band = detentBand(reach, 0, d.max);
      }
      if (!d.on) return;
      d.target.aim(dx, dy);
      // NAV-2B: a light tick each time the speed passes a detent, out or back (one for a move past several)
      const band = detentBand(reach, d.band, d.max);
      if (band !== d.band) {
        d.band = band;
        hapticLight();
      }
      // the knob shows the reach over the ring: the thumb's way, full at JOG_FULL_PX (a drive is always past the dead zone)
      const k = Math.min(reach, JOG_FULL_PX) / JOG_FULL_PX / reach;
      el.style.setProperty('--hat-x', String(dx * k));
      el.style.setProperty('--hat-y', String(dy * k));
    },
    onPointerUp: end,
    onPointerCancel: end,
    // the capture lost mid-drag (the browser or a script released it): no lift will reach the hat, so it stops here
    onLostPointerCapture: end,
  };

  return (
    <div ref={node} class="nav-hat" data-nav="hat" data-mode={mode} role="group" aria-label={LABEL[mode]} {...handlers}>
      {/* NAV-EYE shape: the ring and, with the eye, its bubble: one outline, drawn under everything else; N2: the depth
          latch's bubble filled under it (the ring's stroke through it is its seam) and its arc over it */}
      <svg class="nav-hat__shell" viewBox="0 0 100 100" aria-hidden="true">
        {depth && <path class="nav-hat__latch-fill" d={LATCH_FILL_PATH} />}
        <path class="nav-hat__outline" d={look ? FUSED_PATH : RING_PATH} />
        {look && <path class="nav-hat__seam" d={SEAM_PATH} />}
        {depth && <path class="nav-hat__latch-arc" d={LATCH_ARC_PATH} />}
      </svg>
      <HatFace mode={mode === 'look' ? 'look' : 'move'} />
      {/* N2: the left rail's shape over the dial while the latch holds it: the up and down meaning */}
      {mode === 'depth' && (
        <span class="nav-hat__zrail" aria-hidden="true">
          <svg class="nav-hat__zend nav-hat__zend--start" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="6 15 12 9 18 15" />
          </svg>
          <svg class="nav-hat__zend nav-hat__zend--end" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </span>
      )}
      {look && <NavEye pressed={latched === 'look'} held={temp === 'look'} onToggle={toggle} onSlide={adopt('look')} />}
      {depth && <NavLatch held={temp === 'depth'} onSlide={adopt('depth')} />}
    </div>
  );
}
