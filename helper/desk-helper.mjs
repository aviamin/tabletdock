// TabletDock helper: a small plain-Node process on the PC. It collects stats, keeps the
// Claude Code session list (fed by the hook script on 127.0.0.1:8917), keeps the Claude usage the status line
// script posts there, builds the app catalog (data/desk-apps.json plus the Start menu), opens apps from that
// catalog only, and connects out to the TabletDock server over one WebSocket.
// Run with bare node: `node helper/desk-helper.mjs`. The pieces are exported for tests; main() runs only
// when this file is run directly. Logging goes to stdout and stderr (the supervisor appends it to data/helper.log).
// The token is read from .env and sent only in the hello frame: it is never passed to the log function.
import path from 'node:path';
import nodeOs from 'node:os';
import nodeFs from 'node:fs';
import nodeHttp from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { spawn as nodeSpawn, execFile as nodeExecFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const DEFAULT_SERVER_URL = 'ws://127.0.0.1:8916/helper/ws';
export const HOOK_PORT = 8917;
/** The Spicetify add-on's local socket: ws://127.0.0.1:8918/spicetify. */
export const SPICETIFY_PORT = 8918;
/** The Origin the Spotify app's page sends on the add-on's WebSocket upgrade. Confirm it live. */
export const SPOTIFY_ORIGIN = 'https://xpui.app.spotify.com';
export const HOOK_MAX_BYTES = 16 * 1024;
export const LHM_URL = 'http://127.0.0.1:8085/data.json';
export const NO_TOKEN_MESSAGE = 'Desk helper off: no TABLETDOCK_TOKEN in .env';
export const REPORT_EVERY_MS = 5000;
export const SLOW_EVERY_MS = 30_000;
export const SUPERVISOR_WATCH_MS = 5000;
/** A connection that stays up this long counts as healthy, so the next drop starts the backoff over. */
const HEALTHY_MS = 10_000;
/** The hook can push a report sooner than the 5 s tick, but not more than once per this long. */
const NUDGE_MIN_MS = 1000;
const MAX_FRAME_BYTES = 60 * 1024;

export const APP_ID = /^[a-z0-9-]{1,32}$/;
export const ICONS = ['claude', 'code', 'terminal', 'globe', 'folder', 'music', 'app'];
const MAX_APPS = 12;
const MAX_LABEL = 40;
const MAX_DOING = 120;
const MAX_SESSION_ID = 128;
const MAX_SESSIONS = 32;
const SESSION_IDLE_MS = 6 * 3600_000;
const SESSION_DONE_MS = 12 * 3600_000;
const GB = 1024 ** 3;
const MB = 1024 ** 2;

const NOT_LISTED = 'Not on the PC list';
const COULD_NOT_OPEN = "The PC couldn't open it";
const SCRIPT_REFUSED = "A .cmd or .bat can't be opened from Desk";

const isObject = v => typeof v === 'object' && v !== null && !Array.isArray(v);
const isPid = v => Number.isSafeInteger(v) && v > 0;
const round1 = n => Math.round(n * 10) / 10;
const finite = v => typeof v === 'number' && Number.isFinite(v);
/** Node refuses to spawn these with shell: false (EINVAL), and a shell is never used. */
const isScript = cmd => /\.(cmd|bat)$/i.test(cmd.trim());

// ------------------------------------------------------------ .env

/** One variable from .env text (the last assignment wins), or null when it is missing or blank. */
export function readEnvVar(envText, name) {
  let found = null;
  for (const raw of String(envText ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    if (line.slice(0, eq).trim().replace(/^export\s+/, '') !== name) continue;
    let value = line.slice(eq + 1).trim();
    if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.at(-1) === value[0]) value = value.slice(1, -1);
    found = value || null;
  }
  return found;
}

/** TABLETDOCK_TOKEN from .env text, or null. */
export function readEnvToken(envText) {
  return readEnvVar(envText, 'TABLETDOCK_TOKEN');
}

// ------------------------------------------------------------ apps

/**
 * An AppID that is never used: blank, over 512 characters, or holding a control character or a `"` (it becomes
 * one shell:AppsFolder\<AppID> argument, and a quote has no place in one).
 */
const badAppId = id => !id.trim() || id.length > 512 || /[\u0000-\u001f\u007f"]/.test(id);

/** Parsed `Get-StartApps | ConvertTo-Json` output: one object for a single app, an array otherwise. Never throws. */
export function parseStartApps(text) {
  let v;
  try { v = JSON.parse(String(text ?? '').replace(/^\uFEFF/, '')); } catch { return []; }
  const rows = Array.isArray(v) ? v : [v];
  const out = [];
  for (const r of rows) {
    if (!isObject(r) || typeof r.Name !== 'string' || typeof r.AppID !== 'string') continue;
    if (badAppId(r.AppID)) continue;
    out.push({ name: r.Name, appId: r.AppID.trim() });
  }
  return out;
}

/**
 * The absolute explorer.exe path, so a stray explorer.exe in the working folder can never run instead. A SystemRoot
 * that is missing or not an absolute path falls back to C:\Windows.
 */
export function explorerPath(env) {
  const root = typeof env?.SystemRoot === 'string' && path.win32.isAbsolute(env.SystemRoot) ? env.SystemRoot : 'C:\\Windows';
  return path.win32.join(root, 'explorer.exe');
}

/**
 * The first-run app list, resolved to real .exe paths. An app that isn't found is left out, never written
 * broken. startApps is parseStartApps output (packaged apps open through explorer.exe shell:AppsFolder\<AUMID>).
 */
export function resolveDefaults(env, fs, startApps) {
  const apps = Array.isArray(startApps) ? startApps : [];
  // Absolute paths only, so a stray explorer.exe or wt.exe in the working folder can never run instead.
  const explorer = explorerPath(env);
  // lstat, not existsSync or stat: wt.exe in WindowsApps is an App Execution Alias (a reparse point), where
  // existsSync says false and statSync throws EACCES, but lstatSync succeeds.
  const exists = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };
  const packaged = (name) => {
    const hit = apps.find(a => a && typeof a.name === 'string' && a.name.trim().toLowerCase() === name.toLowerCase());
    return hit ? [explorer, [`shell:AppsFolder\\${hit.appId}`]] : null;
  };
  const out = [];
  const claude = packaged('Claude');
  if (claude) out.push({ id: 'claude', label: 'Claude', icon: 'claude', command: claude[0], args: claude[1] });
  if (env?.LOCALAPPDATA) {
    const codeExe = path.win32.join(env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code', 'Code.exe');
    if (exists(codeExe)) out.push({ id: 'vscode', label: 'VS Code', icon: 'code', command: codeExe, args: [] });
  }
  if (env?.LOCALAPPDATA) {
    const wtExe = path.win32.join(env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'wt.exe');
    if (exists(wtExe)) out.push({ id: 'terminal', label: 'Terminal', icon: 'terminal', command: wtExe, args: [] });
  }
  out.push({ id: 'browser', label: 'Browser', icon: 'globe', command: explorer, args: ['https://www.google.com'] });
  out.push({ id: 'files', label: 'Files', icon: 'folder', command: explorer, args: [] });
  const spotify = packaged('Spotify');
  if (spotify) out.push({ id: 'spotify', label: 'Spotify', icon: 'music', command: spotify[0], args: spotify[1] });
  return out;
}

/** Valid entries only: id shape, unique ids, a label, a command that isn't .cmd/.bat, string args; at most 12. */
function validateApps(rows, log) {
  const out = [];
  const seen = new Set();
  let dropped = 0;
  for (const r of rows) {
    if (out.length >= MAX_APPS) { dropped++; continue; }
    const ok = isObject(r)
      && typeof r.id === 'string' && APP_ID.test(r.id) && !seen.has(r.id)
      && typeof r.label === 'string' && r.label.trim()
      && typeof r.command === 'string' && r.command.trim() && !isScript(r.command)
      && (r.args === undefined || (Array.isArray(r.args) && r.args.every(a => typeof a === 'string')));
    if (!ok) { dropped++; continue; }
    seen.add(r.id);
    out.push({
      id: r.id,
      label: r.label.trim().slice(0, MAX_LABEL),
      icon: ICONS.includes(r.icon) ? r.icon : 'app',
      command: r.command.trim(),
      args: r.args ? [...r.args] : [],
    });
  }
  if (dropped) log?.(`desk-apps.json: dropped ${dropped} entr${dropped === 1 ? 'y' : 'ies'} that were not valid`);
  return out;
}

/**
 * The app list from data/desk-apps.json. When the file is missing, resolveDefaults() gives the first-run list,
 * which is written there. A file that isn't a JSON array gives no apps and is left alone for the user to fix.
 * With { create: false } a missing file gives null (keep the list you have) and resolveDefaults never runs.
 */
export function loadApps(fs, file, resolveDefaults, log, { create = true } = {}) {
  if (!fs.existsSync(file)) {
    if (!create) return null;
    let defaults = [];
    try { defaults = resolveDefaults(); } catch (err) { log?.(`could not resolve the default apps: ${err?.message ?? err}`); }
    const apps = validateApps(Array.isArray(defaults) ? defaults : [], log);
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `${JSON.stringify(apps, null, 2)}\n`);
      log?.(`wrote the default app list (${apps.length} apps) to desk-apps.json`);
    } catch (err) {
      log?.(`could not write desk-apps.json: ${err?.message ?? err}`);
    }
    return apps;
  }
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch {
    log?.('desk-apps.json is not valid JSON; no apps until it is fixed');
    return [];
  }
  if (!Array.isArray(raw)) {
    log?.('desk-apps.json must be a JSON array of apps; no apps until it is fixed');
    return [];
  }
  return validateApps(raw, log);
}

// ------------------------------------------------------------ the catalog

/** The catalog holds at most this many entries, the file's first. */
export const MAX_CATALOG = 400;
/** A whole catalog frame stays within the server's MAX_FRAME_BYTES; the Start-menu tail is trimmed to fit. */
export const CATALOG_MAX_BYTES = 64 * 1024;
/** Get-StartApps runs on start and then this often. */
export const START_APPS_EVERY_MS = 10 * 60_000;
const START_SLUG_MAX = 23;
/** Start-menu entries that are not apps to open from a dock. */
const START_NAME_SKIP = /uninstall|readme|help|documentation|release notes|website/i;
/** A URL or URI as the AppID (http:, https:, ms-settings:, steam: and the like); two letters at least, so C: is a path. */
const START_URI = /^[a-z][a-z0-9+.-]+:/i;
/** A few well-known Start-menu labels get an icon token; anything else is 'app'. */
const START_ICONS = [
  [/^claude$/i, 'claude'],
  [/^visual studio code\b|^vs ?code\b/i, 'code'],
  [/terminal|powershell|command prompt/i, 'terminal'],
  [/^file explorer$/i, 'folder'],
  [/chrome|edge|firefox|brave|opera|vivaldi/i, 'globe'],
  [/spotify|music|media player/i, 'music'],
];

/** The icon token for a Start-menu label: from START_ICONS, else 'app'. */
export function startAppIcon(name) {
  const label = String(name ?? '');
  return START_ICONS.find(([re]) => re.test(label))?.[1] ?? 'app';
}

/**
 * A Start-menu app's id: a slug of the label (at most 23 characters), '-', then the first 8 hex characters
 * of the SHA-1 of the AppID. At most 32 characters, APP_ID-shaped, and the same on every run.
 */
export function startAppId(name, appId) {
  const slug = String(name ?? '').normalize('NFKD').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, START_SLUG_MAX).replace(/-+$/, '') || 'app';
  return `${slug}-${createHash('sha1').update(String(appId ?? ''), 'utf8').digest('hex').slice(0, 8)}`;
}

const cleanLabel = s => String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, MAX_LABEL).trim();

/**
 * The catalog, which is also the launch table: the file entries first (their own ids, commands and args), then
 * the Start-menu apps, each opened only as the absolute explorer.exe with the one arg shell:AppsFolder\<AppID>.
 * Start apps are dropped when the AppID is a URL, the name is an uninstaller or a help page, the id collides with
 * one already in, or the label matches one already in (the file wins). At most MAX_CATALOG entries.
 */
export function buildCatalog(fileEntries, startApps, env) {
  const out = [];
  const ids = new Set();
  const labels = new Set();
  for (const e of Array.isArray(fileEntries) ? fileEntries : []) {
    if (out.length >= MAX_CATALOG || ids.has(e.id)) continue;
    ids.add(e.id);
    labels.add(e.label.toLowerCase());
    out.push({ id: e.id, label: e.label, icon: e.icon, command: e.command, args: [...(e.args ?? [])], start: false });
  }
  const explorer = explorerPath(env);
  for (const a of Array.isArray(startApps) ? startApps : []) {
    if (out.length >= MAX_CATALOG) break;
    if (!isObject(a) || typeof a.name !== 'string' || typeof a.appId !== 'string') continue;
    const label = cleanLabel(a.name);
    // Checked again here: buildCatalog is exported, so its input may not have come through parseStartApps.
    if (!label || badAppId(a.appId) || START_URI.test(a.appId) || START_NAME_SKIP.test(label)) continue;
    const id = startAppId(label, a.appId);
    if (ids.has(id) || labels.has(label.toLowerCase())) continue;
    ids.add(id);
    labels.add(label.toLowerCase());
    out.push({ id, label, icon: startAppIcon(label), command: explorer, args: [`shell:AppsFolder\\${a.appId}`], start: true });
  }
  return out;
}

/** What leaves the PC: ids, labels and icons, plus the file's ids as the default dock. Never a command. */
export function publicCatalog(catalog) {
  return {
    apps: catalog.map(({ id, label, icon }) => ({ id, label, icon })),
    defaults: catalog.filter(e => !e.start).map(e => e.id),
  };
}

/** The catalog frame's size in bytes. */
const catalogFrameBytes = catalog => Buffer.byteLength(JSON.stringify({ type: 'catalog', catalog: publicCatalog(catalog) }), 'utf8');

/**
 * The catalog with Start-menu entries dropped from the tail until its frame fits in maxBytes. File entries are
 * always kept (at most 12 of them always fit).
 */
export function fitCatalog(catalog, maxBytes = CATALOG_MAX_BYTES) {
  let size = catalogFrameBytes(catalog);
  if (size <= maxBytes) return catalog;
  const out = [...catalog];
  while (size > maxBytes && out.length && out.at(-1).start) {
    const { id, label, icon } = out.pop();
    size -= Buffer.byteLength(JSON.stringify({ id, label, icon }), 'utf8') + 1; // the entry and its comma
  }
  // The arithmetic is exact except for the last comma; measure once more to be sure.
  while (out.length && out.at(-1).start && catalogFrameBytes(out) > maxBytes) out.pop();
  return out;
}

// ------------------------------------------------------------ app icons

/** A PNG is at most this many raw bytes; a bigger one is dropped and the app keeps its token. */
export const ICON_MAX_BYTES = 46 * 1024;
/**
 * An icon frame's own cap. A 46 KB PNG is 62,808 base64 characters, and the frame's JSON around it is at most 86
 * bytes (a 32-character id and a 12-character hash), so the biggest frame is 62,894 bytes: under this 64,512, which
 * is under the server's 65,536 (its MAX_FRAME_BYTES).
 */
