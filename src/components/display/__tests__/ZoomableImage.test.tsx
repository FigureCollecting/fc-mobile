import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { ZoomableImage } from '../ZoomableImage';

/** The frame laid out at 400 x 400 from (0, 0), the picture `natural` px (jsdom lays nothing out). */
function laidOut(natural = { width: 400, height: 400 }) {
  const frame = document.querySelector<HTMLElement>('.zoomable')!;
  frame.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 400, bottom: 400, width: 400, height: 400, toJSON: () => ({}) });
  const img = frame.querySelector('img')!;
  Object.defineProperty(img, 'naturalWidth', { value: natural.width, configurable: true });
  Object.defineProperty(img, 'naturalHeight', { value: natural.height, configurable: true });
  return { frame, img };
}

const zoomOf = (frame: HTMLElement) => JSON.parse(frame.dataset.zoom!) as { k: number; x: number; y: number };

const FIRE = { pointerdown: fireEvent.pointerDown, pointermove: fireEvent.pointerMove, pointerup: fireEvent.pointerUp, pointercancel: fireEvent.pointerCancel };
function pointer(el: Element, type: keyof typeof FIRE, id: number, x: number, y: number) {
  FIRE[type](el, { pointerId: id, clientX: x, clientY: y, button: 0 });
}

