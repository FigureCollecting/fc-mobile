import { describe, expect, it, vi } from 'vitest';
import { hearKeptSyncs, tellKeptSync } from '../imageAnswers';
import { makeTestQueryClient } from '../../test/testUtils';

// Each test makes its own QueryClient, and hearKeptSyncs opens a BroadcastChannel per client. Left open, every earlier
// test's client heard every later sync and ran dropImageAnswers on it (pickStands' last test: 36 drops for 3 of its
// own), fire and forget; one still running after the file's jsdom teardown threw "self is not defined" (CI, after all
// tests passed). src/test/setup.ts closes the channels a test opened when it ends.
let first: BroadcastChannel | undefined;
let firstHeard: ReturnType<typeof vi.fn<(e: MessageEvent) => void>> | undefined;
let firstClient: ReturnType<typeof makeTestQueryClient> | undefined;
const tick = () => new Promise((res) => setTimeout(res, 50));

describe("a test's kept-sync channel", () => {
  it('hears another client while its test runs', async () => {
    firstClient = makeTestQueryClient();
    first = hearKeptSyncs(firstClient);
    firstHeard = vi.fn<(e: MessageEvent) => void>();
    first!.addEventListener('message', firstHeard);
    tellKeptSync(makeTestQueryClient(), 'quiet');
    await tick();
    expect(firstHeard).toHaveBeenCalledTimes(1);
  });

  it('hears nothing once its test has ended, and a sync of that test still running tells nobody without throwing', async () => {
    tellKeptSync(makeTestQueryClient(), 'synced');
    await tick();
    expect(firstHeard).toHaveBeenCalledTimes(1);
    expect(() => tellKeptSync(firstClient!, 'stopped')).not.toThrow();
  });
});
