import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/preact';
import { CabinetScene } from '../CabinetScene';
import { FACE_CLEAR_MM } from '../castShadow';
import { DEFAULT_CASE_PREFS } from '../casePrefs';
import { IKEA_DETOLF, IKEA_KLINGSBO, OPEN_STEEL_RACK } from '../cabinetPresets';
import { wallLayout } from '../packCabinets';
import { FIXTURE_FIGURES } from '../../../dev-fixtures/fixtures';

/** The wall the case stands: a test may swap in its own cabinet. */
const wall = vi.hoisted(() => ({ profiles: null as unknown[] | null }));

vi.mock('../casePrefs', async (importOriginal) => {
  const real = await importOriginal<typeof import('../casePrefs')>();
  return { ...real, wallPatternProfiles: (id: string) => (wall.profiles as ReturnType<typeof real.wallPatternProfiles> | null) ?? real.wallPatternProfiles(id) };
});

afterEach(() => {
  cleanup();
  wall.profiles = null;
});

describe('CabinetScene: glass only where the cabinet has glass (CC13)', () => {
  it('a cabinet with solid sides and back and an open front draws no pane; its glass twin draws all four', () => {
    const solid = { ...IKEA_KLINGSBO, id: 'solid-klingsbo', materials: { sides: 'wood', back: 'solid', front: 'open' } as const };
    wall.profiles = [solid];
    const { container } = render(<CabinetScene figures={FIXTURE_FIGURES} onSelect={vi.fn()} prefs={DEFAULT_CASE_PREFS} />);
    expect(container.querySelector('.cab')).not.toBeNull();
    expect(container.querySelectorAll('.cab-pane')).toHaveLength(0);
    cleanup();
    wall.profiles = null;
    const glass = render(<CabinetScene figures={FIXTURE_FIGURES} onSelect={vi.fn()} prefs={DEFAULT_CASE_PREFS} />).container;
    for (const kind of ['side', 'back', 'door']) expect(glass.querySelectorAll(`.cab-pane--${kind}`).length).toBeGreaterThan(0);
  });
});

/** A quad's side, mm: its element's side in px through its matrix's column, over the scene's px per mm. */
function sideOf(q: HTMLElement, side: 'u' | 'v', pxPerMm: number): number {
  const m = q.style.transform.replace(/^matrix3d\(|\)$/g, '').split(',').map(Number);
  const k = side === 'u' ? 0 : 4;
  return (parseFloat(side === 'u' ? q.style.width : q.style.height) * Math.hypot(m[k], m[k + 1], m[k + 2])) / pxPerMm;
}

/** The alpha of a CSS colour (rgb() is 1, transparent 0). */
function alphaOf(colour: string): number {
  if (!colour || colour === 'transparent') return 0;
  const m = /rgba?\(([^)]*)\)/.exec(colour);
  if (!m) return 1;
  const parts = m[1].split(',').map((s) => parseFloat(s));
  return parts.length === 4 ? parts[3] : 1;
}

describe('CabinetScene: a glass back reads as glass (Ross 11-24: KLINGSBO and DETOLF are not open at the back)', () => {
  it.each([
    ['KLINGSBO', IKEA_KLINGSBO],
    ['DETOLF', IKEA_DETOLF],
  ] as const)('%s draws its back pane as a faint glass face across the back, not only edges hidden in its frame', (_name, profile) => {
    wall.profiles = [profile];
    const { container } = render(<CabinetScene figures={FIXTURE_FIGURES} onSelect={vi.fn()} prefs={DEFAULT_CASE_PREFS} />);
    const host = container.querySelector<HTMLElement>('.cabinet-scene')!;
    const s = Number(host.dataset.pxPerMm);
    const backs = Array.from(container.querySelectorAll<HTMLElement>('.q.cab-pane-fill--back'));
    expect(backs).toHaveLength(1);
    const [back] = backs;
    const slot = wallLayout([profile]).cabinets[0];
    // between the side walls (the KLINGSBO's corner posts), from the case floor to the top's underside, touching none of
    // them: a face whose edge lies in another's plane is dropped in part by Chromium's 3D sorting (e2e/case-cast)
    expect(sideOf(back, 'u', s)).toBeCloseTo(slot.rightMm - slot.leftMm - 2 * profile.panels.sideMm - 2 * FACE_CLEAR_MM, 3);
    const bottomMm = -Number(/^matrix3d\((.*)\)$/.exec(back.style.transform)![1].split(',')[13]) / s - sideOf(back, 'v', s);
    const floor = profile.surfaces.find((x) => !x.outsideDoor)!;
    const floorMm = floor.material === 'wood' ? floor.topMm : floor.topMm - floor.thicknessMm;
    expect(bottomMm).toBeCloseTo(floorMm + FACE_CLEAR_MM, 1);
    expect(sideOf(back, 'v', s)).toBeGreaterThan(profile.outer.heightMm / 2);
    // visible: a tinted face, never a clear one
    const colour = getComputedStyle(back).backgroundColor || getComputedStyle(back).background;
    expect(alphaOf(colour)).toBeGreaterThan(0);
  });

  it('the open rack draws no back glass; the glass back is behind every figure the cabinet holds', () => {
    wall.profiles = [OPEN_STEEL_RACK];
    const rack = render(<CabinetScene figures={FIXTURE_FIGURES} onSelect={vi.fn()} prefs={DEFAULT_CASE_PREFS} />).container;
    expect(rack.querySelectorAll('.cab-pane-fill')).toHaveLength(0);
    cleanup();
    for (const profile of [IKEA_KLINGSBO, IKEA_DETOLF]) {
      wall.profiles = [profile];
      const { container } = render(<CabinetScene figures={FIXTURE_FIGURES} onSelect={vi.fn()} prefs={DEFAULT_CASE_PREFS} />);
      const paneZ = -profile.outer.depthMm + profile.panels.backMm / 2;
      const figures = Array.from(container.querySelectorAll<HTMLElement>('button.cab-figure'));
      expect(figures.length).toBeGreaterThan(0);
      for (const b of figures) expect((JSON.parse(b.dataset.world!) as { z: number }).z).toBeGreaterThan(paneZ);
      cleanup();
    }
  });
});
