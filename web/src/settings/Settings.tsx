import { useEffect, useRef, useState } from 'react';
import {
  DESK_COLS, DESK_PRESET_NAMES, DESK_ROWS, deskArrangementOf, deskPreset, HHMM, type DeskPanelId, type DeskPlacement, type DeskPresetName,
} from '@shared';
import { useDeskLayoutShared } from '../desk/DeskLayoutProvider';
import { DESK_DESIGN_LABELS, DESK_DESIGNS, loadDesign, type DeskDesign } from '../desk/designs';
import { useDesk } from '../desk/useDesk';
import { api } from '../lib/api';
import { useApp } from '../lib/app';
import { setPref, usePref } from '../lib/devicePrefs';
import { useMinute } from '../lib/hooks';
import { useLayerEscape } from '../lib/keys';
import { shortTime } from '../lib/time';
import { Icon } from '../ui/icons';
import { DockChooser } from './DockChooser';
import { MusicRows, partFits } from './MusicRows';
import { Row, SAVE_ERROR, Seg, Switch } from './rows';
import '../desk/desk.css';
import './settings.css';

const LAYOUTS: Record<DeskPresetName, string> = {
  everyday: 'Everyday', bottom: 'Coding', beside: 'Music on the side', command: 'Command', focus: 'Focus', overview: 'Everything', glance: 'Glance',
};
const PANELS: readonly { id: Exclude<DeskPanelId, 'clock'>; label: string }[] = [
  { id: 'stats', label: 'PC stats' }, { id: 'music', label: 'Music' }, { id: 'weather', label: 'Weather' }, { id: 'today', label: 'To do' },
  { id: 'apps', label: 'Apps' }, { id: 'sessions', label: 'Claude Code sessions' }, { id: 'usage', label: 'Claude usage' },
];
const SHORT: Record<DeskPanelId, string> = {
  clock: 'Clock', stats: 'Stats', music: 'Music', weather: 'Weather', today: 'To do', apps: 'Apps', sessions: 'Claude', usage: 'Usage',
};

/** A theme, drawn with its own fonts and colours. */
function ThemeCard({ d, on, now }: { d: DeskDesign; on: boolean; now: Date }) {
  useEffect(() => { loadDesign(d).catch(() => {}); }, [d]);
  return (
    <button type="button" className="tcard" aria-pressed={on} onClick={() => setPref('deskDesign', d)}>
      <span className="desk tprev" data-design={d} aria-hidden="true">
        <span className="desk-clock">{shortTime(now)}</span>
        <span className="desk-meter"><span className="desk-k">CPU</span><span className="desk-v">24<small>%</small></span><span className="desk-bar"><i style={{ width: '24%' }} /></span></span>
      </span>
      <span className="tname">{DESK_DESIGN_LABELS[d]}</span>
    </button>
  );
}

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

const SECTIONS = ['Theme', 'Layout', 'Apps', 'Music', 'Screen'] as const;

export function Settings({ onClose, onConnect, onEditLayout }: { onClose(): void; onConnect(): void; onEditLayout(): void }) {
  const root = useRef<HTMLElement>(null);
  const { me } = useApp();
  const ctl = useDeskLayoutShared()!;
  useDesk(); // keeps the dock list and add-on state fresh while settings is open
  const now = useMinute();
  const design = usePref('deskDesign');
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
    if (!panels.includes(id) && !partFits(ctl.layout, id)) { setPending('overview'); return; }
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

      <section id="set-Theme">
        <h2>Theme</h2>
        <div className="tcards">{DESK_DESIGNS.map(d => <ThemeCard key={d} d={d} on={design === d} now={now} />)}</div>
      </section>

      <section id="set-Layout">
        <h2>Layout</h2>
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
            <p>{current === 'mine' ? `Replace your own layout with ${LAYOUTS[pending]}?` : `There's no room for that panel here. Switch to ${LAYOUTS[pending]}, which shows them all?`}</p>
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
        <Row title="Panels" sub="What this screen shows. The clock is always there." align="start" error={ctl.saveState === 'offline' ? SAVE_ERROR : null}>
          {PANELS.map(p => <div key={p.id} className="opt"><span>{p.label}</span><Switch label={p.label} on={panels.includes(p.id)} disabled={!ctl.ready} onToggle={() => toggle(p.id)} /></div>)}
        </Row>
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
        <Row title="Claude Code sound" sub="A short sound when a session needs approval or finishes."><Switch label="Claude Code sound" on={ping} onToggle={() => setPref('deskPing', !ping)} /></Row>
        <Row title="Full screen" sub="Hides the browser bars. Adding TabletDock to the home screen does this for good.">
          <button type="button" className="ghost" onClick={() => { void document.documentElement.requestFullscreen?.().catch(() => {}); onClose(); }}>Go full screen</button>
        </Row>
        <Row title="Connected screens" sub="Add a tablet, or remove one.">
          {me.local ? <button type="button" className="ghost" onClick={onConnect}>Connect a tablet</button> : <p className="sub">Open TabletDock on your PC to do this.</p>}
        </Row>
      </section>
    </main>
  );
}
