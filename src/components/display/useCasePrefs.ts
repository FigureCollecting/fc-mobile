// SC-MOBILE-PREFS: the case look a screen shows and its setter. Kept apart from casePrefs.ts so the case's pure
// modules (and their tests) do not load the account's signals.
import { useCallback, useRef, useState } from 'preact/hooks';
import { shownLook, writeLook } from '../../local/accountPrefs';
import { readCasePrefs, type CasePrefs } from './casePrefs';

/**
 * The look the case shows (the signed-in account's synced fields over the device's record, src/local/accountPrefs.ts)
 * and its setter: the device cache always takes a change, and the account takes a change to a synced field.
 */
export function useCasePrefs(): [CasePrefs, (patch: Partial<CasePrefs>) => void] {
  const [device, setDevice] = useState(readCasePrefs);
  const prefs = shownLook(device);
  const shown = useRef(prefs);
  shown.current = prefs;
  const update = useCallback((patch: Partial<CasePrefs>) => {
    const next = { ...shown.current, ...patch };
    shown.current = next;
    setDevice(next);
    writeLook(next, Object.keys(patch) as (keyof CasePrefs)[]);
  }, []);
  return [prefs, update];
}
