// Types for desk-helper.mjs, so the TypeScript tests can import the plain-JS helper.
type Icon = 'claude' | 'code' | 'terminal' | 'globe' | 'folder' | 'music' | 'app';
type SessionState = 'idle' | 'working' | 'approve' | 'done';

export const DEFAULT_SERVER_URL: string;
export const HOOK_PORT: number;
/** The Spicetify add-on's local socket port (8797). */
export const SPICETIFY_PORT: number;
/** The Origin the Spotify app's page sends; confirm it live. */
export const SPOTIFY_ORIGIN: string;
export const HOOK_MAX_BYTES: number;
export const LHM_URL: string;
export const NO_TOKEN_MESSAGE: string;
export const REPORT_EVERY_MS: number;
export const SLOW_EVERY_MS: number;
export const APP_ID: RegExp;
export const ICONS: readonly Icon[];
export const PS_STATS: string;
export const MAX_CATALOG: number;
export const CATALOG_MAX_BYTES: number;
export const START_APPS_EVERY_MS: number;
export const USAGE_WRITE_EVERY_MS: number;

/** One entry of data/desk-apps.json. Only id, label and icon ever leave the laptop. */
export interface DeskAppEntry { id: string; label: string; icon: Icon; command: string; args: string[] }
export interface StartApp { name: string; appId: string }
export interface HelperSession {
  id: string; label: string; state: SessionState; doing: string; updatedAt: string;
  /** The last PostToolUse doing; kept inside the helper, never reported. */
  task?: string;
  /** Claude Code's process id, from the hook; kept inside the helper for the liveness probe, never reported. */
  pid?: number;
}
export interface LaunchResult { ok: boolean; error?: string }
/** One catalog entry, which is also its launch table row. start: from the Start menu (else from the file). */
export interface CatalogEntry extends DeskAppEntry { start: boolean }
/** The catalog frame's payload: never a command or args. defaults are the file's ids, in order. */
export interface PublicCatalog { apps: { id: string; label: string; icon: Icon }[]; defaults: string[] }
/** One usage window: pct 0-100, resetsAt in epoch seconds. */
export interface UsageWindow { pct: number; resetsAt: number }
export interface HelperUsage { fiveHour: UsageWindow | null; sevenDay: UsageWindow | null; at: string }

export function readEnvVar(envText: string, name: string): string | null;
export function readEnvToken(envText: string): string | null;

export function parseStartApps(text: unknown): StartApp[];
export function explorerPath(env: Record<string, string | undefined> | null | undefined): string;
export function resolveDefaults(
  env: Record<string, string | undefined>,
  /** lstatSync succeeds for a path that is there, including an App Execution Alias. */
  fs: { lstatSync(p: string): unknown },
  startApps: StartApp[] | null | undefined,
): DeskAppEntry[];
export function loadApps(
  fs: typeof import('node:fs'),
  file: string,
  resolveDefaults: () => unknown[],
  log?: (line: string) => void,
  opts?: { create?: true },
): DeskAppEntry[];
export function loadApps(
  fs: typeof import('node:fs'),
  file: string,
  resolveDefaults: () => unknown[],
  log: ((line: string) => void) | undefined,
  /** create false: a missing file gives null and resolveDefaults never runs. */
  opts: { create: false },
): DeskAppEntry[] | null;

export function startAppIcon(name: string): Icon;
export function startAppId(name: string, appId: string): string;
export function buildCatalog(
  fileEntries: DeskAppEntry[],
  startApps: StartApp[] | null | undefined,
  /** SystemRoot gives the absolute explorer.exe path for Start apps. */
  env?: Record<string, string | undefined>,
): CatalogEntry[];
export function publicCatalog(catalog: CatalogEntry[]): PublicCatalog;
export function fitCatalog(catalog: CatalogEntry[], maxBytes?: number): CatalogEntry[];

