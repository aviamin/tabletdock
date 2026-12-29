/** Where a picture from the PC lives. The online demo has no PC, so it points this at files beside the page (demo/main.ts). */
let where = (p: string): string => p;
export const asset = (p: string): string => where(p);
export const setAssets = (f: (p: string) => string): void => { where = f; };
