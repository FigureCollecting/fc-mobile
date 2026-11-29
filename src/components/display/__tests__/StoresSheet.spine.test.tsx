// PRC-1 r3: the Stores section on answers the spine really sends: src/dev-fixtures/spineCompare.ts is fc-aggregation's own
// compare() output (its header names the commit and the generator), not a hand-written shape.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, renderHook, screen, waitFor, within } from '@testing-library/preact';
import { create } from '@bufbuild/protobuf';
import { CompareResponseSchema } from '@figurecollecting/fc-api-contract';
import type { Figure } from '@figurecollecting/fc-shared';
import { StoresSheet } from '../StoresSheet';
import { localRig, queryWrapper } from '../../../local/__tests__/localHarness';
import { localSession } from '../../../local/session';
import { useOnlineStatus } from '../../../hooks/useOnlineStatus';
import { SPINE, SPINE_JAN_B, SPINE_JAN_C } from '../../../dev-fixtures/spineCompare';

const figure = (headId: string, gtins: string[]): Figure =>
  ({ _id: 'f1', name: 'K', manufacturer: 'M', userId: 'u', createdAt: '', updatedAt: '', local: { headId, gtin14s: gtins, copies: [] } }) as unknown as Figure;

async function open(headId: string, gtins: string[], byHead: string, byGtin: Record<string, string> = {}) {
  const r = await localRig();
  r.clients.compare.mockImplementation(async (req: { seed: { case: string; value: string } }) =>
    create(CompareResponseSchema, { resultJson: req.seed.case === 'headId' ? byHead : (byGtin[req.seed.value] ?? '{"heads":[]}'), coverage: { semanticsRev: 'x' } }),
  );
  const W = queryWrapper();
  render(
    <W>
      <StoresSheet figure={figure(headId, gtins)} open onClose={vi.fn()} />
    </W>,
  );
  await waitFor(() => expect(screen.queryByText('Loading store prices')).toBeNull());
}
const times = (s: string) => (document.body.textContent ?? '').split(s).length - 1;
const group = (name: string) => screen.getByRole('group', { name });

beforeEach(() => {
  renderHook(() => useOnlineStatus());
});
afterEach(() => {
  act(() => {
    window.dispatchEvent(new Event('online'));
  });
  cleanup();
  localSession.value = undefined;
});

describe('StoresSheet on the spine\'s own answers', () => {
  it('a head with an edition: the head\'s price in "This figure", the edition\'s in its own block, each once', async () => {
    const c = SPINE.headWithEdition;
    await open(c.ids.head, [], c.json.byHead);
    expect(within(group('This figure')).getByRole('region', { name: 'OrzGK' })).toHaveTextContent('¥24,000');
    expect(within(group('Edition: Deluxe')).getByRole('region', { name: 'OrzGK' })).toHaveTextContent('¥31,000');
    expect([times('¥24,000'), times('¥31,000')]).toEqual([1, 1]);
  });

  it('the figure is an edition and its barcode names the parent: its price once, the parent once, as its main listing, nothing "not yet linked"', async () => {
    const c = SPINE.headIsEdition;
    await open(c.ids.edition, [SPINE_JAN_B], c.json.byHead, { [SPINE_JAN_B]: c.json.byGtin });
    expect(within(group('This figure')).getByRole('region', { name: 'OrzGK' })).toHaveTextContent('¥5,555');
    expect(within(group('Edition: Main listing')).getByRole('region', { name: 'OrzGK' })).toHaveTextContent('¥9,000');
    expect([times('¥5,555'), times('¥9,000')]).toEqual([1, 1]);
    expect(screen.queryByRole('group', { name: 'Same barcode, not yet linked' })).toBeNull();
  });

  it('one JAN on another head and on its edition: one not-yet-linked listing, the edition once, under its head', async () => {
    const c = SPINE.janOnHeadAndEdition;
    await open(c.ids.own, [SPINE_JAN_C], c.json.byHead, { [SPINE_JAN_C]: c.json.byGtin });
    const same = group('Same barcode, not yet linked');
    expect(same).toHaveTextContent('Same barcode, not yet linked (1)');
    const listing = within(same).getByRole('group', { name: 'Not yet linked listing 1' });
    expect(listing).toHaveTextContent('¥19,000');
    expect(within(listing).getByRole('group', { name: 'Edition: Limited' })).toHaveTextContent('¥7,777');
    expect([times('¥18,800'), times('¥19,000'), times('¥7,777')]).toEqual([1, 1, 1]);
    expect(within(group('This figure')).getByRole('region', { name: 'AmiAmi' })).toHaveTextContent('¥18,800');
  });

  it('an ended order window (hlj deadline passed): each row reads as ended, never as an open preorder', async () => {
    await open(SPINE.earlyBirdEnded.ids.head, [], SPINE.earlyBirdEnded.json.byHead);
    const rows = within(screen.getByRole('region', { name: 'HLJ' })).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      expect(r).toHaveTextContent('Order window ended');
      expect(r).not.toHaveTextContent('Preorder');
      expect(r).not.toHaveTextContent("Can't confirm");
    }
  });

  it('an early-bird tier whose window ended: "Early bird" and "Order window ended", not the tier\'s "In stock"; the regular row stays a preorder', async () => {
    await open(SPINE.earlyBirdTierEnded.ids.head, [], SPINE.earlyBirdTierEnded.json.byHead);
    const [regular, early] = within(screen.getByRole('region', { name: 'OrzGK' })).getAllByRole('listitem');
    expect(regular).toHaveTextContent('Preorder');
    expect(regular).not.toHaveTextContent('ended');
    expect(early).toHaveTextContent('Early bird');
    expect(early).toHaveTextContent('Order window ended');
    expect(early).not.toHaveTextContent('In stock');
  });

  it('a stale deposit-only offer: the deposit with "full price unknown", said to be old, no extra "can\'t confirm"', async () => {
    await open(SPINE.depositOnlyStale.ids.head, [], SPINE.depositOnlyStale.json.byHead);
    const row = within(screen.getByRole('region', { name: 'OrzGK' })).getByRole('listitem');
    expect(row).toHaveAttribute('data-stale', 'true');
    expect(row).toHaveTextContent('Deposit ¥3,000, full price unknown');
    expect(row).toHaveTextContent('Not seen recently: may have changed since');
    expect(row).not.toHaveTextContent("Can't confirm");
    expect(row).not.toHaveTextContent('9,999');
  });
});
