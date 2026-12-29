/** The newer panels. Each fills the box the grid gives it, shows only what fits, and asks for what it needs right there. */
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  dayKey, daysAgo, FEEDS, NOTE_MAX, type CountdownDTO, type EventDTO, type ExtrasDTO, type HabitDTO, type PcCommand, type WeatherDTO,
} from '@shared';
import type { Box } from '../grid/snap';
import { api } from '../lib/api';
import { asset } from '../lib/asset';
import { usePref } from '../lib/devicePrefs';
import { applyExtras, showNotice, useExtras, usePc, useSamples } from '../lib/live';
import { fullTime, shortTime } from '../lib/time';
import { Icon, type IconName } from '../ui/icons';
import type { GraphStyle } from './designs';
import { Graph, series } from './Graph';
import { playing, setSoundLevel, SOUNDS, toggleSound, type SoundId } from './sounds';
import './panels.css';

const fail = (e: unknown) => showNotice(e instanceof Error ? e.message : "Couldn't reach your PC.", false);
/** Sends a change and shows what the PC now has. */
const push = (p: Promise<ExtrasDTO>) => p.then(applyExtras, (e: unknown) => { fail(e); throw e; });
const quiet = (p: Promise<unknown>) => { p.catch(() => {}); };
const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
export const duration = (ms: number): string => { const m = Math.max(0, Math.round(ms / 60_000)); return m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` : plural(Math.round(m / 1440), 'day'); };
const mmss = (ms: number) => { const s = Math.ceil(Math.max(0, ms) / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

/** The time, once a second while `on`. */
function useTick(on: boolean): number {
  const [t, set] = useState(Date.now);
  useEffect(() => { if (!on) return undefined; set(Date.now()); const i = setInterval(() => set(Date.now()), 1000); return () => clearInterval(i); }, [on]);
  return t;
}

function Head({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="desk-head"><span className="desk-k">{title}</span>{children}</div>;
}
const Link = ({ onTap, children }: { onTap(): void; children: ReactNode }) => <button type="button" className="desk-k pn-link" onClick={onTap}>{children}</button>;
const Empty = ({ children }: { children: ReactNode }) => <div className="pn-empty">{children}</div>;

/** One line to type something, right in the panel. */
function Ask({ placeholder, button = 'Add', date = false, onAdd }: { placeholder: string; button?: string; date?: boolean; onAdd(text: string, date: string): Promise<unknown> | void }) {
  const [text, setText] = useState(''), [day, setDay] = useState(''), [busy, setBusy] = useState(false);
  const go = (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim() || (date && !day) || busy) return;
    setBusy(true);
    Promise.resolve(onAdd(text.trim(), day)).then(() => { setText(''); setDay(''); }, () => {}).finally(() => setBusy(false));
  };
  return (
    <form className="pn-ask" onSubmit={go}>
      <input value={text} placeholder={placeholder} aria-label={placeholder} maxLength={60} autoComplete="off" autoCapitalize="off" spellCheck={false} onChange={e => setText(e.target.value)} />
      {date && <input type="date" aria-label="Date" value={day} onChange={e => setDay(e.target.value)} />}
      <button type="submit" disabled={busy || !text.trim() || (date && !day)}>{button}</button>
    </form>
  );
}

// ---- graphs

export function GraphsPart({ box, kind }: { box: Box | null; kind: GraphStyle }) {
  const samples = useSamples(), chosen = usePref('graphs');
  const [big, setBig] = useState<string | null>(null);
  const w = box?.w ?? 340, h = box?.h ?? 480;
  const room = Math.max(1, Math.floor((w + 16) / 176)) * Math.max(1, Math.floor((h + 12) / 74));
  const ids = big && (chosen as string[]).includes(big) ? chosen.filter(g => g === big) : chosen.slice(0, room);
  // The most even grid: as few empty cells as possible, tiles wider than tall.
  let cols = 1, best = -Infinity;
  for (let c = 1; c <= Math.min(ids.length, Math.max(1, Math.floor((w + 16) / 176))); c++) {
    const r = Math.ceil(ids.length / c), tw = w / c, th = h / r;
    const score = Math.min(tw / 2.4, th) - (c * r - ids.length) * 12;
    if (th >= 62 && score > best) { best = score; cols = c; }
  }
  if (!ids.length) return <Empty>Pick some graphs in Settings.</Empty>;
  return (
    <div className="gr-grid" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
      {ids.map((id) => {
        const s = series(id, samples);
        return (
          <button key={id} type="button" className="gr-tile" aria-label={`${s.label} graph, ${big ? 'show all' : 'show large'}`} onClick={() => setBig(b => (b ? null : id))}>
            <span className="gr-top"><span className="desk-k">{s.label}</span><span className="gr-now">{s.now}</span></span>
            <Graph s={s} kind={kind} />
          </button>
        );
      })}
    </div>
  );
}

export function ProcsPart({ box }: { box: Box | null }) {
  const pc = usePc();
  const [by, setBy] = useState<'cpu' | 'mb'>('cpu');
  const list = [...(pc?.procs ?? [])].sort((a, b) => b[by] - a[by]).slice(0, box ? Math.max(1, Math.floor((box.h - 34) / 28)) : 8);
  const top = Math.max(by === 'cpu' ? 5 : 200, ...list.map(p => p[by]));
  return (
    <section className="desk-sec">
      <Head title="Using your PC"><Link onTap={() => setBy(b => (b === 'cpu' ? 'mb' : 'cpu'))}>{by === 'cpu' ? 'By CPU' : 'By memory'}</Link></Head>
      {!list.length ? <Empty>Nothing to show yet.</Empty> : (
        <div className="pr">
          {list.map(p => (
            <div key={p.name} className="pr-row">
              <span className="pr-n">{p.name}</span>
              <span className="desk-bar"><i style={{ width: `${Math.min(100, (p[by] / top) * 100)}%` }} /></span>
              <span className="pr-v">{by === 'cpu' ? `${p.cpu.toFixed(1)}%` : p.mb >= 1000 ? `${(p.mb / 1024).toFixed(1)} GB` : `${Math.round(p.mb)} MB`}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

// ---- volume and buttons

const sendPc = (c: PcCommand) => quiet(api.sendPc(c).catch(fail));

/** A slider that follows the finger at once, sends at most ten times a second, and always sends where it stopped. */
function Level({ label, icon, off, value, onIcon, onSet }: { label: string; icon: IconName; off?: boolean; value: number; onIcon?(): void; onSet(v: number): void }) {
  const [held, setHeld] = useState<number | null>(null);
  const last = useRef(0), later = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), free = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => { clearTimeout(later.current); clearTimeout(free.current); }, []);
  const set = (v: number) => {
    setHeld(v);
    clearTimeout(later.current); clearTimeout(free.current);
    later.current = setTimeout(() => { last.current = Date.now(); onSet(v); }, Math.max(0, 100 - (Date.now() - last.current)));
    free.current = setTimeout(() => setHeld(null), 2500); // by then the PC has reported the new level
  };
  const v = held ?? value;
  return (
    <div className="lv" data-off={off ? '' : undefined}>
      <button type="button" disabled={!onIcon} aria-label={onIcon ? `${off ? 'Unmute' : 'Mute'} ${label}` : label} onClick={onIcon}><Icon name={icon} size={20} /></button>
      <span className="lv-n">{label}</span>
      <input type="range" min={0} max={100} value={v} aria-label={label} style={{ ['--v' as string]: `${v}%` }} onChange={e => set(Number(e.target.value))} />
      <span className="lv-v">{v}</span>
    </div>
  );
}

export function VolumePart({ box }: { box: Box | null }) {
  const pc = usePc();
  if (!pc) return <section className="desk-sec"><Head title="Sound and screen" /><Empty>These controls work on Windows while TabletDock runs.</Empty></section>;
  const rows: ReactNode[] = [];
  if (pc.volume !== null) rows.push(<Level key="v" label="Volume" icon={pc.muted ? 'speakerOff' : 'speaker'} off={!!pc.muted} value={pc.volume} onIcon={() => sendPc({ cmd: 'mute', on: !pc.muted })} onSet={value => sendPc({ cmd: 'volume', value })} />);
  if (pc.brightness !== null) rows.push(<Level key="b" label="Brightness" icon="sun" value={pc.brightness} onSet={value => sendPc({ cmd: 'brightness', value })} />);
  for (const a of pc.apps) rows.push(<Level key={a.name} label={a.name} icon={a.muted ? 'speakerOff' : 'speaker'} off={a.muted} value={a.volume} onIcon={() => sendPc({ cmd: 'appMute', name: a.name, on: !a.muted })} onSet={value => sendPc({ cmd: 'appVolume', name: a.name, value })} />);
  return (
    <section className="desk-sec">
      <Head title="Sound and screen">{pc.mic !== null && <button type="button" className="pn-chip" aria-pressed={!pc.mic} onClick={() => sendPc({ cmd: 'mic', on: !pc.mic })}><Icon name={pc.mic ? 'micOff' : 'mic'} size={15} />{pc.mic ? 'Mic off' : 'Mic on'}</button>}</Head>
      <div className="lvs">{rows.slice(0, box ? Math.max(1, Math.floor((box.h - 52) / 38)) : 10)}</div>
    </section>
  );
}

export function DeckPart({ box }: { box: Box | null }) {
  const x = useExtras(), pc = usePc();
  const [hit, setHit] = useState<string | null>(null);
  const all = x?.buttons ?? [], w = box?.w ?? 340;
  // The largest keys that fit them all, never smaller than a fingertip.
  let cols = 1, side = 0;
  for (let c = 1; c <= Math.max(1, all.length); c++) {
    const s = Math.min((w - (c - 1) * 10) / c / 1.12, box ? (box.h - (Math.ceil(all.length / c) - 1) * 10) / Math.ceil(all.length / c) : 90);
    if (s > side) { side = s; cols = c; }
  }
  const shown = side >= 58 || !box ? all : (cols = Math.max(1, Math.floor((w + 10) / 80)), all.slice(0, cols * Math.max(1, Math.floor((box.h + 10) / 72))));
  if (!all.length) return <Empty>Make some buttons in Settings on your PC.</Empty>;
  const press = (id: string) => {
    setHit(id);
    navigator.vibrate?.(12);
    setTimeout(() => setHit(h => (h === id ? null : h)), 220);
    quiet(api.press(id).catch(fail));
  };
  return (
    <div className="dk" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
      {shown.map((b) => {
        const off = b.id === 'mic' && pc?.mic === true;
        return <button key={b.id} type="button" className="dk-key" data-hit={hit === b.id ? '' : undefined} data-alert={off ? '' : undefined} onClick={() => press(b.id)}><Icon name={off ? 'micOff' : b.icon} size={Math.max(22, Math.min(36, side * 0.34))} /><span>{off ? 'Mic off' : b.label}</span></button>;
      })}
    </div>
  );
}

// ---- focus and sounds

export function Bars({ values, labels, now }: { values: number[]; labels?: string[]; now?: number }) {
  const top = Math.max(1, ...values);
  return (
    <div className="bars" aria-hidden="true">
      {values.map((v, i) => <span key={i} data-now={i === now ? '' : undefined}><i style={{ height: `${v ? Math.max(3, (v / top) * 100) : 0}%` }} />{labels && <b>{labels[i]}</b>}</span>)}
    </div>
  );
}
const weekLabels = () => Array.from({ length: 7 }, (_, i) => daysAgo(new Date(), 6 - i).toLocaleDateString(undefined, { weekday: 'narrow' }));

export function FocusPart({ box }: { box: Box | null }) {
  const x = useExtras();
  const f = x?.focus, now = useTick(!!f?.running);
  if (!f) return null;
  const left = f.endsAt ? f.endsAt - now : f.leftMs, whole = (f.mode === 'focus' ? f.focusMin : f.breakMin) * 60_000;
  const h = box?.h ?? 300, w = box?.w ?? 340, wide = w > h * 1.5, chips = !f.running && h > 200, side = Math.max(60, Math.min(220, h - (w > h * 1.5 ? 6 : chips ? 104 : 60), w - 10));
  const C = 2 * Math.PI * 46;
  return (
    <section className="fc" data-wide={wide ? '' : undefined} data-mode={f.mode}>
      <svg viewBox="0 0 100 100" style={{ width: side, height: side }} role="img" aria-label={`${mmss(left)} left`}>
        <circle cx="50" cy="50" r="46" fill="none" stroke="var(--bg-3)" strokeWidth="4" />
        <circle cx="50" cy="50" r="46" fill="none" stroke={f.mode === 'focus' ? 'var(--ring, var(--accent, var(--strong)))' : 'var(--good)'} strokeWidth="4" strokeLinecap="round" strokeDasharray={`${C * Math.max(0, Math.min(1, left / whole))} ${C}`} transform="rotate(-90 50 50)" />
        <text x="50" y="55" textAnchor="middle">{mmss(left)}</text>
        <text x="50" y="68" textAnchor="middle" className="fc-m">{f.mode === 'focus' ? 'focus' : 'break'}</text>
      </svg>
      <div className="fc-side">
        <div className="pn-row">
          <button type="button" className="pn-btn" data-main="" onClick={() => quiet(push(api.focus({ do: f.running ? 'pause' : 'start' })))}>{f.running ? 'Pause' : 'Start'}</button>
          {(f.running || left < whole || f.mode === 'break') && <button type="button" className="pn-btn" onClick={() => quiet(push(api.focus({ do: 'reset' })))}>Reset</button>}
        </div>
        {(chips || (wide && !f.running && h > 110)) && (
          <div className="pn-row">{([[15, 3], [25, 5], [50, 10]] as const).map(([a, b]) => <button key={a} type="button" className="pn-chip" aria-pressed={f.focusMin === a} onClick={() => quiet(push(api.focus({ do: 'set', focusMin: a, breakMin: b })))}>{a} min</button>)}</div>
        )}
        {wide && h > 190 && <><Bars values={f.week} labels={weekLabels()} now={6} /><span className="desk-sub">{`${plural(f.doneToday, 'round')} today, ${duration(f.week.reduce((a, b) => a + b, 0) * 60_000)} this week`}</span></>}
      </div>
    </section>
  );
}

export function SoundsPart() {
  const [on, setOn] = useState<SoundId[]>(playing), [level, setLevel] = useState(50);
  return (
    <section className="desk-sec sn">
      <Head title="Background sounds" />
      <div className="sn-b">{SOUNDS.map(([id, label]) => <button key={id} type="button" className="pn-btn" aria-pressed={on.includes(id)} onClick={() => { toggleSound(id, level / 100); setOn(playing()); }}>{label}</button>)}</div>
      <Level label="Level" icon="speaker" value={level} onSet={(v) => { setLevel(v); setSoundLevel(v / 100); }} />
    </section>
  );
}

// ---- time and plans

const dayName = (t: number, now: Date) => {
  const k = dayKey(new Date(t));
  return k === dayKey(now) || t < now.getTime() ? 'Today' : k === dayKey(daysAgo(now, -1)) ? 'Tomorrow' : new Date(t).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
};

export function AgendaPart({ box, now }: { box: Box | null; now: Date }) {
  const a = useExtras()?.agenda, t = now.getTime();
  const left = (a?.events ?? []).filter(e => e.end > t || e.start > t);
  const next = left.find(e => !e.allDay);
  const groups: [string, EventDTO[]][] = [];
  // Whole events only: each day's name takes a line too.
  let room = box ? box.h - 56 : 600;
  for (const e of left) {
    const d = dayName(e.start, now), fresh = groups.at(-1)?.[0] !== d;
    room -= (fresh ? 36 : 8) + (e.where ? 42 : 22);
    if (room < 0 && groups.length) break;
    if (fresh) groups.push([d, []]);
    groups.at(-1)![1].push(e);
  }
  return (
    <section className="desk-sec ag">
      <Head title="Next up">{next && <span className="desk-k ag-in">{next.start <= t ? 'Now' : `In ${duration(next.start - t)}`}</span>}</Head>
      <span className="desk-bar" title="How much of today is gone"><i style={{ width: `${((now.getHours() * 60 + now.getMinutes()) / 1440) * 100}%` }} /></span>
      {!a?.set ? <Empty>Add your calendar's link in Settings on your PC. Google, Outlook and Apple calendars all have one.</Empty>
        : !left.length ? <Empty>{a.error ? "Couldn't reach your calendar." : 'Nothing coming up.'}</Empty>
          : (
            <div className="ag-l">
              {groups.map(([d, l]) => (
                <div key={d}>
                  <span className="desk-k">{d}</span>
                  {l.map((e, i) => <div key={i} className="desk-it" data-next={e === next ? '' : undefined}><span className="desk-at">{e.allDay ? 'All day' : fullTime(new Date(e.start))}</span><span className="desk-tx">{e.title}{e.where && <small>{e.where}</small>}</span></div>)}
                </div>
              ))}
            </div>
          )}
    </section>
  );
}

export function MonthPart({ now }: { now: Date }) {
  const events = useExtras()?.agenda.events ?? [];
  const [off, setOff] = useState(0);
  const first = new Date(now.getFullYear(), now.getMonth() + off, 1);
  // Weeks start on the day this place's calendars do, when the browser knows.
  const loc = new Intl.Locale(navigator.language || 'en-US') as Intl.Locale & { getWeekInfo?(): { firstDay: number }; weekInfo?: { firstDay: number } };
  const start = (loc.getWeekInfo?.() ?? loc.weekInfo ?? { firstDay: 7 }).firstDay % 7;
  const lead = (first.getDay() - start + 7) % 7, len = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const busy = new Set(events.map(e => dayKey(new Date(e.start)))), today = dayKey(now);
  return (
    <section className="desk-sec mo">
      <Head title={first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}>
        <span className="pn-row"><button type="button" aria-label="Month before" onClick={() => setOff(o => o - 1)}><Icon name="left" size={18} /></button><button type="button" aria-label="Next month" onClick={() => setOff(o => o + 1)}><Icon name="right" size={18} /></button></span>
      </Head>
      <div className="mo-g">
        {Array.from({ length: 7 }, (_, i) => <b key={i}>{new Date(2023, 0, 1 + ((i + start) % 7)).toLocaleDateString(undefined, { weekday: 'narrow' })}</b>)}
        {Array.from({ length: lead + len }, (_, i) => { const d = i - lead + 1, k = d > 0 ? dayKey(new Date(first.getFullYear(), first.getMonth(), d)) : ''; return <span key={i} data-today={k === today ? '' : undefined} data-busy={busy.has(k) ? '' : undefined}>{d > 0 ? d : ''}</span>; })}
      </div>
    </section>
  );
}

const MOONS = ['New moon', 'Waxing crescent', 'First quarter', 'Waxing gibbous', 'Full moon', 'Waning gibbous', 'Last quarter', 'Waning crescent'];
/** The moon's name, from a known new moon and the length of its month. */
export const moonPhase = (d: Date): string => MOONS[Math.round((((d.getTime() - Date.UTC(2000, 0, 6, 18, 14)) / 86_400_000 / 29.530588853) % 1) * 8) % 8]!;

export function ForecastPart({ w, box, now }: { w: WeatherDTO | null; box: Box | null; now: Date }) {
  const f = usePref('tempUnit') === 'f', t = (c: number) => Math.round(f ? c * 1.8 + 32 : c);
  if (!w?.hours || !w.days) return <section className="desk-sec"><Head title="Forecast" /><Empty>{w ? 'The forecast comes with the next weather update.' : 'Set your city in Settings.'}</Empty></section>;
  const h = w.hours, lo = Math.min(...h.map(x => x.tempC)) - 1, hi = Math.max(...h.map(x => x.tempC)) + 1, width = box?.w ?? 340;
  const x = (i: number) => (i / (h.length - 1)) * 300, y = (c: number) => 52 - ((c - lo) / (hi - lo)) * 46;
  const step = width > 480 ? 3 : width > 320 ? 4 : 6, days = box && box.h < 190 ? [] : w.days, wl = Math.min(...w.days.map(d => d.lowC)), wh = Math.max(...w.days.map(d => d.highC));
  return (
    <section className="desk-sec fo">
      <Head title={w.city}><span className="desk-k">{w.sunrise && w.sunset && width > 420 ? `Sun ${fullTime(new Date(w.sunrise))} to ${fullTime(new Date(w.sunset))}, ` : ''}{moonPhase(now)}</span></Head>
      <div className="fo-h">
        <svg viewBox="0 0 300 60" preserveAspectRatio="none" role="img" aria-label="Temperature and chance of rain for the next 24 hours">
          {h.map((p, i) => <rect key={i} x={x(i) - 5} width="8" y={60 - p.rain * 0.55} height={p.rain * 0.55} fill="var(--graph)" opacity=".22" />)}
          <path d={h.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.tempC).toFixed(1)}`).join('')} fill="none" stroke="var(--graph)" strokeWidth="2.5" vectorEffect="non-scaling-stroke" />
        </svg>
        <div className="fo-l">{h.filter((_, i) => i % step === 0).map((p, i) => <span key={p.t}><b>{t(p.tempC)}°</b>{i ? new Date(p.t).toLocaleTimeString(undefined, { hour: 'numeric' }) : 'Now'}</span>)}</div>
      </div>
      {days.length > 0 && (
        <div className="fo-d">
          {days.slice(0, width > 420 ? 6 : 4).map((d, i) => (
            <span key={d.t}><b>{i ? new Date(d.t).toLocaleDateString(undefined, { weekday: 'short' }) : 'Today'}</b><small>{d.rain >= 30 ? `Rain ${d.rain}%` : d.condition}</small>
              <i className="fo-r"><u style={{ left: `${((d.lowC - wl) / (wh - wl || 1)) * 100}%`, right: `${100 - ((d.highC - wl) / (wh - wl || 1)) * 100}%` }} /></i><small>{t(d.lowC)}° to {t(d.highC)}°</small></span>
          ))}
        </div>
      )}
    </section>
  );
}

