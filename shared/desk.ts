/** The Desk mode contract: what the laptop helper reports and what the tablet shows. */
import type { MusicAddon, MusicDTO, MusicFixState } from './music';

/** A box in grid units: x and w in columns, y and h in rows. */
export interface Rect { x: number; y: number; w: number; h: number }

export type DeskSessionState = 'idle' | 'working' | 'approve' | 'done';
export type DeskIcon = 'claude' | 'code' | 'terminal' | 'globe' | 'folder' | 'music' | 'app';
export interface DeskStatsDTO {
  cpuPct: number | null; memUsedGb: number | null; memTotalGb: number | null;
  diskFreeGb: number | null; diskTotalGb: number | null;
  /** Raw bytes per second, summed over adapters, whole numbers. */
  netDownBps: number | null; netUpBps: number | null;
  batteryPct: number | null; charging: boolean | null; cpuTempC: number | null;
}
export interface DeskSessionDTO { id: string; label: string; state: DeskSessionState; doing: string; updatedAt: string }
/**
 * One app. `img` is the hash of the logo the server holds for it (served at /api/desk/icons/<id>?v=<img>), or null
 * when there is none, so the icon token shows. The helper's catalog frame never carries it.
 */
export interface DeskAppDTO { id: string; label: string; icon: DeskIcon; img: string | null }
/** One Claude usage window: pct 0-100, and when it resets (ISO). */
export interface DeskUsageWindow { pct: number; resetsAt: string }
/** The latest Claude usage the status line saw; `at` is when the helper got it. */
export interface DeskUsageDTO { fiveHour: DeskUsageWindow | null; sevenDay: DeskUsageWindow | null; at: string }
export interface DeskDTO {
  laptop: { online: boolean; lastSeenAt: string | null };
  stats: DeskStatsDTO | null;
  sessions: DeskSessionDTO[];
  /** The resolved dock: the chosen list (or the catalog's defaults) matched against the catalog, at most 12. */
  apps: DeskAppDTO[];
  usage: DeskUsageDTO | null;
  /** What is playing on the laptop, or null when nothing is. */
  music: MusicDTO | null;
  /** The Spicetify add-on's state and the Fix button's state; both kept even when music is null. */
  musicAddon: MusicAddon;
  musicFix: MusicFixState;
}
/** One report from the laptop helper. The helper is plain .mjs and builds this by hand, so parseHelperReport is the guard. */
export interface HelperReport { stats: DeskStatsDTO; sessions: DeskSessionDTO[]; usage: DeskUsageDTO | null }
/** The helper's icon frame: one app's PNG, already decoded and checked by parseHelperIcon. */
export interface HelperIcon { id: string; hash: string; png: Uint8Array }
/** The helper's catalog frame: every app it can open, and the file's ids in order as the default dock. */
export interface HelperCatalog { apps: DeskAppDTO[]; defaults: string[] }
/**
 * GET /api/desk/apps: the helper's catalog (null when no helper catalog is held), the saved dock choice (null when
 * none is saved, so the defaults apply) and the catalog's defaults.
 */
export interface DeskAppsDTO { catalog: DeskAppDTO[] | null; chosen: string[] | null; defaults: string[] }

/** No report for this long means the laptop is offline (it may sleep without closing the socket). */
export const DESK_STALE_MS = 20_000;
/** A session that isn't done drops off after this long with no event (a window closed without SessionEnd). */
export const DESK_SESSION_IDLE_MS = 6 * 3600_000;
/** A finished session drops off after this long. */
export const DESK_SESSION_DONE_MS = 12 * 3600_000;
/** At most this many sessions are shown, newest first. */
export const DESK_MAX_SESSIONS = 8;
export const DESK_APP_ID = /^[a-z0-9-]{1,32}$/;
/** The dock holds at most this many apps. */
export const DESK_DOCK_MAX = 12;
/** The helper's catalog holds at most this many apps. */
export const DESK_CATALOG_MAX = 400;
/** A logo is a PNG of at most this many raw bytes; its base64 icon frame stays under the 64 KB frame cap. */
export const DESK_ICON_MAX_BYTES = 46 * 1024;
/** A logo's hash: the first 12 hex characters of the SHA-1 of its PNG bytes. */
export const DESK_ICON_HASH = /^[0-9a-f]{12}$/;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export const DESK_ICONS: readonly DeskIcon[] = ['claude', 'code', 'terminal', 'globe', 'folder', 'music', 'app'];
const SESSION_STATES: readonly DeskSessionState[] = ['idle', 'working', 'approve', 'done'];
const MAX_LABEL = 40;
const MAX_DOING = 120;
const MAX_SESSION_ID = 128;
/** resetsAt arrives as epoch seconds; 1e11 seconds is the year 5138, so a milliseconds value is refused. */
const MAX_RESETS_AT = 1e11;
/** A cap on rows read from one report, so a huge array costs little; the state trims sessions to DESK_MAX_SESSIONS later. */
const MAX_SESSION_ROWS = 64;

