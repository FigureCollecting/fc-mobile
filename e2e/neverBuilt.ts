/** An /assets name no build made, from a real one. A hash may hold, start or end with "-" or "_", so it is never parsed. */
export const neverBuilt = (name: string): string => name.replace(/\.[^.]+$/, '-neverBuilt$&');