export const ICON_FRAME_MAX_BYTES = 63 * 1024;
/** At most 10 icon frames a second: one every 100 ms. */
export const ICON_FRAME_GAP_MS = 100;
/** The one PowerShell call per refresh is cut off after this long. */
export const ICON_TIMEOUT_MS = 60_000;
/** The icon size asked for, in pixels. */
export const ICON_PX = 128;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const ICON_HASH = /^[0-9a-f]{12}$/;

/** An icon's hash: the first 12 hex characters of the SHA-1 of its PNG bytes. */
export const iconHash = bytes => createHash('sha1').update(bytes).digest('hex').slice(0, 12);

/** Bytes that start with the PNG signature. */
export const isPng = bytes => !!bytes && bytes.length >= 8 && PNG_SIGNATURE.every((b, i) => bytes[i] === b);

/** A usable icon: a PNG of at most ICON_MAX_BYTES. */
const goodIcon = bytes => isPng(bytes) && bytes.length <= ICON_MAX_BYTES;

const SHELL_APPS = /^shell:AppsFolder\\/i;

/**
 * What the shell reads an entry's icon from: `shell:AppsFolder\<AppID>` for a Start app or a packaged file entry
 * (explorer.exe with that one arg), else the command itself when it is an .exe other than explorer. An .exe that is
 * an App Execution Alias (in a WindowsApps folder, such as wt.exe) uses the Start app with the same label instead,
 * when there is one: the alias's own icon is a generic one. An entry that opens a URL, a folder, or plain explorer
 * gets no icon (null), so it keeps its token.
 */
export function iconTarget(entry, startApps) {
  if (!isObject(entry) || typeof entry.command !== 'string') return null;
  const args = Array.isArray(entry.args) ? entry.args : [];
  const cmd = entry.command.trim();
  if (/(^|[\\/])explorer\.exe$/i.test(cmd)) {
    return args.length === 1 && typeof args[0] === 'string' && SHELL_APPS.test(args[0]) && !badAppId(args[0]) ? args[0] : null;
  }
  if (!/\.exe$/i.test(cmd) || !path.win32.isAbsolute(cmd) || /[\u0000-\u001f\u007f"]/.test(cmd)) return null;
  // A UNC path (\\server\share\x.exe, or //server/...): reading its icon would reach out to that machine. No icon.
  if (/^[\\/]{2}/.test(cmd)) return null;
  if (ALIAS_EXE.test(cmd) && typeof entry.label === 'string') {
    const label = entry.label.trim().toLowerCase();
    const hit = (Array.isArray(startApps) ? startApps : []).find(a => isObject(a) && typeof a.name === 'string'
      && typeof a.appId === 'string' && !badAppId(a.appId) && !START_URI.test(a.appId) && cleanLabel(a.name).toLowerCase() === label);
    if (hit) return `shell:AppsFolder\\${hit.appId.trim()}`;
  }
  // The shell refuses a forward-slash path (C:/x/y.exe), so the target always uses backslashes.
  return path.win32.normalize(cmd);
}

/** An .exe in a WindowsApps folder: an App Execution Alias (iconTarget). */
const ALIAS_EXE = /[\\/]WindowsApps[\\/][^\\/]+\.exe$/i;

/**
 * data/desk-icons-local/index.json, `{ id: { target, hash } }` (hash null: tried, no usable icon). Never throws.
 * Entries with a null hash are dropped on load, so a failed icon is skipped only for the rest of this process and
 * each helper start tries it once more (PowerShell can run while the shell is not ready, at logon).
 */
export function loadIconIndex(fs, file) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return {}; }
  const out = {};
  if (!isObject(raw)) return out;
  for (const [id, v] of Object.entries(raw)) {
    if (!APP_ID.test(id) || !isObject(v) || typeof v.target !== 'string') continue;
    if (typeof v.hash !== 'string' || !ICON_HASH.test(v.hash)) continue;
    out[id] = { target: v.target, hash: v.hash };
  }
  return out;
}

