/** What the newer panels show: live PC data beyond the helper's report, and the small things TabletDock keeps itself. */

// ---- the PC, live

export interface PcApp { name: string; volume: number; muted: boolean }
export interface PcProc { name: string; cpu: number; mb: number }
/** null means the PC can't say (no microphone, no built-in screen, not Windows). */
export interface PcDTO {
  volume: number | null; muted: boolean | null; mic: boolean | null; apps: PcApp[];
  brightness: number | null; gpu: number | null; readBps: number | null; writeBps: number | null;
  downBps: number | null; upBps: number | null; ping: number | null; uptime: number | null;
  procs: PcProc[];
  /** The name of the app in front. Never its window title. */
  front: string | null;
}
/** One point on the graphs, every 5 s. */
export interface SampleDTO { t: number; cpu: number | null; mem: number | null; gpu: number | null; down: number | null; up: number | null; disk: number | null; temp: number | null; ping: number | null }
export const HISTORY_MAX = 360;
export const GRAPHS = ['cpu', 'mem', 'gpu', 'net', 'disk', 'temp', 'ping'] as const;
export type GraphId = typeof GRAPHS[number];

export type PcCommand =
  | { cmd: 'volume' | 'brightness'; value: number } | { cmd: 'mute' | 'mic'; on: boolean }
  | { cmd: 'appVolume'; name: string; value: number } | { cmd: 'appMute'; name: string; on: boolean } | { cmd: 'clip'; text: string };

export function parsePcCommand(v: unknown): PcCommand | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const value = typeof o.value === 'number' && o.value >= 0 && o.value <= 100 ? Math.round(o.value) : null;
  const name = typeof o.name === 'string' && o.name && o.name.length <= 80 ? o.name : null;
  const on = typeof o.on === 'boolean' ? o.on : null;
  switch (o.cmd) {
    case 'volume': case 'brightness': return value === null ? null : { cmd: o.cmd, value };
    case 'mute': case 'mic': return on === null ? null : { cmd: o.cmd, on };
    case 'appVolume': return value === null || !name ? null : { cmd: 'appVolume', name, value };
    case 'appMute': return on === null || !name ? null : { cmd: 'appMute', name, on };
    case 'clip': return typeof o.text === 'string' && o.text && o.text.length <= NOTE_MAX ? { cmd: 'clip', text: o.text } : null;
    default: return null;
  }
}

// ---- buttons

export const BUTTON_ICONS = ['mic', 'speakerOff', 'lock', 'moon', 'desktop', 'crop', 'windows', 'copy', 'paste', 'globe', 'folder', 'search', 'keyboard', 'star', 'bolt', 'play', 'stop', 'camera', 'mail', 'chat', 'book', 'gauge'] as const;
export type ButtonIcon = typeof BUTTON_ICONS[number];
export const BUTTON_SYS = ['mic', 'mute', 'lock', 'displayOff'] as const;
export type ButtonAction = { kind: 'url' | 'keys' | 'text'; value: string } | { kind: 'sys'; value: typeof BUTTON_SYS[number] };
/** What a tablet sees: never the action, so a paired screen can press a button but not read or change what it does. */
export interface ButtonDTO { id: string; label: string; icon: ButtonIcon }
export interface ButtonDef extends ButtonDTO { action: ButtonAction }
export const BUTTON_MAX = 24;

