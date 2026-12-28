import { describe, expect, it, vi } from 'vitest';
import { againIfCollected } from './collectedPromise';

const COLLECTED = new Error('page.evaluate: Resulting promise was garbage collected.');

describe('againIfCollected', () => {
  it('reads once when the read answers', async () => {
    const read = vi.fn().mockResolvedValue(7);
    await expect(againIfCollected(read)).resolves.toBe(7);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('reads once more when the promise was collected', async () => {
    const read = vi.fn().mockRejectedValueOnce(COLLECTED).mockResolvedValue(7);
    await expect(againIfCollected(read)).resolves.toBe(7);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('fails when it is collected twice', async () => {
    const read = vi.fn().mockRejectedValue(COLLECTED);
    await expect(againIfCollected(read)).rejects.toBe(COLLECTED);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it.each([new Error('page.evaluate: Target page, context or browser has been closed'), new Error('garbage collected'), 'Resulting promise was garbage collected'])(
    'passes any other failure on at once: %s',
    async (failure) => {
      const read = vi.fn().mockRejectedValue(failure);
      await expect(againIfCollected(read)).rejects.toBe(failure);
      expect(read).toHaveBeenCalledTimes(1);
    },
  );
});
