/**
 * This screen's layout, saved on the PC, with undo. Nothing is saved before the first load has answered. Edits save
 * after a 600 ms pause, one at a time; a failed save is tried again once back online. A 409 (someone else saved a newer
 * layout for this screen) takes that layout and clears the undo history.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { defaultDeskLayout, sanitizeDeskLayout } from '@shared';
import type { DeskLayoutDTO, DeskPanelId } from '@shared';
import { api, ApiError } from '../lib/api';
import { useApp } from '../lib/app';
import { deviceId } from '../grid/device';
import { createHistory } from '../grid/history';
import type { Box } from '../grid/snap';
import { resetDeskLayout, snapMove, snapResize, withPanels, type DeskMetrics } from './layout';

export const DESK_SAVE_DEBOUNCE_MS = 600;
const UNDO_STEPS = 30;
export type SaveState = 'saved' | 'pending' | 'saving' | 'offline';

export interface DeskLayoutCtl {
  /** The GET has answered or failed; until then `layout` is the default. */
  ready: boolean;
  layout: DeskLayoutDTO;
  saveState: SaveState;
  /** A save met a newer layout from another screen and adopted it. */
  conflict: boolean;
  clearConflict(): void;
  /** Pushes history, applies and schedules a save. A layout equal to the current one is no edit. */
  edit(next: DeskLayoutDTO, label: string): void;
  /** Drops a dragged panel's box (pixels), snapped as in snapMove. */
  move(id: DeskPanelId, box: Box, m: DeskMetrics): void;
  /** Drops a corner-resized panel's box (pixels), snapped as in snapResize. */
  resize(id: DeskPanelId, box: Box, m: DeskMetrics): void;
  /** Shows these panels (Settings > Desk, Show on Desk); the clock always stays. */
  setPanels(panels: DeskPanelId[]): void;
  /** Back to the default (the bottom preset). Undoable. */
  reset(): void;
  /** Each returns the step's label, or null when there is nothing to undo or redo. */
  undo(): string | null;
  redo(): string | null;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const toVersion = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0);

/** A DeskLayoutReplyDTO from the server, trusted only after sanitizing: no layout means the default. */
function parseReply(r: unknown): { layout: DeskLayoutDTO; version: number } {
  const o = isObject(r) ? r : {};
  return { layout: o.layout == null ? defaultDeskLayout() : sanitizeDeskLayout(o.layout), version: toVersion(o.version) };
}