/** Browsers still use some old names. */
const CITY: Record<string, string> = { Calcutta: 'Kolkata', Saigon: 'Ho Chi Minh City', Katmandu: 'Kathmandu', Rangoon: 'Yangon', Dacca: 'Dhaka', Kiev: 'Kyiv', Godthab: 'Nuuk' };

export function WorldPart({ box, now }: { box: Box | null; now: Date }) {
  const zones = useExtras()?.zones ?? [];
  const [edit, setEdit] = useState(false);
  const save = (z: string[]) => quiet(push(api.putLists({ zones: z })));
  const place = (z: string) => { const n = z.split('/').pop()!.replace(/_/g, ' '); return CITY[n] ?? n; };
  const all: string[] = edit || !zones.length ? Intl.supportedValuesOf?.('timeZone') ?? [] : [];
  return (
    <section className="desk-sec">
      <Head title="World clock">{zones.length > 0 && <Link onTap={() => setEdit(e => !e)}>{edit ? 'Done' : 'Edit'}</Link>}</Head>
      <div className="wc">
        {zones.slice(0, box && !edit ? Math.max(1, Math.floor((box.h - 38) / 31)) : 6).map((z) => {
          const there = new Date(now.toLocaleString('en-US', { timeZone: z })), diff = Math.round((there.getTime() - new Date(now.toLocaleString('en-US')).getTime()) / 900_000) / 4;
          return <div key={z} className="wc-row"><span>{place(z)}<small>{diff === 0 ? 'Same time' : `${diff > 0 ? '+' : ''}${diff} h`}</small></span>{edit ? <button type="button" aria-label={`Remove ${place(z)}`} onClick={() => save(zones.filter(q => q !== z))}><Icon name="close" size={18} /></button> : <b>{fullTime(there)}</b>}</div>;
        })}
      </div>
      {(edit || !zones.length) && zones.length < 6 && (
        <select className="pn-sel" aria-label="Add a city" value="" onChange={e => { if (e.target.value) save([...zones, e.target.value]); }}>
          <option value="">Add a city</option>{all.filter(z => z.includes('/') && !zones.includes(z)).map(z => <option key={z} value={z}>{place(z)} ({z.split('/')[0]})</option>)}
        </select>
      )}
    </section>
  );
}

