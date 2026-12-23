import { describe, expect, it } from 'vitest';
import { neverBuilt } from './neverBuilt';

const BUILT = [
  'FigureDetail-C8QEhV6-.js',
  'chunks--HgcEPH6.js',
  'ReportPrompt-Y_X-NzYN.js',
  'photoswipe.esm-BItn3ynZ.js',
  'workbox-window.prod.es5-Bd17z0YL.js',
  'favicon-ears-16--X7kZ0VI.png',
  'index-DoEZ_uWL.css',
];

describe('neverBuilt', () => {
  it.each(BUILT)('%s gives a name of the same type that no build made', (name) => {
    const made = neverBuilt(name);
    expect(BUILT).not.toContain(made);
    expect(made).toContain('-neverBuilt.');
    expect(made.split('.').at(-1)).toBe(name.split('.').at(-1));
  });
});