export const ICON_MAX_BYTES: number;
/** The icon frame's own cap: above the biggest 46 KB icon frame, below the server's 64 KB. */
export const ICON_FRAME_MAX_BYTES: number;
export const ICON_FRAME_GAP_MS: number;
export const ICON_TIMEOUT_MS: number;
export const ICON_PX: number;
/** The constant extraction script; ids and targets reach it only through the job file. */
export const ICON_SCRIPT: string;
/** The PowerShell arguments, the script UTF-16LE base64 encoded. */
export const ICON_ARGS: readonly string[];
/** SHA-1 of the bytes, first 12 hex characters. */
export function iconHash(bytes: Uint8Array): string;
export function isPng(bytes: Uint8Array | null | undefined): boolean;
/** `{ id: { target, hash } }`; hash null: tried with that target, no usable icon. */
export type IconIndex = Record<string, { target: string; hash: string | null }>;
export function iconTarget(entry: unknown, startApps?: StartApp[] | null): string | null;
export function loadIconIndex(fs: typeof import('node:fs'), file: string): IconIndex;
export function saveIconIndex(fs: typeof import('node:fs'), file: string, index: IconIndex): boolean;
export function planIconJobs(
  catalog: unknown[], index: IconIndex, hasFile: (id: string) => boolean, startApps?: StartApp[] | null,
): { id: string; target: string }[];
export function extractIcons(
  jobs: { id: string; target: string }[],
  deps: {
    fs: typeof import('node:fs');
    execFile: (...args: any[]) => unknown;
    dir: string;
    env?: Record<string, string | undefined>;
    timeoutMs?: number;
    /** Gets the running PowerShell process (execFile's return value), so it can be killed on stop. */
    onChild?: (child: { kill(): unknown }) => void;
  },
): Promise<{ ok: true; icons: Record<string, string | null> } | { ok: false; reason: string }>;

export function parseUsage(body: unknown): { fiveHour: UsageWindow | null; sevenDay: UsageWindow | null } | null;
export function loadUsage(fs: typeof import('node:fs'), file: string): HelperUsage | null;
export function saveUsage(fs: typeof import('node:fs'), file: string, usage: HelperUsage): boolean;

export interface ChildLike {
  unref(): unknown;
  on?(event: 'error' | 'spawn', listener: (err?: Error) => void): unknown;
}
/** The helper's own variables dropped (TABLETDOCK_PARENT_PID, TABLETDOCK_TOKEN), matched without case. */
export function appEnv(env: Record<string, string | undefined> | null | undefined): Record<string, string | undefined>;
export const LAUNCH_WAIT_MS: number;
export function launchApp(
  entries: DeskAppEntry[],
  id: unknown,
  spawn: (cmd: string, args: string[], opts: Record<string, unknown>) => ChildLike,
  onError?: (entry: DeskAppEntry, err: Error) => void,
  /** The environment for the app (default process.env), passed on through appEnv. */
  env?: Record<string, string | undefined>,
  /** Only setTimeout and clearTimeout are used (the LAUNCH_WAIT_MS cap). */
  timers?: Pick<HelperTimers, 'setTimeout' | 'clearTimeout'>,
): Promise<LaunchResult>;

interface CpuLike { times: { user: number; nice: number; sys: number; idle: number; irq: number } }
export function cpuPct(prev: CpuLike[] | null | undefined, next: CpuLike[] | null | undefined): number | null;
export function memStats(os: { totalmem(): number; freemem(): number }): { memUsedGb: number; memTotalGb: number };
export function diskStats(
  fs: { statfsSync(p: string): { bsize: number; blocks: number; bavail: number } },
  drive: string,
): { diskFreeGb: number | null; diskTotalGb: number | null };
/** netDownBps and netUpBps: whole bytes per second, summed over the adapters. */
export function parsePsStats(json: unknown): {
  batteryPct: number | null; charging: boolean | null; netDownBps: number | null; netUpBps: number | null;
};
export function parseLhmTemp(tree: unknown): number | null;
export function fetchLhmTemp(fetchFn: (url: string, init?: RequestInit) => Promise<any>): Promise<number | null>;