export function CountdownPart({ box, now }: { box: Box | null; now: Date }) {
  const list = useExtras()?.countdowns ?? [];
  const [edit, setEdit] = useState(false);
  const save = (countdowns: CountdownDTO[]) => push(api.putLists({ countdowns }));
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const days = (d: string) => Math.round((new Date(`${d}T00:00:00`).getTime() - today) / 86_400_000);
  const shown = [...list].sort((a, b) => Number(days(a.date) < 0) - Number(days(b.date) < 0) || a.date.localeCompare(b.date)).slice(0, box ? Math.max(1, Math.floor((box.w + 12) / 118)) * Math.max(1, Math.floor((box.h - (edit ? 80 : 30)) / 84)) : 8);
  return (
    <section className="desk-sec">
      <Head title="Countdown">{list.length > 0 && <Link onTap={() => setEdit(e => !e)}>{edit ? 'Done' : 'Edit'}</Link>}</Head>
      <div className="cd">
        {shown.map((c) => {
          const n = days(c.date);
          return <div key={c.id} className="cd-i"><b>{n === 0 ? 'Today' : Math.abs(n)}</b><span>{n === 0 ? '' : `${Math.abs(n) === 1 ? 'day' : 'days'} ${n > 0 ? 'to' : 'since'} `}{c.label}</span>{edit && <button type="button" aria-label={`Remove ${c.label}`} onClick={() => quiet(save(list.filter(q => q !== c)))}><Icon name="close" size={16} /></button>}</div>;
        })}
      </div>
      {(edit || !list.length) && list.length < 8 && <Ask placeholder="What are you waiting for?" date onAdd={(label, date) => save([...list, { id: newId(), label, date }])} />}
    </section>
  );
}

