// IMG-S1-D: the pane's and the figure page's large picture (ZoomableImage) by size: the tile's copy at once, then the copy that
// covers what is drawn, the photo itself only when a zoom asks for more; a sharper file changes neither zoom nor place, and
// one that does not come changes nothing at all.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { faceZoom } from '../imageZoom';
import { ZoomableImage } from '../ZoomableImage';

const D = 'https://images.figurecollecting.com/d';
const at = (c: string, width = 4800, height = 6400) => ({ url: `${D}/${c.repeat(64)}`, width, height });
const A = at('a');

/** Each file loaded aside, and its end as the test says. */
let aside: { src: string; ok: () => Promise<void>; fail: () => Promise<void> }[];
beforeEach(() => {
  aside = [];
  vi.stubGlobal('devicePixelRatio', 2);
  Object.defineProperty(HTMLImageElement.prototype, 'decode', {
    configurable: true,
    value(this: HTMLImageElement) {
      return new Promise<void>((resolve, reject) => {
        aside.push({ src: this.src, ok: () => act(async () => resolve()), fail: () => act(async () => reject(new DOMException('no', 'EncodingError'))) });
      });
    },
  });
  // the frame, laid out 400 x 400: a 3:4 picture stands 400 px tall in it
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 400, bottom: 400, width: 400, height: 400, toJSON: () => ({}) } as DOMRect);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (HTMLImageElement.prototype as Partial<HTMLImageElement>).decode;
});

const img = () => screen.getByRole('group').querySelector('img')!;
const src = () => img().getAttribute('src');
const zoom = () => JSON.parse(screen.getByRole('group').dataset.zoom!) as { k: number; x: number; y: number };