const STAT_NUMBERS = ['cpuPct', 'memUsedGb', 'memTotalGb', 'diskFreeGb', 'diskTotalGb', 'netDownBps', 'netUpBps', 'batteryPct', 'cpuTempC'] as const;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** A trimmed string cut to max characters, or null when it isn't a string. */
function text(v: unknown, max: number): string | null {
  return typeof v === 'string' ? v.trim().slice(0, max) : null;
}

function parseStats(v: unknown): DeskStatsDTO {
  const o = isObject(v) ? v : {};
  const out = { charging: typeof o.charging === 'boolean' ? o.charging : null } as DeskStatsDTO;
  for (const k of STAT_NUMBERS) {
    const n = o[k];
    out[k] = typeof n === 'number' && Number.isFinite(n) ? n : null;
  }
  return out;
}

function parseSession(v: unknown): DeskSessionDTO | null {
  if (!isObject(v)) return null;
  const id = text(v.id, MAX_SESSION_ID + 1);
  if (!id || id.length > MAX_SESSION_ID) return null;
  const state = v.state;
  if (typeof state !== 'string' || !SESSION_STATES.includes(state as DeskSessionState)) return null;
  if (typeof v.updatedAt !== 'string') return null;
  const t = Date.parse(v.updatedAt);
  if (!Number.isFinite(t)) return null;
  const label = text(v.label, MAX_LABEL) || id.slice(0, MAX_LABEL);
  const doing = text(v.doing, MAX_DOING) ?? '';
  return { id, label, state: state as DeskSessionState, doing, updatedAt: new Date(t).toISOString() };
}

function parseApp(v: unknown): DeskAppDTO | null {
  if (!isObject(v)) return null;
  if (typeof v.id !== 'string' || !DESK_APP_ID.test(v.id)) return null;
  const label = text(v.label, MAX_LABEL);
  if (!label) return null;
  const icon = typeof v.icon === 'string' && DESK_ICONS.includes(v.icon as DeskIcon) ? v.icon as DeskIcon : 'app';
  return { id: v.id, label, icon, img: null };
}

