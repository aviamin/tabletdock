/**
 * Screen care for the always-on tablet: the layout drifts a few pixels every 10 minutes so no pixel
 * stays lit, the screen goes black in the chosen hours, and a screen wake lock keeps the tablet from sleeping.
 */
import { useEffect } from 'react';
import type { DeskScreenOff } from '../lib/devicePrefs';

/** The layout's offsets in px, in turn: one every 10 minutes. */
export const DRIFT: ReadonlyArray<readonly [number, number]> = [[0, 0], [6, -4], [-5, 5], [4, 6], [-6, -3]];
/** How long a tap keeps the screen on inside the screen-off hours. */
export const WAKE_MS = 60_000;

/** The offset for `now`: index floor(minutes since midnight / 10) % 5. */
export function driftOffset(now: Date): [number, number] {
  const minutes = now.getHours() * 60 + now.getMinutes();
  const [x, y] = DRIFT[Math.floor(minutes / 10) % DRIFT.length];
  return [x, y];
}

const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** Is `now` inside the range (from inclusive, to exclusive; a range past midnight wraps; from == to is never)? */
export function inScreenOff(now: Date, range: DeskScreenOff | null): boolean {
  if (!range) return false;
  const from = mins(range.from), to = mins(range.to), m = now.getHours() * 60 + now.getMinutes();
  if (from === to) return false;
  return from < to ? m >= from && m < to : m >= from || m < to;
}

interface Sentinel { release(): Promise<void> }

/** Holds a screen wake lock while `active`. A refusal or a missing API is ignored; the browser drops the lock when the page hides, so it is asked for again on becoming visible. */
export function useWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active) return undefined;
    const api = (navigator as unknown as { wakeLock?: { request(t: 'screen'): Promise<Sentinel> } }).wakeLock;
    if (!api) return undefined;
    let sentinel: Sentinel | null = null;
    let gone = false;
    const ask = () => {
      if (gone || document.visibilityState === 'hidden') return;
      void Promise.resolve().then(() => api.request('screen')).then(
        s => { if (gone) void s.release().catch(() => {}); else sentinel = s; },
        () => {},
      );
    };
    const onVisible = () => ask();
    ask();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      gone = true;
      document.removeEventListener('visibilitychange', onVisible);
      void sentinel?.release().catch(() => {});
    };
  }, [active]);
}