export function labelFor(cwd: string, title?: string): string;
export function applyHookEvent(sessions: Map<string, HelperSession>, evt: unknown, now: number): boolean;
export const PID_CHECK_EVERY_MS: number;
/** Drops rows whose pid is gone (ESRCH from kill(pid, 0)); EPERM is alive; rows without a pid stay. */
export function dropGoneSessions(
  sessions: Map<string, HelperSession>,
  kill: (pid: number, signal?: number | string) => unknown,
): boolean;
export function pruneSessions(sessions: Map<string, HelperSession>, now: number): void;
export function buildReport(
  stats: Record<string, number | boolean | null> | null | undefined,
  sessions: Map<string, HelperSession>,
  usage: HelperUsage | null | undefined,
): {
  stats: {
    cpuPct: number | null; memUsedGb: number | null; memTotalGb: number | null;
    diskFreeGb: number | null; diskTotalGb: number | null; netDownBps: number | null; netUpBps: number | null;
    batteryPct: number | null; charging: boolean | null; cpuTempC: number | null;
  };
  sessions: HelperSession[];
  usage: HelperUsage | null;
};

export function createHookServer(
  http: typeof import('node:http'),
  onEvent: (evt: Record<string, unknown>) => void,
  /** POST /usage bodies; without it /usage is 404. */
  onUsage?: (body: Record<string, unknown>) => void,
): import('node:http').Server;

export function backoffMs(attempt: number): number;

export interface HelperTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
  now(): number;
}
export const REAL_TIMERS: HelperTimers;

export interface ConnectOptions {
  url: string;
  token: string;
  WebSocket: new (url: string) => {
    readyState: number;
    send(data: string): void;
    close(): void;
    addEventListener(type: string, listener: (evt: any) => void): void;
  };
  timers: HelperTimers;
  log: (line: string) => void;
  getReport: () => unknown;
  /** The catalog payload, sent after the first report of each connection and again when its JSON changes. */
  getCatalog?: () => PublicCatalog | null;
  /** The helper's icons, `{ id: hash }`, offered after the server's icons-have. */
  getIcons?: () => Record<string, string>;
  /** One icon's PNG as base64, or null. */
  readIcon?: (id: string) => string | null;
  onLaunch: (id: string) => LaunchResult | Promise<LaunchResult>;
  /** The music Desk shows now (pickMusic) and the add-on state, carried in the music frame as `addon`. */
  getMusic?: () => {
    music: import('../shared').MusicDTO | null;
    lists: import('../shared').MusicListsDTO | null;
    addon: import('../shared').MusicAddon;
  };
  /** A cover's JPEG bytes by its 12-hex id, or null. */
  getMusicArt?: (hash: string) => { bytes: Buffer; mime: string } | null;
  /** Runs a command from the server's music-cmd (unchecked: the sources check it); true only when it worked. */
  onMusicCommand?: (command: unknown) => boolean | Promise<boolean>;
  /** The server's { type: 'music-recent' }: its checked track and episode uris (oldest first, at most 50). */
  onMusicRecent?: (uris: string[]) => void;
  /** Answers { type: 'music-fix', requestId } with music-fixed; none answers ok: false. */
  onMusicFix?: () => Promise<{ ok: boolean }>;
}
export function connectLoop(opts: ConnectOptions): { stop(): void; nudge(): void; iconsChanged(): void; musicChanged(): void };
/** A position more than this far off the last frame's prediction is a seek, and sends a music frame. */
export const MUSIC_SEEK_SLACK_MS: number;
/** How long the server waits for a music command's answer (a track or other command, and a playlist). */
export const SERVER_MUSIC_CMD_TIMEOUT_MS: number;
export const SERVER_MUSIC_PLAYLIST_TIMEOUT_MS: number;
export const STALE_MARGIN_MS: number;
/** Whether next is worth a music frame after prev. */
export function musicMoved(
  prev: import('../shared').MusicDTO | null | undefined,
  next: import('../shared').MusicDTO | null,
): boolean;

