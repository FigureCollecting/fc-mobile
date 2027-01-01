// LOAD-BOLT (Ross 12-27: "a small lightning bolt that fills from outline ... giving idea of progression"): beside the
// collection's title while its pictures load: an outline whose filled AREA is the share of the figures done. An indicator:
// no taps, no numbers read out.
import { signal } from '@preact/signals';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/preact';
import { localSession, type LocalSession } from '../../../local/session';
import type { SyncState } from '../../../sync/engine';
import { setFixtureMode } from '../../../dev-fixtures/fixtures';
import { PICTURES_BYE_MS, PICTURES_HOLD_MS, PICTURES_SETTLE_MS, PICTURES_SHOW_AFTER_MS, __resetPicturesLoading, beginPictures, picturesShown } from '../../../media/imageLoading';
import { CatalogueLoadBar } from '../CatalogueLoadBar';
import { CatalogueLoadStrip } from '../CatalogueLoadStrip';
import { BOLT_POINTS, PictureLoadBolt, filledFrom } from '../PictureLoadBolt';

const state = signal<Partial<SyncState>>({ loading: null, reachability: 'reachable' });
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
const bolt = () => document.querySelector<HTMLElement>('.picture-bolt');
const said = () => document.querySelector('.picture-bolt-said')!.textContent;
/** How much of the drawing's height is cut off the fill, in percent. */
const cut = () => Number(/^inset\(([\d.]+)% /.exec(bolt()!.querySelector<HTMLElement>('.picture-bolt__fill')!.style.clipPath)![1]);

beforeEach(() => {
  vi.useFakeTimers();
  __resetPicturesLoading();
  state.value = { loading: null, reachability: 'reachable' };
  localSession.value = { engine: { state } } as unknown as LocalSession;
});
afterEach(() => {
  __resetPicturesLoading();
  vi.useRealTimers();
  localSession.value = undefined;
  setFixtureMode(false);
  window.history.pushState({}, '', '/');
  act(() => void window.dispatchEvent(new Event('online')));
});

/** The area of the bolt under the line at `y`, of its whole area, by adding up thin rows. */
function areaBelow(y: number): number {
  const widthAt = (at: number) => {
    const xs: number[] = [];
    BOLT_POINTS.forEach(([x0, y0], i) => {
      const [x1, y1] = BOLT_POINTS[(i + 1) % BOLT_POINTS.length]!;
      if (y0 > at !== y1 > at) xs.push(x0 + ((at - y0) / (y1 - y0)) * (x1 - x0));
    });
    xs.sort((a, b) => a - b);
    return xs.reduce((sum, x, i) => sum + (i % 2 === 0 ? -x : x), 0);
  };
  let [all, below] = [0, 0];
  for (let at = 0.005; at < 28; at += 0.01) {
    all += widthAt(at);
    if (at > y) below += widthAt(at);
  }
  return below / all;
}

describe('PictureLoadBolt', () => {
  it('fills by area, not by height: at every share, that much of the bolt is filled', () => {
    for (let share = 0; share <= 1; share += 0.05) expect(areaBelow(filledFrom(share)), `at ${share}`).toBeCloseTo(share, 2);
  });

  it('stands from the delay on with a little filled, fills up, brightens when full, and goes', () => {
    render(<PictureLoadBolt />);
    const run = beginPictures(100);
    wait(PICTURES_SHOW_AFTER_MS - 1);
    expect(bolt()).toBeNull();
    wait(1);
    const start = cut();
    expect(start).toBeCloseTo((filledFrom(0.04) / 28) * 100, 1);
    act(() => run.done(1));
    expect(cut()).toBe(start);
    act(() => run.done(50));
    expect(cut()).toBeCloseTo((filledFrom(0.5) / 28) * 100, 1);
    expect(bolt()!.dataset.phase).toBe('loading');
    act(() => {
      run.done(100);
      run.end('done');
    });
    wait(PICTURES_SETTLE_MS);
    expect(bolt()!.dataset.phase).toBe('complete');
    expect(cut()).toBeCloseTo((filledFrom(1) / 28) * 100, 1);
    wait(PICTURES_BYE_MS);
    expect(bolt()).toBeNull();
  });

  it('says once that it updates and once that it is done, no numbers; a new load says it again', () => {
    render(<PictureLoadBolt />);
    const heard: string[] = [];
    const region = document.querySelector('.picture-bolt-said')!;
    expect(region).toHaveAttribute('role', 'status');
    const listen = () => {
      const now = region.textContent!;
      if (heard.at(-1) !== now) heard.push(now);
    };
    const load = (how: 'done' | 'partial' | 'failed') => {
      const run = beginPictures(4);
      wait(PICTURES_SHOW_AFTER_MS);
      listen();
      for (let i = 1; i <= 4; i++) {
        act(() => run.done(i));
        listen();
      }
      act(() => run.end(how));
      wait(PICTURES_SETTLE_MS);
      listen();
      wait(PICTURES_BYE_MS);
      listen();
    };
    load('done');
    load('partial');
    load('failed');
    const start = 'Updating your collection';
    expect(heard).toEqual([start, 'Collection up to date', start, 'Some pictures did not arrive', start, 'Could not update, showing the last state']);
    expect(document.querySelector('[role="progressbar"]')).toBeNull();
  });

  it('while the catalogue loads it stands empty beside the bar and its label, which stay the catalogue\'s; the strip never speaks for pictures', () => {
    render(
      <>
        <CatalogueLoadBar />
        <PictureLoadBolt />
        <CatalogueLoadStrip>{null}</CatalogueLoadStrip>
      </>,
    );
    const bar = () => document.querySelector('.catalogue-loadbar');
    const strip = () => document.querySelector('.catalogue-strip-slot [role="status"]')!.textContent;
    act(() => void (state.value = { ...state.value, loading: { step: 'cards', done: 3, total: 9 } }));
    wait(PICTURES_SHOW_AFTER_MS);
    expect(bar()).toHaveTextContent('Loading catalogue · 3 of 9');
    expect(bolt()!.dataset.phase).toBe('loading');
    expect(said()).toBe('');
    const run = beginPictures(9);
    act(() => run.done(9));
    expect(cut()).toBeGreaterThan((filledFrom(1) / 28) * 100 + 1);
    // the catalogue is in: its bar goes, the bolt stands in the same frame, and the strip is silent
    act(() => void (state.value = { ...state.value, loading: null }));
    expect(bar()).toBeNull();
    expect(bolt()!.dataset.phase).toBe('loading');
    expect(strip()).toBe('');
    expect(said()).toBe('Updating your collection');
  });

  it('gone from the page while the catalogue loads: it holds nothing for the next time', () => {
    const { unmount } = render(<PictureLoadBolt />);
    act(() => void (state.value = { ...state.value, loading: { step: 'cards', done: 1, total: 2 } }));
    wait(PICTURES_SHOW_AFTER_MS);
    act(() => void (state.value = { ...state.value, loading: null }));
    wait(PICTURES_HOLD_MS - 1);
    expect(bolt()!.dataset.phase).toBe('loading');
    unmount();
    expect(picturesShown.value).toBeNull();
    render(<PictureLoadBolt />);
    wait(PICTURES_SHOW_AFTER_MS);
    expect(bolt()).toBeNull();
  });

  it.each(['offline', 'unreachable'])('%s: no bolt, the offline strip speaks', (what) => {
    render(<PictureLoadBolt />);
    beginPictures(4);
    wait(PICTURES_SHOW_AFTER_MS);
    expect(bolt()).not.toBeNull();
    act(() => {
      if (what === 'offline') window.dispatchEvent(new Event('offline'));
      else state.value = { ...state.value, reachability: 'unreachable' };
    });
    expect(bolt()).toBeNull();
  });

  it('takes no taps, is hidden from screen readers, and stands still with reduced motion', () => {
    render(<PictureLoadBolt />);
    beginPictures(4);
    wait(PICTURES_SHOW_AFTER_MS);
    expect(bolt()).toHaveAttribute('aria-hidden', 'true');
    const css = [...document.querySelectorAll('style')].map((s) => s.textContent).join('\n');
    expect(css).toMatch(/\.picture-bolt \{[^}]*pointer-events: none/);
    const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(reduced).toMatch(/\.picture-bolt__fill \{ transition: none; \}/);
    expect(reduced).toMatch(/\.picture-bolt__drawing, \.picture-bolt\[data-phase='complete'\] \.picture-bolt__drawing \{ animation: none; \}/);
  });

  it('BOLT-PULSE: the whole drawing pulses by opacity alone, as deep in either theme, and ends from where it is', () => {
    render(<PictureLoadBolt />);
    const css = [...document.querySelectorAll('style')].map((s) => s.textContent).join('\n');
    expect(css).toMatch(/\.picture-bolt__drawing \{[^}]*animation: picture-bolt-pulse 1\.6s ease-in-out infinite;/);
    expect(css).toMatch(/@keyframes picture-bolt-pulse \{\s*0%, 100% \{ opacity: 1; \}\s*50% \{ opacity: 0\.2; \}\s*\}/);
    // the glow has no beat of its own any more
    expect(css).not.toMatch(/picture-bolt-breathe/);
    // every end holds the pulse where it is; when all is in, the whole bolt fades in over it
    expect(css).toMatch(/\.picture-bolt:not\(\[data-phase='loading'\]\) \.picture-bolt__drawing \{ animation-play-state: paused; \}/);
    expect(css).toMatch(/\[data-phase='complete'\] \.picture-bolt__whole \{ animation: picture-bolt-whole 150ms ease-out forwards; \}/);
    // the flash is a brightened copy that fades in and out: a filter animated with an opacity crashed WebKit
    expect(css).toMatch(/\[data-phase='complete'\] \.picture-bolt__flash \{ animation: picture-bolt-flash 450ms ease-in-out 150ms; \}/);
    const frames = [...css.matchAll(/@keyframes picture-bolt-[a-z]+ \{(?:[^{}]*\{[^{}]*\})*\s*\}/g)].map((m) => m[0]);
    expect(frames).toHaveLength(4);
    for (const one of frames) expect(one.match(/[a-z-]+(?=: )/g)!.every((p) => p === 'opacity'), one).toBe(true);
  });

  it('the dev fixtures show it from ?fxloadbar=pictures:<done>:<total>', () => {
    localSession.value = undefined;
    setFixtureMode(true);
    window.history.pushState({}, '', '/?fxloadbar=pictures:310:620');
    const { unmount } = render(<PictureLoadBolt />);
    expect(cut()).toBeCloseTo((filledFrom(0.5) / 28) * 100, 1);
    unmount();
    // the catalogue's own switch shows the bar, not the bolt
    window.history.pushState({}, '', '/?fxloadbar=cards:120:400');
    render(<PictureLoadBolt />);
    wait(PICTURES_SHOW_AFTER_MS);
    expect(bolt()).toBeNull();
  });
});