const NAMED: Record<string, number> = {
  ctrl: 0x11, control: 0x11, shift: 0x10, alt: 0x12, win: 0x5b, cmd: 0x5b, enter: 0x0d, return: 0x0d, tab: 0x09, esc: 0x1b, escape: 0x1b, space: 0x20, backspace: 0x08,
  delete: 0x2e, del: 0x2e, insert: 0x2d, home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22, left: 0x25, up: 0x26, right: 0x27, down: 0x28, printscreen: 0x2c, capslock: 0x14, pause: 0x13,
  playpause: 0xb3, nexttrack: 0xb0, prevtrack: 0xb1, volumeup: 0xaf, volumedown: 0xae, volumemute: 0xad,
  plus: 0xbb, minus: 0xbd, comma: 0xbc, '.': 0xbe, period: 0xbe, ',': 0xbc, '-': 0xbd, '=': 0xbb, '/': 0xbf, slash: 0xbf, ';': 0xba, '`': 0xc0, '[': 0xdb, ']': 0xdd, '\\': 0xdc, "'": 0xde,
};
/** "Ctrl+Shift+M" as Windows key codes, or null when a key isn't known. */
export function parseKeys(s: string): number[] | null {
  const parts = s.toLowerCase().split('+').map(p => p.trim());
  if (parts.length < 1 || parts.length > 5) return null;
  const out: number[] = [];
  for (const p of parts) {
    const f = /^f([1-9]|1\d|2[0-4])$/.exec(p);
    const code = Object.hasOwn(NAMED, p) ? NAMED[p]! : /^[a-z0-9]$/.test(p) ? p.toUpperCase().charCodeAt(0) : f ? 0x6f + Number(f[1]) : null;
    if (code === null || out.includes(code)) return null;
    out.push(code);
  }
  return out;
}