export interface HelperDeps {
  root: string;
  env?: Record<string, string | undefined>;
  platform: string;
  fs: typeof import('node:fs');
  os: { cpus(): CpuLike[]; totalmem(): number; freemem(): number };
  http: typeof import('node:http');
  hookPort?: number;
  /** PowerShell for the stats, Get-StartApps and the icon extraction, all async. */
  execFile: (...args: any[]) => unknown;
  spawn: (cmd: string, args: string[], opts: Record<string, unknown>) => ChildLike;
  fetch: (url: string, init?: RequestInit) => Promise<any>;
  WebSocket: ConnectOptions['WebSocket'];
  /** The ws package's WebSocketServer, for the Spotify add-on; without it the add-on stays off. */
  WebSocketServer?: unknown;
  /** Default SPICETIFY_PORT; 0 in tests. */
  spicetifyPort?: number;
  timers: HelperTimers;
  log: (line: string) => void;
  /** process.kill, for the supervisor watchdog and the session pid probe (signal 0 only). */
  kill?: (pid: number, signal?: number | string) => unknown;
  /** process.exit, called with 0 once the supervisor is gone. */
  exit?: (code: number) => void;
}
export const SUPERVISOR_WATCH_MS: number;
/** TABLETDOCK_PARENT_PID as a positive integer, else null. */
export function supervisorPid(env: Record<string, string | undefined> | undefined): number | null;
/** True only on ESRCH; EPERM counts as alive. */
export function processGone(kill: (pid: number, signal?: number | string) => unknown, pid: number): boolean;
/** The host of a plain ws:// URL that isn't loopback, else null. */
export function insecureRemoteHost(url: string): string | null;
export function startHelper(deps: HelperDeps): Promise<{ stop(): Promise<void> } | null>;

/** The Windows media session reader. */
export const MEDIA_SCRIPT: string;
/** powershell.exe arguments: -NoProfile -NonInteractive -ExecutionPolicy Bypass -File MEDIA_SCRIPT. */
export const MEDIA_ARGS: readonly string[];
export const MEDIA_COMMAND_TIMEOUT_MS: number;
/** A timed-out command's late done line is skipped for this long; after that it counts as lost. */
export const MEDIA_OWED_MS: number;
/** 2, 4, 8 s, then 60 s. */
export function mediaBackoffMs(attempt: number): number;
export interface MediaChildLike {
  stdout?: { setEncoding?(enc: string): unknown; on(event: 'data', listener: (chunk: string | Buffer) => void): unknown } | null;
  stdin?: { writable?: boolean; write(data: string): unknown; on?(event: 'error', listener: (err: Error) => void): unknown } | null;
  on?(event: 'error' | 'exit', listener: (...args: any[]) => void): unknown;
  kill(): unknown;
}
export interface WindowsMedia {
  start(): void;
  stop(): void;
  /** MusicDTO shape (source 'windows'), or null when there's no Spotify session. */
  latest(): import('../shared').MusicDTO | null;
  /** The current track's cover; hash is its 12-hex id. */
  art(): { hash: string; bytes: Buffer; mime: 'image/jpeg' } | null;
  /** Resolves true only when the script answered done: true; playUri and bad commands resolve false unsent. */
  command(c: import('../shared').MusicCommand): Promise<boolean>;
  onChange(fn: () => void): void;
}
/** Whether a media session's app id is Spotify: Spotify.exe, a path ending in \Spotify.exe, or SpotifyAB.SpotifyMusic_<id>!Spotify (any case). */
export function isSpotifyApp(app: unknown): boolean;
export function createWindowsMedia(deps: {
  spawn: (cmd: string, args: string[], opts: Record<string, unknown>) => MediaChildLike;
  timers: HelperTimers;
  say: (msg: string) => void;
  /** Default process.platform; off win32 nothing is ever spawned. */
  platform?: string;
  /** The child's environment (default process.env), passed through appEnv. */
  env?: Record<string, string | undefined>;
}): WindowsMedia;