export function HabitsPart({ box, now }: { box: Box | null; now: Date }) {
  const list = useExtras()?.habits ?? [];
  const [edit, setEdit] = useState(false);
  const save = (habits: HabitDTO[]) => push(api.putLists({ habits }));
  const n = Math.min(35, Math.max(5, Math.floor(((box?.w ?? 340) - 210) / 19))), today = dayKey(now);
  const streak = (h: HabitDTO) => { const s = new Set(h.days); let d = s.has(today) ? 0 : 1, c = 0; while (s.has(dayKey(daysAgo(now, d)))) { d++; c++; } return c; };
  return (
    <section className="desk-sec">
      <Head title="Habits">{list.length > 0 && <Link onTap={() => setEdit(e => !e)}>{edit ? 'Done' : 'Edit'}</Link>}</Head>
      <div className="hb">
        {list.slice(0, box ? Math.max(1, Math.floor((box.h - (edit ? 92 : 44)) / 38)) : 8).map((h) => {
          const done = h.days.includes(today);
          return (
            <div key={h.id} className="hb-row">
              {edit ? <button type="button" aria-label={`Remove ${h.label}`} onClick={() => quiet(save(list.filter(q => q !== h)))}><Icon name="close" size={16} /></button>
                : <button type="button" role="checkbox" aria-checked={done} aria-label={h.label} onClick={() => quiet(save(list.map(q => (q === h ? { ...h, days: done ? h.days.filter(d => d !== today) : [...h.days, today] } : q))))}><span className="desk-box">{done && <Icon name="check" size={14} />}</span></button>}
              <span className="hb-n">{h.label}</span>
              <span className="hb-d" aria-hidden="true">{Array.from({ length: n }, (_, i) => <i key={i} data-on={h.days.includes(dayKey(daysAgo(now, n - 1 - i))) ? '' : undefined} />)}</span>
              <span className="hb-s">{plural(streak(h), 'day')}</span>
            </div>
          );
        })}
      </div>
      {(edit || !list.length) && list.length < 8 && <Ask placeholder="Something to do each day" onAdd={label => save([...list, { id: newId(), label, days: [] }])} />}
    </section>
  );
}

