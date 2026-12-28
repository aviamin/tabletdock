/** Desk's designs: a look per device. Studio is the base look in desk.css; each other design is a module
 *  (fonts plus a stylesheet scoped to `.desk[data-design="..."]`) loaded the first time it is chosen. */
export type DeskDesign = 'studio' | 'instrument' | 'editorial' | 'ember';

export const DESK_DESIGNS: readonly DeskDesign[] = ['studio', 'instrument', 'editorial', 'ember'];

export const DESK_DESIGN_LABELS: Record<DeskDesign, string> = {
  studio: 'Studio', instrument: 'Instrument', editorial: 'Editorial', ember: 'Ember',
};

const LOADERS: Record<Exclude<DeskDesign, 'studio'>, () => Promise<unknown>> = {
  instrument: () => import('./instrument'),
  editorial: () => import('./editorial'),
  ember: () => import('./ember'),
};

const loading = new Map<DeskDesign, Promise<void>>();

/** Loads a design's fonts and styles, once. Studio is always there. A failed load can be asked for again. */
export function loadDesign(d: DeskDesign): Promise<void> {
  if (d === 'studio') return Promise.resolve();
  let p = loading.get(d);
  if (!p) {
    p = LOADERS[d]().then(() => undefined, (e: unknown) => { loading.delete(d); throw e; });
    loading.set(d, p);
  }
  return p;
}
