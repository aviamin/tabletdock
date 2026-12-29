import { useEffect, useRef, useState } from 'react';
import {
  DESK_COLS, DESK_PAGES_MAX, DESK_PRESET_NAMES, GRAPHS, DESK_ROWS, deskArrangementOf, deskPreset, HHMM, type DeskPanelId, type DeskPlacement, type DeskPresetName,
} from '@shared';
import { useDeskLayoutShared } from '../desk/DeskLayoutProvider';
import { useDesk } from '../desk/useDesk';
import { api } from '../lib/api';
import { useApp } from '../lib/app';
import { setPref, usePref } from '../lib/devicePrefs';
import { useMinute } from '../lib/hooks';
import { useLayerEscape } from '../lib/keys';
import { Icon } from '../ui/icons';
import { usePc } from '../lib/live';
import { DockChooser } from './DockChooser';
import { ThemeSection } from './LookRows';
import { PcSection } from './PcRows';
import { MusicRows, partFits } from './MusicRows';
import { Row, SAVE_ERROR, Seg, Switch } from './rows';
import '../desk/desk.css';
import './settings.css';

const LAYOUTS: Record<DeskPresetName, string> = {
  everyday: 'Everyday', bottom: 'Coding', beside: 'Music on the side', command: 'Command', focus: 'Focus', overview: 'Classic, all eight', glance: 'Glance',
  monitor: 'PC monitor', controls: 'Control deck', study: 'Study', planner: 'Planner', maker: 'Builder', morning: 'Morning', recap: 'Evening', frame: 'Photo frame',
};
const PANELS: readonly { id: Exclude<DeskPanelId, 'clock'>; label: string }[] = [
  { id: 'stats', label: 'PC stats' }, { id: 'music', label: 'Music' }, { id: 'weather', label: 'Weather' }, { id: 'today', label: 'To do' },
  { id: 'apps', label: 'Apps' }, { id: 'graphs', label: 'Graphs' }, { id: 'procs', label: 'What is using the PC' }, { id: 'volume', label: 'Sound and screen' }, { id: 'deck', label: 'Buttons' },
  { id: 'focus', label: 'Focus timer' }, { id: 'agenda', label: 'Next up (calendar)' }, { id: 'month', label: 'Month' }, { id: 'forecast', label: 'Forecast' }, { id: 'notes', label: 'Notes' }, { id: 'photos', label: 'Photos' },
  { id: 'countdown', label: 'Countdown' }, { id: 'habits', label: 'Habits' }, { id: 'screentime', label: 'Screen time' }, { id: 'news', label: 'News' }, { id: 'world', label: 'World clock' }, { id: 'sounds', label: 'Background sounds' },
  { id: 'github', label: 'GitHub graph' }, { id: 'jobs', label: 'Jobs' }, { id: 'sessions', label: 'Claude Code sessions' }, { id: 'usage', label: 'Claude usage' },
];
const GRAPH_NAMES: Record<typeof GRAPHS[number], string> = { cpu: 'CPU', mem: 'Memory', gpu: 'GPU', net: 'Network', disk: 'Disk', temp: 'CPU temperature', ping: 'Ping' };
const SHORT: Record<DeskPanelId, string> = {
  clock: 'Clock', stats: 'Stats', music: 'Music', weather: 'Weather', today: 'To do', apps: 'Apps', sessions: 'Claude', usage: 'Usage',
  graphs: 'Graphs', procs: 'Apps in use', volume: 'Sound', deck: 'Buttons', focus: 'Focus', agenda: 'Next up', month: 'Month', forecast: 'Forecast', notes: 'Notes', photos: 'Photos', github: 'GitHub',
  news: 'News', jobs: 'Jobs', screentime: 'Screen time', world: 'World', countdown: 'Countdown', habits: 'Habits', sounds: 'Sounds',
};

/** A layout as a small map of its panels. */
function LayoutMap({ place }: { place: DeskPlacement }) {
  return (
    <span className="lmap" aria-hidden="true">
      {(Object.keys(place) as DeskPanelId[]).map((id) => {
        const r = place[id]!;
        return <i key={id} data-p={id} style={{ left: `${(r.x / DESK_COLS) * 100}%`, top: `${(r.y / DESK_ROWS) * 100}%`, width: `${(r.w / DESK_COLS) * 100}%`, height: `${(r.h / DESK_ROWS) * 100}%` }}><b>{SHORT[id]}</b></i>;
      })}
    </span>
  );
}

/** A switch with a from and to time, for a device pref that is null when off. */
function Hours({ label, pref, from, to }: { label: string; pref: 'deskDim' | 'deskScreenOff'; from: string; to: string }) {
  const v = usePref(pref);
  const shown = v ?? { from, to };
  const time = (k: 'from' | 'to') => (
    <input className="fld" type="time" value={shown[k]} aria-label={`${label} ${k}`} disabled={!v} onChange={(e) => { if (v && HHMM.test(e.target.value)) setPref(pref, { ...v, [k]: e.target.value }); }} />
  );
  return (
    <div className="ctl">
      <Switch label={label} on={v !== null} onToggle={() => setPref(pref, v ? null : { from, to })} />
      {time('from')}<span className="sub">to</span>{time('to')}
    </div>
  );
}