// ---- notes and photos

export function NotesPart() {
  const saved = useExtras()?.notes;
  const [text, setText] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), latest = useRef<string | null>(null);
  const flush = useCallback(() => {
    clearTimeout(timer.current);
    const t = latest.current;
    if (t === null) return;
    latest.current = null;
    // The typed text stays on screen until the PC has it.
    push(api.putNotes(t)).then(() => { if (latest.current === null) setText(null); }, () => { latest.current ??= t; });
  }, []);
  useEffect(() => flush, [flush]);
  const shown = text ?? saved ?? '';
  return (
    <section className="desk-sec nt">
      <Head title="Notes">{shown.trim() && <Link onTap={() => { api.sendPc({ cmd: 'clip', text: shown }).then(() => showNotice("Copied to your PC's clipboard", true), fail); }}>Copy to PC</Link>}</Head>
      <textarea value={shown} maxLength={NOTE_MAX} placeholder="Write something. It shows on every screen." aria-label="Notes" spellCheck={false} disabled={saved === undefined} onBlur={flush}
        onChange={(e) => { setText(e.target.value); latest.current = e.target.value; clearTimeout(timer.current); timer.current = setTimeout(flush, 900); }} />
    </section>
  );
}

/** Photos fading into each other, a new one every 20 s. */
export function PhotoShow({ ids, still = false }: { ids: readonly string[]; still?: boolean }) {
  const [i, setI] = useState(() => Math.floor(Math.random() * 1000));
  const [ready, setReady] = useState<string[]>([]);
  useEffect(() => { const t = setInterval(() => setI(n => n + 1), 20_000); return () => clearInterval(t); }, []);
  const id = ids.length ? ids[(i * 7 + Math.floor(i / ids.length)) % ids.length]! : null;
  useEffect(() => {
    if (!id) return undefined;
    let live = true;
    const img = new Image();
    img.onload = () => { if (live) setReady(r => (r.at(-1) === id ? r : [...r.slice(-1), id])); };
    img.onerror = () => { if (live) setI(n => n + 1); };
    img.src = asset(`/api/photos/${id}`);
    return () => { live = false; };
  }, [id]);
  return <div className="ph-show" data-still={still ? '' : undefined}>{ready.map((r, k) => <img key={`${r}${k === ready.length - 1 ? '' : '-old'}`} src={asset(`/api/photos/${r}`)} alt="" draggable={false} />)}</div>;
}

