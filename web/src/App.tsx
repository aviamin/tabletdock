import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MeDTO, ServerEvent, TodoDTO, WeatherDTO } from '@shared';
import { Connect, Pair } from './Pair';
import { Desk } from './desk/Desk';
import { DeskLayoutProvider } from './desk/DeskLayoutProvider';
import { applyDesk, refreshDesk } from './desk/useDesk';
import { api, ApiError, onUnpaired } from './lib/api';
import { AppContext, type AppState } from './lib/app';
import { usePref } from './lib/devicePrefs';
import { applyLive, refreshLive, usePc } from './lib/live';
import { connectEvents } from './lib/ws';
import { pageForApp } from './desk/alerts';
import { Settings } from './settings/Settings';

/** The one-time code from a scanned link (`#pair=CODE`), taken out of the address bar at once. */
function takeCode(): string | null {
  const m = /^#pair=([0-9a-z]{1,40})$/i.exec(location.hash);
  if (m) history.replaceState(null, '', location.pathname);
  return m ? m[1] : null;
}

type Phase = { at: 'loading' } | { at: 'unreachable' } | { at: 'pair' } | { at: 'in'; me: MeDTO };

export function App() {
  const [code, setCode] = useState(takeCode);
  const [phase, setPhase] = useState<Phase>({ at: 'loading' });
  const load = useCallback(() => {
    api.me().then(me => setPhase({ at: 'in', me }), (e: unknown) => setPhase({ at: e instanceof ApiError && e.status === 401 ? 'pair' : 'unreachable' }));
  }, []);
  useEffect(() => { if (!code) load(); }, [code, load]);
  useEffect(() => onUnpaired(() => setPhase({ at: 'pair' })), []);
  useEffect(() => {
    if (phase.at !== 'unreachable') return undefined;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [phase.at, load]);

  if (code || phase.at === 'pair') return <Pair code={code} onDone={() => { setCode(null); load(); }} onFail={() => { setCode(null); }} />;
  if (phase.at === 'unreachable') return <main className="center"><h1>Looking for your PC</h1><p>Make sure TabletDock is running and both are on the same Wi-Fi.</p></main>;
  if (phase.at === 'loading') return null;
  return <Main me={phase.me} onUnpaired={() => setPhase({ at: 'pair' })} />;
}

function Main({ me, onUnpaired: gone }: { me: MeDTO; onUnpaired(): void }) {
  const [online, setOnline] = useState(true);
  const [weather, setWeather] = useState<WeatherDTO | null>(null);
  const [city, setCity] = useState<string | null>(null);
  const [todos, setTodosState] = useState<TodoDTO[]>([]);
  const [view, setView] = useState<'desk' | 'settings' | 'connect'>(() => (me.local && location.hash === '#connect' ? 'connect' : 'desk'));
  const [editRequest, setEditRequest] = useState(0);
  const saving = useRef(0);

  // Pages. An app named for a page brings it up; when that app leaves, the page before comes back. A swipe wins until the app changes.
  const prefs = usePref('pages'), front = usePc()?.front ?? null;
  const [page, setPage] = useState(0);
  const before = useRef<number | null>(null);
  const shown = Math.min(page, prefs.n - 1);
  const choose = useCallback((p: number) => { before.current = null; setPage(p); }, []);
  useEffect(() => {
    const want = pageForApp(front, prefs.apps, prefs.n);
    if (want !== null) setPage((p) => { if (p !== want) before.current ??= p; return want; });
    else if (front && before.current !== null) { setPage(before.current); before.current = null; }
  }, [front, prefs]);

  useEffect(() => {
    const refresh = () => {
      refreshDesk();
      refreshLive();
      api.weather().then(r => setWeather(r.weather), () => {});
      api.settings().then(s => setCity(s.city), () => {});
      api.todos().then(t => { if (!saving.current) setTodosState(t); }, () => {});
    };
    refresh();
    const stop = connectEvents((e: ServerEvent) => {
      applyLive(e);
      if (e.type === 'desk') applyDesk(e.desk);
      if (e.type === 'weather') setWeather(e.weather);
      if (e.type === 'settings') setCity(e.settings.city);
      if (e.type === 'todos' && !saving.current) setTodosState(e.todos);
    }, (s) => { setOnline(s === 'online'); if (s === 'online') refresh(); }, gone);
    return stop;
  }, [gone]);

  /** Shows at once, then saves; a failed save goes back to what the PC has. */
  const setTodos = useCallback((next: TodoDTO[]) => {
    setTodosState(next);
    saving.current++;
    api.putTodos(next).then(() => { saving.current--; }, () => {
      saving.current--;
      api.todos().then(setTodosState, () => {});
    });
  }, []);

  const app = useMemo<AppState>(() => ({ online, me, weather, city, todos, setTodos }), [online, me, weather, city, todos, setTodos]);
  return (
    <AppContext.Provider value={app}>
      <DeskLayoutProvider page={shown}>
        {view === 'connect' ? <Connect onClose={() => { history.replaceState(null, '', location.pathname); setView('desk'); }} />
          : view === 'settings' ? <Settings page={shown} onPage={choose} onClose={() => setView('desk')} onConnect={() => setView('connect')} onEditLayout={() => { setEditRequest(n => n + 1); setView('desk'); }} />
            : <Desk onLeave={() => { setEditRequest(0); setView('settings'); }} onChangeApps={() => { setEditRequest(0); setView('settings'); }} editRequest={editRequest} page={shown} pages={prefs.n} onPage={choose} />}
      </DeskLayoutProvider>
    </AppContext.Provider>
  );
}
