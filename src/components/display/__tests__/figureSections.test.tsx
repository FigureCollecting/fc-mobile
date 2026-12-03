import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/preact';
import { FIGURE_SECTIONS, FigureRail, readySections } from '../figureSections';

// SIDE-RAIL-1: the figure (Info) card's sections on one right rail. Details and Copies are the card's today (the fields,
// and the "Copies and actions" way to the full page); Photos (GAL1, GALLERY-1) opens the figure's photos; Stores (prices
// by store, PRC-1) opens the figure's store prices.

describe('the figure card\'s sections', () => {
  it('registers Details, Photos, Copies and Stores in that order, every one with its content (PRC-1 built Stores)', () => {
    expect(FIGURE_SECTIONS.map((s) => s.id)).toEqual(['details', 'photos', 'copies', 'stores']);
    expect(FIGURE_SECTIONS.map((s) => [s.id, s.ready])).toEqual([
      ['details', true],
      ['photos', true],
      ['copies', true],
      ['stores', true],
    ]);
    expect(readySections().map((s) => s.id)).toEqual(['details', 'photos', 'copies', 'stores']);
  });
});

describe('FigureRail', () => {
  it('shows the sections that have content: Details, Photos, Copies and Stores, each with its icon', () => {
    render(<FigureRail detailsOpen={false} onDetails={() => {}} onPhotos={() => {}} onCopies={() => {}} onStores={() => {}} />);
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Details', 'Photos', 'Copies', 'Stores']);
    expect(screen.getByRole('button', { name: 'Stores' }).querySelector('svg')).not.toBeNull();
  });

  it('Stores opens the figure\'s store prices; with no head to ask (no local item) it is disabled', () => {
    const onStores = vi.fn();
    const { rerender } = render(<FigureRail detailsOpen={false} onDetails={() => {}} onPhotos={null} onCopies={null} onStores={onStores} />);
    fireEvent.click(screen.getByRole('button', { name: 'Stores' }));
    expect(onStores).toHaveBeenCalledTimes(1);
    rerender(<FigureRail detailsOpen={false} onDetails={() => {}} onPhotos={null} onCopies={null} onStores={null} />);
    expect(screen.getByRole('button', { name: 'Stores' })).toBeDisabled();
    rerender(<FigureRail detailsOpen={false} onDetails={() => {}} onPhotos={null} onCopies={null} />);
    expect(screen.getByRole('button', { name: 'Stores' })).toBeDisabled();
  });

  it('Photos opens the figure\'s photos; a figure with no local item has none to open, so it is disabled', () => {
    const onPhotos = vi.fn();
    const { rerender } = render(<FigureRail detailsOpen={false} onDetails={() => {}} onPhotos={onPhotos} onCopies={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Photos' }));
    expect(onPhotos).toHaveBeenCalledTimes(1);
    rerender(<FigureRail detailsOpen={false} onDetails={() => {}} onPhotos={null} onCopies={() => {}} />);
    expect(screen.getByRole('button', { name: 'Photos' })).toBeDisabled();
  });

  it('Details is current while its fields show, and a tap on it is the card\'s to answer', () => {
    const onDetails = vi.fn();
    const { rerender } = render(<FigureRail detailsOpen={false} onDetails={onDetails} onPhotos={null} onCopies={() => {}} />);
    expect(screen.getByRole('button', { name: 'Details' })).not.toHaveAttribute('aria-current');
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    expect(onDetails).toHaveBeenCalledTimes(1);
    rerender(<FigureRail detailsOpen onDetails={onDetails} onPhotos={null} onCopies={() => {}} />);
    expect(screen.getByRole('button', { name: 'Details' })).toHaveAttribute('aria-current', 'true');
  });

  it('Copies opens what "Copies and actions" opens; a figure with no local item has none to open, so it is disabled', () => {
    const onCopies = vi.fn();
    const { rerender } = render(<FigureRail detailsOpen={false} onDetails={() => {}} onPhotos={null} onCopies={onCopies} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copies' }));
    expect(onCopies).toHaveBeenCalledTimes(1);
    rerender(<FigureRail detailsOpen={false} onDetails={() => {}} onPhotos={null} onCopies={null} />);
    expect(screen.getByRole('button', { name: 'Copies' })).toBeDisabled();
  });
});