export function AddPhotos({ label = 'Add photos' }: { label?: string }) {
  const [busy, setBusy] = useState('');
  const add = async (files: FileList | null) => {
    const l = [...(files ?? [])];
    try { for (const [i, f] of l.entries()) { setBusy(`Sending ${i + 1} of ${l.length}`); applyExtras(await api.addPhoto(f)); } } catch (e) { fail(e); }
    setBusy('');
  };
  return <label className="pn-btn">{busy || label}<input type="file" accept="image/jpeg,image/png,image/webp,image/gif" multiple hidden disabled={!!busy} onChange={(e) => { void add(e.target.files); e.target.value = ''; }} /></label>;
}
export function PhotosPart() {
  const ids = useExtras()?.photos ?? [];
  return ids.length ? <PhotoShow ids={ids} /> : <Empty>Photos from your tablet or phone show here. They stay on your PC.<AddPhotos /></Empty>;
}

// ---- the internet

export function GithubPart({ box }: { box: Box | null }) {
  const g = useExtras()?.github;
  const save = (user: string) => push(api.putSources({ github: user.replace(/^@/, '') }));
  if (!g?.user) return <section className="desk-sec"><Head title="GitHub" /><Empty>Your contribution graph. No sign-in needed.<Ask placeholder="GitHub username" button="Show" onAdd={save} /></Empty></section>;
  const size = Math.max(6, Math.min(20, Math.floor(((box?.h ?? 170) - 44) / 7) - 3)), weeks = Math.min(53, Math.floor((box?.w ?? 320) / (size + 3)));
  const lead = g.days[0] ? new Date(`${g.days[0].date}T00:00:00`).getDay() : 0, cells = [...Array.from({ length: lead }, () => null), ...g.days];
  const shown = cells.slice(Math.max(0, Math.ceil(cells.length / 7) - weeks) * 7);
  let streak = 0;
  for (let i = g.days.length - 1; i >= 0; i--) { if (g.days[i]!.level) streak++; else if (i < g.days.length - 1) break; }
  return (
    <section className="desk-sec">
      <Head title={`GitHub, ${g.user}`}><Link onTap={() => quiet(save(''))}>{g.total !== null ? `${g.total.toLocaleString()} this year, ${streak} day streak` : 'Change'}</Link></Head>
      {!g.days.length ? <Empty>{g.error ? "Couldn't reach GitHub. Trying again soon." : 'Loading'}</Empty>
        : <div className="gh" style={{ gridTemplateRows: `repeat(7, ${size}px)`, gridAutoColumns: `${size}px` }}>{shown.map((d, i) => <i key={i} data-l={d?.level} title={d?.date} />)}</div>}
    </section>
  );
}