/** The Spicetify add-on bridge and add-on detection. */
export const SPICETIFY_PATH: string;
export const SPICETIFY_HELLO_MS: number;
export const SPICETIFY_FRAME_MAX_BYTES: number;
export const SPICETIFY_FRESH_MS: number;
export const SPICETIFY_COMMAND_TIMEOUT_MS: number;
export const SPICETIFY_PLAYLIST_TIMEOUT_MS: number;
/** How many track uris the add-on reported playing stay playable by playUri (Recently played rows). */
export const SPICETIFY_SEEN_MAX: number;
export const ADDON_MISSING_MS: number;
export const SPOTIFY_CHECK_EVERY_MS: number;
/** The add-on's token (32 hex) from the file, or a new one written atomically; null when it can't be written. */
export function ensureSpicetifyToken(fs: Pick<typeof import('node:fs'), 'readFileSync' | 'writeFileSync' | 'renameSync' | 'mkdirSync' | 'rmSync'>, file: string, random?: () => string): string | null;
export interface SpicetifyBridge {
  start(): Promise<void>;
  stop(): Promise<void>;
  /** The listening port, or null before start. */
  port(): number | null;
  /** True while a socket that said a good hello is up. */
  connected(): boolean;
  /** Now while connected, else when the last hello'd socket closed; null if none ever did. */
  lastUp(): number | null;
  /** MusicDTO (source 'spicetify', `at` when the helper got it); art only when the helper holds that cover. */
  latest(): import('../shared').MusicDTO | null;
  /** The add-on's last lists (recent always empty), art only when held. */
  lists(): import('../shared').MusicListsDTO | null;
  art(hash: string): { bytes: Buffer; mime: 'image/jpeg' } | null;
  /** True only when the add-on answered done ok; a playUri not in its last lists nor its last 50 played tracks resolves false unsent. */
  command(c: import('../shared').MusicCommand): Promise<boolean>;
  onChange(fn: () => void): void;
}
export function createSpicetifyBridge(deps: {
  http: typeof import('node:http');
  WebSocketServer: unknown;
  token: string;
  timers: HelperTimers;
  say: (msg: string) => void;
  port?: number;
}): SpicetifyBridge;
export function pickMusic(
  spicetify: Pick<SpicetifyBridge, 'connected' | 'latest' | 'lists'> | null,
  windows: Pick<WindowsMedia, 'latest'> | null,
  now: number,
): { music: import('../shared').MusicDTO | null; lists: import('../shared').MusicListsDTO | null };
export interface AddonWatch {
  start(): void;
  stop(): void;
  addonState(now: number): import('../shared').MusicAddon;
  onChange(fn: (state: import('../shared').MusicAddon) => void): void;
  /** Re-check now (for example after the bridge connects), calling onChange listeners on a change. */
  update(): void;
}
export function createAddonWatch(deps: {
  bridge: Pick<SpicetifyBridge, 'connected'>;
  windows: { latest(): { app: string } | null } | null;
  execFile: (...args: any[]) => unknown;
  timers: HelperTimers;
  /** Default process.platform; tasklist runs on win32 only. */
  platform?: string;
}): AddonWatch;
/** spicetify(.exe) on PATH (absolute entries only), then %LOCALAPPDATA%\spicetify on Windows; null when absent. */
export function resolveSpicetify(env: Record<string, string | undefined>, fs: { statSync(p: string): { isFile(): boolean } }, platform: string): string | null;
/** spicetify backup apply is killed after this long. */
export const SPICETIFY_FIX_TIMEOUT_MS: number;
/** The Fix button: `spicetify backup apply` with fixed arguments, no shell, one run at a time. */
export function createSpicetifyFix(deps: {
  execFile: (...args: any[]) => unknown;
  /** Called once, at creation: the spicetify path, or null (every run then answers ok: false). */
  resolveSpicetify: () => string | null;
  timers: { setTimeout(fn: () => void, ms: number): unknown; clearTimeout(h: unknown): void };
  say?: (line: string) => void;
}): { run(): Promise<{ ok: boolean }> };