/** Write the index atomically (a .tmp file, then a rename). Returns false on failure. */
export function saveIconIndex(fs, file, index) {
  const tmp = `${file}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, `${JSON.stringify(index)}\n`);
    fs.renameSync(tmp, file);
    return true;
  } catch {
    try { fs.rmSync(tmp, { force: true }); } catch { /* nothing left to tidy */ }
    return false;
  }
}

/**
 * The icons to extract: catalog entries with a target that is new, changed, or whose saved PNG has gone missing.
 * An entry tried before with the same target and no usable icon (hash null) is not tried again.
 */
export function planIconJobs(catalog, index, hasFile, startApps) {
  const jobs = [];
  for (const e of Array.isArray(catalog) ? catalog : []) {
    if (!isObject(e) || typeof e.id !== 'string' || !APP_ID.test(e.id)) continue;
    const target = iconTarget(e, startApps);
    if (!target) continue;
    const known = index?.[e.id];
    if (known && known.target === target && (known.hash === null || hasFile(e.id))) continue;
    jobs.push({ id: e.id, target });
  }
  return jobs;
}

/**
 * The extraction script. It is a constant: the ids, targets and output paths reach it only as data, in the JSON
 * job file named by the TABLETDOCK_ICON_JOBS environment variable. For each job it asks the shell for the item's
 * 128 x 128 icon (IShellItemImageFactory.GetImage, SIIGBF_ICONONLY), copies the 32-bit pixels with their alpha
 * (Image.FromHbitmap drops the alpha and gives a black background, so it is not used), un-premultiplies them when
 * they are premultiplied, treats an all-zero alpha as opaque, and saves a PNG. A failed job writes nothing.
 */
export const ICON_SCRIPT = String.raw`$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

public static class DockIcons {
  [ComImport, Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItemImageFactory { [PreserveSig] int GetImage(SIZE size, int flags, out IntPtr phbm); }
  [StructLayout(LayoutKind.Sequential)] struct SIZE { public int cx; public int cy; }
  [StructLayout(LayoutKind.Sequential)] struct BITMAP {
    public int bmType; public int bmWidth; public int bmHeight; public int bmWidthBytes;
    public ushort bmPlanes; public ushort bmBitsPixel; public IntPtr bmBits;
  }
  [StructLayout(LayoutKind.Sequential)] struct BITMAPINFOHEADER {
    public int biSize; public int biWidth; public int biHeight; public ushort biPlanes; public ushort biBitCount;
    public int biCompression; public int biSizeImage; public int biXPelsPerMeter; public int biYPelsPerMeter;
    public int biClrUsed; public int biClrImportant;
  }
  [StructLayout(LayoutKind.Sequential)] struct DIBSECTION {
    public BITMAP dsBm; public BITMAPINFOHEADER dsBmih;
    public int dsBitfields0; public int dsBitfields1; public int dsBitfields2; public IntPtr dshSection; public int dsOffset;
  }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern void SHCreateItemFromParsingName(string path, IntPtr pbc, [MarshalAs(UnmanagedType.LPStruct)] Guid riid,
    [MarshalAs(UnmanagedType.Interface)] out IShellItemImageFactory item);
  [DllImport("gdi32.dll")] static extern int GetObject(IntPtr h, int size, out DIBSECTION ds);
  [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr h);

  public static void Save(string name, string outPath, int px) {
    IShellItemImageFactory f;
    SHCreateItemFromParsingName(name, IntPtr.Zero, typeof(IShellItemImageFactory).GUID, out f);
    IntPtr hbm = IntPtr.Zero;
    SIZE s; s.cx = px; s.cy = px;
    int hr;
    try { hr = f.GetImage(s, 0x4, out hbm); } finally { Marshal.ReleaseComObject(f); }
    if (hr != 0) Marshal.ThrowExceptionForHR(hr);
    try {
      DIBSECTION ds;
      if (GetObject(hbm, Marshal.SizeOf(typeof(DIBSECTION)), out ds) == 0) throw new Exception("no bitmap");
      if (ds.dsBm.bmBitsPixel != 32 || ds.dsBm.bmBits == IntPtr.Zero) throw new Exception("not 32-bit");
      int w = ds.dsBm.bmWidth, h = Math.Abs(ds.dsBm.bmHeight), stride = ds.dsBm.bmWidthBytes;
      if (w <= 0 || h <= 0 || w > 1024 || h > 1024) throw new Exception("bad size");
      byte[] src = new byte[stride * h];
      Marshal.Copy(ds.dsBm.bmBits, src, 0, src.Length);
      bool bottomUp = ds.dsBmih.biHeight > 0;
      byte[] px4 = new byte[w * 4 * h];
      bool anyAlpha = false, premul = true;
      for (int y = 0; y < h; y++) {
        int sy = bottomUp ? h - 1 - y : y;
        Buffer.BlockCopy(src, sy * stride, px4, y * w * 4, w * 4);
      }
      for (int i = 0; i < px4.Length; i += 4) {
        byte a = px4[i + 3];
        if (a != 0) anyAlpha = true;
        if (px4[i] > a || px4[i + 1] > a || px4[i + 2] > a) premul = false;
      }
      for (int i = 0; i < px4.Length; i += 4) {
        byte a = px4[i + 3];
        if (!anyAlpha) { px4[i + 3] = 255; continue; }
        if (premul && a != 0 && a != 255) {
          px4[i] = (byte)Math.Min(255, px4[i] * 255 / a);
          px4[i + 1] = (byte)Math.Min(255, px4[i + 1] * 255 / a);
          px4[i + 2] = (byte)Math.Min(255, px4[i + 2] * 255 / a);
        }
      }
      using (Bitmap dst = new Bitmap(w, h, PixelFormat.Format32bppArgb)) {
        BitmapData bd = dst.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
        try {
          for (int y = 0; y < h; y++) Marshal.Copy(px4, y * w * 4, new IntPtr(bd.Scan0.ToInt64() + (long)y * bd.Stride), w * 4);
        } finally { dst.UnlockBits(bd); }
        dst.Save(outPath, ImageFormat.Png);
      }
    } finally { DeleteObject(hbm); }
  }
}
'@
$jobs = Get-Content -LiteralPath $env:TABLETDOCK_ICON_JOBS -Raw -Encoding UTF8 | ConvertFrom-Json
$done = 0
foreach ($j in @($jobs)) {
  try { [DockIcons]::Save([string]$j.name, [string]$j.out, [int]$j.px); $done++ } catch { }
}
Write-Output $done
`;

/** The PowerShell arguments: the constant script, UTF-16LE base64 encoded, so nothing in it needs quoting. */
export const ICON_ARGS = Object.freeze([
  '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
  '-EncodedCommand', Buffer.from(ICON_SCRIPT, 'utf16le').toString('base64'),
]);

/**
 * Extract the icons for jobs (planIconJobs output) with one async PowerShell call. The job file
 * (data/desk-icons-local/jobs.json: id, parsing name, output path) is the script's only input. Each output is kept
 * as `<id>.png` only when it is a PNG of at most ICON_MAX_BYTES; anything else is removed and gives null.
 * Resolves `{ ok: true, icons: { id: hash | null } }`, or `{ ok: false, reason }` when the call itself failed
 * (nothing is changed then). Never rejects.
 * deps: { fs, execFile, dir, env, timeoutMs?, onChild? } (onChild gets the running process, so it can be killed).
 */
export function extractIcons(jobs, deps) {
  const { fs, dir } = deps;
  const newFile = id => path.join(dir, `${id}.new.png`);
  const list = (Array.isArray(jobs) ? jobs : []).filter(j => isObject(j) && typeof j.id === 'string' && APP_ID.test(j.id) && typeof j.target === 'string');
  if (!list.length) return Promise.resolve({ ok: true, icons: {} });
  const jobFile = path.join(dir, 'jobs.json');
  try {
    fs.mkdirSync(dir, { recursive: true });
    for (const j of list) fs.rmSync(newFile(j.id), { force: true }); // nothing left from a run that was cut off
    fs.writeFileSync(jobFile, JSON.stringify(list.map(j => ({ id: j.id, name: j.target, out: newFile(j.id), px: ICON_PX }))));
  } catch {
    return Promise.resolve({ ok: false, reason: 'could not write the job file' });
  }
  return new Promise((resolve) => {
    const done = (err) => {
      try { fs.rmSync(jobFile, { force: true }); } catch { /* left for the next run to overwrite */ }
      const icons = {};
      for (const j of list) {
        const tmp = newFile(j.id);
        const out = path.join(dir, `${j.id}.png`);
        let bytes = null;
        try { bytes = fs.readFileSync(tmp); } catch { /* this one failed */ }
        if (err) { try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ } continue; }
        try {
          if (bytes && goodIcon(bytes)) {
            fs.renameSync(tmp, out);
            icons[j.id] = iconHash(bytes);
          } else {
            fs.rmSync(tmp, { force: true });
            fs.rmSync(out, { force: true });
            icons[j.id] = null;
          }
        } catch {
          icons[j.id] = null;
        }
      }
      if (err) resolve({ ok: false, reason: err.killed || err.signal ? 'timed out' : 'PowerShell failed' });
      else resolve({ ok: true, icons });
    };
    try {
      const child = deps.execFile('powershell.exe', [...ICON_ARGS], {
        windowsHide: true, timeout: deps.timeoutMs ?? ICON_TIMEOUT_MS, encoding: 'utf8', maxBuffer: MB,
        env: { ...(deps.env ?? {}), TABLETDOCK_ICON_JOBS: jobFile },
      }, (err) => done(err));
      if (child) deps.onChild?.(child);
    } catch (err) {
      done(err ?? new Error('spawn failed'));
    }
  });
}

/** Variables an opened app must never get: the helper's token, and the supervisor pid (it must not look supervised). */
const APP_ENV_DROP = new Set(['TABLETDOCK_PARENT_PID', 'TABLETDOCK_TOKEN']);

/** The environment without the helper's own variables (matched without case, as Windows does). */
export function appEnv(env) {
  const out = {};
  for (const [k, v] of Object.entries(env ?? {})) if (!APP_ENV_DROP.has(k.toUpperCase())) out[k] = v;
  return out;
}

/** How long a launch waits for the child's 'spawn' or 'error' event; well under the server's 5 s launch timeout. */
export const LAUNCH_WAIT_MS = 2000;

/**
 * Open a listed app. Only an id in entries (the helper passes its catalog, the launch table) is ever accepted;
 * the command and args come from that entry.
 * Resolves once the child has started ('spawn') or failed ('error', such as a missing .exe), so a failed start
 * answers ok: false. If neither event comes within LAUNCH_WAIT_MS, it counts as started (spawn did not throw).
 */
export function launchApp(entries, id, spawn, onError, env = process.env, timers = REAL_TIMERS) {
  const entry = typeof id === 'string' ? entries.find(a => a.id === id) : undefined;
  if (!entry) return Promise.resolve({ ok: false, error: NOT_LISTED });
  if (isScript(entry.command)) return Promise.resolve({ ok: false, error: SCRIPT_REFUSED });
  let child;
  try {
    child = spawn(entry.command, entry.args ?? [], {
      shell: false, detached: true, stdio: 'ignore', windowsHide: false, env: appEnv(env),
    });
  } catch {
    return Promise.resolve({ ok: false, error: COULD_NOT_OPEN });
  }
  return new Promise((resolve) => {
    let timer = null;
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer !== null) timers.clearTimeout(timer);
      resolve(result);
    };
    // A missing .exe fails as an 'error' event after spawn returns; the listener also keeps it from crashing the helper.
    child.on?.('error', (err) => { onError?.(entry, err); finish({ ok: false, error: COULD_NOT_OPEN }); });
    child.on?.('spawn', () => finish({ ok: true }));
    try { child.unref?.(); } catch { /* nothing to let go of */ }
    if (!settled) timer = timers.setTimeout(() => { timer = null; finish({ ok: true }); }, LAUNCH_WAIT_MS);
  });
}

// ------------------------------------------------------------ stats

/** CPU use in percent from two os.cpus() samples, or null when no time passed or a sample is missing. */
export function cpuPct(prev, next) {
  if (!Array.isArray(prev) || !Array.isArray(next) || !prev.length || !next.length) return null;
  const n = Math.min(prev.length, next.length);
  let total = 0;
  let idle = 0;
  for (let i = 0; i < n; i++) {
    const a = prev[i]?.times;
    const b = next[i]?.times;
    if (!a || !b) return null;
    const sum = t => t.user + t.nice + t.sys + t.idle + t.irq;
    total += sum(b) - sum(a);
    idle += b.idle - a.idle;
  }
  if (!(total > 0)) return null;
  return Math.min(100, Math.max(0, round1((1 - idle / total) * 100)));
}

export function memStats(os) {
  const total = os.totalmem();
  const free = os.freemem();
  return { memUsedGb: round1((total - free) / GB), memTotalGb: round1(total / GB) };
}

export function diskStats(fs, drive) {
  try {
    const s = fs.statfsSync(drive);
    return { diskFreeGb: round1((s.bavail * s.bsize) / GB), diskTotalGb: round1((s.blocks * s.bsize) / GB) };
  } catch {
    return { diskFreeGb: null, diskTotalGb: null };
  }
}

/**
 * Battery and network in one PowerShell call. No battery (a desktop) gives nulls. The network is the bytes
 * received and sent per second, each summed over the adapters.
 */
export const PS_STATS = [
  '$b = Get-CimInstance -ClassName Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1',
  '$n = Get-CimInstance -ClassName Win32_PerfFormattedData_Tcpip_NetworkInterface -ErrorAction SilentlyContinue',
  '$d = ($n | Measure-Object -Property BytesReceivedPersec -Sum).Sum',
  '$u = ($n | Measure-Object -Property BytesSentPersec -Sum).Sum',
  '[pscustomobject]@{ batteryPct = $b.EstimatedChargeRemaining; batteryStatus = $b.BatteryStatus;'
    + ' netDownBps = $d; netUpBps = $u } | ConvertTo-Json -Compress',
].join('; ');

/** Win32_Battery.BatteryStatus values that mean it is on AC power (2 AC, 3 full, 6 to 9 charging). */
const ON_AC = new Set([2, 3, 6, 7, 8, 9]);
const ON_BATTERY = new Set([1, 4, 5, 11]);

export function parsePsStats(json) {
  const none = { batteryPct: null, charging: null, netDownBps: null, netUpBps: null };
  let v;
  try { v = JSON.parse(String(json ?? '').replace(/^\uFEFF/, '')); } catch { return none; }
  if (!isObject(v)) return none;
  const batteryPct = finite(v.batteryPct) ? Math.min(100, Math.max(0, Math.round(v.batteryPct))) : null;
  let charging = null;
  if (batteryPct !== null && finite(v.batteryStatus)) {
    if (ON_AC.has(v.batteryStatus)) charging = true;
    else if (ON_BATTERY.has(v.batteryStatus)) charging = false;
  }
  // Whole bytes per second, so an idle link (a few KB/s) never rounds to zero.
  const bps = n => (finite(n) && n >= 0 ? Math.round(n) : null);
  return { batteryPct, charging, netDownBps: bps(v.netDownBps), netUpBps: bps(v.netUpBps) };
}

/** The "CPU Package" temperature from LibreHardwareMonitor's data.json tree, or null. */
export function parseLhmTemp(tree) {
  if (!isObject(tree)) return null;
  const stack = [tree];
  let visited = 0;
  while (stack.length && visited++ < 20_000) {
    const node = stack.pop();
    if (!isObject(node)) continue;
    if (node.Text === 'CPU Package' && typeof node.Value === 'string') {
      const m = /(-?\d+(?:[.,]\d+)?)\s*°\s*C/.exec(node.Value);
      if (m) return round1(Number(m[1].replace(',', '.')));
    }
    if (Array.isArray(node.Children)) for (let i = node.Children.length - 1; i >= 0; i--) stack.push(node.Children[i]);
  }
  return null;
}

/** LibreHardwareMonitor's local web server, when the user has turned it on; null when it is absent. */
export async function fetchLhmTemp(fetchFn) {
  try {
    const res = await fetchFn(LHM_URL, { signal: AbortSignal.timeout(2000) });
    if (!res?.ok) return null;
    return parseLhmTemp(await res.json());
  } catch {
    return null;
  }
}

// ------------------------------------------------------------ sessions

const normPath = p => String(p ?? '').replace(/\\/g, '/').replace(/\/+$/, '');
const titleCase = s => s.split(/[-_\s]+/).filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join(' ');

/** A session's label: its title, else its folder's name (a git worktree's folder reads in title case). */
export function labelFor(cwd, title) {
  if (typeof title === 'string' && title.trim()) return title.trim().slice(0, MAX_LABEL);
  const parts = normPath(cwd).split('/');
  const name = parts.pop();
  if (!name) return 'Claude Code';
  const inWorktree = /^\.?worktrees$/i.test(parts.at(-1) ?? '');
  return ((inWorktree && titleCase(name)) || name).slice(0, MAX_LABEL);
}

/** The state an event gives, or null when the event changes nothing. */
function stateFor(event, notificationType) {
  switch (event) {
    case 'SessionStart': return 'idle';
    case 'UserPromptSubmit':
    case 'PreToolUse':
    case 'PostToolUse': return 'working';
    case 'Stop': return 'done';
    case 'Notification':
      if (notificationType === 'permission_prompt' || notificationType === 'agent_needs_input') return 'approve';
      if (notificationType === 'idle_prompt') return 'done';
      return null;
    default: return null;
  }
}

const cleanDoing = s => s.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, MAX_DOING);

/**
 * Apply one hook event, `{ sessionId, cwd, event, notificationType?, title?, doing?, pid? }`, to the session map.
 * The hook script computes doing itself; here it is only cleaned and capped. Returns true when the map changed.
 * pid (Claude Code's process id, a positive integer) is kept inside the helper for the liveness probe and never
 * reported; an event without one keeps the last, and a different one replaces it.
 * A PostToolUse doing (a task line or a TaskUpdate subject) is remembered as the session's task: a later
 * PreToolUse ("Running X") keeps showing the task instead. Stop, idle_prompt and SessionStart clear it.
 */
export function applyHookEvent(sessions, evt, now) {
  if (!isObject(evt)) return false;
  const id = evt.sessionId;
  if (typeof id !== 'string' || !id.trim() || id.length > MAX_SESSION_ID) return false;
  if (evt.event === 'SessionEnd') return sessions.delete(id);
  const state = stateFor(evt.event, evt.notificationType);
  if (!state) return false;
  const prev = sessions.get(id);
  const hasTitle = typeof evt.title === 'string' && evt.title.trim();
  const label = hasTitle || !prev ? labelFor(typeof evt.cwd === 'string' ? evt.cwd : '', evt.title) : prev.label;
  const given = typeof evt.doing === 'string' ? cleanDoing(evt.doing) : undefined;
  const clearsTask = evt.event === 'SessionStart' || evt.event === 'Stop'
    || (evt.event === 'Notification' && evt.notificationType === 'idle_prompt');
  let task = clearsTask ? undefined : prev?.task;
  if (evt.event === 'PostToolUse' && given) task = given;
  let doing;
  if (evt.event === 'PreToolUse') doing = task ?? given ?? prev?.doing ?? '';
  else if (given !== undefined) doing = given;
  else doing = evt.event === 'SessionStart' ? '' : prev?.doing ?? '';
  const pid = isPid(evt.pid) ? evt.pid : prev?.pid;
  sessions.delete(id); // re-insert so the map stays in event order
  sessions.set(id, {
    id, label, state, doing, updatedAt: new Date(now).toISOString(), ...(task ? { task } : {}), ...(pid ? { pid } : {}),
  });
  return true;
}

/** How often the helper checks that each session's Claude Code process is still there. */
export const PID_CHECK_EVERY_MS = 60_000;

/**
 * Drop the sessions whose Claude Code process is gone (ESRCH), probing each pid with signal 0 only. EPERM, or any
 * other answer, counts as alive; a session without a pid is left to the 6 and 12 hour timeouts. Never kills.
 * Returns true when a row was dropped.
 */
export function dropGoneSessions(sessions, kill) {
  let dropped = false;
  for (const [id, s] of sessions) {
    if (isPid(s.pid) && processGone(kill, s.pid)) { sessions.delete(id); dropped = true; }
  }
  return dropped;
}

/** Drop sessions that went quiet (6 h, or 12 h once done) and keep the newest 32. */
export function pruneSessions(sessions, now) {
  for (const [id, s] of sessions) {
    const age = now - Date.parse(s.updatedAt);
    if (age > (s.state === 'done' ? SESSION_DONE_MS : SESSION_IDLE_MS)) sessions.delete(id);
  }
  if (sessions.size > MAX_SESSIONS) {
    const oldest = [...sessions.values()].sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt));
    for (const s of oldest.slice(0, sessions.size - MAX_SESSIONS)) sessions.delete(s.id);
  }
}

const STAT_KEYS = ['cpuPct', 'memUsedGb', 'memTotalGb', 'diskFreeGb', 'diskTotalGb', 'netDownBps', 'netUpBps', 'batteryPct', 'charging', 'cpuTempC'];

/**
 * A HelperReport (shared/src/desk.ts), built by hand: stats, sessions newest first, and the latest Claude usage
 * (`{ fiveHour, sevenDay, at }` or null). The apps go in their own catalog frame.
 */
export function buildReport(stats, sessions, usage) {
  const s = {};
  for (const k of STAT_KEYS) s[k] = stats?.[k] ?? null;
  return {
    stats: s,
    sessions: [...sessions.values()]
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .map(({ id, label, state, doing, updatedAt }) => ({ id, label, state, doing, updatedAt })),
    usage: usage ? { fiveHour: usage.fiveHour ?? null, sevenDay: usage.sevenDay ?? null, at: usage.at } : null,
  };
}

// ------------------------------------------------------------ Claude usage

/** data/desk-usage.json is written at most this often, and "usage updated" is logged at most this often. */
export const USAGE_WRITE_EVERY_MS = 60_000;

/** resetsAt is epoch seconds; 1e11 seconds is the year 5138, so a milliseconds value (about 1.8e12) is refused. */
const MAX_RESETS_AT = 1e11;

/** One clamped window, { pct 0-100, resetsAt epoch seconds with 0 < resetsAt < 1e11 }, or null. */
function usageWindow(v) {
  if (!isObject(v) || !finite(v.pct) || !finite(v.resetsAt)) return null;
  if (!(v.resetsAt > 0 && v.resetsAt < MAX_RESETS_AT)) return null;
  return { pct: Math.min(100, Math.max(0, v.pct)), resetsAt: v.resetsAt };
}

/**
 * A POST /usage body, `{ fiveHour?, sevenDay? }`, as `{ fiveHour, sevenDay }` with only the clamped fields of each
 * window (a bad window is null), or null when neither window is valid. Every other field is dropped.
 */
export function parseUsage(body) {
  if (!isObject(body)) return null;
  const fiveHour = usageWindow(body.fiveHour);
  const sevenDay = usageWindow(body.sevenDay);
  return fiveHour || sevenDay ? { fiveHour, sevenDay } : null;
}

/** Saved usage, `{ fiveHour, sevenDay, at }`, checked like a body (and `at` a real time), else null. Never throws. */
export function loadUsage(fs, file) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; }
  const parsed = parseUsage(raw);
  const at = typeof raw?.at === 'string' ? Date.parse(raw.at) : NaN;
  if (!parsed || !Number.isFinite(at)) return null;
  return { ...parsed, at: new Date(at).toISOString() };
}

/** Write usage atomically (a .tmp file, then a rename), only `{ fiveHour, sevenDay, at }`. Returns false on failure. */
export function saveUsage(fs, file, usage) {
  const { fiveHour, sevenDay, at } = usage;
  const tmp = `${file}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, `${JSON.stringify({ fiveHour, sevenDay, at })}\n`);
    fs.renameSync(tmp, file);
    return true;
  } catch {
    try { fs.rmSync(tmp, { force: true }); } catch { /* nothing left to tidy */ }
    return false;
  }
}

// ------------------------------------------------------------ the local hook listener

/**
 * POST /hook (to onEvent) and POST /usage (to onUsage) only, a JSON object body of at most 16 KB; anything else is
 * 404. A request with an Origin header (a web page in a browser) is refused: the hook and status line scripts never
 * send one. Bodies are handed on, never logged.
 */
export function createHookServer(http, onEvent, onUsage) {
  const server = http.createServer((req, res) => {
    const reply = (status, close = false) => {
      if (res.headersSent) return;
      res.writeHead(status, close ? { Connection: 'close' } : {});
      res.end();
    };
    const route = (req.url ?? '').split('?')[0];
    const handler = route === '/hook' ? onEvent : route === '/usage' ? onUsage : undefined;
    if (req.method !== 'POST' || typeof handler !== 'function') { reply(404); req.resume(); return; }
    if (req.headers.origin !== undefined) { reply(403); req.resume(); return; }
    /** Reply first; drop the connection only once the 413 has gone out, so the client always sees it. */
    const refuseBig = () => { res.once('finish', () => req.destroy()); reply(413, true); };
    if (Number(req.headers['content-length'] ?? 0) > HOOK_MAX_BYTES) { refuseBig(); return; }
    const chunks = [];
    let size = 0;
    let over = false;
    req.on('data', chunk => {
      if (over) return;
      size += chunk.length;
      if (size > HOOK_MAX_BYTES) { over = true; chunks.length = 0; refuseBig(); return; }
      chunks.push(chunk);
    });
    req.on('error', () => { /* a dropped request is fine */ });
    req.on('end', () => {
      if (over) return;
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { reply(400); return; }
      if (!isObject(body)) { reply(400); return; }
      try { handler(body); } catch { /* display only: a bad event never breaks the listener */ }
      reply(204);
    });
  });
  // A hook that opens a request and never finishes it is cut off after 5 s.
  server.requestTimeout = 5000;
  return server;
}

// ------------------------------------------------------------ the server socket

/** A music frame goes out when the position is more than this far off what the last frame predicts (a seek). */
export const MUSIC_SEEK_SLACK_MS = 2000;