export function NewsPart({ now }: { now: Date }) {
  const n = useExtras()?.news;
  const [pick, setPick] = useState(false);
  if (!n?.feed || pick) {
    return (
      <section className="desk-sec"><Head title="News">{pick && <Link onTap={() => setPick(false)}>Done</Link>}</Head>
        <Empty>Pick where your headlines come from.<div className="pn-row">{FEEDS.map(f => <button key={f.id} type="button" className="pn-btn" aria-pressed={n?.feed === f.id} onClick={() => { push(api.putSources({ feed: f.id })).then(() => setPick(false), () => {}); }}>{f.name}</button>)}</div></Empty>
      </section>
    );
  }
  return (
    <section className="desk-sec nw">
      <Head title={n.name || 'News'}><Link onTap={() => setPick(true)}>Change</Link></Head>
      <ul>{n.items.map((i, k) => <li key={k}>{i.title}{i.at !== null && <small>{now.getTime() - i.at < 60_000 ? 'just now' : `${duration(now.getTime() - i.at)} ago`}</small>}</li>)}</ul>
    </section>
  );
}

// ---- work

export function JobsPart() {
  const jobs = useExtras()?.jobs ?? [], now = useTick(jobs.some(j => j.state === 'running'));
  return (
    <section className="desk-sec">
      <Head title="Jobs"><span className="desk-k">{jobs.length ? plural(jobs.filter(j => j.state === 'running').length, 'running').replace(/s$/, '') : ''}</span></Head>
      {!jobs.length ? <Empty>In the TabletDock folder on your PC, put .\tabletdock run before any slow command. It shows here, and you get a banner when it finishes.</Empty> : (
        <div className="jb">{jobs.map(j => <div key={j.id} className="jb-row" data-s={j.state}><span className="desk-dot" /><span className="desk-nm">{j.label}</span><span className="desk-st">{j.state === 'running' ? mmss(now - j.startedAt) : j.state === 'ok' ? `Done in ${mmss((j.endedAt ?? 0) - j.startedAt)}` : 'Failed'}</span></div>)}</div>
      )}
    </section>
  );
}