describe('ZoomableImage by size', () => {
  it('starts with the tile\'s copy, and takes the copy that covers it once that is decoded', async () => {
    render(<ZoomableImage src={A.url} photo={A} alt="Rem" />);
    expect(src()).toBe(`${A.url}/512`);
    expect(aside.map((a) => a.src)).toEqual([`${A.url}/1024`]);
    await aside[0]!.ok();
    expect(src()).toBe(`${A.url}/1024`);
    expect(aside).toHaveLength(1);
  });

  it('zoomed in: the next copy, then the photo itself, each once; zoom and place stand, and zoomed out the sharp one stays', async () => {
    const user = userEvent.setup();
    render(<ZoomableImage src={A.url} photo={A} alt="Rem" />);
    await aside[0]!.ok();
    vi.stubGlobal('devicePixelRatio', 3);
    await user.click(screen.getByRole('button', { name: 'Zoom in' }));
    const zoomed = zoom();
    expect(zoomed.k).toBe(2);
    // drawn 800 px at density 3 = 2400: past the largest copy, which comes first all the same
    expect(aside.map((a) => a.src).slice(1)).toEqual([`${A.url}/2048`]);
    await aside[1]!.ok();
    expect(src()).toBe(`${A.url}/2048`);
    expect(aside.map((a) => a.src).slice(2)).toEqual([A.url]);
    await aside[2]!.ok();
    expect(src()).toBe(A.url);
    expect(zoom()).toEqual(zoomed);
    await user.click(screen.getByRole('button', { name: 'Zoom out' }));
    expect(src()).toBe(A.url);
    expect(aside).toHaveLength(3);
  });

  it('a sharper file that does not come leaves the picture as it stands, and is asked for again when the network is back', async () => {
    const onError = vi.fn();
    render(<ZoomableImage src={A.url} photo={A} alt="Rem" onError={onError} />);
    await aside[0]!.fail();
    await aside[1]!.fail();
    expect(src()).toBe(`${A.url}/512`);
    expect(onError).not.toHaveBeenCalled();
    act(() => void window.dispatchEvent(new Event('offline')));
    expect(aside).toHaveLength(2);
    act(() => void window.dispatchEvent(new Event('online')));
    expect(aside.map((a) => a.src).slice(2)).toEqual([`${A.url}/1024`]);
    await aside[2]!.ok();
    expect(src()).toBe(`${A.url}/1024`);
  });

  it('a copy that fails with the network there (a 5xx, a broken file): the photo itself is asked for, so the picture is never left softer than the whole file', async () => {
    render(<ZoomableImage src={A.url} photo={A} alt="Rem" />);
    await aside[0]!.fail();
    expect(src()).toBe(`${A.url}/512`);
    expect(aside.map((a) => a.src)).toEqual([`${A.url}/1024`, A.url]);
    await aside[1]!.ok();
    expect(src()).toBe(A.url);
    expect(aside).toHaveLength(2);
  });

  it('a photo whose files failed is tried again when it is picked again after another', async () => {
    const B = at('b');
    const { rerender } = render(<ZoomableImage src={A.url} photo={A} alt="Rem" />);
    await aside[0]!.fail();
    await aside[1]!.fail();
    rerender(<ZoomableImage src={B.url} photo={B} alt="Rem" />);
    rerender(<ZoomableImage src={A.url} photo={A} alt="Rem" />);
    expect(aside.at(-1)!.src).toBe(`${A.url}/1024`);
  });

  it('the first copy failing: the photo itself, once; that failing too, the host is told', async () => {
    const onError = vi.fn();
    render(<ZoomableImage src={A.url} photo={A} alt="Rem" onError={onError} />);
    fireEvent.error(img());
    expect(src()).toBe(A.url);
    expect(onError).not.toHaveBeenCalled();
    // a copy on its way meanwhile changes nothing: the photo is as sharp as it gets
    await aside[0]!.ok();
    expect(src()).toBe(A.url);
    fireEvent.error(img());
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('another photo starts whole, with its own tile\'s copy; what was on its way for the last one changes nothing', async () => {
    const user = userEvent.setup();
    const B = at('b');
    const { rerender } = render(<ZoomableImage src={A.url} photo={A} alt="Rem" />);
    await user.click(screen.getByRole('button', { name: 'Zoom in' }));
    const late = aside.at(-1)!;
    rerender(<ZoomableImage src={B.url} photo={B} alt="Rem" />);
    expect(src()).toBe(`${B.url}/512`);
    expect(zoom().k).toBe(1);
    // the last photo's zoom asks for nothing of this one's
    expect(aside.map((a) => a.src).filter((u) => u.startsWith(B.url))).toEqual([`${B.url}/1024`]);
    await late.ok();
    expect(src()).toBe(`${B.url}/512`);
  });

  it('is laid out in the photo\'s own shape whatever the copy rounds to, and zooms by it', async () => {
    const user = userEvent.setup();
    const wide = at('c', 6400, 4267);
    render(<ZoomableImage src={wide.url} photo={wide} alt="Rem" />);
    expect(img().style.aspectRatio.replace(/\s/g, '')).toBe('6400/4267');
    // the 512 copy's own shape, 0.1 % off: a face zoom by it would stand elsewhere
    Object.defineProperty(img(), 'naturalWidth', { value: 512, configurable: true });
    Object.defineProperty(img(), 'naturalHeight', { value: 341, configurable: true });
    await user.click(screen.getByRole('button', { name: 'Zoom in' }));
    const y = (natural: { width: number; height: number }) => faceZoom({ width: 400, height: 400 }, natural, 2).y;
    expect(zoom().y).toBeCloseTo(y(wide), 2);
    expect(Math.abs(y(wide) - y({ width: 512, height: 341 }))).toBeGreaterThan(0.05);
  });

  it('the frame grows (the phone turned, the window wider): the copy that covers it now is asked for', async () => {
    let grown = () => {};
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) {
        grown = callback;
      }
      observe() {}
      disconnect() {}
    });
    render(<ZoomableImage src={A.url} photo={A} alt="Rem" />);
    await aside[0]!.ok();
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 900, bottom: 900, width: 900, height: 900, toJSON: () => ({}) } as DOMRect);
    act(() => grown());
    expect(aside.map((a) => a.src).slice(1)).toEqual([`${A.url}/2048`]);
  });

  it('while two fingers zoom nothing is asked for; once they let go, what the zoom needs', async () => {
    render(<ZoomableImage src={A.url} photo={A} alt="Rem" />);
    await aside[0]!.ok();
    const frame = screen.getByRole('group');
    fireEvent.pointerDown(frame, { pointerId: 1, clientX: 180, clientY: 200, button: 0 });
    fireEvent.pointerDown(frame, { pointerId: 2, clientX: 220, clientY: 200, button: 0 });
    fireEvent.pointerMove(frame, { pointerId: 2, clientX: 300, clientY: 200, button: 0 });
    expect(zoom().k).toBeGreaterThan(2);
    expect(aside).toHaveLength(1);
    fireEvent.pointerUp(frame, { pointerId: 2, clientX: 300, clientY: 200, button: 0 });
    fireEvent.pointerUp(frame, { pointerId: 1, clientX: 180, clientY: 200, button: 0 });
    expect(aside.map((a) => a.src).slice(1)).toEqual([`${A.url}/2048`]);
  });

  it('without a photo by size it is the one <img> it was: its src, no style, nothing aside', () => {
    render(<ZoomableImage src={A.url} alt="Rem" />);
    expect(src()).toBe(A.url);
    expect(img().style.aspectRatio).toBe('');
    expect(aside).toEqual([]);
  });
});