/**
 * Whether a music state is worth a frame after the one last sent: the track (with its cover), playing, shuffle,
 * repeat, `can`, the device, the source or app changed, or the position is more than 2 s off what the last frame
 * predicts from its `at` (clients run the clock forward the same way). Null to null is no change.
 */
export function musicMoved(prev, next) {
  if (!prev || !next) return prev !== next;
  const key = m => JSON.stringify({ ...m, positionMs: null, at: null });
  if (key(prev) !== key(next)) return true;
  const ran = prev.playing ? Date.parse(next.at) - Date.parse(prev.at) : 0;
  return Math.abs(next.positionMs - (prev.positionMs + ran)) > MUSIC_SEEK_SLACK_MS;
}

/** Reconnect delay for the nth drop in a row: 1, 2, 4, 8, 16 s, then 30 s. */
export function backoffMs(attempt) {
  return Math.min(30_000, 1000 * 2 ** (Math.max(1, attempt) - 1));
}

/**
 * One WebSocket to the server, reconnected with backoff. Sends { type: 'hello', token } first, then a report
 * right away and every 5 s, and answers each { type: 'launch' } with { type: 'launched' }. After the first report
 * of each connection it sends { type: 'catalog', catalog: getCatalog() }, and again with a later report only when
 * the catalog's JSON changed. A close with 4401 (bad token) or 4000 (replaced) keeps the normal backoff, so a
 * wrong token never hammers the server.
 * Icons: the server answers each catalog frame with { type: 'icons-have', hashes: { id: hash } }. The
 * helper then sends { type: 'icon', id, hash, png } (base64) for each id in the catalog it sent whose hash
 * (getIcons()) differs from the server's, at most one frame per ICON_FRAME_GAP_MS. iconsChanged() re-checks after
 * an extraction. A new connection forgets what the server held until it answers again.
 * Music: { type: 'music', music, addon } right after the first report of each connection and then only
 * when musicMoved() says so or the add-on state changed (musicChanged() asks; the sources call it on every change,
 * which is every second while playing). The Spicetify add-on state rides in that frame as `addon`. { type:
 * 'music-lists', lists } goes when its JSON changed. The server answers both with { type: 'music-art-have', hashes }
 * and the helper sends { type: 'music-art', hash, mime, b64 } for each cover they refer to that the server lacks,
 * once per connection, at most one frame per ICON_FRAME_GAP_MS. Each { type: 'music-cmd', requestId, command } is
 * answered with { type: 'music-done', requestId, ok }, and each { type: 'music-fix', requestId } with
 * { type: 'music-fixed', requestId, ok } from onMusicFix (false when there is none).
 * opts: { url, token, WebSocket, timers, log, getReport, getCatalog?, getIcons?, readIcon?, onLaunch,
 * getMusic?, getMusicArt?, onMusicCommand?, onMusicFix? }. Returns { stop, nudge, iconsChanged, musicChanged }.
 */
export function connectLoop(opts) {
  const { url, token, timers, log } = opts;
  let ws = null;
  let stopped = false;
  let attempt = 0;
  let retryTimer = null;
  let reportTimer = null;
  let nudgeTimer = null;
  let lastReport = -Infinity;
  let openedAt = null;

  const send = (sock, obj) => {
    try { sock.send(JSON.stringify(obj)); return true; } catch { return false; }
  };
  /** The catalog frame last sent on this connection; a new connection always gets one. */
  let sentCatalog = null;
  /** The last oversize frame, so it is logged once and not on every 5 s report. */
  let oversizeCatalog = null;
  /** The ids of the catalog last sent on this connection: only their icons are sent. */
  let sentCatalogIds = new Set();
  /** The server's icon hashes from its last icons-have on this connection (plus what was sent since); null before. */
  let serverIcons = null;
  let iconQueue = [];
  let iconTimer = null;
  let lastIconAt = -Infinity;
  /** An icon frame over the cap is logged once per id. */
  const oversizeIcons = new Set();
  const myIcons = () => {
    try {
      const v = typeof opts.getIcons === 'function' ? opts.getIcons() : null;
      return isObject(v) ? v : {};
    } catch { return {}; }
  };
  const sendNextIcon = () => {
    while (iconQueue.length && ws && ws.readyState === 1 && serverIcons) {
      const id = iconQueue.shift();
      const hash = myIcons()[id];
      if (typeof hash !== 'string' || serverIcons[id] === hash || !sentCatalogIds.has(id)) continue;
      let png = null;
      try { png = opts.readIcon?.(id) ?? null; } catch { png = null; }
      if (typeof png !== 'string') continue;
      const frame = JSON.stringify({ type: 'icon', id, hash, png });
      if (Buffer.byteLength(frame, 'utf8') > ICON_FRAME_MAX_BYTES) {
        if (!oversizeIcons.has(id)) log(`the icon for ${id} was too big to send; skipped`);
        oversizeIcons.add(id);
        continue;
      }
      try { ws.send(frame); } catch { return; }
      serverIcons[id] = hash;
      lastIconAt = timers.now();
      return;
    }
  };
  const pumpIcons = () => {
    if (iconTimer !== null || !iconQueue.length) return;
    const wait = lastIconAt + ICON_FRAME_GAP_MS - timers.now();
    if (wait <= 0) {
      sendNextIcon();
      if (!iconQueue.length) return;
    }
    iconTimer = timers.setTimeout(() => { iconTimer = null; pumpIcons(); }, wait > 0 ? wait : ICON_FRAME_GAP_MS);
  };
  /** Queue the icons the server lacks or holds an older copy of (ids in the catalog sent on this connection). */
  const queueIcons = () => {
    if (!serverIcons || !ws || ws.readyState !== 1) return;
    const mine = myIcons();
    const queued = new Set(iconQueue);
    for (const [id, hash] of Object.entries(mine)) {
      if (typeof hash !== 'string' || !sentCatalogIds.has(id) || serverIcons[id] === hash || queued.has(id)) continue;
      iconQueue.push(id);
    }
    pumpIcons();
  };
  const sendCatalog = () => {
    if (!ws || ws.readyState !== 1 || typeof opts.getCatalog !== 'function') return;
    let frame;
    let ids;
    try {
      const catalog = opts.getCatalog();
      if (!catalog) return;
      frame = JSON.stringify({ type: 'catalog', catalog });
      ids = new Set((Array.isArray(catalog.apps) ? catalog.apps : []).map(a => a?.id));
    } catch (err) {
      log(`could not build the app catalog: ${err?.message ?? err}`);
      return;
    }
    if (frame === sentCatalog) return;
    if (Buffer.byteLength(frame, 'utf8') > CATALOG_MAX_BYTES) {
      if (frame !== oversizeCatalog) log('the app catalog was too big to send; skipped');
      oversizeCatalog = frame;
      return;
    }
    try { ws.send(frame); sentCatalog = frame; sentCatalogIds = ids; } catch { /* the close handler reconnects */ }
  };
  // Music. sentMusic is undefined until a music frame went out on this connection.
  let sentMusic;
  let sentAddon = null;
  let sentListsJson = null;
  let sentLists = null;
  let oversizeLists = null;
  /** Covers sent on this connection, so a second have answer before the server got one doesn't send it twice. */
  let artSent = new Set();
  let artQueue = [];
  let artTimer = null;
  let lastArtAt = -Infinity;
  /** Music commands run one at a time, in the order they came (across reconnects too). */
  let cmdChain = Promise.resolve();
  const musicArtRefs = () => {
    const out = new Set();
    if (sentMusic?.track?.art) out.add(sentMusic.track.art);
    for (const t of sentLists?.queue ?? []) if (t?.art) out.add(t.art);
    for (const pl of sentLists?.playlists ?? []) if (pl?.art) out.add(pl.art);
    return out;
  };
  const sendNextArt = () => {
    while (artQueue.length && ws && ws.readyState === 1) {
      const hash = artQueue.shift();
      if (artSent.has(hash) || !musicArtRefs().has(hash)) continue;
      let art = null;
      try { art = opts.getMusicArt?.(hash) ?? null; } catch { art = null; }
      if (!art || !Buffer.isBuffer(art.bytes)) continue;
      const frame = JSON.stringify({ type: 'music-art', hash, mime: art.mime, b64: art.bytes.toString('base64') });
      if (Buffer.byteLength(frame, 'utf8') > ICON_FRAME_MAX_BYTES) { artSent.add(hash); continue; }
      try { ws.send(frame); } catch { return; }
      artSent.add(hash);
      lastArtAt = timers.now();
      return;
    }
  };
  const pumpArt = () => {
    if (artTimer !== null || !artQueue.length) return;
    const wait = lastArtAt + ICON_FRAME_GAP_MS - timers.now();
    if (wait <= 0) {
      sendNextArt();
      if (!artQueue.length) return;
    }
    artTimer = timers.setTimeout(() => { artTimer = null; pumpArt(); }, wait > 0 ? wait : ICON_FRAME_GAP_MS);
  };
  const sendMusic = () => {
    if (!ws || ws.readyState !== 1 || typeof opts.getMusic !== 'function') return;
    let cur;
    try { cur = opts.getMusic(); } catch (err) {
      log(`could not read the music state: ${err?.message ?? err}`);
      return;
    }
    const music = cur?.music ?? null;
    const addon = cur?.addon ?? 'off';
    if (sentMusic === undefined || addon !== sentAddon || musicMoved(sentMusic, music)) {
      try {
        ws.send(JSON.stringify({ type: 'music', music, addon }));
        sentMusic = music;
        sentAddon = addon;
      } catch { /* the close handler reconnects */ }
    }
    const lists = cur?.lists ?? null;
    const listsJson = JSON.stringify(lists);
    if (listsJson === sentListsJson) return;
    const frame = JSON.stringify({ type: 'music-lists', lists });
    if (Buffer.byteLength(frame, 'utf8') > MAX_FRAME_BYTES) {
      if (listsJson !== oversizeLists) log('the music lists were too big to send; skipped');
      oversizeLists = listsJson;
      return;
    }
    try { ws.send(frame); sentListsJson = listsJson; sentLists = lists; } catch { /* the close handler reconnects */ }
  };
  const sendReport = () => {
    if (!ws || ws.readyState !== 1) return;
    let frame;
    try { frame = JSON.stringify({ type: 'report', report: opts.getReport() }); } catch (err) {
      log(`could not build a report: ${err?.message ?? err}`);
      return;
    }
    if (Buffer.byteLength(frame, 'utf8') > MAX_FRAME_BYTES) log('a report was too big to send; skipped');
    else {
      try { ws.send(frame); lastReport = timers.now(); } catch { /* the close handler reconnects */ }
    }
    sendCatalog(); // only when it changed since the last one on this connection
  };
  const clearTimers = () => {
    if (reportTimer !== null) { timers.clearInterval(reportTimer); reportTimer = null; }
    if (nudgeTimer !== null) { timers.clearTimeout(nudgeTimer); nudgeTimer = null; }
    if (iconTimer !== null) { timers.clearTimeout(iconTimer); iconTimer = null; }
    iconQueue = [];
    serverIcons = null;
    if (artTimer !== null) { timers.clearTimeout(artTimer); artTimer = null; }
    artQueue = [];
  };
  const scheduleRetry = () => {
    if (stopped) return;
    attempt++;
    const delay = backoffMs(attempt);
    retryTimer = timers.setTimeout(() => { retryTimer = null; connect(); }, delay);
  };

  const connect = () => {
    if (stopped) return;
    let sock;
    try { sock = new opts.WebSocket(url); } catch (err) {
      log(`could not connect to the server: ${err?.message ?? err}`);
      scheduleRetry();
      return;
    }
    ws = sock;
    let settled = false;
    sock.addEventListener('open', () => {
      if (stopped || ws !== sock) return;
      openedAt = timers.now();
      sentCatalog = null;
      sentCatalogIds = new Set();
      serverIcons = null;
      iconQueue = [];
      sentMusic = undefined;
      sentAddon = null;
      sentListsJson = null;
      sentLists = null;
      artSent = new Set();
      artQueue = [];
      send(sock, { type: 'hello', token });
      log('connected to the server; signing in');
      sendReport();
      sendMusic();
      reportTimer = timers.setInterval(sendReport, REPORT_EVERY_MS);
    });
    sock.addEventListener('message', (evt) => {
      if (ws !== sock || typeof evt?.data !== 'string') return;
      let msg;
      try { msg = JSON.parse(evt.data); } catch { return; }
      if (isObject(msg) && msg.type === 'icons-have') {
        if (!isObject(msg.hashes)) return;
        serverIcons = {};
        for (const [id, hash] of Object.entries(msg.hashes)) {
          if (APP_ID.test(id) && typeof hash === 'string' && ICON_HASH.test(hash)) serverIcons[id] = hash;
        }
        iconQueue = [];
        queueIcons();
        return;
      }
      if (isObject(msg) && msg.type === 'music-art-have') {
        if (!Array.isArray(msg.hashes)) return;
        const have = new Set(msg.hashes.filter(h => typeof h === 'string' && ICON_HASH.test(h)));
        for (const h of musicArtRefs()) if (!have.has(h) && !artSent.has(h) && !artQueue.includes(h)) artQueue.push(h);
        pumpArt();
        return;
      }
      if (isObject(msg) && msg.type === 'music-cmd') {
        if (typeof msg.requestId !== 'string' || msg.requestId.length > 100) return;
        const done = ok => send(sock, { type: 'music-done', requestId: msg.requestId, ok: ok === true });
        // One at a time, in order: the add-on runs its cmd frames asynchronously, so a quick pause, play, pause
        // could otherwise interleave. The chain itself never rejects, so one failure can't wedge it, and every
        // request is answered (a late answer after the server's 5 s, or 34 s for a playlist, is ignored there).
        // One that waited in the chain longer than the server waits for it is answered false without running: the
        // server has given up on it, and a stale pause or skip must not fire late. STALE_MARGIN_MS covers the trip from
        // the server, so a command never starts after the server's answer.
        const arrived = timers.now();
        const limit = isObject(msg.command) && msg.command.cmd === 'playUri' && !/^spotify:(?:track|episode):/.test(String(msg.command.uri))
          ? SERVER_MUSIC_PLAYLIST_TIMEOUT_MS : SERVER_MUSIC_CMD_TIMEOUT_MS;
        const run = () => {
          if (timers.now() - arrived >= limit - STALE_MARGIN_MS) return false;
          return typeof opts.onMusicCommand === 'function' ? opts.onMusicCommand(msg.command) : false;
        };
        cmdChain = cmdChain.then(run).then(done, () => done(false));
        return;
      }
      if (isObject(msg) && msg.type === 'music-recent') {
        // The track and episode uris in Recently played (from this helper's own earlier reports), oldest first: the
        // seen sets are in memory, so after Spotify restarts they are handed back. Checked, at most 50 (the newest).
        if (!Array.isArray(msg.uris) || typeof opts.onMusicRecent !== 'function') return;
        const uris = msg.uris.slice(-RECENT_URIS_MAX * 4).filter(u => typeof u === 'string' && ITEM_URI.test(u)).slice(-RECENT_URIS_MAX);
        try { opts.onMusicRecent(uris); } catch { /* a listener can't break the socket */ }
        return;
      }
      if (isObject(msg) && msg.type === 'music-fix') {
        // The frame carries only a request id: the arguments are fixed on this side (createSpicetifyFix).
        if (typeof msg.requestId !== 'string' || msg.requestId.length > 100) return;
        const fixed = ok => send(sock, { type: 'music-fixed', requestId: msg.requestId, ok: ok === true });
        let p;
        try { p = typeof opts.onMusicFix === 'function' ? opts.onMusicFix() : null; } catch { p = null; }
        Promise.resolve(p).then(r => fixed(r?.ok), () => fixed(false));
        return;
      }
      if (!isObject(msg) || msg.type !== 'launch') return;
      if (typeof msg.app !== 'string' || typeof msg.requestId !== 'string' || msg.requestId.length > 100) return;
      const answer = (result) => send(sock, result?.ok
        ? { type: 'launched', requestId: msg.requestId, ok: true }
        : { type: 'launched', requestId: msg.requestId, ok: false, error: result?.error ?? COULD_NOT_OPEN });
      let result;
      try { result = opts.onLaunch(msg.app); } catch { result = { ok: false, error: COULD_NOT_OPEN }; }
      // onLaunch may answer at once or with a promise (it waits for the child to start).
      if (result && typeof result.then === 'function') result.then(answer, () => answer({ ok: false, error: COULD_NOT_OPEN }));
      else answer(result);
    });
    sock.addEventListener('error', () => {
      if (ws === sock) log('socket error'); // never the event's text: it is not ours to vouch for
    });
    sock.addEventListener('close', (evt) => {
      if (settled) return;
      settled = true;
      if (ws !== sock) return;
      ws = null;
      clearTimers();
      if (stopped) return;
      const code = evt?.code;
      if (openedAt !== null && timers.now() - openedAt >= HEALTHY_MS) attempt = 0;
      openedAt = null;
      if (code === 4401) log('the server refused the token (check TABLETDOCK_TOKEN in .env on both sides)');
      else if (code === 4000) log('another helper replaced this one');
      else log(`disconnected from the server (code ${code ?? 'none'})`);
      scheduleRetry();
    });
  };

  connect();
  return {
    stop() {
      stopped = true;
      clearTimers();
      if (retryTimer !== null) { timers.clearTimeout(retryTimer); retryTimer = null; }
      const sock = ws;
      ws = null;
      try { sock?.close(); } catch { /* already gone */ }
    },
    /** Send a report soon after a session changed, at most once per second. */
    nudge() {
      if (!ws || ws.readyState !== 1 || nudgeTimer !== null) return;
      const wait = lastReport + NUDGE_MIN_MS - timers.now();
      if (wait <= 0) { sendReport(); return; }
      nudgeTimer = timers.setTimeout(() => { nudgeTimer = null; sendReport(); }, wait);
    },
    /** The helper's icons changed (an extraction finished): send what the server lacks, if it has answered. */
    iconsChanged() { queueIcons(); },
    /** A music source changed: send a music frame if it is a meaningful change, and the lists if they changed. */
    musicChanged() { sendMusic(); },
  };
}

