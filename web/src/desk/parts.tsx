/**
 * What each panel shows. Each part fills the box the grid gives it; a value the PC can't read is a dash, never a guess.
 */
import { useEffect, useRef, useState } from 'react';
import { TODO_MAX, TODO_TEXT_MAX, type PcDTO, type DeskAppDTO, type DeskSessionDTO, type DeskStatsDTO, type DeskUsageDTO, type DeskUsageWindow, type TodoDTO, type WeatherDTO } from '@shared';
import { usePref } from '../lib/devicePrefs';
import { fullTime, shortTime, sinceLabel } from '../lib/time';
import { Icon } from '../ui/icons';
import type { Box } from '../grid/snap';
import { AppLogo } from './AppLogo';
import { ClockFace } from './ClockFace';
import type { ClockFace as Face } from './designs';

/** A dash for a stat your PC didn't send. */
export const NO_VALUE = '—';
/** The CPU temperature turns amber from here (°C). */
export const HOT_C = 85;
/** The network bar is full at this download rate (bytes per second, 100 Mbit/s). */
const NET_FULL_BPS = 12_500_000;
/** The battery turns amber at or under this share while not charging. */
const LOW_BATTERY = 20;
/** Claude usage greys out this long after the last report. */
export const USAGE_STALE_MS = 30 * 60_000;

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
export { shortTime };
const clamp = (n: number) => Math.max(0, Math.min(100, n));
const clampTo = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

// ---- The clock and date

/** The clock's largest size (px): a big box (Glance) grows it this far. */
export const CLOCK_MAX_PX = 360;

/** The clock's size in its box: as big as the box allows under the date line, between 48 and 360 px. */
export const clockPx = (box: Box | null, em = 2.9) => (box ? clampTo(Math.min((box.h - 48) / 0.9, box.w / em), 48, CLOCK_MAX_PX) : 324 / em);

