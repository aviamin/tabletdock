/** Live state that changes on its own clock, outside React's tree: the PC, the graphs' samples, the shared extras and notices. */
import { useSyncExternalStore } from 'react';
import { HISTORY_MAX, type ExtrasDTO, type PcDTO, type SampleDTO, type ServerEvent } from '@shared';
import { api } from './api';

function store<T>(first: T) {
  let value = first;
  const subs = new Set<() => void>();
  const subscribe = (cb: () => void) => { subs.add(cb); return () => { subs.delete(cb); }; };
  return { get: () => value, set(v: T) { value = v; for (const cb of [...subs]) cb(); }, use: () => useSyncExternalStore(subscribe, () => value) };
}

export interface Notice { text: string; good: boolean | null; n: number }
const pc = store<PcDTO | null>(null), samples = store<SampleDTO[]>([]), extras = store<ExtrasDTO | null>(null), notice = store<Notice | null>(null);
export const usePc = pc.use;
export const useSamples = samples.use;
export const useExtras = extras.use;
export const useNotice = notice.use;
export const applyExtras = (e: ExtrasDTO): void => extras.set(e);
let n = 0;
export const showNotice = (text: string, good: boolean | null): void => notice.set({ text, good, n: ++n });
export const clearNotice = (): void => notice.set(null);

export function applyLive(e: ServerEvent): void {
  if (e.type === 'pc') pc.set(e.pc);
  if (e.type === 'sample') samples.set([...samples.get(), e.sample].slice(-HISTORY_MAX));
  if (e.type === 'extras') extras.set(e.extras);
  if (e.type === 'notice') showNotice(e.text, e.good);
}
export function refreshLive(): void {
  api.pc().then(r => pc.set(r.pc), () => {});
  api.history().then(h => samples.set(h), () => {});
  api.extras().then(x => extras.set(x), () => {});
}
