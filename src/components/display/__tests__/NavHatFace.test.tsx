import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render } from '@testing-library/preact';
import { HatFace } from '../NavHatFace';
import { HAT_RESET_GLYPH } from '../navTuning';

// NAV-1127 N1 (b), R7 (Ross, open): the hat's centre shows the reset. One component draws the knob's glyph and the
// ring's four arrows, so the two options are one swap:
// (a) the knob always carries the reset arrow; the mode shows on the ring's arrows (straight chevrons for Move, curved
//     for Look) with Look's teal outline;
// (b) the knob keeps the mode's glyph (Move's cross; Look's an eye now, never the turning arrow the reset is), with a
//     small reset arrow at the knob's centre; the arrows stay chevrons.

afterEach(() => cleanup());

const face = (mode: 'move' | 'look', variant?: 'a' | 'b') => {
  const { container } = render(
    <div>
      <HatFace mode={mode} variant={variant} />
    </div>,
  );
  const arrows = Array.from(container.querySelectorAll<SVGElement>('.nav-hat__arrow'));
  const knob = container.querySelector('.nav-hat__knob')!;
  return { container, arrows, knob, glyphs: Array.from(knob.querySelectorAll<SVGElement>('[data-glyph]')).map((g) => g.dataset.glyph) };
};

describe('the hat\'s face (R7)', () => {
  it('ships option (a) until Ross rules', () => {
    expect(HAT_RESET_GLYPH).toBe('a');
  });

  it('(a) Move: the reset arrow on the knob, four straight chevrons on the axes', () => {
    const f = face('move');
    expect(f.glyphs).toEqual(['reset']);
    expect(f.arrows.map((a) => Number(a.dataset.deg))).toEqual([0, 90, 180, 270]);
    expect(f.arrows.every((a) => a.dataset.shape === 'chevron')).toBe(true);
    expect(f.arrows.every((a) => a.querySelector('polyline') !== null)).toBe(true);
  });

  it('(a) Look: the same reset arrow on the knob; the four arrows curved', () => {
    const f = face('look', 'a');
    expect(f.glyphs).toEqual(['reset']);
    expect(f.arrows.map((a) => Number(a.dataset.deg))).toEqual([0, 90, 180, 270]);
    expect(f.arrows.every((a) => a.dataset.shape === 'curve')).toBe(true);
    expect(f.arrows.every((a) => a.querySelector('path') !== null)).toBe(true);
  });

  it('(b) the knob keeps the mode (a cross; an eye for Look) with a small reset arrow at its centre; the arrows stay chevrons', () => {
    const move = face('move', 'b');
    expect(move.glyphs).toEqual(['move', 'reset-mini']);
    expect(move.arrows.every((a) => a.dataset.shape === 'chevron')).toBe(true);
    cleanup();
    const look = face('look', 'b');
    expect(look.glyphs).toEqual(['look', 'reset-mini']);
    expect(look.knob.querySelector('[data-glyph="look"] circle')).not.toBeNull();
    expect(look.arrows.every((a) => a.dataset.shape === 'chevron')).toBe(true);
  });

  it('the reset arrow is the Reset view chip\'s own symbol; nothing takes a touch; no style attribute', () => {
    const f = face('move');
    const d = f.knob.querySelector('[data-glyph="reset"] path')!.getAttribute('d');
    expect(d).toBe('M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8');
    expect(f.container.innerHTML).not.toMatch(/style=/);
    expect(f.knob.getAttribute('aria-hidden')).toBe('true');
  });
});
