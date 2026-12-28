/**
 * The full-screen desk. Its parts (parts.tsx) sit on a grid (DeskGrid.tsx) placed by this screen's layout. A tap on the
 * clock, or Esc, opens settings. A long press on any panel, or "Edit layout" in settings (editRequest), opens edit mode.
 * The Music screen shows in place of the grid: opened by a tap, or by itself when music starts if that is on.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { defaultDeskLayout, type DeskAppDTO, type DeskPanelId } from '@shared';
import { useLayerEscape } from '../lib/keys';
import { useMinute, usePrefersReducedMotion } from '../lib/hooks';
import { setPref, usePref } from '../lib/devicePrefs';
import { loadDesign } from './designs';
import { useApp } from '../lib/app';
import type { Box } from '../grid/snap';
import { UndoToast } from '../grid/UndoToast';
import { Icon } from '../ui/icons';
import { useDesk } from './useDesk';
import { unlockPing, useSessionPing } from './ping';
import { driftOffset, inScreenOff, useWakeLock, WAKE_MS } from './screenCare';
import { useDeskLayoutShared } from './DeskLayoutProvider';
import { DeskGrid, useDeskNarrow } from './DeskGrid';
import { idleLayout } from './layout';
import { MusicPart } from './music/MusicPart';
import { MusicScreen } from './music/MusicScreen';
import { OpenMusicContext } from './music/openMusic';
import { HIDE_GRACE_MS, hideKey, musicView, pausedStamp, type PausedStamp } from './music/musicView';
import {
  AppDock, ClockPart, SessionsPart, StatsPart, TodoPart, UsagePart, WeatherPart, sessionToast,
} from './parts';
import '@fontsource-variable/figtree';
import './desk.css';

/** Without a DeskLayoutProvider (a Desk rendered on its own), the default layout shows, with no editing. */
const FALLBACK = defaultDeskLayout();

// ---- The view

export interface DeskProps {
  onLeave(): void;
  /** The apps panel's gear in edit mode: the Shell leaves Desk and opens Settings at the Desk group. */
  onChangeApps?(): void;
  /**
   * Edit mode requests: 0 is none, and each Settings > Desk "Edit layout" passes a new, higher number. Desk
   * opens edit mode when it changes to a non-zero value, including on mount. The Shell drops it back to 0 once Desk
   * leaves, so Desk coming back later on its own is not in edit mode.
   */
  editRequest?: number;
}

