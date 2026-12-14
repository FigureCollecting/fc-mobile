import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { DiagIdsAsk } from '../DiagIdsAsk';
import { DIAG_IDS_ASK_KEY, DIAG_IDS_KEY, DIAG_IDS_TEXT, diagIdsOn } from '../../../auth/diagIds';
import { inDiagIdsBuild, stubTimeZone } from '../../../test/diagIdsBuild';

// LG-M1: the one-line ask, no pop-up, where the region default is off and the device has made no choice.
describe('DiagIdsAsk', () => {
  inDiagIdsBuild();
  afterEach(() => vi.restoreAllMocks());

  const ask = () => screen.queryByRole('group', { name: DIAG_IDS_TEXT.ask });

  it('pins the wording', () => {
    expect([DIAG_IDS_TEXT.ask, DIAG_IDS_TEXT.askYes, DIAG_IDS_TEXT.askNo]).toEqual([
      'Random ids help us fix sync problems. Turn them on for this device?',
      'Turn on',
      'No thanks',
    ]);
  });

  it('shows nothing where the region default is on', () => {
    stubTimeZone('America/Chicago');
    const { container } = render(<DiagIdsAsk />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows nothing in a build without diagnostic ids', () => {
    vi.stubEnv('VITE_DIAG_IDS', undefined);
    stubTimeZone('Europe/Berlin');
    const { container } = render(<DiagIdsAsk />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows one line with a yes and a no where the default is off and nothing is stored', () => {
    stubTimeZone('Europe/Berlin');
    render(<DiagIdsAsk />);
    expect(ask()).toHaveTextContent(DIAG_IDS_TEXT.ask);
    expect(screen.getByRole('button', { name: DIAG_IDS_TEXT.askYes })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: DIAG_IDS_TEXT.askNo })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('yes turns ids on, stores it, goes away and tells its host', async () => {
    stubTimeZone('Europe/Berlin');
    const onAnswer = vi.fn();
    render(<DiagIdsAsk onAnswer={onAnswer} />);
    await userEvent.setup().click(screen.getByRole('button', { name: DIAG_IDS_TEXT.askYes }));
    expect(localStorage.getItem(DIAG_IDS_KEY)).toBe('on');
    expect(diagIdsOn()).toBe(true);
    expect(ask()).toBeNull();
    expect(onAnswer).toHaveBeenCalledTimes(1);
  });

  it('no stores no choice, keeps ids off, goes away and does not come back', async () => {
    stubTimeZone('Europe/Berlin');
    const onAnswer = vi.fn();
    const first = render(<DiagIdsAsk onAnswer={onAnswer} />);
    await userEvent.setup().click(screen.getByRole('button', { name: DIAG_IDS_TEXT.askNo }));
    expect(localStorage.getItem(DIAG_IDS_KEY)).toBeNull();
    expect(localStorage.getItem(DIAG_IDS_ASK_KEY)).toBe('dismissed');
    expect(diagIdsOn()).toBe(false);
    expect(ask()).toBeNull();
    expect(onAnswer).toHaveBeenCalledTimes(1);
    first.unmount();
    render(<DiagIdsAsk />);
    expect(ask()).toBeNull();
  });
});
