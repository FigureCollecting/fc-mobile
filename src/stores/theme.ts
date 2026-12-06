import { signal, effect } from '@preact/signals';

export type Theme = 'dark' | 'light' | 'system';

const STORAGE_KEY = 'fc-theme';
const THEMES: readonly string[] = ['dark', 'light', 'system'];

// localStorage throws in some private modes and when the browser blocks storage: this runs at boot,
// so a failed read is the default and a failed write keeps the theme for this session only (F9).
function readStored(): Theme {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored !== null && THEMES.includes(stored) ? (stored as Theme) : 'dark';
  } catch {
    return 'dark';
  }
}

function writeStored(value: Theme): void {
  try {
    localStorage.setItem(STORAGE_KEY, value);
  } catch {
    // Session only: the account copy (when synced) or the next boot's default stands.
  }
}

export const theme = signal<Theme>(readStored());

/** Resolve the effective theme (dark or light) from the current signal value */
export function resolvedTheme(): 'dark' | 'light' {
  if (theme.value === 'system') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return theme.value;
}

// Apply theme to document whenever the signal changes
effect(() => {
  const resolved = resolvedTheme();
  document.documentElement.setAttribute('data-theme', resolved);
  writeStored(theme.value);
});

// Listen for OS preference changes when using "system" theme
if (typeof window !== 'undefined') {
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (theme.value === 'system') {
      const resolved = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
      document.documentElement.setAttribute('data-theme', resolved);
    }
  });
}
