// LOAD-BOLT (Ross 12-27: a first load counted the catalogue, then showed no sign while the pictures came in for minutes; "a
// small lightning bolt that fills from outline ... to convey transmittal is in progress ... giving idea of progression"):
// beside the collection's title, from the start of a load until every picture is in and on the wall (src/media/imageLoading.ts).
// The filled AREA is the share of the figures done: the bolt's tip is thin, so a quarter of its height still looks empty.
// An indicator, never a control: it takes no taps, and room only from the title's own free space, so nothing moves when it
// comes or goes (a title too long for both is cut while it stands). The label under the top bar is the catalogue's (CatalogueLoadBar).
import { useLayoutEffect, useRef } from 'preact/hooks';
import { useSearch } from 'wouter';
import { getFixturePictures, isFixtureMode } from '../../dev-fixtures/fixtures';
import { useReachShown } from '../../hooks/useReachShown';
import { localSession } from '../../local/session';
import { closePictures, picturesShown, setCatalogueLoads, type PicturesShown } from '../../media/imageLoading';
import { Style } from '../../styles/Style';

const VIEW = { width: 24, height: 28 };
/** The bolt's corners, in its 24 x 28 drawing: the head's tip first, then down its left side to the foot. */
export const BOLT_POINTS: readonly (readonly [number, number])[] = [
  [14.2, 1.5],
  [4, 15.6],
  [10.6, 15.6],
  [8.6, 26.5],
  [20, 11.4],
  [13, 11.4],
];
const BOLT = `M${BOLT_POINTS.map((p) => p.join(' ')).join('L')}Z`;

/** Its three parts from the foot up: a triangle on its tip, a band as good as even in width, a triangle on its base. */
const FOOT = { area: 33.95, height: 10.9 };
const BAND = { area: 54.16, height: 4.2 };
const HEAD = { area: 29.51, height: 9.9 };
const AREA = FOOT.area + BAND.area + HEAD.area;

/** The height in the drawing (from its top) from which on down `share` of the bolt's area lies. */
export function filledFrom(share: number): number {
  const area = share * AREA;
  const foot = 26.5;
  if (area <= FOOT.area) return foot - FOOT.height * Math.sqrt(area / FOOT.area);
  if (area <= FOOT.area + BAND.area) return foot - FOOT.height - (BAND.height * (area - FOOT.area)) / BAND.area;
  return foot - FOOT.height - BAND.height - HEAD.height * (1 - Math.sqrt(Math.max(0, AREA - area) / HEAD.area));
}

/** What is filled before the first figure is done: a start that can be seen. */
const START = 0.04;

const WORDS: Record<PicturesShown['phase'], string | undefined> = {
  loading: 'Updating your collection',
  complete: 'Collection up to date',
  partial: 'Some pictures did not arrive',
  failed: 'Could not update, showing the last state',
  stopped: undefined,
};

function fixtureShown(): PicturesShown | null {
  const pictures = getFixturePictures();
  return pictures && { share: pictures.done / pictures.total, phase: 'loading', pictures: true };
}