/** `em`: how wide "12:45" is in the theme's clock font. A round face sits beside the date in a wide box. */
export function ClockPart({ now, box, onLeave, face = 'digits', em }: { now: Date; box: Box | null; onLeave(): void; face?: Face; em?: number }) {
  const h24 = usePref('clock24');
  const round = face === 'analog' || face === 'ring', side = round && !!box && box.w > box.h * 1.5;
  const size = box ? Math.max(48, side ? box.h : Math.min(box.h - 40, box.w)) : 220;
  return (
    <div className="desk-now" data-side={side ? '' : undefined} style={{ ['--dk-clock' as string]: `${clockPx(box, face === 'flip' ? 3.4 : em)}px` }}>
      <button type="button" className="desk-clock" aria-label={`${fullTime(now)}. Open settings`} onClick={onLeave}>
        {face === 'digits' ? shortTime(now) : <ClockFace face={face} now={now} size={size} h24={h24} />}
      </button>
      <span className="desk-date">{now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</span>
    </div>
  );
}

// ---- Weather

/** A one-row box (about 80 px tall at 1280x800) is too short for the stacked layouts: weather and usage go compact. */
export const COMPACT_H = 112;
export const isCompact = (box: Box | null | undefined) => !!box && box.h < COMPACT_H;

export function WeatherPart({ w, box = null, noCity = false }: { w: WeatherDTO | null; box?: Box | null; noCity?: boolean }) {
  const compact = isCompact(box);
  const unit = usePref('tempUnit');
  const t = (c: number) => Math.round(unit === 'f' ? c * 9 / 5 + 32 : c);
  if (!w) return <div className="desk-wx" data-compact={compact ? '' : undefined}><span className="desk-k">Weather</span><p className="desk-sub">{noCity ? 'Set your city in Settings.' : 'No weather yet.'}</p></div>;
  const { tempC, condition, highC, lowC } = w.now;
  return (
    <div className="desk-wx" data-compact={compact ? '' : undefined}>
      <span className="desk-wt">{t(tempC)}°</span>
      <span className="desk-wd">{`${condition}, high ${t(highC)}, low ${t(lowC)}`}</span>
    </div>
  );
}

// ---- Stats

/** `[value, unit]` for bytes per second, in 1000-based steps: B/s, then KB/s, then MB/s (one decimal under 10). */
export function rateParts(bps: number): [string, string] {
  const b = Math.max(0, bps);
  if (b < 999.5) return [String(Math.round(b)), 'B/s'];
  const [v, unit] = b < 999_500 ? [b / 1e3, 'KB/s'] : [b / 1e6, 'MB/s'];
  return [v < 9.95 ? v.toFixed(1) : String(Math.round(v)), unit];
}
/** `4.3 MB/s`, `999 B/s`: a network rate with automatic units. */
export const rate = (bps: number) => rateParts(bps).join(' ');

export interface Meter { k: string; v: string | null; unit?: string; pct: number; hot?: boolean; none?: string; sub?: string }

/** The six stats in the designed order. A null value reads as a dash (temperature: "Not set up"), never a guess. */
export function meters(s: DeskStatsDTO | null): Meter[] {
  const n = (k: keyof DeskStatsDTO) => (s && typeof s[k] === 'number' ? s[k] as number : null);
  const cpu = n('cpuPct'), used = n('memUsedGb'), total = n('memTotalGb'), free = n('diskFreeGb'), disk = n('diskTotalGb');
  const down = n('netDownBps'), up = n('netUpBps');
  const batt = n('batteryPct'), temp = n('cpuTempC');
  const charging = s?.charging === true;
  const [dv, du] = down === null ? [null, undefined] : rateParts(down);
  return [
    { k: 'CPU', v: cpu === null ? null : String(Math.round(cpu)), unit: '%', pct: cpu ?? 0 },
    {
      k: 'Memory', v: used === null ? null : used.toFixed(1), unit: total === null ? 'GB' : `of ${Math.round(total)} GB`,
      pct: used !== null && total ? (used / total) * 100 : 0,
    },
    { k: 'CPU temperature', v: temp === null ? null : String(Math.round(temp)), unit: '°C', pct: temp ?? 0, hot: temp !== null && temp >= HOT_C, none: 'Not set up' },
    {
      k: 'Disk', v: free === null ? null : String(Math.round(free)), unit: 'GB free',
      pct: free !== null && disk ? ((disk - free) / disk) * 100 : 0,
    },
    // The value and the bar are the download; the upload is the line under the bar.
    { k: 'Network', v: dv, unit: du, pct: down === null ? 0 : (down / NET_FULL_BPS) * 100, sub: up === null ? undefined : `Up ${rate(up)}` },
    {
      k: 'Battery', v: batt === null ? null : String(Math.round(batt)), unit: charging ? '% charging' : '%', pct: batt ?? 0,
      hot: batt !== null && !charging && batt <= LOW_BATTERY,
    },
  ];
}

/** "of 32 GB", "GB free", "% charging": the words around the unit go first when the cell is narrow (shared.css), never the number. */
function Unit({ u }: { u: string }) {
  const m = /^(of \d+ )?(\S+)( .+)?$/.exec(u);
  return m ? <>{m[1] && <i className="desk-xu">{m[1]}</i>}{m[2]}{m[3] && <i className="desk-xu">{m[3]}</i>}</> : u;
}

function MeterView({ m }: { m: Meter }) {
  return (
    <div className="desk-meter" data-hot={m.hot ? '' : undefined} style={{ ['--pct' as string]: Math.round(clamp(m.v === null ? 0 : m.pct)) }}>
      <span className="desk-k">{m.k}</span>
      {m.v === null
        ? <span className={m.none ? 'desk-v desk-none' : 'desk-v'}>{m.none ?? NO_VALUE}</span>
        : <span className="desk-v">{m.v}<small>{m.unit && !/^[%°]/.test(m.unit) ? ' ' : ''}<Unit u={m.unit ?? ''} /></small></span>}
      <span className="desk-bar"><i style={{ width: `${clamp(m.v === null ? 0 : m.pct)}%` }} /></span>
      {m.sub && <span className="desk-msub">{m.sub}</span>}
    </div>
  );
}

/** The fewest even rows whose cells are wide enough, and never more rows than fit whole, so no figure is cut. `short`: no room for a second line in a cell. */
export function statsGrid(n: number, box: Box | null): { cols: number; short: boolean } {
  if (!box) return { cols: 0, short: false };
  const most = Math.max(1, Math.floor((box.h + 8) / 58));
  let rows = 1;
  while (rows < most && box.w / Math.ceil(n / rows) < 150) rows++;
  return { cols: Math.ceil(n / rows), short: (box.h + 18) / rows < 98 };
}
/** Under this height one row of stats goes tight. */
const STATS_TIGHT_H = 74;

export function StatsPart({ stats, pc = null, box = null }: { stats: DeskStatsDTO | null; pc?: PcDTO | null; box?: Box | null }) {
  // The PC's live network is fresher than the helper's (2 s against 30 s).
  const list = meters(stats && pc && pc.downBps !== null ? { ...stats, netDownBps: Math.round(pc.downBps), netUpBps: pc.upBps === null ? null : Math.round(pc.upBps) } : stats);
  if (pc && pc.gpu !== null) list.splice(2, 0, { k: 'GPU', v: String(Math.round(pc.gpu)), unit: '%', pct: pc.gpu });
  const grid = statsGrid(list.length, box);
  return <div className="desk-stats" data-compact={box && box.h < STATS_TIGHT_H ? '' : undefined} data-tiny={box && box.h < 56 ? '' : undefined} data-short={grid.short ? '' : undefined} style={grid.cols ? { gridTemplateColumns: `repeat(${grid.cols}, minmax(0, 1fr))` } : undefined} role="group" aria-label="PC stats">{list.map(m => <MeterView key={m.k} m={m} />)}</div>;
}

// ---- Claude usage

function UsageMeter({ k, w, week, now, compact }: { k: string; w: DeskUsageWindow | null; week: boolean; now: Date; compact: boolean }) {
  const reset = w ? new Date(w.resetsAt) : null;
  const passed = !!reset && reset.getTime() <= now.getTime();
  return (
    <div className="desk-meter">
      <span className="desk-k">{k}</span>
      {!w ? <span className="desk-v">{NO_VALUE}</span>
        : passed ? <span className="desk-v desk-none desk-wrap">Reset, waiting for the next reply</span>
          : <span className="desk-v">{Math.round(w.pct)}<small>%</small></span>}
      <span className="desk-bar"><i style={{ width: `${w && !passed ? clamp(w.pct) : 0}%` }} /></span>
      {reset && !passed && !compact && (
        <span className="desk-msub">{`resets ${week ? `${reset.toLocaleDateString(undefined, { weekday: 'short' })} ` : ''}${fullTime(reset)}`}</span>
      )}
    </div>
  );
}

export function UsagePart({ usage, now, box = null }: { usage: DeskUsageDTO | null; now: Date; box?: Box | null }) {
  const compact = isCompact(box);
  // No room for the title: the two labels say whose usage it is.
  const tiny = !!box && box.h < 66;
  const at = usage ? new Date(usage.at) : null;
  const stale = !!at && now.getTime() - at.getTime() > USAGE_STALE_MS;
  return (
    <section className="desk-usage" data-stale={stale ? '' : undefined} data-compact={compact ? '' : undefined} data-tiny={tiny ? '' : undefined}>
      <div className="desk-uh">
        <span className="desk-k">Claude usage</span>
        {stale && at && <span className="desk-k">{`as of ${shortTime(at)}`}</span>}
      </div>
      {usage ? (
        <div className="desk-um">
          <UsageMeter k={tiny ? 'Claude 5h' : '5-hour'} w={usage.fiveHour} week={false} now={now} compact={compact} />
          <UsageMeter k={tiny ? 'Claude 7d' : 'Week'} w={usage.sevenDay} week now={now} compact={compact} />
        </div>
      ) : <p className="desk-sub">Shows after the next Claude Code reply</p>}
    </section>
  );
}

// ---- Claude Code sessions

function statusOf(s: DeskSessionDTO, now: Date): string {
  if (s.state === 'working') return 'Working';
  if (s.state === 'approve') return 'Needs approval';
  if (s.state === 'done') return `Finished ${sinceLabel(s.updatedAt, now) || 'just now'}`;
  return 'Idle';
}

/** With the designed wording: which PC window to go to, "Approve it" first when it needs approval. */
export const sessionToast = (s: DeskSessionDTO): string =>
  `${s.state === 'approve' ? 'Approve it on your PC' : 'On your PC'}: the "${s.label}" window`;

export function SessionsPart({ sessions: all, now, onTap }: { sessions: DeskSessionDTO[]; now: Date; onTap(s: DeskSessionDTO): void }) {
  // A small panel shows whole rows only: the session that needs approval goes first so it is never the one cut off.
  const sessions = [...all].sort((a, b) => Number(b.state === 'approve') - Number(a.state === 'approve'));
  return (
    <section className="desk-sec desk-ss">
      <div className="desk-head"><span className="desk-k">Claude Code</span><span className="desk-k">{plural(sessions.length, 'session')}</span></div>
      {sessions.length === 0 ? <p className="desk-sub">No sessions right now. To connect Claude Code, run npm run claude in the TabletDock folder on your PC.</p> : (
        <div className="desk-sl">
          {sessions.map(s => (
            <button key={s.id} type="button" className="desk-sess" data-s={s.state} onClick={() => onTap(s)}>
              <span className="desk-dot" />
              <span className="desk-nm">{s.label}</span>
              <span className="desk-st">{statusOf(s, now)}</span>
              {s.doing && <span className="desk-what" title={s.doing}>{s.doing}</span>}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

// ---- To do

/** The to-do list: tap to tick, type to add. Done items sink to the bottom; Clear done removes them. */
export function TodoPart({ todos, onChange }: { todos: readonly TodoDTO[]; onChange(next: TodoDTO[]): void }) {
  const [text, setText] = useState('');
  const add = () => {
    const t = text.trim();
    if (!t || todos.length >= TODO_MAX) return;
    onChange([{ id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, text: t, done: false }, ...todos]);
    setText('');
  };
  const shown = [...todos].sort((a, b) => Number(a.done) - Number(b.done));
  const done = todos.some(t => t.done);
  return (
    <section className="desk-sec desk-todo">
      <div className="desk-head">
        <span className="desk-k">To do</span>
        {done ? <button type="button" className="desk-k desk-clear" onClick={() => onChange(todos.filter(t => !t.done))}>Clear done</button>
          : <span className="desk-k">{todos.length ? `${todos.length} left` : ''}</span>}
      </div>
      <ul className="desk-tdl">
        {shown.map(t => (
          <li key={t.id}>
            <button type="button" role="checkbox" aria-checked={t.done} className="desk-td" onClick={() => onChange(todos.map(x => (x.id === t.id ? { ...x, done: !x.done } : x)))}>
              <span className="desk-box" aria-hidden="true">{t.done && <Icon name="check" size={14} />}</span>
              <span>{t.text}</span>
            </button>
          </li>
        ))}
      </ul>
      <form className="desk-add" onSubmit={e => { e.preventDefault(); add(); }}>
        <input value={text} maxLength={TODO_TEXT_MAX} placeholder="Add something" aria-label="Add a to-do" enterKeyHint="done" onChange={e => setText(e.target.value)} />
        {text.trim() && <button type="submit" aria-label="Add"><Icon name="plus" size={18} /></button>}
      </form>
    </section>
  );
}

// ---- The apps

/** A second tap on the same app within this long does nothing (a double tap opens it once). */
export const DOCK_COOLDOWN_MS = 2000;
/** The squares' gap, and their largest side (the logos are 128 px; much past this they only blur). */
const SQ_GAP = 16;
const SQ_MAX = 96;
/** The squares' side on a stacked (narrow) Desk, where the box has no fixed height. */
const SQ_STACK = 64;
/** The line the "PC is off" note takes under the squares, plus the dock's 8 px row gap above it (desk.css). */
const NOTE_H = 28 + 8;

/** The largest square side that fits n squares in a w x h box (any number of columns), capped at SQ_MAX. */
export function squareSide(n: number, w: number, h: number): number {
  let best = 0;
  for (let cols = 1; cols <= Math.max(1, n); cols++) {
    const rows = Math.ceil(n / cols);
    const side = Math.min((w - (cols - 1) * SQ_GAP) / cols, (h - (rows - 1) * SQ_GAP) / rows);
    if (side > best) best = side;
  }
  return Math.max(0, Math.min(SQ_MAX, Math.floor(best)));
}

/**
 * The apps panel: a grid of rounded squares, each the app's logo as-is (no text, tint or border) or, with no logo,
 * its icon token (the 2.4 look). The label is the accessible name and the tooltip. `offline`: your PC is off, so
 * every square is greyed and nothing can be tapped. `box`: the panel's box, which the squares fill (null when
 * stacked). Changing the apps is Settings > Desk, or the gear Desk adds to this panel's corner in edit mode.
 */
export function AppDock({ apps, offline, onLaunch, box = null }: {
  apps: readonly DeskAppDTO[]; offline: boolean; onLaunch(app: DeskAppDTO): void; box?: Box | null;
}) {
  const lastTap = useRef(new Map<string, number>());
  const tap = (a: DeskAppDTO) => {
    if (offline) return;
    const t = Date.now();
    const last = lastTap.current.get(a.id);
    if (last !== undefined && t - last < DOCK_COOLDOWN_MS) return;
    lastTap.current.set(a.id, t);
    onLaunch(a);
  };
  const side = box ? squareSide(apps.length, box.w - 2, box.h - (offline ? NOTE_H : 0)) : SQ_STACK;
  return (
    <div className="desk-dock" data-off={offline ? '' : undefined}>
      <div className="desk-apps" style={{ ['--dk-sq' as string]: `${side}px` }}>
        {apps.map(a => (
          <button
            key={a.id} type="button" className="desk-app" aria-label={a.label} title={a.label} disabled={offline}
            data-token={a.img ? undefined : ''} style={{ width: `${side}px`, height: `${side}px` }} onClick={() => tap(a)}
          >
            <AppLogo app={a} size={side} tokenSize={Math.max(16, Math.round(side * 0.42))} />
          </button>
        ))}
      </div>
      {offline && <span className="desk-why">PC is off</span>}
    </div>
  );
}
