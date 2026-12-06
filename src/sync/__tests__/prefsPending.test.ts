// NOTES (a), SC-MOBILE-PREFS PR-2: a held preference edit (a search, a case look change, PREF_HOLD_MS) is not shown as
// a change waiting to sync while it is held: the status line would read "1 change waiting to sync" for 30 s after
// every search. Once past the hold and still unsent (offline), it counts like any other edit. Synthetic terms only.
import { describe, expect, it } from 'vitest';
import { Code, ConnectError } from '@connectrpc/connect';
import { ufFacetKey } from '@figurecollecting/fc-api-contract';
import { PREF_HOLD_MS } from '../../storage/userStore';
import { headOf, rig } from './engineSupport';

const down = () => ({ kind: 'throw' as const, error: new ConnectError('down', Code.Unavailable) });

describe('(a) the pending count leaves out held preference edits', () => {
  it('a search is not a change waiting to sync while it is held; a note is', async () => {
    const r = await rig();
    await r.engine.write((s) => s.writeFacet('pref/recents', { searches: ['synthetic one'] }));
    expect(r.engine.state.value.pending).toBe(0);
    await r.engine.write((s) => s.writeFacet('pref/case', { pattern: 'ikea-klingsbo', ceiling_tenths_mm: 24384, clearance_tenths_mm: 254, wall: 'cream', wall_custom: '#d8d2c4', arrange: 'series-scale-name', show_estimated: false }));
    expect(r.engine.state.value.pending).toBe(0);
    await r.engine.write((s) => s.writeFacet(ufFacetKey(headOf(0), 'note'), { note: 'x' }));
    expect(r.engine.state.value.pending).toBe(1);
    r.engine.stop();
  });

  it('the theme is never held, so it counts until sent', async () => {
    const r = await rig();
    await r.engine.write((s) => s.writeFacet('pref/theme', { theme: 'light' }));
    expect(r.engine.state.value.pending).toBe(1);
    r.engine.stop();
  });

  it('a held search still unsent past the hold (offline) counts as waiting', async () => {
    const r = await rig();
    r.server.fault('status', down(), down());
    await r.engine.write((s) => s.writeFacet('pref/recents', { searches: ['synthetic one'] }));
    await r.engine.trigger('write');
    expect(r.engine.state.value.pending).toBe(0);
    r.clock.advance(PREF_HOLD_MS);
    await r.engine.trigger('retry');
    expect(r.engine.state.value.pending).toBe(1);
    r.engine.stop();
  });
});
