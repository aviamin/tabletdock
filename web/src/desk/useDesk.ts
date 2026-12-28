/** The desk's live state: one app-wide copy of GET /api/desk, kept fresh by the `desk` event. */
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { DeskDTO } from '@shared';
import { api, ApiError } from '../lib/api';

let shared: DeskDTO | null = null;
/** Bumped by every apply: a load that started before one is stale. */
let applied = 0;
/** Hooks that want the data. Nothing is fetched while there are none (a device without Desk mode). */
let watchers = 0;
let loading = false;
/** A refresh asked for while a load was in flight (a reconnect): load again once that one finishes. */
let again = false;
const subs = new Set<() => void>();

const subscribe = (cb: () => void) => { subs.add(cb); return () => { subs.delete(cb); }; };
const snapshot = () => shared;

/** A desk reply or event worth keeping: the shape the server sends (a malformed body is ignored). */
function isDesk(v: unknown): v is DeskDTO {
  if (!v || typeof v !== 'object') return false;
  const d = v as Partial<Record<keyof DeskDTO, unknown>>;
  const laptop = d.laptop as { online?: unknown } | null | undefined;
  return !!laptop && typeof laptop === 'object' && typeof laptop.online === 'boolean' && Array.isArray(d.sessions) && Array.isArray(d.apps);
}

/** The server's newest desk state (the `desk` event). */
export function applyDesk(d: unknown): void {
  if (!isDesk(d)) return;
  shared = d;
  applied++;
  for (const cb of [...subs]) cb();
}

/** Fetches GET /api/desk while anything watches it (on mount, and on every reconnect: events sent meanwhile are lost). */
export function refreshDesk(): void {
  if (watchers === 0) return;
  if (loading) { again = true; return; }
  loading = true;
  const at = applied;
  const settle = () => {
    loading = false;
    if (!again) return;
    again = false;
    refreshDesk();
  };
  api.desk().then(
    d => { if (applied === at) applyDesk(d); settle(); },
    () => { settle(); /* offline or signed out: the next event or reconnect brings it */ },
  );
}

/** Tests: forget the state between cases. */
export function resetDesk(): void {
  shared = null;
  applied++;
  loading = false;
  again = false;
  for (const cb of [...subs]) cb();
}

/** The desk state, loaded on mount while `watch` is true. */
function useDeskState(watch: boolean): DeskDTO | null {
  const desk = useSyncExternalStore(subscribe, snapshot);
  useEffect(() => {
    if (!watch) return undefined;
    watchers++;
    refreshDesk();
    return () => { watchers--; };
  }, [watch]);
  return desk;
}

/**
 * The newest desk state as events bring it, without asking for it (Settings > Desk reads whether your PC is on).
 * Null until a load or an event; it is fetched only where Desk mode is on.
 */
export function useDeskSnapshot(): DeskDTO | null {
  return useSyncExternalStore(subscribe, snapshot);
}

export function useDesk(): { desk: DeskDTO | null; launch(id: string): Promise<{ ok: boolean; error?: string }> } {
  const desk = useDeskState(true);
  const launch = useCallback(async (id: string) => {
    try {
      await api.deskLaunch(id);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof ApiError ? e.message : 'Could not reach your PC.' };
    }
  }, []);
  return { desk, launch };
}