// ------------------------------------------------------------ the supervisor watchdog

/** TABLETDOCK_PARENT_PID (set by the auto-start supervisor) as a positive integer, else null (a hand run). */
export function supervisorPid(env) {
  const raw = typeof env?.TABLETDOCK_PARENT_PID === 'string' ? env.TABLETDOCK_PARENT_PID.trim() : '';
  if (!/^\d+$/.test(raw)) return null;
  const pid = Number(raw);
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
}

/** True only when the process is certainly gone (ESRCH); EPERM means it exists under another user. */
export function processGone(kill, pid) {
  try {
    kill(pid, 0);
    return false;
  } catch (err) {
    return err?.code === 'ESRCH';
  }
}

// ------------------------------------------------------------ the Windows media session

/** The fixed reader script, run once by Windows PowerShell 5.1 and kept running. */
export const MEDIA_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'desk-media.ps1');
export const MEDIA_ARGS = Object.freeze(['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', MEDIA_SCRIPT]);
/** A command the script hasn't answered by then counts as failed. */
export const MEDIA_COMMAND_TIMEOUT_MS = 3000;
/** How long a timed-out command's late done line is still expected (and skipped) before it counts as lost. */
export const MEDIA_OWED_MS = 10_000;
/** The cover cap, as MUSIC_ART_MAX_BYTES in shared/src/music.ts. */
const MEDIA_ART_MAX_BYTES = 46 * 1024;
/** Text cap, as MUSIC_TEXT_MAX. */
const MEDIA_TEXT_MAX = 200;
/** A seek never goes past 24 hours, as parseMusicCommand. */
const MEDIA_SEEK_MAX_MS = 24 * 3600_000;
/** One stdout line at most this long (a 46 KB cover is about 63 KB of base64); a longer one is dropped. */
const MEDIA_LINE_MAX = 128 * 1024;
/** Restart failures are logged only this many times in a row, so a broken reader doesn't fill the log every minute. */
const MEDIA_LOG_FAILS = 4;

/** Restart delay for the nth failure in a row: 2, 4, 8 s, then every 60 s. */
export function mediaBackoffMs(attempt) {
  return [2000, 4000, 8000][Math.max(1, attempt) - 1] ?? 60_000;
}

const MEDIA_REPEAT = { None: 'off', Track: 'one', List: 'all', 0: 'off', 1: 'one', 2: 'all', off: 'off', one: 'one', all: 'all' };
const mediaText = v => (typeof v === 'string' ? v.trim().slice(0, MEDIA_TEXT_MAX) : '');
const isJpeg = b => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

/**
 * The script's command line for a MusicCommand, or null when it isn't one the Windows source can run (the same
 * checks as parseMusicCommand; playUri is refused because the media session can't open a Spotify uri).
 */
function mediaCommandLine(c) {
  if (!isObject(c)) return null;
  switch (c.cmd) {
    case 'play': case 'pause': case 'next': case 'previous':
      return JSON.stringify({ cmd: c.cmd });
    case 'seek':
      return finite(c.ms) && c.ms >= 0 && c.ms <= MEDIA_SEEK_MAX_MS ? JSON.stringify({ cmd: 'seek', ms: Math.round(c.ms) }) : null;
    case 'shuffle':
      return typeof c.on === 'boolean' ? JSON.stringify({ cmd: 'shuffle', on: c.on }) : null;
    case 'repeat':
      return c.mode === 'off' || c.mode === 'all' || c.mode === 'one' ? JSON.stringify({ cmd: 'repeat', mode: c.mode }) : null;
    default:
      return null;
  }
}

/**
 * The Spotify media session ids: the desktop app's Spotify.exe, any path ending in \Spotify.exe, or
 * the Microsoft Store build's SpotifyAB.SpotifyMusic_<id>!Spotify, case-insensitive. desk-media.ps1 uses the same rule.
 */
const SPOTIFY_APP = /^(?:.*\\)?spotify\.exe$|^SpotifyAB\.SpotifyMusic_[a-z0-9]+!Spotify$/i;

/** Whether a media session's app id is Spotify; anything else, a browser tab say, never shows. */
export function isSpotifyApp(app) {
  return typeof app === 'string' && SPOTIFY_APP.test(app);
}

/**
 * One state line from the script as a MusicDTO-shaped object (art filled in by the caller), or null when it is bad
 * or its app isn't Spotify (the reader then clears its state, as for { none: true }).
 */
function mediaState(v, at) {
  if (!isSpotifyApp(v.app)) return null;
  if (typeof v.playing !== 'boolean' || !finite(v.positionMs) || v.positionMs < 0) return null;
  const title = mediaText(v.title);
  const artist = mediaText(v.artist);
  const can = isObject(v.can) ? v.can : {};
  return {
    source: 'windows', app: mediaText(v.app), device: null, playing: v.playing, positionMs: Math.round(v.positionMs), at,
    shuffle: v.shuffle === true, repeat: MEDIA_REPEAT[v.repeat] ?? 'off',
    track: {
      title, artist, album: mediaText(v.album),
      durationMs: finite(v.durationMs) && v.durationMs >= 0 ? Math.round(v.durationMs) : 0,
      kind: title && artist ? 'track' : 'other', uri: null, art: null,
    },
    can: {
      play: can.play === true || can.pause === true, next: can.next === true, prev: can.prev === true,
      seek: can.seek === true, shuffle: can.shuffle === true, repeat: can.repeat === true, lists: false, playUri: false,
    },
  };
}

/**
 * The PC's media session, read by one long-lived PowerShell child running desk-media.ps1 (Windows only).
 * The script writes one JSON line per change (and every second while playing), { art } once per track,
 * { none: true } when there's no Spotify session, and { done } for each command line it was sent. A state line
 * whose app isn't Spotify (isSpotifyApp) counts as { none: true }.
 * latest() is the state in MusicDTO shape (source 'windows', uri null, never lists or playUri), or null.
 * art() is the current track's cover. The child is restarted with backoff (2, 4, 8 s, then every 60 s) and the
 * backoff starts over once a child stays up HEALTHY_MS. Track text never goes to the log.
 * deps: { spawn, timers, say, platform? (default process.platform), env? (default process.env) }.
 */
export function createWindowsMedia(deps) {
  const { spawn, timers, say } = deps;
  const win = (deps.platform ?? process.platform) === 'win32';
  let stopped = true;
  let child = null;
  let startedAt = null;
  let restartTimer = null;
  let attempt = 0;
  let state = null;
  let trackId = null;
  let art = null;
  let lastKey = 'null';
  /** Commands written and waiting for their done line, oldest first. */
  let pending = [];
  /**
   * For each command that timed out, the time until which its late done line is still expected. A done line that
   * comes while one is owed is skipped, so it never answers a later command. An entry expires after MEDIA_OWED_MS,
   * so a done line that is never coming can't make every later command miss its own answer.
   */
  let owed = [];
  const listeners = [];

  const keyOf = s => (s ? JSON.stringify({ ...s, at: null }) : 'null');
  const notify = () => {
    const key = keyOf(state);
    if (key === lastKey) return;
    lastKey = key;
    for (const fn of listeners) {
      try { fn(); } catch { /* one listener can't break the reader */ }
    }
  };
  const clearState = () => { state = null; trackId = null; art = null; };
  const failPending = () => {
    for (const p of pending) { timers.clearTimeout(p.timer); p.resolve(false); }
    pending = [];
    owed = [];
  };

  function onLine(text) {
    const raw = text.trim();
    if (!raw) return;
    let v;
    try { v = JSON.parse(raw); } catch { return; }
    if (!isObject(v)) return;
    if (typeof v.done === 'boolean') {
      const now = timers.now();
      owed = owed.filter(until => until > now);
      if (owed.length) { owed.shift(); return; }
      const p = pending.shift();
      if (!p) return;
      timers.clearTimeout(p.timer);
      p.resolve(v.done);
      return;
    }
    if (v.none === true) { clearState(); notify(); return; }
    if ('art' in v) {
      if (!state || typeof v.art !== 'string') return;
      const bytes = Buffer.from(v.art, 'base64');
      if (!bytes.length || bytes.length > MEDIA_ART_MAX_BYTES || !isJpeg(bytes)) return;
      art = { hash: iconHash(bytes), bytes, mime: 'image/jpeg' };
      state = { ...state, track: { ...state.track, art: art.hash } };
      notify();
      return;
    }
    // A frame from another app (a browser tab) is no music: it clears what was shown, so a stale Spotify state
    // never lingers. A bad Spotify frame is only dropped.
    if (!isSpotifyApp(v.app)) { clearState(); notify(); return; }
    const next = mediaState(v, new Date(timers.now()).toISOString());
    if (!next) return;
    const id = JSON.stringify([next.app, next.track.title, next.track.artist, next.track.album]);
    if (id !== trackId) { trackId = id; art = null; }
    next.track.art = art?.hash ?? null;
    state = next;
    notify();
  }

  /**
   * The stdout listener for one child, with its own line buffer. Its output counts only while it is the current
   * child: a reader that exited or was stopped can still flush a last line, and that is dropped.
   */
  function lineReader(c) {
    let buf = '';
    let skipping = false;
    return (chunk) => {
      if (child !== c) return;
      buf += typeof chunk === 'string' ? chunk : String(chunk);
      let nl;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const text = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (skipping) { skipping = false; continue; } // the tail of a line that was too long
        onLine(text);
      }
      if (buf.length > MEDIA_LINE_MAX) { buf = ''; skipping = true; }
    };
  }

  function scheduleRestart(c, code) {
    if (child !== c && c !== null) return; // a second event ('error' then 'exit') from the same child
    child = null;
    failPending();
    if (state) { clearState(); notify(); }
    if (stopped) return;
    if (startedAt !== null && timers.now() - startedAt >= HEALTHY_MS) attempt = 0;
    startedAt = null;
    attempt++;
    const wait = mediaBackoffMs(attempt);
    if (attempt <= MEDIA_LOG_FAILS) say(`the Windows media reader stopped (${code}); starting it again in ${wait / 1000} s`);
    restartTimer = timers.setTimeout(() => { restartTimer = null; launch(); }, wait);
  }

  function launch() {
    if (stopped || child || restartTimer) return;
    let c;
    try {
      c = spawn('powershell.exe', [...MEDIA_ARGS], {
        windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'], env: appEnv(deps.env ?? process.env),
      });
    } catch (err) {
      scheduleRestart(null, err?.code ?? 'spawn failed');
      return;
    }
    child = c;
    startedAt = timers.now();
    c.stdout?.setEncoding?.('utf8');
    c.stdout?.on('data', lineReader(c));
    c.stdin?.on?.('error', () => { /* EPIPE once the child is gone; its exit handles it */ });
    c.on?.('error', err => scheduleRestart(c, err?.code ?? 'error'));
    c.on?.('exit', (code, signal) => scheduleRestart(c, code ?? signal ?? 'exit'));
  }

  return {
    start() {
      if (!win) return;
      stopped = false;
      launch();
    },
    stop() {
      stopped = true;
      if (restartTimer) { timers.clearTimeout(restartTimer); restartTimer = null; }
      const c = child;
      child = null;
      startedAt = null;
      attempt = 0;
      failPending();
      clearState();
      notify();
      try { c?.kill(); } catch { /* already gone */ }
    },
    latest() { return state; },
    art() { return art; },
    command(c) {
      const line = mediaCommandLine(c);
      const stdin = child?.stdin;
      if (!line || !stdin || stdin.writable === false) return Promise.resolve(false);
      return new Promise((resolve) => {
        const entry = { resolve, timer: null };
        entry.timer = timers.setTimeout(() => {
          const i = pending.indexOf(entry);
          if (i === -1) return;
          pending.splice(i, 1);
          owed.push(timers.now() + MEDIA_OWED_MS);
          resolve(false);
        }, MEDIA_COMMAND_TIMEOUT_MS);
        pending.push(entry);
        try {
          stdin.write(`${line}\n`);
        } catch {
          timers.clearTimeout(entry.timer);
          pending.splice(pending.indexOf(entry), 1);
          resolve(false);
        }
      });
    },
    onChange(fn) { listeners.push(fn); },
  };
}

// ------------------------------------------------------------ the Spicetify add-on bridge