export function Desk({ onLeave, onChangeApps, editRequest = 0 }: DeskProps) {
  const root = useRef<HTMLDivElement>(null);
  const now = useMinute();
  const { desk, launch } = useDesk();
  const app = useApp();
  const ping = usePref('deskPing');
  const design = usePref('deskDesign');
  // A design's fonts and styles load when it is chosen; until then the root shows the Studio look, never a broken one.
  useEffect(() => { loadDesign(design).catch(() => {}); }, [design]);
  const [toast, setToast] = useState<{ label: string; n: number } | null>(null);
  const show = useCallback((label: string) => setToast(t => ({ label, n: (t?.n ?? 0) + 1 })), []);

  // The layout. Edit mode needs the shared layout and a wide screen; on a narrow one requests are ignored.
  const ctl = useDeskLayoutShared();
  const layout = ctl?.layout ?? FALLBACK;
  const narrow = useDeskNarrow();
  const canEdit = !!ctl && !narrow;
  const [editOn, setEditOn] = useState(editRequest > 0);
  const seenRequest = useRef(editRequest);
  useEffect(() => {
    if (editRequest === seenRequest.current) return;
    seenRequest.current = editRequest;
    if (editRequest > 0) setEditOn(true);
  }, [editRequest]);
  // A narrow screen ends edit mode, so rotating a tablet to portrait and back does not reopen it.
  useEffect(() => { if (narrow && editOn) setEditOn(false); }, [narrow, editOn]);
  const editing = editOn && canEdit;
  const endEdit = useCallback(() => {
    setEditOn(false);
    root.current?.focus({ preventScroll: true });
  }, []);
  const undo = useCallback(() => { ctl?.undo(); }, [ctl]);

  // The Music screen. It opens by itself only when playing starts while Desk shows, not for music already on.
  const musicPrefs = usePref('music');
  const [view, setView] = useState<'desk' | 'music'>('desk');
  const showMusic = view === 'music' && !editing;
  const playing = desk?.music?.playing === true;

  // Hide music. The paused stamp is kept per track (set while rendering, as useMusic does), and a timer
  // re-renders when its 2 s grace ends, so paused mode hides on time.
  const frameMusic = desk?.music ?? null;
  const hiddenKey = usePref('musicHidden');
  const [stamp, setStamp] = useState<PausedStamp | null>(null);
  const nextStamp = pausedStamp(stamp, frameMusic, Date.now());
  if (nextStamp !== stamp) setStamp(nextStamp);
  const [, setGraceTick] = useState(0);
  // Keyed on nextStamp, not stamp: nextStamp is this render's stamp (the stored one lags a render behind the setStamp
  // above), and it is the same object while the same song stays paused, so the timer starts once per pause.
  useEffect(() => {
    if (!nextStamp || musicPrefs.hide !== 'paused') return undefined;
    const left = nextStamp.at + HIDE_GRACE_MS - Date.now();
    if (left <= 0) return undefined;
    const t = setTimeout(() => setGraceTick(n => n + 1), left);
    return () => clearTimeout(t);
  }, [nextStamp, musicPrefs.hide]);
  const { hidden, clearHidden } = musicView(frameMusic, musicPrefs, hiddenKey, nextStamp, Date.now());
  // A new song ends a button hide.
  useEffect(() => { if (clearHidden) setPref('musicHidden', null); }, [clearHidden]);

  // Whether the Music screen opened by itself (auto-open) rather than by the user's tap: only that one closes on a hide.
  const byItself = useRef(false);
  const wasPlaying = useRef(playing);
  useEffect(() => {
    if (playing && !wasPlaying.current && musicPrefs.autoOpen && !editing && !hidden) {
      byItself.current = true;
      setView('music');
    }
    wasPlaying.current = playing;
  }, [playing, musicPrefs.autoOpen, editing, hidden]);
  useEffect(() => { if (editing) setView('desk'); }, [editing]);
  // Paused or stopped for backAfterMin minutes (0: never): back to the grid. Playing again restarts the wait.
  const backMs = musicPrefs.backAfterMin * 60_000;
  useEffect(() => {
    if (view !== 'music' || playing || backMs === 0) return undefined;
    const t = setTimeout(() => setView('desk'), backMs);
    return () => clearTimeout(t);
  }, [view, playing, backMs]);
  const openMusic = useCallback(() => {
    if (editing) return;
    byItself.current = false;
    setView('music');
  }, [editing]);
  const toDesk = useCallback(() => {
    setView('desk');
    root.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => { if (hidden && view === 'music' && byItself.current) toDesk(); }, [hidden, view, toDesk]);

  // Esc does what the clock tap does, before any other Esc handler (a modal above Desk, the approval card, keeps it).
  // In edit mode Esc ends editing first; on the Music screen it goes back to the grid.
  useLayerEscape(true, root, editing ? endEdit : showMusic ? toDesk : onLeave);
  // Undo and redo while editing: Ctrl or Cmd + Z, with Shift (or Ctrl + Y) to redo.
  useEffect(() => {
    if (!editing || !ctl) return undefined;
    const down = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'z' || k === 'y') {
        e.preventDefault();
        if (k === 'z' && !e.shiftKey) ctl.undo(); else ctl.redo();
      }
    };
    window.addEventListener('keydown', down);
    return () => window.removeEventListener('keydown', down);
  }, [editing, ctl]);
  // What had focus before Desk showed, read while rendering: before the commit makes the stage under it inert.
  const [opener] = useState(() => (document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null));
  // Focus starts in Desk (the stage under it is inert) and goes back on leaving, if that element is still there.
  useEffect(() => {
    // The root, not the clock: a focused clock shows a bright focus ring on an always-on display (burn-in).
    root.current?.focus({ preventScroll: true });
    return () => { if (opener?.isConnected) opener.focus({ preventScroll: true }); };
  }, [opener]);

  // Browsers allow sound only after a gesture: with the ping on, any tap while Desk shows unlocks it (the first tap
  // after the ping is turned on, too). With it off, no audio context is ever made.
  useEffect(() => {
    if (!ping) return undefined;
    window.addEventListener('pointerdown', unlockPing, true);
    return () => window.removeEventListener('pointerdown', unlockPing, true);
  }, [ping]);
  useSessionPing(desk?.sessions, ping);

  const onLaunch = useCallback(async (a: DeskAppDTO) => {
    const r = await launch(a.id);
    show(r.ok ? `Opening ${a.label} on your PC` : (r.error ?? 'Could not reach your PC.'));
  }, [launch, show]);

  // Screen care: drift, dim in the chosen hours, black in the screen-off hours (a tap wakes it for 60 s), wake lock.
  const dim = inScreenOff(now, usePref('deskDim'));
  const reduce = usePrefersReducedMotion();
  const range = usePref('deskScreenOff');
  const [awake, setAwake] = useState(false);
  const off = inScreenOff(now, range) && !awake;
  const wake = useCallback(() => setAwake(true), []);
  useEffect(() => {
    if (!awake) return undefined;
    const t = setTimeout(() => setAwake(false), WAKE_MS);
    return () => clearTimeout(t);
  }, [awake]);
  // While black, the view is inert (no clock or dock in the tab order) and the wake overlay has focus, so Enter or
  // Space wakes it; on waking, focus goes back to the Desk root (no ring), as on mount.
  const wakeRef = useRef<HTMLDivElement>(null);
  const wasOff = useRef(false);
  useEffect(() => {
    if (off) wakeRef.current?.focus({ preventScroll: true });
    else if (wasOff.current) root.current?.focus({ preventScroll: true });
    wasOff.current = off;
  }, [off]);
  useWakeLock(true);
  const [dx, dy] = driftOffset(now);

  const offline = !app.online || desk?.laptop.online !== true;
  // Nothing playing: the music panel shows the dock's tiles, the last song, or nothing (idleLayout). Hidden:
  // always the dock's tiles, big. Edit mode shows the real layout.
  const idle = !desk?.music && !editing;
  const musicHidden = hidden && !editing;
  const drawn = useMemo(
    () => (musicHidden ? idleLayout(layout, 'apps') : idle ? idleLayout(layout, musicPrefs.idle) : layout),
    [musicHidden, idle, layout, musicPrefs.idle],
  );
  // The quick hide button's actions (button mode only): Hide while a song shows, Show while it is hidden.
  const buttonMode = musicPrefs.hide === 'button' && !editing;
  const onHide = buttonMode && frameMusic && !musicHidden ? () => setPref('musicHidden', hideKey(frameMusic.track)) : undefined;
  const onShow = buttonMode && musicHidden ? () => setPref('musicHidden', null) : undefined;
  const panel = (id: DeskPanelId, box: Box | null) => {
    switch (id) {
      case 'clock': return <ClockPart now={now} box={box} onLeave={onLeave} />;
      case 'weather': return <WeatherPart w={app.weather} box={box} noCity={app.city === ''} />;
      case 'stats': return <StatsPart stats={desk?.stats ?? null} />;
      case 'usage': return <UsagePart usage={desk?.usage ?? null} now={now} box={box} />;
      case 'sessions': return <SessionsPart sessions={desk?.sessions ?? []} now={now} onTap={s => show(sessionToast(s))} />;
      case 'today': return <TodoPart todos={app.todos} onChange={app.setTodos} />;
      case 'music': return (
        <MusicPart
          box={box} prefs={musicPrefs} apps={desk?.apps ?? []} offline={offline} editing={editing} onLaunch={a => { void onLaunch(a); }}
          hidden={musicHidden} onHide={onHide} onShow={onShow}
        />
      );
      case 'apps': return <AppDock apps={desk?.apps ?? []} offline={offline} onLaunch={a => { void onLaunch(a); }} box={box} />;
    }
  };
  const corner = (id: DeskPanelId) => (id === 'apps' && onChangeApps ? (
    <button type="button" className="desk-gear" aria-label="Change apps" title="Change apps" onClick={onChangeApps}>
      <Icon name="settings" size={16} />
    </button>
  ) : null);
  return (
    <div
      ref={root} className="desk" data-design={design} role="dialog" aria-modal="true" aria-label="Desk" tabIndex={-1}
      data-edit={editing ? '' : undefined} data-stack={narrow ? '' : undefined}
    >
      <div className="desk-view" inert={off} style={{ transform: `translate(${dx}px, ${dy}px)` }} data-dim={dim ? '' : undefined} data-still={reduce ? '' : undefined}>
        {showMusic ? <MusicScreen onBack={toDesk} /> : (
          <OpenMusicContext.Provider value={openMusic}>
            <DeskGrid
              layout={drawn} narrow={narrow} editing={editing} panel={panel} corner={corner}
              onLongPress={canEdit ? () => setEditOn(true) : undefined}
              onMove={(id, b, m) => ctl?.move(id, b, m)}
              onResize={(id, b, m) => ctl?.resize(id, b, m)}
            />
          </OpenMusicContext.Provider>
        )}
      </div>
      {editing && (
        <div className="desk-editbar">
          <span className="desk-k">Drag to move, corner to resize</span>
          <button type="button" onClick={undo}>Undo</button>
          <button type="button" className="desk-done" onClick={endEdit}>Done</button>
        </div>
      )}
      {off && (
        <div
          ref={wakeRef} className="desk-off" role="button" tabIndex={0} aria-label="Wake the screen"
          onClick={e => { e.stopPropagation(); wake(); }}
          onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); wake(); } }}
        />
      )}
      {toast && <UndoToast key={toast.n} label={toast.label} onDone={() => setToast(null)} />}
    </div>
  );
}
