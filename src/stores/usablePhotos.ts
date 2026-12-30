// PHOTO-USABLE: whether the Photos sheet lists only the photos with a cut-out. Kept on this device, for every figure; off at first.
export const USABLE_ONLY_KEY = 'fc-photos-usable-only';

export function readUsableOnly(): boolean {
  try {
    return localStorage.getItem(USABLE_ONLY_KEY) === '1';
  } catch {
    return false;
  }
}

export function keepUsableOnly(on: boolean): void {
  try {
    if (on) localStorage.setItem(USABLE_ONLY_KEY, '1');
    else localStorage.removeItem(USABLE_ONLY_KEY);
  } catch {
    // the device refused the write: the switch stands while the sheet is open
  }
}