/** The add-on's WebSocket path on SPICETIFY_PORT. */
export const SPICETIFY_PATH = '/spicetify';
/** The first frame must be a good hello within this long, else the socket is closed with 4401. */
export const SPICETIFY_HELLO_MS = 5000;
/** A bigger frame closes the socket (1009). A 46 KB cover is about 63 KB of base64, so it still fits. */
export const SPICETIFY_FRAME_MAX_BYTES = 64 * 1024;
/** Spicetify wins in pickMusic only while its last state is younger than this. */
export const SPICETIFY_FRESH_MS = 5000;
/** A command the add-on hasn't answered by then counts as failed. */
export const SPICETIFY_COMMAND_TIMEOUT_MS = 3000;
/**
 * A playlist's playUri: the add-on tries up to three ways, checks each, and puts the old song back when none works
 * (about 27 s at worst), so it gets longer. Any uri but a track or an episode counts. The server waits MUSIC_PLAYLIST_TIMEOUT_MS, a little more.
 */
export const SPICETIFY_PLAYLIST_TIMEOUT_MS = 32_000;
/** Spotify running this long with no add-on socket makes the add-on 'missing'. */
export const ADDON_MISSING_MS = 60_000;
/** How often the helper asks Windows whether Spotify.exe is running. */
export const SPOTIFY_CHECK_EVERY_MS = 15_000;
/**
 * How long the server waits for a music command's answer (MUSIC_CMD_TIMEOUT_MS and MUSIC_PLAYLIST_TIMEOUT_MS in
 * server/src/http/deskRoutes.ts, kept equal by hand): a command that waited this long here is already answered 504.
 */
export const SERVER_MUSIC_CMD_TIMEOUT_MS = 5000;
export const SERVER_MUSIC_PLAYLIST_TIMEOUT_MS = 34_000;
/** A queued music command that has waited within this much of the server's limit is dropped, not run. */
export const STALE_MARGIN_MS = 1000;
/** A track or an episode uri: what Recently played rows are made of, and what the add-on plays by itself. */
const ITEM_URI = /^spotify:(?:track|episode):[A-Za-z0-9]{22}$/;
/** Recently played uris taken from the server at most (as MUSIC_RECENT_MAX in shared/src/music.ts). */
const RECENT_URIS_MAX = 50;
/** Caps, as MUSIC_QUEUE_MAX and MUSIC_PLAYLISTS_MAX in shared/src/music.ts. */
const SPICETIFY_QUEUE_MAX = 30;
const SPICETIFY_PLAYLISTS_MAX = 100;
/** Rows read from one lists frame at most, as parseMusicLists. */
const SPICETIFY_ROWS_MAX = 400;
/** Covers held at once (the current track, the queue and playlists), oldest dropped first. */
const SPICETIFY_ART_HELD = 200;
/** Track uris the add-on reported as playing that playUri may still play (Recently played rows). */
export const SPICETIFY_SEEN_MAX = 50;
/** As SPOTIFY_URI in shared/src/music.ts. */
const SPOTIFY_URI = /^spotify:(?:(?:track|episode|album|playlist|artist|show):[A-Za-z0-9]{22}|user:[A-Za-z0-9._-]{1,64}:collection)$/;
const SPICETIFY_TOKEN = /^[0-9a-f]{32}$/;
const MUSIC_KINDS = new Set(['track', 'episode', 'other']);
const MUSIC_REPEATS = new Set(['off', 'all', 'one']);
const WS_OPEN = 1;

/**
 * The add-on's token from file, or a new one (32 random hex) written atomically when the file is missing or bad.
 * Null when it can't be written. The token is never logged.
 */
export function ensureSpicetifyToken(fs, file, random = () => randomBytes(16).toString('hex')) {
  try {
    const have = String(fs.readFileSync(file, 'utf8')).trim();
    if (SPICETIFY_TOKEN.test(have)) return have;
  } catch { /* missing: make one */ }
  const token = random();
  const tmp = `${file}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, `${token}\n`);
    fs.renameSync(tmp, file);
    return token;
  } catch {
    try { fs.rmSync(tmp, { force: true }); } catch { /* nothing left to tidy */ }
    return null;
  }
}

/** Constant time, whatever the lengths: both sides are hashed first. */
function sameToken(given, token) {
  if (typeof given !== 'string' || typeof token !== 'string') return false;
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(token).digest();
  return timingSafeEqual(a, b);
}

const artId = v => (typeof v === 'string' && ICON_HASH.test(v) ? v : null);
const spotifyUri = v => (typeof v === 'string' && SPOTIFY_URI.test(v) ? v : null);
/** A time in whole ms, at least zero and at most a week (a long podcast), else null. */
const wholeMs = v => (finite(v) && v >= 0 && v <= 7 * 24 * 3600_000 ? Math.round(v) : null);

/** One track from the add-on in MusicTrack shape (art is the add-on's claim, checked on read), or null. */
function spicetifyTrack(v) {
  if (!isObject(v)) return null;
  const durationMs = wholeMs(v.durationMs);
  if (durationMs === null) return null;
  return {
    title: mediaText(v.title), artist: mediaText(v.artist), album: mediaText(v.album), durationMs,
    kind: MUSIC_KINDS.has(v.kind) ? v.kind : 'other', uri: spotifyUri(v.uri), art: artId(v.art),
  };
}

/** The add-on's state in MusicDTO shape (source 'spicetify', `at` the helper's time), or null when it is bad. */
function spicetifyState(v, at) {
  if (!isObject(v) || typeof v.playing !== 'boolean') return null;
  const positionMs = wholeMs(v.positionMs);
  const track = spicetifyTrack(v);
  if (positionMs === null || !track) return null;
  const can = isObject(v.can) ? v.can : {};
  return {
    source: 'spicetify', app: 'Spotify', device: mediaText(v.device) || null, playing: v.playing, positionMs, at,
    shuffle: v.shuffle === true, repeat: MUSIC_REPEATS.has(v.repeat) ? v.repeat : 'off', track,
    can: {
      play: can.play === true, next: can.next === true, prev: can.prev === true, seek: can.seek === true,
      shuffle: can.shuffle === true, repeat: can.repeat === true, lists: can.lists === true, playUri: can.playUri === true,
    },
  };
}

function spicetifyLists(v) {
  const rows = (list, parse, max) => {
    const out = [];
    for (const row of (Array.isArray(list) ? list.slice(0, SPICETIFY_ROWS_MAX) : [])) {
      if (out.length >= max) break;
      const r = parse(row);
      if (r) out.push(r);
    }
    return out;
  };
  const playlist = (p) => {
    if (!isObject(p) || !spotifyUri(p.uri)) return null;
    const count = finite(p.count) && Number.isInteger(p.count) && p.count >= 0 ? p.count : null;
    return { uri: p.uri, name: mediaText(p.name), count, art: artId(p.art) };
  };
  return {
    queue: rows(v.queue, spicetifyTrack, SPICETIFY_QUEUE_MAX),
    playlists: rows(v.playlists, playlist, SPICETIFY_PLAYLISTS_MAX),
    recent: [],
  };
}

/** A MusicCommand checked as parseMusicCommand does, as a fresh object, or null. */
function spicetifyCommand(c) {
  if (!isObject(c)) return null;
  if (c.cmd === 'playUri') return spotifyUri(c.uri) ? { cmd: 'playUri', uri: c.uri } : null;
  const line = mediaCommandLine(c);
  return line ? JSON.parse(line) : null;
}

/**
 * The local socket the Spicetify add-on (helper/tabletdock-spotify.js) connects to, inside Spotify.
 * ws://127.0.0.1:8918/spicetify only; an upgrade on another path is 404 and one whose Origin isn't SPOTIFY_ORIGIN is
 * 403, both before any upgrade. The first frame must be { type: 'hello', token } within 5 s, else 4401. One
 * socket at a time: a newer one that says a good hello replaces the older (4000). Frames over 64 KB close it (1009).
 * After the hello the add-on sends state, lists, art ({ hash, b64 }: the helper checks it is a JPEG of at most
 * 46 KB and that the hash is its own SHA-1, else drops it) and done frames. The token and frame contents are never
 * logged. deps: { http, WebSocketServer (the ws package's), token, timers, say, port? (default SPICETIFY_PORT) }.
 */
export function createSpicetifyBridge(deps) {
  const { http, WebSocketServer, token, timers, say } = deps;
  const listenPort = deps.port ?? SPICETIFY_PORT;
  let server = null;
  let wss = null;
  let active = null;
  let waitingHello = null;
  let lastUpAt = null;
  let state = null;
  let lists = null;
  /** The uris in the add-on's last lists frame: playUri may send these, and the tracks below. */
  let listed = new Set();
  /**
   * The last SPICETIFY_SEEN_MAX track uris the add-on reported as the current track, oldest first, so a Recently
   * played row can play. Kept for the helper's life (across add-on reconnects); the add-on keeps the same set.
   */
  const seen = new Set();
  const noteSeen = (uri) => {
    if (!uri) return;
    seen.delete(uri);
    seen.add(uri);
    while (seen.size > SPICETIFY_SEEN_MAX) seen.delete(seen.values().next().value);
  };
  /** Tells the add-on these uris are playable (its own seen set is in memory too); only while it is connected. */
  const sendSeen = (ws, uris) => {
    if (!uris.length || !ws || ws.readyState !== WS_OPEN) return;
    try { ws.send(JSON.stringify({ type: 'seen', uris })); } catch { /* its close handler runs */ }
  };
  const held = new Map();
  const waiting = new Map();
  let nextId = 0;
  /** Refused hellos in a row: only the first MEDIA_LOG_FAILS are logged (an add-on with an old token retries every 5 s). */
  let refusals = 0;
  const listeners = [];

  const notify = () => {
    for (const fn of listeners) {
      try { fn(); } catch { /* one listener can't break the bridge */ }
    }
  };
  const heldArt = h => (h && held.has(h) ? h : null);
  const failWaiting = () => {
    for (const w of waiting.values()) { timers.clearTimeout(w.timer); w.resolve(false); }
    waiting.clear();
  };
  const close = (ws, code) => { try { ws.close(code); } catch { /* already closing */ } };

  function onArt(v) {
    if (!artId(v.hash) || typeof v.b64 !== 'string' || v.b64.length > SPICETIFY_FRAME_MAX_BYTES) return;
    const bytes = Buffer.from(v.b64, 'base64');
    if (!bytes.length || bytes.length > MEDIA_ART_MAX_BYTES || !isJpeg(bytes)) return;
    const hash = iconHash(bytes);
    if (hash !== v.hash) return;
    held.delete(hash);
    held.set(hash, { hash, bytes, mime: 'image/jpeg' });
    while (held.size > SPICETIFY_ART_HELD) held.delete(held.keys().next().value);
    notify();
  }

  function onFrame(v) {
    switch (v.type) {
      case 'state':
        state = v.state === null ? null : spicetifyState(v.state, new Date(timers.now()).toISOString());
        if (/^spotify:(?:track|episode):/.test(state?.track.uri ?? '')) noteSeen(state.track.uri);
        notify();
        return;
      case 'lists':
        lists = spicetifyLists(v);
        listed = new Set([...lists.queue.map(t => t.uri), ...lists.playlists.map(p => p.uri)].filter(Boolean));
        notify();
        return;
      case 'art':
        onArt(v);
        return;
      case 'done': {
        const w = waiting.get(v.requestId);
        if (!w) return;
        waiting.delete(v.requestId);
        timers.clearTimeout(w.timer);
        w.resolve(v.ok === true);
        return;
      }
      case 'diag':
        return; // the add-on's API names, for a live check by hand: ignored here and never logged
      default:
    }
  }

  function onConnection(ws) {
    if (waitingHello) close(waitingHello, 4000);
    waitingHello = ws;
    let helloTimer = timers.setTimeout(() => { helloTimer = null; close(ws, 4401); }, SPICETIFY_HELLO_MS);
    /** Set once this socket has sent its first frame: after that only the active socket's frames count. */
    let greeted = false;
    ws.on('error', () => { /* a bad frame or a dropped socket; its close handles it */ });
    ws.on('message', (data, isBinary) => {
      let v = null;
      if (!isBinary) { try { v = JSON.parse(String(data)); } catch { v = null; } }
      if (ws === active) {
        if (isObject(v)) onFrame(v);
        return;
      }
      if (greeted) return; // replaced, or refused and closing
      greeted = true;
      if (helloTimer !== null) { timers.clearTimeout(helloTimer); helloTimer = null; }
      if (waitingHello === ws) waitingHello = null;
      if (!isObject(v) || v.type !== 'hello' || !sameToken(v.token, token)) {
        refusals++;
        if (refusals < MEDIA_LOG_FAILS) say('refused a Spotify add-on connection (no good hello)');
        else if (refusals === MEDIA_LOG_FAILS) say('refused a Spotify add-on connection (no good hello); not logging more until one connects');
        close(ws, 4401);
        return;
      }
      const old = active;
      active = ws;
      state = null;
      lists = null;
      listed = new Set();
      failWaiting();
      if (old) close(old, 4000);
      refusals = 0;
      say('the Spotify add-on connected');
      sendSeen(ws, [...seen]);
      notify();
    });
    ws.on('close', () => {
      if (helloTimer !== null) { timers.clearTimeout(helloTimer); helloTimer = null; }
      if (waitingHello === ws) waitingHello = null;
      if (active !== ws) return;
      active = null;
      lastUpAt = timers.now();
      state = null;
      lists = null;
      listed = new Set();
      failWaiting();
      say('the Spotify add-on disconnected');
      notify();
    });
  }

  function onUpgrade(req, socket, head) {
    socket.on('error', () => { /* a dropped handshake */ });
    const refuse = (status) => {
      socket.once('finish', () => socket.destroy());
      socket.end(`HTTP/1.1 ${status} ${http.STATUS_CODES?.[status] ?? ''}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    if ((req.url ?? '').split('?')[0] !== SPICETIFY_PATH) { refuse(404); return; }
    if (req.headers.origin !== SPOTIFY_ORIGIN) { refuse(403); return; }
    wss.handleUpgrade(req, socket, head, ws => onConnection(ws));
  }

  return {
    async start() {
      if (server) return;
      wss = new WebSocketServer({ noServer: true, maxPayload: SPICETIFY_FRAME_MAX_BYTES, perMessageDeflate: false });
      const s = http.createServer((req, res) => { res.writeHead(404, { Connection: 'close' }); res.end(); });
      s.on('upgrade', onUpgrade);
      try {
        await new Promise((resolve, reject) => {
          s.once('error', reject);
          s.listen(listenPort, '127.0.0.1', () => { s.off('error', reject); resolve(); });
        });
      } catch (err) {
        wss.close();
        wss = null;
        throw new Error(err?.code === 'EADDRINUSE'
          ? `port ${listenPort} is in use, so the Spotify add-on can't connect` : `the Spotify add-on listener failed: ${err?.message ?? err}`);
      }
      s.on('error', err => say(`Spotify add-on listener error: ${err?.message ?? err}`));
      server = s;
      say(`listening for the Spotify add-on on 127.0.0.1:${s.address()?.port ?? listenPort}`);
    },
    async stop() {
      const s = server;
      server = null;
      failWaiting();
      for (const ws of [active, waitingHello]) if (ws) { try { ws.terminate(); } catch { /* gone */ } }
      active = null;
      waitingHello = null;
      state = null;
      lists = null;
      listed = new Set();
      wss?.close();
      wss = null;
      if (!s) return;
      s.closeAllConnections?.();
      await new Promise(resolve => s.close(() => resolve()));
    },
    port() { return server?.address()?.port ?? null; },
    connected() { return active !== null; },
    /** When a hello'd socket was last up: now while one is, else when the last one closed (null: never). */
    lastUp() { return active ? timers.now() : lastUpAt; },
    latest() {
      if (!state) return null;
      return { ...state, track: { ...state.track, art: heldArt(state.track.art) }, can: { ...state.can } };
    },
    lists() {
      if (!lists) return null;
      return {
        queue: lists.queue.map(t => ({ ...t, art: heldArt(t.art) })),
        playlists: lists.playlists.map(p => ({ ...p, art: heldArt(p.art) })),
        recent: [],
      };
    },
    art(hash) {
      const a = held.get(hash);
      return a ? { bytes: a.bytes, mime: a.mime } : null;
    },
    /**
     * Resolves true only when the add-on answered done ok. playUri must be in its last lists frame or among the last
     * 50 tracks it reported playing, else false unsent.
     */
    command(c) {
      const command = spicetifyCommand(c);
      const ws = active;
      if (!command || !ws || ws.readyState !== WS_OPEN) return Promise.resolve(false);
      if (command.cmd === 'playUri' && !listed.has(command.uri) && !seen.has(command.uri)) return Promise.resolve(false);
      const requestId = `s${++nextId}`;
      return new Promise((resolve) => {
        const limit = command.cmd === 'playUri' && !/^spotify:(?:track|episode):/.test(command.uri)
          ? SPICETIFY_PLAYLIST_TIMEOUT_MS : SPICETIFY_COMMAND_TIMEOUT_MS;
        const timer = timers.setTimeout(() => { waiting.delete(requestId); resolve(false); }, limit);
        waiting.set(requestId, { resolve, timer });
        try {
          ws.send(JSON.stringify({ type: 'cmd', requestId, command }));
        } catch {
          waiting.delete(requestId);
          timers.clearTimeout(timer);
          resolve(false);
        }
      });
    },
    /**
     * Recently played uris the server holds (oldest first; track and episode uris only, at most 50): they came from
     * this helper's own reports, so they join the seen set, and go to the add-on now and again when it connects.
     */
    noteRecent(uris) {
      if (!Array.isArray(uris)) return;
      const good = uris.filter(u => typeof u === 'string' && ITEM_URI.test(u)).slice(-SPICETIFY_SEEN_MAX);
      for (const u of good) noteSeen(u);
      sendSeen(active, good);
    },
    onChange(fn) { listeners.push(fn); },
  };
}