function finite(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function parseUsageWindow(v: unknown): DeskUsageWindow | null {
  if (!isObject(v) || !finite(v.pct) || !finite(v.resetsAt)) return null;
  if (!(v.resetsAt > 0 && v.resetsAt < MAX_RESETS_AT)) return null;
  return { pct: Math.min(100, Math.max(0, v.pct)), resetsAt: new Date(v.resetsAt * 1000).toISOString() };
}

/** A report's usage: each window clamped (pct 0-100) or null when bad, `at` a real time; null when nothing is usable. */
function parseUsage(v: unknown): DeskUsageDTO | null {
  if (!isObject(v) || typeof v.at !== 'string') return null;
  const at = Date.parse(v.at);
  if (!Number.isFinite(at)) return null;
  const fiveHour = parseUsageWindow(v.fiveHour);
  const sevenDay = parseUsageWindow(v.sevenDay);
  if (!fiveHour && !sevenDay) return null;
  return { fiveHour, sevenDay, at: new Date(at).toISOString() };
}

/**
 * Strict and total: never throws. A non-object gives null. Bad sessions are dropped (duplicates by id too),
 * strings are capped (label 40, doing 120), bad stats become null, and a bad usage (or window) becomes null.
 * Any `apps` field is ignored: the apps come in the catalog frame (parseHelperCatalog).
 */
export function parseHelperReport(v: unknown): HelperReport | null {
  try { return parseReport(v); } catch { return null; } // a throwing getter or proxy can't break the caller
}

function parseReport(v: unknown): HelperReport | null {
  if (!isObject(v)) return null;
  const sessions: DeskSessionDTO[] = [];
  const seenSessions = new Set<string>();
  for (const row of Array.isArray(v.sessions) ? v.sessions.slice(0, MAX_SESSION_ROWS) : []) {
    const s = parseSession(row);
    if (s && !seenSessions.has(s.id)) { seenSessions.add(s.id); sessions.push(s); }
  }
  return { stats: parseStats(v.stats), sessions, usage: parseUsage(v.usage) };
}

/**
 * The helper's catalog frame, strict and total: never throws, and a non-object gives null. Apps follow the report
 * rules (the id shape, unique ids, label 40, unknown icons become 'app') and stop at 400. `defaults` keeps the
 * string ids that are in the catalog, in order, without duplicates, at most 12.
 */
export function parseHelperCatalog(v: unknown): HelperCatalog | null {
  try { return parseCatalog(v); } catch { return null; }
}

function parseCatalog(v: unknown): HelperCatalog | null {
  if (!isObject(v)) return null;
  const apps: DeskAppDTO[] = [];
  const ids = new Set<string>();
  const rows = Array.isArray(v.apps) ? v.apps : [];
  for (let i = 0; i < rows.length && apps.length < DESK_CATALOG_MAX; i++) {
    const a = parseApp(rows[i]);
    if (a && !ids.has(a.id)) { ids.add(a.id); apps.push(a); }
  }
  const defaults: string[] = [];
  const rawDefaults = Array.isArray(v.defaults) ? v.defaults : [];
  for (let i = 0; i < rawDefaults.length && defaults.length < DESK_DOCK_MAX; i++) {
    const id = rawDefaults[i];
    if (typeof id === 'string' && ids.has(id) && !defaults.includes(id)) defaults.push(id);
  }
  return { apps, defaults };
}

/** Strict standard base64 (padded, no whitespace) to bytes, or null. */
function decodeBase64(s: string): Uint8Array | null {
  if (s.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(s)) return null;
  const pad = s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((s.length / 4) * 3 - pad);
  let o = 0;
  for (let i = 0; i < s.length; i += 4) {
    const n = (B64.indexOf(s[i]) << 18) | (B64.indexOf(s[i + 1]) << 12)
      | ((s[i + 2] === '=' ? 0 : B64.indexOf(s[i + 2])) << 6) | (s[i + 3] === '=' ? 0 : B64.indexOf(s[i + 3]));
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

/**
 * The helper's icon frame, strict and total: never throws. The id must have the app id shape, the hash 12 lower hex
 * characters, and png standard base64 that decodes to a PNG (by its signature) of at most 46 KB; anything else
 * gives null. The hash is only the helper's claim: the server recomputes it from the bytes.
 */
export function parseHelperIcon(v: unknown): HelperIcon | null {
  try { return parseIcon(v); } catch { return null; }
}

function parseIcon(v: unknown): HelperIcon | null {
  if (!isObject(v)) return null;
  const { id, hash, png } = v;
  if (typeof id !== 'string' || !DESK_APP_ID.test(id)) return null;
  if (typeof hash !== 'string' || !DESK_ICON_HASH.test(hash)) return null;
  // Checked before decoding: 46 KB is at most 62,808 base64 characters.
  if (typeof png !== 'string' || png.length > Math.ceil(DESK_ICON_MAX_BYTES / 3) * 4) return null;
  const bytes = decodeBase64(png);
  if (!bytes || bytes.length > DESK_ICON_MAX_BYTES || bytes.length < PNG_SIGNATURE.length) return null;
  if (!PNG_SIGNATURE.every((b, i) => bytes[i] === b)) return null;
  return { id, hash, png: bytes };
}

// ------------------------------------------------------------ the Desk layout

/** The Desk's panels, in catalog order. The clock is always shown. */
export const DESK_CORE = ['clock', 'stats', 'usage', 'weather', 'sessions', 'today', 'music', 'apps'] as const;
export const DESK_PANELS = [
  ...DESK_CORE, 'graphs', 'procs', 'volume', 'deck', 'focus', 'agenda', 'month', 'forecast', 'notes', 'photos', 'github', 'news', 'jobs', 'screentime', 'world', 'countdown', 'habits', 'sounds',
] as const;
export type DeskPanelId = typeof DESK_PANELS[number];
/** The Desk grid: 12 columns, and a fixed number of rows sized to fit the screen, so Desk never scrolls. */
export const DESK_COLS = 12;
export const DESK_ROWS = 8;
/** A panel-to-rect map in grid units (x and w in columns, y and h in rows; fractions are allowed). */
export type DeskPlacement = Partial<Record<DeskPanelId, Rect>>;
/** One device's Desk layout. The sanitized form places every shown panel, inside the grid, with no overlaps. */
export interface DeskLayoutDTO { v: 1; panels: DeskPanelId[]; place: DeskPlacement }
/** GET /api/desk/layout/:id, and a 409's body: no layout means none is saved, so the default shows. */
export interface DeskLayoutReplyDTO { layout: DeskLayoutDTO | null; version: number }

/**
 * The ready-made Desk arrangements, at 12 x 8: no overlaps, no gaps. A preset places only the
 * panels it shows (the clock always); bottom, beside, command and overview show all the first eight (DESK_CORE).
 */
export const DESK_PRESET_NAMES = [
  'everyday', 'bottom', 'beside', 'command', 'focus', 'overview', 'glance', 'monitor', 'controls', 'study', 'planner', 'maker', 'morning', 'recap', 'frame',
] as const;
export type DeskPresetName = typeof DESK_PRESET_NAMES[number];
/** A screen has up to this many pages to swipe between. */
export const DESK_PAGES_MAX = 6;
/** What each page shows until it is changed. */
export const DESK_PAGE_PRESETS: readonly DeskPresetName[] = ['everyday', 'monitor', 'controls', 'planner', 'frame', 'study'];
export const DESK_PRESETS: Readonly<Record<DeskPresetName, Readonly<DeskPlacement>>> = Object.freeze({
  /** The default: no coding panels, so it is useful to anyone. */
  everyday: Object.freeze({
    clock: { x: 0, y: 0, w: 7, h: 2 },
    weather: { x: 0, y: 2, w: 7, h: 1 },
    today: { x: 7, y: 0, w: 5, h: 3 },
    stats: { x: 0, y: 3, w: 12, h: 1 },
    music: { x: 0, y: 4, w: 12, h: 3 },
    apps: { x: 0, y: 7, w: 12, h: 1 },
  }),
  /** Music along the bottom, above the apps, with the Claude Code panels. */
  bottom: Object.freeze({
    clock: { x: 0, y: 0, w: 5, h: 2 },
    weather: { x: 0, y: 2, w: 5, h: 1 },
    sessions: { x: 5, y: 0, w: 4, h: 3 },
    today: { x: 9, y: 0, w: 3, h: 3 },
    stats: { x: 0, y: 3, w: 9, h: 1 },
    usage: { x: 9, y: 3, w: 3, h: 1 },
    music: { x: 0, y: 4, w: 12, h: 3 },
    apps: { x: 0, y: 7, w: 12, h: 1 },
  }),
  /** Music beside the clock, on the right. */
  beside: Object.freeze({
    clock: { x: 0, y: 0, w: 7, h: 2 },
    weather: { x: 0, y: 2, w: 7, h: 1 },
    stats: { x: 0, y: 3, w: 7, h: 2 },
    today: { x: 0, y: 5, w: 4, h: 2 },
    usage: { x: 4, y: 5, w: 3, h: 2 },
    music: { x: 7, y: 0, w: 5, h: 4 },
    sessions: { x: 7, y: 4, w: 5, h: 3 },
    apps: { x: 0, y: 7, w: 12, h: 1 },
  }),
  /** Sessions in the middle, music and apps across the bottom. */
  command: Object.freeze({
    clock: { x: 0, y: 0, w: 4, h: 2 },
    today: { x: 0, y: 2, w: 4, h: 2 },
    sessions: { x: 4, y: 0, w: 5, h: 4 },
    weather: { x: 9, y: 0, w: 3, h: 2 },
    usage: { x: 9, y: 2, w: 3, h: 2 },
    stats: { x: 0, y: 4, w: 12, h: 1 },
    music: { x: 0, y: 5, w: 12, h: 2 },
    apps: { x: 0, y: 7, w: 12, h: 1 },
  }),
  /** A big clock and today, with music; no stats, usage or sessions. */
  focus: Object.freeze({
    clock: { x: 0, y: 0, w: 7, h: 4 },
    today: { x: 7, y: 0, w: 5, h: 4 },
    weather: { x: 0, y: 4, w: 7, h: 3 },
    music: { x: 7, y: 4, w: 5, h: 3 },
    apps: { x: 0, y: 7, w: 12, h: 1 },
  }),
  /** Every panel, with sessions and stats given room. */
  overview: Object.freeze({
    clock: { x: 0, y: 0, w: 3, h: 2 },
    weather: { x: 3, y: 0, w: 5, h: 2 },
    today: { x: 8, y: 0, w: 4, h: 2 },
    sessions: { x: 0, y: 2, w: 6, h: 3 },
    stats: { x: 6, y: 2, w: 6, h: 2 },
    usage: { x: 6, y: 4, w: 6, h: 1 },
    music: { x: 0, y: 5, w: 12, h: 2 },
    apps: { x: 0, y: 7, w: 12, h: 1 },
  }),
  /** A giant clock with the essentials under it. */
  glance: Object.freeze({
    clock: { x: 0, y: 0, w: 12, h: 4 },
    today: { x: 0, y: 4, w: 6, h: 2 },
    weather: { x: 6, y: 4, w: 6, h: 2 },
    music: { x: 0, y: 6, w: 8, h: 2 },
    sessions: { x: 8, y: 6, w: 4, h: 2 },
  }),
  /** The PC's health: graphs and what is using it. */
  monitor: Object.freeze({
    clock: { x: 0, y: 0, w: 4, h: 2 }, stats: { x: 4, y: 0, w: 8, h: 2 }, graphs: { x: 0, y: 2, w: 8, h: 4 }, procs: { x: 8, y: 2, w: 4, h: 4 },
    volume: { x: 0, y: 6, w: 5, h: 2 }, apps: { x: 5, y: 6, w: 7, h: 2 },
  }),
  /** Buttons, sliders and music. */
  controls: Object.freeze({
    clock: { x: 0, y: 0, w: 4, h: 2 }, volume: { x: 0, y: 2, w: 4, h: 3 }, deck: { x: 4, y: 0, w: 8, h: 5 }, music: { x: 0, y: 5, w: 12, h: 3 },
  }),
  study: Object.freeze({
    clock: { x: 0, y: 0, w: 5, h: 2 }, focus: { x: 0, y: 2, w: 5, h: 4 }, sounds: { x: 0, y: 6, w: 5, h: 2 }, agenda: { x: 5, y: 0, w: 4, h: 4 },
    today: { x: 9, y: 0, w: 3, h: 4 }, notes: { x: 5, y: 4, w: 7, h: 2 }, habits: { x: 5, y: 6, w: 7, h: 2 },
  }),
  planner: Object.freeze({
    clock: { x: 0, y: 0, w: 4, h: 2 }, month: { x: 0, y: 2, w: 4, h: 3 }, today: { x: 0, y: 5, w: 4, h: 3 }, agenda: { x: 4, y: 0, w: 4, h: 8 },
    forecast: { x: 8, y: 0, w: 4, h: 3 }, countdown: { x: 8, y: 3, w: 4, h: 2 }, notes: { x: 8, y: 5, w: 4, h: 3 },
  }),
  maker: Object.freeze({
    clock: { x: 0, y: 0, w: 4, h: 2 }, github: { x: 4, y: 0, w: 8, h: 2 }, sessions: { x: 0, y: 2, w: 4, h: 4 }, jobs: { x: 4, y: 2, w: 4, h: 4 },
    graphs: { x: 8, y: 2, w: 4, h: 4 }, usage: { x: 0, y: 6, w: 4, h: 2 }, music: { x: 4, y: 6, w: 8, h: 2 },
  }),
  morning: Object.freeze({
    clock: { x: 0, y: 0, w: 6, h: 3 }, forecast: { x: 6, y: 0, w: 6, h: 3 }, news: { x: 0, y: 3, w: 6, h: 5 }, agenda: { x: 6, y: 3, w: 3, h: 5 },
    world: { x: 9, y: 3, w: 3, h: 2 }, today: { x: 9, y: 5, w: 3, h: 3 },
  }),
  recap: Object.freeze({
    clock: { x: 0, y: 0, w: 4, h: 3 }, screentime: { x: 4, y: 0, w: 8, h: 3 }, habits: { x: 0, y: 3, w: 6, h: 3 }, countdown: { x: 6, y: 3, w: 6, h: 3 },
    sounds: { x: 0, y: 6, w: 4, h: 2 }, music: { x: 4, y: 6, w: 8, h: 2 },
  }),
  /** A photo frame with the time and the song. */
  frame: Object.freeze({
    photos: { x: 0, y: 0, w: 12, h: 6 }, clock: { x: 0, y: 6, w: 4, h: 2 }, music: { x: 4, y: 6, w: 8, h: 2 },
  }),
});

/** A preset as a layout: the panels it places, in DESK_PANELS order, fresh. */
export function deskPreset(name: DeskPresetName): DeskLayoutDTO {
  const place: DeskPlacement = {};
  const panels = DESK_PANELS.filter(id => DESK_PRESETS[name][id]);
  for (const id of panels) place[id] = { ...DESK_PRESETS[name][id]! };
  return { v: 1, panels, place };
}

/** A preset when the layout shows exactly that preset's panels, each at that preset's rect; else 'mine'. */
export function deskArrangementOf(layout: DeskLayoutDTO): DeskPresetName | 'mine' {
  for (const name of DESK_PRESET_NAMES) {
    const want = DESK_PRESETS[name];
    const ids = DESK_PANELS.filter(id => want[id]);
    if (layout.panels.length !== ids.length || !ids.every(id => layout.panels.includes(id))) continue;
    if (ids.every(id => {
      const a = layout.place[id], b = want[id]!;
      return a && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
    })) return name;
  }
  return 'mine';
}

/** Every panel's own spot, tried first when it is added. The first eight are the bottom preset and never overlap each other. */
export const DESK_DEFAULT_PLACE: Readonly<Record<DeskPanelId, Readonly<Rect>>> = {
  ...(DESK_PRESETS.bottom as Record<typeof DESK_CORE[number], Rect>),
  graphs: { x: 0, y: 2, w: 6, h: 3 }, procs: { x: 8, y: 2, w: 4, h: 3 }, volume: { x: 0, y: 6, w: 5, h: 2 }, deck: { x: 6, y: 2, w: 6, h: 3 }, focus: { x: 0, y: 2, w: 4, h: 3 },
  agenda: { x: 8, y: 0, w: 4, h: 3 }, month: { x: 0, y: 2, w: 4, h: 3 }, forecast: { x: 6, y: 0, w: 6, h: 3 }, notes: { x: 8, y: 5, w: 4, h: 3 }, photos: { x: 6, y: 2, w: 6, h: 4 },
  github: { x: 4, y: 0, w: 8, h: 2 }, news: { x: 0, y: 3, w: 6, h: 3 }, jobs: { x: 8, y: 2, w: 4, h: 2 }, screentime: { x: 0, y: 5, w: 6, h: 3 }, world: { x: 8, y: 6, w: 4, h: 2 },
  countdown: { x: 8, y: 3, w: 4, h: 2 }, habits: { x: 0, y: 6, w: 6, h: 2 }, sounds: { x: 0, y: 6, w: 5, h: 2 },
};

export function defaultDeskLayout(): DeskLayoutDTO {
  return deskPreset('everyday');
}

/** Float noise from the pixel round trip never counts as an overlap. */
const DESK_EPS = 1e-6;
const isDeskPanel = (v: unknown): v is DeskPanelId => typeof v === 'string' && (DESK_PANELS as readonly string[]).includes(v);
const clampNum = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const deskOverlap = (a: Rect, b: Rect) =>
  a.x < b.x + b.w - DESK_EPS && b.x < a.x + a.w - DESK_EPS && a.y < b.y + b.h - DESK_EPS && b.y < a.y + a.h - DESK_EPS;

/** A rect clamped into the grid (at least one cell, at most the whole grid), or null when it isn't four finite numbers. */
export function clampDeskRect(raw: unknown): Rect | null {
  if (!isObject(raw)) return null;
  const { x, y, w, h } = raw;
  if (!finite(x) || !finite(y) || !finite(w) || !finite(h)) return null;
  const cw = clampNum(w, 1, DESK_COLS);
  const ch = clampNum(h, 1, DESK_ROWS);
  return { x: clampNum(x, 0, DESK_COLS - cw), y: clampNum(y, 0, DESK_ROWS - ch), w: cw, h: ch };
}

/** The first free spot for a w x h panel, scanning whole rows top down, then whole columns left to right. */
function deskFreeSpot(taken: Rect[], w: number, h: number): Rect | null {
  for (let y = 0; y + h <= DESK_ROWS; y++) {
    for (let x = 0; x + w <= DESK_COLS; x++) {
      const r = { x, y, w, h };
      if (!taken.some(t => deskOverlap(r, t))) return r;
    }
  }
  return null;
}

/**
 * Places every panel on the grid with no overlaps. Rects are kept in order (`first` goes first, so a panel just
 * moved keeps its spot); a panel with no rect, or one that overlaps a kept panel, is re-packed: its default spot
 * when free, else the first free spot at its size, shrinking down to one cell (at each height every width is tried, widest first,
 * before the height drops by one). Null when a panel
 * can't fit at all. Rects are expected inside the grid (clampDeskRect). The result is in panel order.
 */
export function packDesk(panels: readonly DeskPanelId[], place: DeskPlacement, first?: DeskPanelId): DeskPlacement | null {
  const order = first && panels.includes(first) ? [first, ...panels.filter(id => id !== first)] : [...panels];
  const out: DeskPlacement = {};
  const taken: Rect[] = [];
  const repack: DeskPanelId[] = [];
  for (const id of order) {
    const r = place[id];
    if (r && !taken.some(t => deskOverlap(r, t))) { out[id] = { ...r }; taken.push(out[id]!); } else repack.push(id);
  }
  for (const id of repack) {
    const def = DESK_DEFAULT_PLACE[id];
    let r: Rect | null = taken.some(t => deskOverlap(def, t)) ? null : { ...def };
    const size = place[id] ?? def;
    for (let h = Math.ceil(size.h); !r && h >= 1; h--) {
      for (let w = Math.ceil(size.w); !r && w >= 1; w--) r = deskFreeSpot(taken, Math.min(w, size.w), Math.min(h, size.h));
    }
    if (!r) return null;
    out[id] = r;
    taken.push(r);
  }
  const ordered: DeskPlacement = {};
  for (const id of panels) ordered[id] = out[id];
  return ordered;
}

/**
 * Turns anything (a request body, a stored value, a cached copy) into a valid Desk layout; never throws. Unknown
 * and repeated panels are dropped and the clock is always added; a missing `panels` means the first eight. Rects are
 * clamped into the grid and overlaps are re-packed (packDesk); with no room, every panel is placed afresh from its
 * default spot, and the last ones that still don't fit are left out. Rects of panels not shown are dropped.
 */
export function sanitizeDeskLayout(raw: unknown): DeskLayoutDTO {
  try { return sanitizeDesk(raw); } catch { return defaultDeskLayout(); } // hostile getters or proxies only
}

function sanitizeDesk(raw: unknown): DeskLayoutDTO {
  if (!isObject(raw)) return defaultDeskLayout();
  if (!Array.isArray(raw.panels) && !isObject(raw.place)) return defaultDeskLayout();
  let panels: DeskPanelId[] = [...DESK_CORE];
  if (Array.isArray(raw.panels)) {
    panels = raw.panels.filter((p, i, a): p is DeskPanelId => isDeskPanel(p) && a.indexOf(p) === i);
    if (!panels.includes('clock')) panels.unshift('clock');
  }
  const given: DeskPlacement = {};
  if (isObject(raw.place)) {
    for (const id of panels) {
      if (!Object.prototype.hasOwnProperty.call(raw.place, id)) continue;
      const r = clampDeskRect(raw.place[id]);
      if (r) given[id] = r;
    }
  }
  let place = packDesk(panels, given);
  while (!place) {
    place = packDesk(panels, {});
    if (!place) panels = panels.filter((id, i) => id === 'clock' || i !== panels.findLastIndex(p => p !== 'clock'));
  }
  return { v: 1, panels, place };
}
