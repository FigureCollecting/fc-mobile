// F9 (SC-MOBILE-PREFS): localStorage unavailable. Private modes, a full quota or a storage the
// browser blocks throw from getItem or setItem; the theme module runs at boot, so it must not.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type ThemeModule = typeof import('../theme');

async function load(): Promise<ThemeModule> {
  vi.resetModules();
  return import('../theme');
}

const blocked = () => {
  throw new DOMException('The operation is insecure.', 'SecurityError');
};

describe('F9 the theme store when localStorage throws', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('boots on the dark default when getItem throws', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked);
    const { theme, resolvedTheme } = await load();
    expect(theme.value).toBe('dark');
    expect(resolvedTheme()).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });

  it('boots, and still applies a change, when setItem throws', async () => {
    localStorage.setItem('fc-theme', 'light');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);
    const { theme } = await load();
    expect(theme.value).toBe('light');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(() => {
      theme.value = 'dark';
    }).not.toThrow();
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });

  it('reads a value it does not know as the dark default, never as a theme', async () => {
    localStorage.setItem('fc-theme', 'blue');
    const { theme } = await load();
    expect(theme.value).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });

  it.each(['dark', 'light', 'system'] as const)('keeps a stored %s and writes changes back in the same format', async (stored) => {
    localStorage.setItem('fc-theme', stored);
    const { theme } = await load();
    expect(theme.value).toBe(stored);
    theme.value = stored === 'light' ? 'dark' : 'light';
    expect(localStorage.getItem('fc-theme')).toBe(theme.value);
  });
});