/**
 * Which source Desk shows: Spicetify (with its lists) while it is connected and its last state is under 5 s old,
 * otherwise the Windows media session (no lists). music is null when neither has a track.
 */
export function pickMusic(spicetify, windows, now) {
  const s = spicetify?.connected() ? spicetify.latest() : null;
  if (s && now - Date.parse(s.at) < SPICETIFY_FRESH_MS) return { music: s, lists: spicetify.lists() };
  return { music: windows?.latest() ?? null, lists: null };
}

/**
 * Whether the Spicetify add-on is there. 'connected' while a hello'd socket is up; 'off' when Spotify isn't
 * running; 'missing' once Spotify has been running for 60 s with no add-on socket. In between (Spotify just started,
 * or the add-on just dropped) it stays 'off', so the Fix button never shows during a normal start or reconnect.
 * Spotify counts as running when the Windows media session's app is a Spotify id (isSpotifyApp), or tasklist
 * (every 15 s, Windows only, no shell) lists Spotify.exe. deps: { bridge, windows, execFile, timers, platform? }.
 */
export function createAddonWatch(deps) {
  const { bridge, windows, execFile, timers } = deps;
  const win = (deps.platform ?? process.platform) === 'win32';
  let procUp = false;
  let busy = false;
  let timer = null;
  /** Since when Spotify has been seen running with no add-on socket; null while connected or Spotify is off. */
  let since = null;
  let last = null;
  const listeners = [];

  const running = () => {
    if (procUp) return true;
    try { return isSpotifyApp(windows?.latest()?.app); } catch { return false; }
  };
  function current(now) {
    if (bridge.connected()) { since = null; return 'connected'; }
    if (!running()) { since = null; return 'off'; }
    since ??= now;
    return now - since >= ADDON_MISSING_MS ? 'missing' : 'off';
  }
  function update() {
    const next = current(timers.now());
    if (next === last) return;
    last = next;
    for (const fn of listeners) {
      try { fn(next); } catch { /* one listener can't break the watch */ }
    }
  }
  function check() {
    if (!win || busy) { update(); return; }
    busy = true;
    const done = (err, stdout) => {
      busy = false;
      procUp = !err && /\bspotify\.exe\b/i.test(String(stdout ?? ''));
      update();
    };
    try {
      execFile('tasklist', ['/FI', 'IMAGENAME eq Spotify.exe', '/NH'],
        { shell: false, windowsHide: true, timeout: 10_000, encoding: 'utf8' }, done);
    } catch (err) {
      done(err, '');
    }
  }

  return {
    start() {
      if (timer !== null) return;
      check();
      timer = timers.setInterval(check, SPOTIFY_CHECK_EVERY_MS);
    },
    stop() {
      if (timer !== null) timers.clearInterval(timer);
      timer = null;
    },
    addonState(now) { return current(now); },
    /** Called with the new state when it changes (checked every 15 s and on update()). */
    onChange(fn) { listeners.push(fn); },
    update,
  };
}

// ------------------------------------------------------------ the Fix button

/** An environment variable by name, any case (Windows keeps `Path`, not `PATH`). */
function envVarAnyCase(env, name) {
  const key = Object.keys(env ?? {}).find(k => k.toLowerCase() === name.toLowerCase());
  return key ? env[key] : undefined;
}

/**
 * The spicetify executable: the first PATH entry that holds it, then Spicetify's default install folder
 * (%LOCALAPPDATA%\spicetify) on Windows, for a terminal opened before the installer changed PATH. Null when absent.
 * A relative PATH entry (such as ".") is never searched. Shared with spicetify-install.mjs.
 */
export function resolveSpicetify(env, fs, platform) {
  const win = platform === 'win32';
  const name = win ? 'spicetify.exe' : 'spicetify';
  const dirs = String(envVarAnyCase(env, 'PATH') ?? '').split(win ? ';' : ':')
    .map(d => d.trim().replace(/^"(.*)"$/, '$1'))
    .filter(d => d && path.isAbsolute(d));
  const local = win ? envVarAnyCase(env, 'LOCALAPPDATA') : undefined;
  if (local) dirs.push(path.join(local, 'spicetify'));
  for (const dir of dirs) {
    const candidate = path.join(dir, name);
    try { if (fs.statSync(candidate).isFile()) return candidate; } catch { /* not here */ }
  }
  return null;
}

/** spicetify backup apply is killed after this long (execFile's own timeout); the server waits 125 s. */
export const SPICETIFY_FIX_TIMEOUT_MS = 120_000;
/** A child that never calls back at all is given up on after this long, still before the server's 125 s. */
const SPICETIFY_FIX_GUARD_MS = SPICETIFY_FIX_TIMEOUT_MS + 2000;
/** The only arguments the Fix button ever runs spicetify with. */
const SPICETIFY_FIX_ARGS = Object.freeze(['backup', 'apply']);

/**
 * The Fix button: after a Spotify update drops the add-on, `spicetify backup apply` puts it back. The path is
 * resolved once, here (deps.resolveSpicetify() gives it, or null: then every run answers { ok: false }). It runs
 * through execFile with fixed arguments and no shell, one run at a time (a run asked for while one is going joins
 * it). Its output is never forwarded or logged: only the exit code. `spicetify update` is never run from here.
 * deps: { execFile, resolveSpicetify, timers, say? }. Returns { run(): Promise<{ ok }> }.
 */
export function createSpicetifyFix(deps) {
  const { execFile, timers } = deps;
  const say = deps.say ?? (() => {});
  let exe = null;
  try { exe = deps.resolveSpicetify() ?? null; } catch { exe = null; }
  let inFlight = null;

  const start = () => new Promise((resolve) => {
    if (!exe) {
      say('Fix: spicetify was not found on PATH, so the add-on was not re-applied');
      resolve({ ok: false });
      return;
    }
    let settled = false;
    let guard = null;
    const finish = (ok, how) => {
      if (settled) return;
      settled = true;
      if (guard !== null) timers.clearTimeout(guard);
      say(`Fix: spicetify backup apply ${how}`);
      resolve({ ok });
    };
    guard = timers.setTimeout(() => { guard = null; finish(false, 'did not finish; gave up'); }, SPICETIFY_FIX_GUARD_MS);
    try {
      execFile(exe, [...SPICETIFY_FIX_ARGS], { shell: false, windowsHide: true, timeout: SPICETIFY_FIX_TIMEOUT_MS }, (err) => {
        if (!err) { finish(true, 'finished (exit 0)'); return; }
        // Never err.message: execFile puts the command's stderr in it.
        if (err.killed || err.signal) finish(false, 'timed out');
        else if (typeof err.code === 'number') finish(false, `failed (exit ${err.code})`);
        else finish(false, 'could not start');
      });
    } catch {
      finish(false, 'could not start');
    }
  });

  return {
    run() {
      inFlight ??= start().finally(() => { inFlight = null; });
      return inFlight;
    },
  };
}

// ------------------------------------------------------------ the whole helper

export const REAL_TIMERS = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: h => clearTimeout(h),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: h => clearInterval(h),
  now: () => Date.now(),
};

/** The host of a plain ws:// URL that isn't loopback (never credentials or a path), else null. */
export function insecureRemoteHost(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'ws:') return null;
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host === '::1' || /^127\.\d+\.\d+\.\d+$/.test(host)) return null;
  return host;
}

/**
 * Wire everything. Resolves with null when TABLETDOCK_TOKEN is missing (the helper is off and main exits 0),
 * else with { stop }. Rejects when the hook listener can't start (main exits 1, so the supervisor retries).
 * The token comes from the TABLETDOCK_TOKEN environment variable when set (for a hand run), else from .env.
 * Under auto-start (TABLETDOCK_PARENT_PID set) it checks the supervisor every 5 s and, once it is gone, stops and
 * calls deps.exit(0), so no orphaned helper holds the hook port.
 */