/** A web address a button or feed may use, tidied, or null. */
export function webUrl(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 2000) return null;
  const s = v.trim().replace(/^webcal:/i, 'https:');
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`);
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.hostname && !u.username && !u.password ? u.href : null;
  } catch { return null; }
}

export function parseButtons(v: unknown): ButtonDef[] | null {
  if (!Array.isArray(v) || v.length > BUTTON_MAX) return null;
  const out: ButtonDef[] = [];
  for (const r of v as unknown[]) {
    if (!r || typeof r !== 'object') return null;
    const { id, label, icon, action } = r as Record<string, unknown>;
    if (typeof id !== 'string' || !/^[a-z0-9-]{1,40}$/.test(id) || out.some(b => b.id === id)) return null;
    const name = typeof label === 'string' ? label.trim().slice(0, 24) : '';
    const a = action && typeof action === 'object' ? action as Record<string, unknown> : {};
    if (!name || typeof a.value !== 'string') return null;
    let act: ButtonAction | null = null;
    if (a.kind === 'url') { const u = webUrl(a.value); act = u ? { kind: 'url', value: u } : null; }
    if (a.kind === 'keys' && parseKeys(a.value)) act = { kind: 'keys', value: a.value.trim() };
    if (a.kind === 'text' && a.value && a.value.length <= 1000) act = { kind: 'text', value: a.value };
    if (a.kind === 'sys' && (BUTTON_SYS as readonly string[]).includes(a.value)) act = { kind: 'sys', value: a.value as typeof BUTTON_SYS[number] };
    if (!act) return null;
    out.push({ id, label: name, icon: (BUTTON_ICONS as readonly unknown[]).includes(icon) ? icon as ButtonIcon : 'star', action: act });
  }
  return out;
}

const btn = (id: string, label: string, icon: ButtonIcon, kind: ButtonAction['kind'], value: string): ButtonDef => ({ id, label, icon, action: { kind, value } as ButtonAction });
export const DEFAULT_BUTTONS: readonly ButtonDef[] = [
  btn('mic', 'Mic', 'mic', 'sys', 'mic'), btn('lock', 'Lock PC', 'lock', 'sys', 'lock'), btn('screens', 'Screens off', 'moon', 'sys', 'displayOff'),
  btn('desktop', 'Show desktop', 'desktop', 'keys', 'Win+D'), btn('shot', 'Screenshot', 'crop', 'keys', 'Win+Shift+S'), btn('tasks', 'Task view', 'windows', 'keys', 'Win+Tab'),
  btn('copy', 'Copy', 'copy', 'keys', 'Ctrl+C'), btn('paste', 'Paste', 'paste', 'keys', 'Ctrl+V'), btn('files', 'Files', 'folder', 'keys', 'Win+E'),
  btn('find', 'Search', 'search', 'keys', 'Win+S'), btn('taskman', 'Task manager', 'gauge', 'keys', 'Ctrl+Shift+Esc'), btn('web', 'YouTube', 'play', 'url', 'https://www.youtube.com/'),
];

// ---- things TabletDock keeps

export interface FocusDTO {
  mode: 'focus' | 'break'; running: boolean;
  /** When it ends (ms), while running. */
  endsAt: number | null; leftMs: number; focusMin: number; breakMin: number;
  /** Minutes focused on each of the last 7 days, today last. */
  week: number[]; doneToday: number;
}
export interface EventDTO { title: string; start: number; end: number; allDay: boolean; where: string }
export interface AgendaDTO { set: boolean; error: boolean; events: EventDTO[] }
export interface GithubDTO { user: string; error: boolean; total: number | null; days: { date: string; level: number }[] }
export interface NewsDTO { feed: string; name: string; error: boolean; items: { title: string; at: number | null }[] }
export interface JobDTO { id: string; label: string; state: 'running' | 'ok' | 'failed'; startedAt: number; endedAt: number | null }
export interface CountdownDTO { id: string; label: string; date: string }
export interface HabitDTO { id: string; label: string; days: string[] }
/** Minutes per app today, per hour today, and per day this week (today last). Kept on the PC. Off until turned on there. */
export interface ScreenTimeDTO { on: boolean; apps: { name: string; min: number }[]; hours: number[]; week: number[] }

export interface ExtrasDTO {
  focus: FocusDTO; notes: string; agenda: AgendaDTO; github: GithubDTO; news: NewsDTO; jobs: JobDTO[]; buttons: ButtonDTO[];
  countdowns: CountdownDTO[]; habits: HabitDTO[]; zones: string[]; screenTime: ScreenTimeDTO; photos: string[];
}

export const NOTE_MAX = 4000;
export const FEEDS: readonly { id: string; name: string; url: string }[] = [
  { id: 'bbc', name: 'BBC News', url: 'https://feeds.bbci.co.uk/news/rss.xml' },
  { id: 'npr', name: 'NPR', url: 'https://feeds.npr.org/1001/rss.xml' },
  { id: 'hn', name: 'Hacker News', url: 'https://news.ycombinator.com/rss' },
  { id: 'ars', name: 'Ars Technica', url: 'https://feeds.arstechnica.com/arstechnica/index' },
  { id: 'verge', name: 'The Verge', url: 'https://www.theverge.com/rss/index.xml' },
  { id: 'nasa', name: 'NASA', url: 'https://www.nasa.gov/feed/' },
];

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const rows = (v: unknown, max: number): Record<string, unknown>[] | null => (Array.isArray(v) && v.length <= max && v.every(r => r && typeof r === 'object') ? v as Record<string, unknown>[] : null);
const label = (v: unknown, max = 40) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const okId = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9-]{1,40}$/.test(v);

export function parseCountdowns(v: unknown): CountdownDTO[] | null {
  const l = rows(v, 8);
  return l && l.every(r => okId(r.id) && label(r.label) && typeof r.date === 'string' && DAY.test(r.date) && !Number.isNaN(Date.parse(r.date)))
    ? l.map(r => ({ id: r.id as string, label: label(r.label), date: r.date as string })) : null;
}
export function parseHabits(v: unknown): HabitDTO[] | null {
  const l = rows(v, 8);
  return l && l.every(r => okId(r.id) && label(r.label) && Array.isArray(r.days) && r.days.length <= 1000 && r.days.every(d => typeof d === 'string' && DAY.test(d)))
    ? l.map(r => ({ id: r.id as string, label: label(r.label), days: [...new Set(r.days as string[])].sort().slice(-200) })) : null;
}
export function parseZones(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length > 6) return null;
  return v.every((z) => { try { new Intl.DateTimeFormat('en', { timeZone: z as string }); return typeof z === 'string' && z.length < 50; } catch { return false; } }) ? [...new Set(v as string[])] : null;
}

/** A day as YYYY-MM-DD, in this machine's own time. */
export const dayKey = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const daysAgo = (d: Date, n: number): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate() - n);