export function useDeskLayout(): DeskLayoutCtl {
  const { online } = useApp();
  const [id] = useState(deviceId);
  const [history] = useState(() => createHistory<DeskLayoutDTO>(UNDO_STEPS));
  const [layout, setLayout] = useState<DeskLayoutDTO>(defaultDeskLayout);
  const [ready, setReady] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [conflict, setConflict] = useState(false);

  // Saves and their replies can outlive a render (and the unmount flush), so the sync state lives in refs and
  // only setState is gated on `live`.
  const live = useRef(true);
  const layoutRef = useRef(layout);
  const version = useRef(0);
  const dirty = useRef(false);
  const editSeq = useRef(0);
  const loaded = useRef(false);
  const loading = useRef<Promise<boolean> | null>(null);
  const inflight = useRef<Promise<void> | null>(null);
  const again = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const ui = useCallback((fn: () => void) => { if (live.current) fn(); }, []);

  /** Takes the server's layout as the truth: nothing to save. */
  const adopt = useCallback((r: unknown) => {
    const p = parseReply(r);
    layoutRef.current = p.layout;
    version.current = p.version;
    dirty.current = false;
    editSeq.current++;
    clearTimeout(timer.current);
    again.current = false;
    ui(() => { setLayout(p.layout); setSaveState('saved'); });
  }, [ui]);

  /** GETs the layout. Resolves whether it answered. An edit made meanwhile is kept. */
  const load = useCallback((): Promise<boolean> => {
    if (loaded.current) return Promise.resolve(true);
    loading.current ??= (async () => {
      try {
        const reply = await api.deskLayout(id);
        if (!dirty.current) adopt(reply);
        loaded.current = true;
        return true;
      } catch {
        return false;
      } finally {
        loading.current = null;
      }
    })();
    return loading.current;
  }, [adopt, id]);

  const save = useCallback(function save(keepalive = false): void {
    clearTimeout(timer.current);
    timer.current = undefined;
    if (!dirty.current) return;
    if (inflight.current) { again.current = true; return; }
    if (!loaded.current) {
      if (keepalive) return; // no PUT before the GET
      void load().then(ok => {
        if (ok) save(!live.current);
        else ui(() => setSaveState('offline'));
      });
      return;
    }
    const sent = layoutRef.current;
    const seq = editSeq.current;
    const base = version.current;
    again.current = false;
    ui(() => setSaveState('saving'));
    const req = keepalive ? api.putDeskLayout(id, sent, base, { keepalive: true }) : api.putDeskLayout(id, sent, base);
    inflight.current = req.then(
      r => {
        inflight.current = null;
        const v = isObject(r) && typeof r.version === 'number' ? toVersion(r.version) : base + 1;
        version.current = Math.max(version.current, v);
        if (editSeq.current === seq) dirty.current = false;
        if (!dirty.current) ui(() => setSaveState('saved'));
        else if (again.current || !live.current) save(!live.current);
        else ui(() => setSaveState('pending')); // a newer edit's debounce is still running
      },
      (err: unknown) => {
        inflight.current = null;
        if (err instanceof ApiError && err.status === 409) {
          adopt(err.body);
          history.clear();
          ui(() => setConflict(true));
          return;
        }
        ui(() => setSaveState('offline'));
      },
    );
  }, [adopt, history, id, load, ui]);

  const apply = useCallback((next: DeskLayoutDTO) => {
    layoutRef.current = next;
    editSeq.current++;
    dirty.current = true;
    setLayout(next);
    setSaveState('pending');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => save(), DESK_SAVE_DEBOUNCE_MS);
  }, [save]);

  const edit = useCallback((next: DeskLayoutDTO, label: string) => {
    if (JSON.stringify(next) === JSON.stringify(layoutRef.current)) return;
    history.push(layoutRef.current, label);
    apply(next);
  }, [apply, history]);

  const move = useCallback((panel: DeskPanelId, box: Box, m: DeskMetrics) => {
    edit(snapMove(layoutRef.current, panel, box, m).layout, 'Move');
  }, [edit]);

  const resize = useCallback((panel: DeskPanelId, box: Box, m: DeskMetrics) => {
    edit(snapResize(layoutRef.current, panel, box, m).layout, 'Resize');
  }, [edit]);

  const setPanels = useCallback((panels: DeskPanelId[]) => {
    edit(withPanels(layoutRef.current, panels), 'Show on Desk');
  }, [edit]);

  const reset = useCallback(() => { edit(resetDeskLayout(), 'Reset layout'); }, [edit]);

  const undo = useCallback(() => {
    const e = history.undo(layoutRef.current);
    if (!e) return null;
    apply(e.state);
    return e.label;
  }, [apply, history]);

  const redo = useCallback(() => {
    const e = history.redo(layoutRef.current);
    if (!e) return null;
    apply(e.state);
    return e.label;
  }, [apply, history]);

  const clearConflict = useCallback(() => setConflict(false), []);

  // Mount: load. Unmount and pagehide (a reload, a close, the app backgrounded): flush a pending save.
  useEffect(() => {
    live.current = true;
    void load().then(ok => {
      ui(() => setReady(true));
      if (dirty.current) {
        if (ok) save(!live.current);
        else ui(() => setSaveState('offline'));
      }
    });
    const onHide = () => { if (dirty.current) save(true); };
    window.addEventListener('pagehide', onHide);
    return () => {
      live.current = false;
      window.removeEventListener('pagehide', onHide);
      if (dirty.current) save(true);
    };
  }, [load, save, ui]);

  // Back online: retry a save that failed, or load if nothing has loaded yet.
  const wasOnline = useRef(online);
  useEffect(() => {
    if (online && !wasOnline.current) {
      if (dirty.current) save();
      else if (!loaded.current) void load();
    }
    wasOnline.current = online;
  }, [online, save, load]);

  return useMemo(() => ({ ready, layout, saveState, conflict, clearConflict, edit, move, resize, setPanels, reset, undo, redo }),
    [ready, layout, saveState, conflict, clearConflict, edit, move, resize, setPanels, reset, undo, redo]);
}
