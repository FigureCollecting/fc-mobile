/**
 * `read`, once more if Chromium collected the promise of its page.evaluate before it settled (Playwright's
 * "Resulting promise was garbage collected."). For reads only; every other failure is passed on at once.
 */
export async function againIfCollected<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof Error && error.message.includes('Resulting promise was garbage collected.')) return read();
    throw error;
  }
}