export async function startHelper(deps) {
  const { root, fs, os, timers, log } = deps;
  const env = deps.env ?? {};
  const say = msg => log(`[desk-helper] ${new Date(timers.now()).toISOString()} ${msg}`);
  // Read once and dropped (main passes process.env), so nothing the helper starts inherits it.
  const supPid = supervisorPid(env);
  delete env.TABLETDOCK_PARENT_PID;

  let envText = '';
  try { envText = fs.readFileSync(path.join(root, '.env'), 'utf8'); } catch { /* no .env */ }
  const token = (typeof env.TABLETDOCK_TOKEN === 'string' && env.TABLETDOCK_TOKEN.trim()) || readEnvToken(envText);
  if (!token) { log(NO_TOKEN_MESSAGE); return null; }

  let url = (typeof env.TABLETDOCK_SERVER_URL === 'string' && env.TABLETDOCK_SERVER_URL.trim())
    || readEnvVar(envText, 'TABLETDOCK_SERVER_URL') || DEFAULT_SERVER_URL;
  if (!/^wss?:\/\//i.test(url)) {
    say('TABLETDOCK_SERVER_URL is not a ws:// or wss:// URL; using the default');
    url = DEFAULT_SERVER_URL;
  }
  const plainHost = insecureRemoteHost(url);
  if (plainHost) say(`TABLETDOCK_SERVER_URL uses ws:// to ${plainHost}: the token and reports are not encrypted on the network; use wss://`);
  const win = deps.platform === 'win32';

  // Apps: the file (written on the first run, read again whenever the user edits it) plus the Start menu, as one
  // catalog that is also the launch table. Nothing else is ever launched.
  const appsFile = path.join(root, 'data', 'desk-apps.json');
  let loop = null;
  /** The cached Get-StartApps list; null until the first call has finished (on Windows). */
  let startList = win ? null : [];
  let apps = [];
  let appsStamp = null;
  let catalog = [];
  let trimmedTo = null;
  const rebuildCatalog = () => {
    const built = buildCatalog(apps, startList ?? [], env);
    catalog = fitCatalog(built);
    const trimmed = catalog.length < built.length ? catalog.length : null;
    if (trimmed !== null && trimmed !== trimmedTo) say(`the app catalog was trimmed to ${trimmed} apps to fit one frame`);
    trimmedTo = trimmed;
    loop?.nudge(); // the catalog frame goes out with the next report, if it changed
    refreshIcons();
  };

  // App icons: extracted on Windows for new or changed targets, one PowerShell call at a time, cached in
  // data/desk-icons-local/ with an index of { id: { target, hash } }. A failed call keeps the last icons.
  const iconDir = path.join(root, 'data', 'desk-icons-local');
  const iconIndexFile = path.join(iconDir, 'index.json');
  const iconFile = id => path.join(iconDir, `${id}.png`);
  let iconIndex = loadIconIndex(fs, iconIndexFile);
  let iconBusy = false;
  let iconAgain = false;
  let iconFailed = false;
  let iconStopped = false;
  /** The running extraction's PowerShell process, so stop() can end it. */
  let iconChild = null;
  const hasIconFile = (id) => { try { return fs.statSync(iconFile(id)).isFile(); } catch { return false; } };
  /** Index entries (and their files) for apps no longer in a non-empty catalog, once the Start list is known. */
  const pruneIcons = () => {
    if (!catalog.length || startList === null) return false;
    const keep = new Set(catalog.map(e => e.id));
    let changed = false;
    for (const id of Object.keys(iconIndex)) {
      if (keep.has(id)) continue;
      delete iconIndex[id];
      try { fs.rmSync(iconFile(id), { force: true }); } catch { /* removed next time */ }
      changed = true;
    }
    return changed;
  };
  function refreshIcons() {
    if (!win || iconStopped) return;
    if (iconBusy) { iconAgain = true; return; }
    if (pruneIcons() && !saveIconIndex(fs, iconIndexFile, iconIndex)) say('could not write the icon index');
    const jobs = planIconJobs(catalog, iconIndex, hasIconFile, startList ?? []);
    if (!jobs.length) return;
    iconBusy = true;
    extractIcons(jobs, {
      fs, execFile: deps.execFile, dir: iconDir, env: appEnv(env), onChild: (child) => { iconChild = child; },
    }).then((res) => {
      iconBusy = false;
      iconChild = null;
      if (iconStopped) return;
      if (!res.ok) {
        // Never the targets: they can hold private paths. The ids alone are not logged either.
        if (!iconFailed) say(`could not read the app icons (${res.reason}); keeping the last ones`);
        iconFailed = true;
      } else {
        iconFailed = false;
        for (const j of jobs) if (j.id in res.icons) iconIndex[j.id] = { target: j.target, hash: res.icons[j.id] };
        if (!saveIconIndex(fs, iconIndexFile, iconIndex)) say('could not write the icon index');
        loop?.iconsChanged();
      }
      // A refresh asked for during the call (the catalog changed, such as the Start list arriving on a Windows first
      // run) runs now, even after a failure. Without one, a failure is not retried here, so it can never loop.
      const again = iconAgain;
      iconAgain = false;
      if (again) refreshIcons();
    });
  }
  /** The icons to offer the server: catalog ids with a saved PNG. */
  const currentIcons = () => {
    const out = {};
    for (const e of catalog) {
      const hash = iconIndex[e.id]?.hash;
      if (hash) out[e.id] = hash;
    }
    return out;
  };
  /** A saved icon as base64, or null when it is missing, not a PNG, too big, or no longer matches its hash. */
  const readIcon = (id) => {
    if (!APP_ID.test(id)) return null;
    let bytes;
    try { bytes = fs.readFileSync(iconFile(id)); } catch { return null; }
    if (!goodIcon(bytes) || iconHash(bytes) !== iconIndex[id]?.hash) return null;
    return bytes.toString('base64');
  };
  /**
   * regenerate false (the launch path): a changed file is read again, but a missing one is never written there;
   * the cached list stays until the 30 s tick writes the defaults. The first-run defaults wait for the first
   * Get-StartApps call, so packaged apps such as Claude can be among them.
   */
  const refreshApps = ({ regenerate = true } = {}) => {
    let stamp = null;
    try { stamp = fs.statSync(appsFile).mtimeMs; } catch { /* missing: loadApps writes the defaults */ }
    if (stamp !== null && stamp === appsStamp) return;
    if (stamp === null && (!regenerate || startList === null)) return;
    const next = loadApps(fs, appsFile, () => resolveDefaults(env, fs, startList ?? []), say, { create: regenerate });
    if (next === null) return;
    apps = next;
    try { appsStamp = fs.statSync(appsFile).mtimeMs; } catch { appsStamp = null; }
    say(`app list: ${apps.map(a => a.id).join(', ') || 'none'}`);
    rebuildCatalog();
  };
  let startBusy = false;
  let startFailed = false;
  /** Get-StartApps, async: on start and every 10 minutes. A failed call keeps the last list. */
  const refreshStartApps = () => {
    if (!win || startBusy) return;
    startBusy = true;
    const done = (err, stdout) => {
      startBusy = false;
      const first = startList === null;
      const list = err ? [] : parseStartApps(stdout);
      if (!list.length) {
        if (!startFailed) say(`Get-StartApps failed, so the Start menu apps are left out for now: ${err?.message ?? 'no apps in its output'}`);
        startFailed = true;
        if (first) { startList = []; refreshApps(); loop?.nudge(); }
        return;
      }
      startFailed = false;
      const changed = JSON.stringify(list) !== JSON.stringify(startList);
      startList = list;
      if (first) refreshApps();
      if (changed) rebuildCatalog();
    };
    try {
      deps.execFile('powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', 'Get-StartApps | Select-Object Name, AppID | ConvertTo-Json -Compress'],
        { windowsHide: true, timeout: 20_000, encoding: 'utf8', maxBuffer: 8 * MB }, done);
    } catch (err) {
      done(err, '');
    }
  };
  refreshApps();
  refreshStartApps();
  const startAppsTimer = timers.setInterval(refreshStartApps, START_APPS_EVERY_MS);

  // Claude usage, from the status line script: kept, saved at most once a minute, and read back on start.
  const usageFile = path.join(root, 'data', 'desk-usage.json');
  let usage = loadUsage(fs, usageFile);
  let usageDirty = false;
  let usageWrittenAt = -Infinity;
  let usageLoggedAt = -Infinity;
  let usageTimer = null;
  const writeUsage = () => {
    usageTimer = null;
    if (!usageDirty || !usage) return;
    usageDirty = false;
    usageWrittenAt = timers.now();
    if (!saveUsage(fs, usageFile, usage)) say('could not write desk-usage.json');
  };
  /** Never logs the body or any field from it: only "usage updated", at most once a minute. */
  const onUsage = (body) => {
    const parsed = parseUsage(body);
    if (!parsed) return;
    const now = timers.now();
    usage = { ...parsed, at: new Date(now).toISOString() };
    usageDirty = true;
    if (now - usageLoggedAt >= USAGE_WRITE_EVERY_MS) { usageLoggedAt = now; say('usage updated'); }
    if (usageTimer === null) {
      const wait = usageWrittenAt + USAGE_WRITE_EVERY_MS - now;
      if (wait <= 0) writeUsage();
      else usageTimer = timers.setTimeout(writeUsage, wait);
    }
    loop?.nudge();
  };

  // Stats: CPU and memory every 5 s; disk, battery, network and temperature every 30 s.
  let fast = { cpuPct: null, ...memStats(os) };
  let slow = { diskFreeGb: null, diskTotalGb: null, batteryPct: null, charging: null, netDownBps: null, netUpBps: null, cpuTempC: null };
  let prevCpus = os.cpus();
  const fastTick = () => {
    try {
      const next = os.cpus();
      fast = { cpuPct: cpuPct(prevCpus, next), ...memStats(os) };
      prevCpus = next;
    } catch { /* keep the last values */ }
  };
  let psBusy = false;
  let psFailed = false;
  const slowTick = () => {
    refreshApps();
    slow = { ...slow, ...diskStats(fs, win ? 'C:\\' : '/') };
    if (win && !psBusy) {
      psBusy = true;
      try {
        deps.execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PS_STATS],
          { windowsHide: true, timeout: 20_000 }, (err, stdout) => {
            psBusy = false;
            if (err) {
              if (!psFailed) say(`the PowerShell stats call failed: ${err.message}`);
              psFailed = true;
              return;
            }
            psFailed = false;
            slow = { ...slow, ...parsePsStats(stdout) };
          });
      } catch (err) {
        psBusy = false;
        if (!psFailed) say(`the PowerShell stats call failed: ${err?.message ?? err}`);
        psFailed = true;
      }
    }
    fetchLhmTemp(deps.fetch).then(t => { slow = { ...slow, cpuTempC: t }; }, () => {});
  };
  slowTick();
  const fastTimer = timers.setInterval(fastTick, REPORT_EVERY_MS);
  const slowTimer = timers.setInterval(slowTick, SLOW_EVERY_MS);

  // Sessions, from the hook script.
  const sessions = new Map();
  const server = createHookServer(deps.http, (evt) => {
    const now = timers.now();
    if (applyHookEvent(sessions, evt, now)) {
      pruneSessions(sessions, now);
      loop?.nudge();
    }
  }, onUsage);
  const port = deps.hookPort ?? HOOK_PORT;
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => { server.off('error', reject); resolve(); });
    });
  } catch (err) {
    timers.clearInterval(fastTimer);
    timers.clearInterval(slowTimer);
    timers.clearInterval(startAppsTimer);
    if (usageTimer !== null) timers.clearTimeout(usageTimer);
    throw new Error(err?.code === 'EADDRINUSE'
      ? `port ${port} is in use (is another Desk helper running?)` : `the hook listener failed: ${err?.message ?? err}`);
  }
  server.on('error', err => say(`hook listener error: ${err?.message ?? err}`));
  say(`listening for Claude Code hooks on 127.0.0.1:${server.address()?.port ?? port}`);

  // Music: the Windows media session (Windows only) and the Spicetify add-on's socket, with its
  // token made on the first start. A bridge failure leaves the add-on off and everything else running.
  const media = createWindowsMedia({ spawn: deps.spawn, timers, say, platform: deps.platform, env });
  let spicetify = null;
  if (deps.WebSocketServer) {
    const spicetifyToken = ensureSpicetifyToken(fs, path.join(root, 'data', 'desk-spicetify-token'));
    if (!spicetifyToken) say('could not write data/desk-spicetify-token, so the Spotify add-on is off');
    else {
      const bridge = createSpicetifyBridge({
        http: deps.http, WebSocketServer: deps.WebSocketServer, token: spicetifyToken, timers, say, port: deps.spicetifyPort,
      });
      try {
        await bridge.start();
        spicetify = bridge;
      } catch (err) {
        say(`${err?.message ?? err}; the Spotify add-on is off`);
      }
    }
  }

  // The add-on watch needs the bridge; without one the add-on state is always 'off' (no Fix button: it can't help).
  const addonWatch = spicetify
    ? createAddonWatch({ bridge: spicetify, windows: media, execFile: deps.execFile, timers, platform: deps.platform })
    : null;
  // Without our add-on installed there is nothing to fix, so its state is 'off' and Spotify just works through Windows.
  const appData = envVarAnyCase(env, 'APPDATA');
  const addonFile = appData ? path.join(appData, 'spicetify', 'Extensions', 'tabletdock-spotify.js') : null;
  const addonInstalled = () => { try { return addonFile !== null && fs.statSync(addonFile).isFile(); } catch { return false; } };
  const addonState = (now) => {
    const state = addonWatch ? addonWatch.addonState(now) : 'off';
    return state === 'missing' && !addonInstalled() ? 'off' : state;
  };
  const musicNow = () => {
    const now = timers.now();
    const { music, lists } = pickMusic(spicetify, media, now);
    return { music, lists, addon: addonState(now) };
  };
  const musicArt = (hash) => {
    const fromAddon = spicetify?.art(hash);
    if (fromAddon) return fromAddon;
    const w = media.art();
    return w && w.hash === hash ? { bytes: w.bytes, mime: w.mime } : null;
  };
  /** Commands go to the source Desk shows: Spicetify (the only one that plays a uri) or the Windows session. */
  const musicCommand = (command) => {
    const { music } = pickMusic(spicetify, media, timers.now());
    if (music?.source === 'spicetify' && spicetify) return spicetify.command(command);
    // With nothing playing (Spotify idle, or between songs) a Recently played row can still start, through the add-on.
    if (command?.cmd === 'playUri') return !music && spicetify?.connected() ? spicetify.command(command) : false;
    return media.command(command);
  };
  // The Fix button: spicetify is looked up once, now; a later install needs a helper restart to be found.
  const spicetifyFix = createSpicetifyFix({
    execFile: deps.execFile, resolveSpicetify: () => resolveSpicetify(env, fs, deps.platform), timers, say,
  });
  const musicChanged = () => loop?.musicChanged();
  media.onChange(() => { addonWatch?.update(); musicChanged(); });
  spicetify?.onChange(() => { addonWatch?.update(); musicChanged(); });
  addonWatch?.onChange(musicChanged);
  // Spicetify state that goes quiet (older than SPICETIFY_FRESH_MS) hands over to Windows with no change event.
  const musicTimer = timers.setInterval(musicChanged, SPICETIFY_FRESH_MS);

  loop = connectLoop({
    url,
    token,
    WebSocket: deps.WebSocket,
    timers,
    log: say,
    getReport: () => {
      pruneSessions(sessions, timers.now());
      return buildReport({ ...fast, ...slow }, sessions, usage);
    },
    // On Windows no catalog goes out until the first Get-StartApps call has finished: a file-only catalog would make
    // the server prune every Start app's logo and drop those apps from the dock. A failed call sets startList to [].
    getCatalog: () => (win && startList === null ? null : publicCatalog(catalog)),
    getIcons: currentIcons,
    readIcon,
    onLaunch: async (id) => {
      refreshApps({ regenerate: false });
      const table = catalog;
      const entry = table.find(a => a.id === id);
      const result = await launchApp(table, id, deps.spawn,
        (e, err) => say(`${e.label} failed to start: ${err?.message ?? err}`), env, timers);
      if (result.ok) say(`Opened ${entry.label} from Desk`);
      else say(`Did not open ${JSON.stringify(String(id).slice(0, 40))} from Desk: ${result.error}`);
      return result;
    },
    getMusic: musicNow,
    getMusicArt: musicArt,
    onMusicCommand: musicCommand,
    onMusicRecent: (uris) => spicetify?.noteRecent(uris),
    onMusicFix: () => spicetifyFix.run(),
  });
  media.start();
  addonWatch?.start();

  // process.kill with signal 0 only (processGone): it checks a process is there and never kills anything.
  const kill = deps.kill ?? ((pid, sig) => process.kill(pid, sig));
  // A closed Claude Code window leaves Desk within a minute.
  const pidTimer = timers.setInterval(() => {
    if (dropGoneSessions(sessions, kill)) loop.nudge();
  }, PID_CHECK_EVERY_MS);

  let watchTimer = null;
  let stopping = null;
  const stop = () => {
    stopping ??= (async () => {
      if (watchTimer !== null) timers.clearInterval(watchTimer);
      watchTimer = null;
      timers.clearInterval(pidTimer);
      iconStopped = true;
      try { iconChild?.kill(); } catch { /* already gone */ }
      iconChild = null;
      loop.stop();
      timers.clearInterval(musicTimer);
      addonWatch?.stop();
      media.stop();
      timers.clearInterval(fastTimer);
      timers.clearInterval(slowTimer);
      timers.clearInterval(startAppsTimer);
      if (usageTimer !== null) timers.clearTimeout(usageTimer);
      writeUsage(); // a pending write is not lost
      await spicetify?.stop();
      server.closeAllConnections?.();
      await new Promise(resolve => server.close(() => resolve()));
    })();
    return stopping;
  };

  if (supPid !== null) {
    const exit = deps.exit ?? (code => process.exit(code));
    watchTimer = timers.setInterval(() => {
      if (!processGone(kill, supPid)) return;
      say(`TabletDock (pid ${supPid}) is gone; exiting`);
      stop().finally(() => exit(0));
    }, SUPERVISOR_WATCH_MS);
  }

  return { stop };
}

async function main() {
  const root = process.env.TABLETDOCK_HOME || path.join(nodeOs.homedir(), '.tabletdock');
  const log = line => console.log(line);
  // The ws package's server, for the Spotify add-on; without it the add-on stays off and the rest runs.
  const { WebSocketServer } = await import('ws').catch(() => ({ WebSocketServer: undefined }));
  const helper = await startHelper({
    root,
    env: process.env,
    platform: process.platform,
    fs: nodeFs,
    os: nodeOs,
    http: nodeHttp,
    execFile: nodeExecFile,
    spawn: nodeSpawn,
    fetch: globalThis.fetch,
    WebSocket: globalThis.WebSocket,
    WebSocketServer,
    timers: REAL_TIMERS,
    log,
  });
  if (!helper) process.exit(0);
  for (const signal of ['SIGHUP', 'SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      log(`[desk-helper] ${new Date().toISOString()} ${signal}; exiting`);
      helper.stop().finally(() => process.exit(0));
      setTimeout(() => process.exit(0), 2000).unref();
    });
  }
}

const invokedDirectly = (() => {
  if (!process.argv[1]) return false;
  const a = path.resolve(process.argv[1]);
  const b = fileURLToPath(import.meta.url);
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
})();
if (invokedDirectly) {
  main().catch(err => {
    console.error(`[desk-helper] ${new Date().toISOString()} fatal: ${err?.message ?? err}`);
    process.exit(1);
  });
}
