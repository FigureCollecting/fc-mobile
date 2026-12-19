/**
 * NAV-LOGPOSE (handoff FINAL 11-17 section 6; plan U8): the Log-Pose orb, small and detached above the left Z rail, the
 * switch for the optional fine Look by the device's tilt (useTiltLook). OFF every session (stores/tilt is never stored).
 * - A tap turns it ON or OFF; on iOS the first ON asks the motion permission inside that tap (askTilt), before anything
 *   is awaited. Recenter: a 500 ms hold, R, or the context menu (a mouse's right click), while ON.
 * - Shown only where a sensor gave a real sample (probeTilt, once a session); hidden where none did; shown disabled, with
 *   the reason, once the permission was refused or the sensor went silent: never a misleading ON.
 * - NAV-1127 N6 (Ross 11-27, "C is good"; his son: "Why is there a compass needle?"): drawn as Ross's "Phone tilt"
 *   (ross-icon-sheet-1127.png): a dark translucent dial with a thin teal outer ring, and in it a phone silhouette, tipped,
 *   with gentle motion arcs either side; no gold, no needle. OFF it is quiet; ON the ring is brighter and heavier with a
 *   soft glow and the phone and arcs turn teal; denied, a slash. Nothing in it follows the offset. Its round target is
 *   larger than what is drawn; it is placed by FloatingNav's variables.
 */
import { useEffect, useRef } from 'preact/hooks';
import { Style } from '../../styles/Style';
import { hapticLight } from '../../utils/haptics';
import type { TiltDrive } from '../../stores/jog';
import { useTiltStore } from '../../stores/tilt';
import { TILT, askTilt, probeTilt } from '../../sensors/relativeOrientation';
import { useTiltLook } from '../../sensors/useTiltLook';
import { DEPTH_RAIL_PX, NAV_EDGE_PX, NAV_OPACITY, ORB_GLOBE, ORB_PALE, ORB_PX, ORB_TEAL } from './navTuning';

/** A hold this long on the orb recenters it (plan section 3). */
export const ORB_RECENTER_MS = 500;

/** N6: the orb draws nothing that follows the offset (the needle is gone). */
const SHOWS_NOTHING = () => {};
/** N6: how far the phone is tipped (degrees clockwise), as on Ross's sheet. */
const PHONE_TIP_DEG = 15;

const LABEL = { off: 'Tilt to look: off', on: 'Tilt to look: on', denied: "Tilt to look isn't available on this device" } as const;
/** NAV-1218 Y5: what tilting does and how far it peeks (TILT's caps: close up, and from the opening view back). */
const HINT = `Tap: tilt to look on or off (peeks up to about ${TILT.closeYawCapDeg}° close up, ${TILT.yawCapDeg}° from further back). Hold (or R): recenter.`;
const REASON = 'Motion access was refused or the motion sensor stopped. On iPhone it is asked again once this site\'s data is cleared.';