function CityField() {
  const { city } = useApp();
  const [draft, setDraft] = useState<string | null>(null);
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const save = () => {
    const v = (draft ?? '').trim();
    if (draft === null || v === (city ?? '')) { setDraft(null); return; }
    setState({ busy: true, error: null });
    api.setSettings({ city: v }).then(() => { setDraft(null); setState({ busy: false, error: null }); }, (e: unknown) => setState({ busy: false, error: e instanceof Error ? e.message : SAVE_ERROR }));
  };
  return (
    <>
      <form className="ctl" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <input className="fld grow" value={draft ?? city ?? ''} placeholder="Paris, or Portland, Oregon" aria-label="City" maxLength={100} autoComplete="off" spellCheck={false} onChange={e => setDraft(e.target.value)} />
        <button type="submit" className="solid" disabled={state.busy || draft === null}>{state.busy ? 'Looking' : 'Save'}</button>
      </form>
      {state.error && <p className="qn warn" role="alert">{state.error}</p>}
    </>
  );
}

const SECTIONS = ['Theme', 'Layout', 'Apps', 'Music', 'Screen', 'PC'] as const;

export function Settings({ page, onPage, onClose, onConnect, onEditLayout }: { page: number; onPage(p: number): void; onClose(): void; onConnect(): void; onEditLayout(): void }) {
  const root = useRef<HTMLElement>(null);
  const { me } = useApp();
  const ctl = useDeskLayoutShared()!;
  useDesk(); // keeps the dock list and add-on state fresh while settings is open
  const now = useMinute();
  const pages = usePref('pages'), graphs = usePref('graphs'), alerts = usePref('alerts'), front = usePc()?.front;
  const [full, setFull] = useState(false);
  const clock24 = usePref('clock24');
  const unit = usePref('tempUnit');
  const ping = usePref('deskPing');
  const [pending, setPending] = useState<DeskPresetName | null>(null);
  useLayerEscape(true, root, onClose);

  const { panels } = ctl.layout;
  const current = deskArrangementOf(ctl.layout);
  // Moving off a layout you arranged yourself asks first; switching between ready-made ones just does it.
  const pick = (p: DeskPresetName) => { if (current === 'mine') setPending(p); else ctl.edit(deskPreset(p), 'Layout'); };
  const toggle = (id: DeskPanelId) => {
    if (!panels.includes(id) && !partFits(ctl.layout, id)) { setFull(true); return; }
    setFull(false);
    ctl.setPanels(panels.includes(id) ? panels.filter(p => p !== id) : [...panels, id]);
  };
  const ask = useRef<HTMLDivElement>(null);
  useEffect(() => { if (pending) ask.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }, [pending]);

  return (
    <main className="set" ref={root}>
      <header>
        <button type="button" className="back" onClick={onClose}><Icon name="arrowLeft" size={20} />Back to the desk</button>
        <nav aria-label="Settings sections">{SECTIONS.map(s => <button key={s} type="button" onClick={() => document.getElementById(`set-${s}`)?.scrollIntoView({ behavior: 'smooth' })}>{s}</button>)}</nav>
      </header>
      {me.demo && <p className="demo">This is the demo. The PC, songs and sessions are made up, and nothing here opens on your computer.</p>}

      <ThemeSection now={now} />

      <section id="set-Layout">
        <h2>Pages and layout</h2>
        <Row title="Pages" sub="Swipe sideways on the desk to change page. Everything below is for the page picked here.">
          <div className="ctl">
            <div className="seg" role="group" aria-label="Page">{Array.from({ length: pages.n }, (_, i) => <button key={i} type="button" aria-pressed={i === page} onClick={() => onPage(i)}>{i + 1}</button>)}</div>
            <button type="button" className="ghost" disabled={pages.n >= DESK_PAGES_MAX} onClick={() => { setPref('pages', { ...pages, n: pages.n + 1 }); onPage(pages.n); }}>Add a page</button>
            <button type="button" className="ghost" disabled={pages.n < 2} onClick={() => { onPage(Math.min(page, pages.n - 2)); setPref('pages', { ...pages, n: pages.n - 1 }); }}>Remove the last</button>
          </div>
        </Row>
        <h3 className="lh">{`Page ${page + 1} looks like`}</h3>
        <div className="lcards">
          {DESK_PRESET_NAMES.map(p => (
            <button key={p} type="button" className="lcard" aria-pressed={current === p} disabled={!ctl.ready} onClick={() => pick(p)}>
              <LayoutMap place={deskPreset(p).place} /><span className="tname">{LAYOUTS[p]}</span>
            </button>
          ))}
          {current === 'mine' && <button type="button" className="lcard" aria-pressed onClick={onEditLayout}><LayoutMap place={ctl.layout.place} /><span className="tname">My own</span></button>}
        </div>
        {pending && (
          <div className="ask" role="group" aria-label="Replace the layout" ref={ask}>
            <p>{current === 'mine' ? `Replace your own layout with ${LAYOUTS[pending]}?` : `Switch to ${LAYOUTS[pending]}, which has that panel?`}</p>
            <button type="button" className="solid" onClick={() => { ctl.edit(deskPreset(pending), 'Layout'); setPending(null); }}>Switch</button>
            <button type="button" className="ghost" onClick={() => setPending(null)}>Keep mine</button>
          </div>
        )}
        <Row title="Move things around" sub="Drag and resize any panel. Holding a finger on the desk does the same.">
          <div className="ctl">
            <button type="button" className="solid" disabled={!ctl.ready} onClick={onEditLayout}>Edit layout</button>
            <button type="button" className="ghost" disabled={!ctl.ready} onClick={ctl.reset}>Reset</button>
          </div>
        </Row>
        <Row title="Panels" sub={`What page ${page + 1} shows. The clock is always there.`} align="start" error={ctl.saveState === 'offline' ? SAVE_ERROR : full ? 'This page is full. Turn something off first, make a panel smaller, or add a page.' : null}>
          <div className="opts">{PANELS.map(p => <div key={p.id} className="opt"><span>{p.label}</span><Switch label={p.label} on={panels.includes(p.id)} disabled={!ctl.ready} onToggle={() => toggle(p.id)} /></div>)}</div>
        </Row>
        <Row title="Graphs" sub="What the Graphs panel draws, for the last half hour."><div className="ctl">{GRAPHS.map(g => <button key={g} type="button" className="tog" aria-pressed={graphs.includes(g)} onClick={() => setPref('graphs', GRAPHS.filter(x => (x === g ? !graphs.includes(g) : graphs.includes(x))))}>{GRAPH_NAMES[g]}</button>)}</div></Row>
        <Row title={`Bring up page ${page + 1} for these apps`} sub={`When one of them is in front on your PC, this page shows. Split names with commas.${front ? ` In front now: ${front}.` : ''}`}>
          <input className="fld wide" value={pages.apps[page] ?? ''} placeholder="Photoshop, Blender" aria-label="Apps for this page" maxLength={200} autoComplete="off" spellCheck={false} onChange={(e) => { const a = Array.from({ length: Math.max(pages.apps.length, page + 1) }, (_, i) => pages.apps[i] ?? ''); a[page] = e.target.value; setPref('pages', { ...pages, apps: a }); }} />
        </Row>
        <Row title="Turn pages by themselves" sub="Waits while you're using the screen."><Seg label="Turn pages by themselves" value={pages.turn} onPick={v => setPref('pages', { ...pages, turn: v })} options={[{ value: 0, label: 'Off' }, { value: 15, label: '15 s' }, { value: 60, label: '1 min' }, { value: 300, label: '5 min' }]} /></Row>
      </section>

      <section id="set-Apps"><h2>Apps</h2><DockChooser /></section>
      <section id="set-Music"><h2>Music</h2><MusicRows ctl={ctl} setPending={setPending} /></section>

      <section id="set-Screen">
        <h2>Screen</h2>
        <Row title="City" sub="For the weather, from Open-Meteo. Every screen uses it."><CityField /></Row>
        <Row title="Temperature" sub="The weather only. PC temperature is always in Celsius.">
          <Seg label="Temperature" value={unit} onPick={v => setPref('tempUnit', v)} options={[{ value: 'f', label: 'Fahrenheit' }, { value: 'c', label: 'Celsius' }]} />
        </Row>
        <Row title="Clock" sub="How this screen writes the time.">
          <Seg label="Clock" value={clock24 ? '24' : '12'} onPick={v => setPref('clock24', v === '24')} options={[{ value: '12', label: '12-hour' }, { value: '24', label: '24-hour' }]} />
        </Row>
        <Row title="Dim" sub="Turns the brightness down in these hours."><Hours label="Dim" pref="deskDim" from="21:00" to="07:00" /></Row>
        <Row title="Screen off" sub="Goes black in these hours. A tap wakes it for a minute."><Hours label="Screen off" pref="deskScreenOff" from="23:00" to="07:00" /></Row>
        <Row title="Warnings" sub="A banner when the PC runs hot, or low on battery, disk or memory."><Switch label="Warnings" on={alerts} onToggle={() => setPref('alerts', !alerts)} /></Row>
        <Row title="Sound" sub="A short sound with banners, and when a Claude Code session needs approval or finishes."><Switch label="Sound" on={ping} onToggle={() => setPref('deskPing', !ping)} /></Row>
        <Row title="Full screen" sub="Hides the browser bars. Adding TabletDock to the home screen does this for good.">
          <button type="button" className="ghost" onClick={() => { void document.documentElement.requestFullscreen?.().catch(() => {}); onClose(); }}>Go full screen</button>
        </Row>
        <Row title="Connected screens" sub="Add a tablet, or remove one.">
          {me.local ? <button type="button" className="ghost" onClick={onConnect}>Connect a tablet</button> : <p className="sub">Open TabletDock on your PC to do this.</p>}
        </Row>
      </section>

      <PcSection local={me.local} demo={me.demo} />
    </main>
  );
}