export function ScreenTimePart({ box }: { box: Box | null }) {
  const s = useExtras()?.screenTime;
  const [week, setWeek] = useState(false);
  if (!s) return null;
  if (!s.on) return <section className="desk-sec"><Head title="Screen time" /><Empty>See which apps your day goes to. Turn it on in Settings on your PC. It stays on your PC, and only app names are kept.</Empty></section>;
  const total = s.apps.reduce((a, b) => a + b.min, 0), top = s.apps[0]?.min ?? 1, h = new Date().getHours(), wide = !!box && box.w > 460;
  return (
    <section className="desk-sec st" data-wide={wide ? '' : undefined}>
      <Head title={`Screen time, ${duration((week ? s.week.reduce((a, b) => a + b, 0) : total) * 60_000)} ${week ? 'this week' : 'today'}`}><Link onTap={() => setWeek(w => !w)}>{week ? 'Today' : 'Week'}</Link></Head>
      <div className="st-b">
        <Bars values={week ? s.week : s.hours} now={week ? 6 : h} labels={week ? weekLabels() : s.hours.map((_, i) => (i % 6 === 0 ? shortTime(new Date(2020, 0, 1, i)).replace(':00', '') : ''))} />
        <div className="pr">{s.apps.slice(0, box ? Math.max(1, Math.floor((box.h - 40) / (wide ? 28 : 56))) : 8).map(a => <div key={a.name} className="pr-row"><span className="pr-n">{a.name}</span><span className="desk-bar"><i style={{ width: `${(a.min / top) * 100}%` }} /></span><span className="pr-v">{duration(a.min * 60_000)}</span></div>)}</div>
      </div>
    </section>
  );
}