export function NavOrb({ tilt }: { tilt: TiltDrive }) {
  const support = useTiltStore((s) => s.support);
  const on = useTiltStore((s) => s.on);
  const node = useRef<HTMLButtonElement>(null);
  const hold = useRef<{ id: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  const swallow = useRef(false);

  useEffect(() => {
    if (useTiltStore.getState().support !== 'unknown') return;
    useTiltStore.setState({ support: 'probing' });
    void probeTilt().then((found) => useTiltStore.setState({ support: found }));
  }, []);

  const kind = support === 'sensor' || support === 'event' ? support : null;
  const { recenter } = useTiltLook(tilt, on, kind, SHOWS_NOTHING, () => useTiltStore.setState({ support: 'denied', on: false }));

  // a hold under way when the orb goes: its timer goes with it
  useEffect(() => () => clearTimeout(hold.current?.timer), []);

  if (support === 'unknown' || support === 'probing' || support === 'none') return null;
  const denied = support === 'denied';

  const toggle = () => {
    if (swallow.current) {
      swallow.current = false;
      return;
    }
    const st = useTiltStore.getState();
    if (st.support === 'denied') return;
    if (st.on) {
      useTiltStore.setState({ on: false });
      hapticLight();
      return;
    }
    if (st.support === 'ask') {
      // inside the click's own task, before any await: iOS grants only to a user activation
      const asked = askTilt();
      if (asked === null) useTiltStore.setState({ support: 'event', on: true });
      else void asked.then((ok) => useTiltStore.setState(ok ? { support: 'event', on: true } : { support: 'denied', on: false }));
      return;
    }
    useTiltStore.setState({ on: true });
    hapticLight();
  };
  const endHold = (e: PointerEvent) => {
    const h = hold.current;
    if (!h || h.id !== e.pointerId) return;
    clearTimeout(h.timer);
    hold.current = null;
  };

  return (
    <button
      ref={node}
      type="button"
      class="nav-orb"
      data-nav="orb"
      role="switch"
      aria-checked={on}
      aria-disabled={denied || undefined}
      aria-label={denied ? LABEL.denied : on ? LABEL.on : LABEL.off}
      aria-keyshortcuts="R"
      title={denied ? REASON : HINT}
      onClick={toggle}
      onPointerDown={(e) => {
        // a new press: a hold that recentered and was lifted with no click (a touch long-press sends none) swallows nothing
        swallow.current = false;
        if (hold.current) return;
        hold.current = {
          id: e.pointerId,
          timer: setTimeout(() => {
            if (!useTiltStore.getState().on) return;
            swallow.current = true;
            recenter();
            hapticLight();
          }, ORB_RECENTER_MS),
        };
      }}
      onPointerUp={endHold}
      onPointerCancel={(e) => {
        endHold(e);
        swallow.current = false;
      }}
      onKeyDown={(e) => {
        if ((e.key === 'r' || e.key === 'R') && useTiltStore.getState().on) recenter();
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        if (useTiltStore.getState().on) recenter();
      }}
    >
      <svg viewBox="0 0 34 34" aria-hidden="true">
        <circle class="nav-orb__glow" cx="17" cy="17" r="15.4" />
        <circle class="nav-orb__globe" cx="17" cy="17" r="15.4" />
        <circle class="nav-orb__bezel" cx="17" cy="17" r="12.6" />
        <circle class="nav-orb__ring" cx="17" cy="17" r="15.4" />
        <rect class="nav-orb__phone" x="13.2" y="10.2" width="7.6" height="13.6" rx="1.8" transform={`rotate(${PHONE_TIP_DEG} 17 17)`} />
        <g class="nav-orb__arcs">
          <path d="M10.6 13.6a5 5 0 0 0 0 6.8" />
          <path d="M8 11.4a8.5 8.5 0 0 0 0 11.2" />
          <path d="M23.4 13.6a5 5 0 0 1 0 6.8" />
          <path d="M26 11.4a8.5 8.5 0 0 1 0 11.2" />
        </g>
        <line class="nav-orb__off" x1="8" y1="26" x2="26" y2="8" />
      </svg>
      <Style css={styles} />
    </button>
  );
}

const rail = DEPTH_RAIL_PX;
const orb = ORB_PX;
/**
 * The orb's round target, centred over the rail's drawn centre, its bottom `clear` above the top of the rail's target
 * (the drawn rail and its pad). The clearance is not scaled with --nav-k: the touch adjustment's reach is fixed.
 */
const LEFT = (rail.width - orb.hit) / 2;
const RAIL_TARGET_TOP = (rail.hitHeight + rail.height) / 2;

const styles = `
  .nav-orb {
    position: fixed;
    z-index: 99;
    will-change: transform;
    left: calc(max(var(--safe-area-left, 0px), var(--nav-left, 0px)) + ${NAV_EDGE_PX}px + ${LEFT}px * var(--nav-k));
    bottom: calc(var(--nav-base) + ${RAIL_TARGET_TOP}px * var(--nav-k) + ${orb.clear}px);
    width: calc(${orb.hit}px * var(--nav-k));
    height: calc(${orb.hit}px * var(--nav-k));
    margin: 0;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: transparent;
    display: grid;
    place-items: center;
    color: var(--nav-knob);
    pointer-events: auto;
    touch-action: manipulation;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    -webkit-tap-highlight-color: transparent;
  }
  .nav-orb svg { width: calc(${orb.size}px * var(--nav-k)); height: calc(${orb.size}px * var(--nav-k)); overflow: hidden; }
  .nav-orb__glow { display: none; fill: none; stroke: hsl(${ORB_TEAL} / ${NAV_OPACITY.fill}); stroke-width: 2.4; }
  .nav-orb__globe { fill: hsl(${ORB_GLOBE} / ${NAV_OPACITY.knob}); }
  .nav-orb__bezel { fill: none; stroke: hsl(${ORB_GLOBE} / ${NAV_OPACITY.active}); stroke-width: 1.4; }
  .nav-orb__ring { fill: none; stroke: hsl(${ORB_TEAL} / ${NAV_OPACITY.line}); stroke-width: 1; }
  .nav-orb__phone, .nav-orb__arcs { fill: none; stroke: hsl(${ORB_PALE} / ${NAV_OPACITY.knob}); stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
  .nav-orb__off { display: none; stroke: hsl(${ORB_PALE} / ${NAV_OPACITY.knob}); stroke-width: 1.5; stroke-linecap: round; }
  /* ON: the ring brighter and thicker, with its soft glow (a non-colour cue too: the ring's weight), the phone teal */
  .nav-orb[aria-checked='true'] .nav-orb__glow { display: inline; }
  .nav-orb[aria-checked='true'] .nav-orb__ring { stroke: hsl(${ORB_TEAL} / ${NAV_OPACITY.active}); stroke-width: 1.3; }
  .nav-orb[aria-checked='true'] .nav-orb__phone, .nav-orb[aria-checked='true'] .nav-orb__arcs { stroke: hsl(${ORB_TEAL} / ${NAV_OPACITY.active}); }
  .nav-orb[aria-disabled='true'] .nav-orb__off { display: inline; }
  .nav-orb[aria-disabled='true'] .nav-orb__phone, .nav-orb[aria-disabled='true'] .nav-orb__arcs { opacity: 0.5; }
  .nav-orb:focus-visible { outline: 2px solid hsl(${ORB_TEAL}); outline-offset: -4px; }
`;