export function PictureLoadBolt() {
  // the fixtures' share is read from the address: drawn again as it changes
  useSearch();
  const fixtures = isFixtureMode();
  const step = fixtures ? undefined : localSession.value?.engine.state.value.loading?.step;
  useLayoutEffect(() => setCatalogueLoads(step !== undefined, step === 'cards'), [step]);
  useLayoutEffect(() => closePictures, []);
  // out of reach the offline strip speaks (OFFLINE-O7)
  const reach = useReachShown();
  const away = reach === 'offline' || reach === 'unreachable';
  const shown = fixtures ? fixtureShown() : away ? null : picturesShown.value;
  // the last word stays in the live region after the bolt has gone, so it is read to its end; no numbers
  const said = useRef('');
  if (shown?.pictures === true) said.current = WORDS[shown.phase] ?? said.current;

  return (
    <>
      <span class="sr-only picture-bolt-said" role="status" aria-live="polite">{said.current}</span>
      {shown !== null && (
        <span class="picture-bolt" data-phase={shown.phase} aria-hidden="true">
          <span class="picture-bolt__drawing">
            <svg class="picture-bolt__glow" viewBox={`0 0 ${VIEW.width} ${VIEW.height}`}><path d={BOLT} /></svg>
            <svg class="picture-bolt__outline" viewBox={`0 0 ${VIEW.width} ${VIEW.height}`}><path d={BOLT} /></svg>
            <svg
              class="picture-bolt__fill"
              viewBox={`0 0 ${VIEW.width} ${VIEW.height}`}
              style={{ clipPath: `inset(${((filledFrom(Math.max(START, shown.share)) / VIEW.height) * 100).toFixed(2)}% 0 0 0)` }}
            >
              <path d={BOLT} />
            </svg>
          </span>
          <svg class="picture-bolt__whole" viewBox={`0 0 ${VIEW.width} ${VIEW.height}`}><path d={BOLT} /></svg>
          <svg class="picture-bolt__flash" viewBox={`0 0 ${VIEW.width} ${VIEW.height}`}><path d={BOLT} /></svg>
        </span>
      )}

      <Style css={`
        .picture-bolt {
          position: relative;
          flex: 0 0 21px;
          height: 24.5px;
          /* 10px after the title, the row's own gap counted in; a little taller than the row, which does not grow for it */
          margin: -2px 0 -2px calc(10px - var(--space-2));
          pointer-events: none;
        }

        /* the whole bolt pulses while it stands: opacity alone, so nothing is laid out or painted for it */
        .picture-bolt__drawing {
          position: absolute;
          inset: 0;
          animation: picture-bolt-pulse 1.6s ease-in-out infinite;
        }

        .picture-bolt svg {
          position: absolute;
          inset: 0;
          width: 100%;
          height: 100%;
          overflow: visible;
          fill: var(--loading-bolt);
        }

        .picture-bolt__outline path,
        .picture-bolt__whole path,
        .picture-bolt__flash path {
          stroke: var(--loading-bolt);
          stroke-width: 1.5;
          stroke-linejoin: round;
        }

        .picture-bolt__outline path { fill-opacity: 0.1; }

        /* the full bolt, and the same brightened for the flash: seen only when all is in, and only ever faded in and out. The
           filter never moves, because WebKit crashes on a filter animated together with an opacity */
        .picture-bolt__whole, .picture-bolt__flash { opacity: 0; }
        .picture-bolt__flash { filter: brightness(1.3) drop-shadow(0 0 5px var(--loading-bolt)); }

        .picture-bolt__fill {
          transition: clip-path var(--transition-normal);
        }

        .picture-bolt__glow {
          filter: blur(3px);
          opacity: 0.35;
        }

        /* the end: one short brightening when all is in, then the fade; a load that failed or stopped only fades */
        .picture-bolt[data-phase='complete'] {
          animation: picture-bolt-fade 500ms ease-out 600ms forwards;
        }

        /* every end holds the pulse where it is; the full bolt fades in over it, so it brightens from there without a jump */
        .picture-bolt:not([data-phase='loading']) .picture-bolt__drawing { animation-play-state: paused; }
        .picture-bolt[data-phase='complete'] .picture-bolt__whole { animation: picture-bolt-whole 150ms ease-out forwards; }
        .picture-bolt[data-phase='complete'] .picture-bolt__flash { animation: picture-bolt-flash 450ms ease-in-out 150ms; }

        .picture-bolt[data-phase='partial'],
        .picture-bolt[data-phase='failed'],
        .picture-bolt[data-phase='stopped'] {
          animation: picture-bolt-fade 500ms ease-out forwards;
        }

        @keyframes picture-bolt-pulse {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.2; }
        }

        @keyframes picture-bolt-whole {
          to { opacity: 1; }
        }

        @keyframes picture-bolt-flash {
          0%, 100% { opacity: 0; }
          50% { opacity: 1; }
        }

        @keyframes picture-bolt-fade {
          to { opacity: 0; }
        }

        @media (prefers-reduced-motion: reduce) {
          .picture-bolt__fill { transition: none; }
          .picture-bolt__glow { opacity: 0.15; }
          .picture-bolt__drawing, .picture-bolt[data-phase='complete'] .picture-bolt__drawing { animation: none; }
          .picture-bolt[data-phase='complete'] .picture-bolt__whole, .picture-bolt[data-phase='complete'] .picture-bolt__flash { animation: none; }
        }
      `} />
    </>
  );
}