describe('ZoomableImage (CARD-VIEW-1: a card picture that zooms)', () => {
  it('shows the picture whole at first, with a visible zoom control at its bottom-right', () => {
    render(<ZoomableImage src="/a.png" alt="Rem" frameClass="pane__frame" imgClass="pane__image" />);
    const { frame, img } = laidOut();
    expect(img).toHaveAttribute('alt', 'Rem');
    expect(img).toHaveClass('pane__image');
    expect(img).toHaveAttribute('crossorigin', 'anonymous');
    expect(frame).toHaveClass('pane__frame');
    expect(zoomOf(frame)).toEqual({ k: 1, x: 0, y: 0 });
    expect(screen.getByRole('button', { name: 'Zoom in' })).toBeVisible();
  });

  it('the zoom control zooms in, and again zooms back out to the whole picture', async () => {
    const user = userEvent.setup();
    render(<ZoomableImage src="/a.png" alt="Rem" />);
    const { frame, img } = laidOut();
    await user.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(zoomOf(frame).k).toBe(2);
    expect(img.style.transform).toMatch(/scale\(2\)/);
    await user.click(screen.getByRole('button', { name: 'Zoom out' }));
    expect(zoomOf(frame)).toEqual({ k: 1, x: 0, y: 0 });
    expect(img.style.transform).toBe('');
  });

  it('the z key zooms in and out (the full-screen viewer\'s key)', () => {
    render(<ZoomableImage src="/a.png" alt="Rem" />);
    const { frame } = laidOut();
    fireEvent.keyDown(frame, { key: 'z' });
    expect(zoomOf(frame).k).toBe(2);
    fireEvent.keyDown(frame, { key: 'Z' });
    expect(zoomOf(frame).k).toBe(1);
    fireEvent.keyDown(frame, { key: 'x' });
    expect(zoomOf(frame).k).toBe(1);
  });

  // CARD-VIEW-1 part 2 (Ross 10-25): the control and the key start at the face, half across and a third down the picture
  it('the zoom control and the z key first zoom in on the face: half across and a third down the picture, in the middle', async () => {
    const user = userEvent.setup();
    render(<ZoomableImage src="/a.png" alt="Rem" />);
    // a 600 x 900 portrait in the 400 x 400 frame: laid out 266.7 x 400 at x = 66.7
    const { frame } = laidOut({ width: 600, height: 900 });
    await user.click(screen.getByRole('button', { name: 'Zoom in' }));
    let z = zoomOf(frame);
    expect(z.k).toBe(2);
    expect((66.667 + 266.667 / 2) * 2 + z.x).toBeCloseTo(200, 1);
    expect((400 / 3) * 2 + z.y).toBeCloseTo(200, 1);
    await user.click(screen.getByRole('button', { name: 'Zoom out' }));
    fireEvent.keyDown(frame, { key: 'z' });
    z = zoomOf(frame);
    expect(z).toEqual({ k: 2, x: -200, y: -66.667 });
  });

  it('a double-tap zooms in at the point tapped, and a second one zooms back out', () => {
    render(<ZoomableImage src="/a.png" alt="Rem" />);
    const { frame } = laidOut();
    const tap = (x: number, y: number) => {
      pointer(frame, 'pointerdown', 1, x, y);
      pointer(frame, 'pointerup', 1, x, y);
    };
    tap(100, 120);
    expect(zoomOf(frame).k).toBe(1);
    tap(102, 121);
    const z = zoomOf(frame);
    expect(z.k).toBe(2);
    // the picture's point under the tap stays under it
    expect(102 * z.k + z.x).toBeCloseTo(102);
    expect(121 * z.k + z.y).toBeCloseTo(121);
    tap(300, 300);
    tap(300, 300);
    expect(zoomOf(frame).k).toBe(1);
  });

  it('two taps far apart, or slow, are two taps', () => {
    vi.useFakeTimers();
    try {
      render(<ZoomableImage src="/a.png" alt="Rem" />);
      const { frame } = laidOut();
      pointer(frame, 'pointerdown', 1, 50, 50);
      pointer(frame, 'pointerup', 1, 50, 50);
      pointer(frame, 'pointerdown', 1, 250, 250);
      pointer(frame, 'pointerup', 1, 250, 250);
      expect(zoomOf(frame).k).toBe(1);
      vi.advanceTimersByTime(1000);
      pointer(frame, 'pointerdown', 1, 250, 250);
      pointer(frame, 'pointerup', 1, 250, 250);
      expect(zoomOf(frame).k).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a pinch zooms about the fingers\' midpoint; let go near 1x it settles at 1x', () => {
    render(<ZoomableImage src="/a.png" alt="Rem" />);
    const { frame } = laidOut();
    pointer(frame, 'pointerdown', 1, 150, 200);
    pointer(frame, 'pointerdown', 2, 250, 200);
    pointer(frame, 'pointermove', 1, 100, 200);
    pointer(frame, 'pointermove', 2, 300, 200);
    expect(zoomOf(frame).k).toBeCloseTo(2);
    expect(frame).toHaveClass('zoomable--live');
    pointer(frame, 'pointerup', 2, 300, 200);
    pointer(frame, 'pointerup', 1, 100, 200);
    expect(zoomOf(frame).k).toBeCloseTo(2);
    expect(frame).not.toHaveClass('zoomable--live');
    // a pinch back in, let go just over 1x: 1x exactly
    pointer(frame, 'pointerdown', 1, 100, 200);
    pointer(frame, 'pointerdown', 2, 300, 200);
    pointer(frame, 'pointermove', 1, 148, 200);
    pointer(frame, 'pointermove', 2, 252, 200);
    pointer(frame, 'pointercancel', 1, 148, 200);
    pointer(frame, 'pointercancel', 2, 252, 200);
    expect(zoomOf(frame)).toEqual({ k: 1, x: 0, y: 0 });
  });

  it('zoomed, one finger pans the picture; at 1x a drag moves nothing (the page scrolls)', () => {
    render(<ZoomableImage src="/a.png" alt="Rem" />);
    const { frame } = laidOut();
    pointer(frame, 'pointerdown', 1, 200, 200);
    pointer(frame, 'pointermove', 1, 260, 200);
    pointer(frame, 'pointerup', 1, 260, 200);
    expect(zoomOf(frame)).toEqual({ k: 1, x: 0, y: 0 });
    expect(frame.dataset.zoomed).toBe('0');
    fireEvent.keyDown(frame, { key: 'z' });
    const before = zoomOf(frame);
    expect(frame.dataset.zoomed).toBe('1');
    pointer(frame, 'pointerdown', 1, 200, 200);
    pointer(frame, 'pointermove', 1, 230, 190);
    pointer(frame, 'pointerup', 1, 230, 190);
    const after = zoomOf(frame);
    expect(after.x - before.x).toBeCloseTo(30);
    expect(after.y - before.y).toBeCloseTo(-10);
    // a pan is no tap: no double-tap with the next one
    pointer(frame, 'pointerdown', 1, 230, 190);
    pointer(frame, 'pointerup', 1, 230, 190);
    expect(zoomOf(frame).k).toBe(2);
  });

  it('a press on its zoom control is the control\'s, never a tap or a pan of the picture', () => {
    render(<ZoomableImage src="/a.png" alt="Rem" />);
    const { frame } = laidOut();
    const button = screen.getByRole('button', { name: 'Zoom in' });
    pointer(button, 'pointerdown', 1, 380, 380);
    pointer(button, 'pointerup', 1, 380, 380);
    pointer(button, 'pointerdown', 1, 380, 380);
    pointer(button, 'pointerup', 1, 380, 380);
    expect(zoomOf(frame).k).toBe(1);
  });

  it('a new picture starts whole', () => {
    const { rerender } = render(<ZoomableImage src="/a.png" alt="Rem" />);
    const { frame } = laidOut();
    fireEvent.keyDown(frame, { key: 'z' });
    expect(zoomOf(frame).k).toBe(2);
    rerender(<ZoomableImage src="/b.png" alt="Ram" />);
    expect(zoomOf(frame)).toEqual({ k: 1, x: 0, y: 0 });
  });

  // PHOTOS-ZOOM U2 item 12: with the Photos sheet at its strip, a swipe across the whole picture steps the photo (onSwipe);
  // a pinch, a zoomed pan, an upright drag (the page's scroll), a short move or the zoom control never does
  describe('U2 item 12: onSwipe', () => {
    const swipe = (frame: Element, id: number, dx: number, dy = 0) => {
      pointer(frame, 'pointerdown', id, 200, 200);
      pointer(frame, 'pointermove', id, 200 + dx / 2, 200 + dy / 2);
      pointer(frame, 'pointermove', id, 200 + dx, 200 + dy);
      pointer(frame, 'pointerup', id, 200 + dx, 200 + dy);
    };

    it('whole, a one-finger move across of 40 px or more steps: to the left the next, to the right the previous', () => {
      const onSwipe = vi.fn();
      render(<ZoomableImage src="/a.png" alt="Rem" onSwipe={onSwipe} />);
      const { frame } = laidOut();
      swipe(frame, 1, -40);
      expect(onSwipe).toHaveBeenLastCalledWith(1);
      swipe(frame, 2, 80, 20);
      expect(onSwipe).toHaveBeenLastCalledWith(-1);
      expect(onSwipe).toHaveBeenCalledTimes(2);
      // and it is no tap: no double-tap after it
      expect(zoomOf(frame).k).toBe(1);
    });

    it('none for a 39 px move, an upright drag, a cancelled one (the page took it), a zoomed pan, or a pinch', () => {
      const onSwipe = vi.fn();
      render(<ZoomableImage src="/a.png" alt="Rem" onSwipe={onSwipe} />);
      const { frame } = laidOut();
      swipe(frame, 1, -39);
      swipe(frame, 2, -50, 60);
      pointer(frame, 'pointerdown', 3, 200, 200);
      pointer(frame, 'pointermove', 3, 120, 200);
      pointer(frame, 'pointercancel', 3, 120, 200);
      expect(onSwipe).not.toHaveBeenCalled();
      // zoomed: one finger pans
      fireEvent.keyDown(frame, { key: 'z' });
      expect(frame.dataset.zoomed).toBe('1');
      swipe(frame, 6, -120);
      expect(onSwipe).not.toHaveBeenCalled();
      fireEvent.keyDown(frame, { key: 'z' });
      expect(frame.dataset.zoomed).toBe('0');
      // a pinch, then the finger left down lifts far across: still the pinch's, never a swipe
      pointer(frame, 'pointerdown', 4, 150, 200);
      pointer(frame, 'pointerdown', 5, 250, 200);
      pointer(frame, 'pointermove', 4, 140, 200);
      pointer(frame, 'pointermove', 5, 260, 200);
      pointer(frame, 'pointerup', 5, 260, 200);
      pointer(frame, 'pointermove', 4, 40, 200);
      pointer(frame, 'pointerup', 4, 40, 200);
      expect(onSwipe).not.toHaveBeenCalled();
    });

    // review S2: across equal to down is no swipe; just more across is
    it('S2: a move as far down as across is no swipe; just more across than down is one', () => {
      const onSwipe = vi.fn();
      render(<ZoomableImage src="/a.png" alt="Rem" onSwipe={onSwipe} />);
      const { frame } = laidOut();
      swipe(frame, 1, -50, 50);
      swipe(frame, 2, 60, -60);
      expect(onSwipe).not.toHaveBeenCalled();
      swipe(frame, 3, -51, 50);
      expect(onSwipe).toHaveBeenCalledTimes(1);
      expect(onSwipe).toHaveBeenLastCalledWith(1);
    });

    // review S3: a pinch that ends whole (settles back at 1x): the finger left down is still the pinch's, never a swipe
    it('S3: after a pinch that ends whole, the finger left down moving far across does not step', () => {
      const onSwipe = vi.fn();
      render(<ZoomableImage src="/a.png" alt="Rem" onSwipe={onSwipe} />);
      const { frame } = laidOut();
      pointer(frame, 'pointerdown', 1, 150, 200);
      pointer(frame, 'pointerdown', 2, 250, 200);
      pointer(frame, 'pointermove', 1, 148, 200);
      pointer(frame, 'pointermove', 2, 252, 200);
      pointer(frame, 'pointerup', 2, 252, 200);
      // the pinch settled whole: it is no zoom the swipe could be kept from
      expect(frame.dataset.zoomed).toBe('0');
      pointer(frame, 'pointermove', 1, 100, 200);
      pointer(frame, 'pointermove', 1, 40, 200);
      pointer(frame, 'pointerup', 1, 40, 200);
      expect(onSwipe).not.toHaveBeenCalled();
    });

    it('none for the zoom control', () => {
      const onSwipe = vi.fn();
      render(<ZoomableImage src="/a.png" alt="Rem" onSwipe={onSwipe} />);
      laidOut();
      const button = screen.getByRole('button', { name: 'Zoom in' });
      pointer(button, 'pointerdown', 1, 380, 380);
      pointer(button, 'pointermove', 1, 300, 380);
      pointer(button, 'pointerup', 1, 300, 380);
      expect(onSwipe).not.toHaveBeenCalled();
    });

    it('with no onSwipe (the sheet closed), a swipe is nothing, as before', () => {
      render(<ZoomableImage src="/a.png" alt="Rem" />);
      const { frame } = laidOut();
      swipe(frame, 1, -80);
      expect(zoomOf(frame)).toEqual({ k: 1, x: 0, y: 0 });
    });
  });

  it('reports a picture that fails to load', () => {
    const onError = vi.fn();
    render(<ZoomableImage src="/a.png" alt="Rem" onError={onError} />);
    fireEvent.error(document.querySelector('img')!);
    expect(onError).toHaveBeenCalledTimes(1);
  });
});
