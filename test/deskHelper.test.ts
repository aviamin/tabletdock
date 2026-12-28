import { test, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parseHelperReport } from '@shared';
import {
  readEnvToken,
  readEnvVar,
  loadApps,
  resolveDefaults,
  parseStartApps,
  launchApp,
  appEnv,
  LAUNCH_WAIT_MS,
  cpuPct,
  memStats,
  diskStats,
  parsePsStats,
  PS_STATS,
  dropGoneSessions,
  PID_CHECK_EVERY_MS,
  parseLhmTemp,
  fetchLhmTemp,
  labelFor,
  applyHookEvent,
  pruneSessions,
  buildReport,
  backoffMs,
  createHookServer,
  connectLoop,
  startHelper,
  HOOK_MAX_BYTES,
  HOOK_PORT,
  NO_TOKEN_MESSAGE,
  APP_ID,
  explorerPath,
  startAppId,
  startAppIcon,
  buildCatalog,
  publicCatalog,
  fitCatalog,
  parseUsage,
  loadUsage,
  saveUsage,
  MAX_CATALOG,
  CATALOG_MAX_BYTES,
  START_APPS_EVERY_MS,
  USAGE_WRITE_EVERY_MS,
  ICON_ARGS,
  ICON_SCRIPT,
  ICON_MAX_BYTES,
  ICON_FRAME_MAX_BYTES,
  ICON_TIMEOUT_MS,
  MEDIA_ARGS,
  iconTarget,
  planIconJobs,
  extractIcons,
  loadIconIndex,
  type DeskAppEntry,
  type HelperSession,
} from '../helper/desk-helper.mjs';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-helper-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const ROOT = 'C:\\Users\\sam\\Garden';
const app = (over: Partial<DeskAppEntry> = {}): DeskAppEntry =>
  ({ id: 'files', label: 'Files', icon: 'folder', command: 'explorer.exe', args: [], ...over });

/** A fake spawn whose child emits 'spawn' soon after (like Node), or 'error' (like a missing .exe), or nothing. */
function fakeSpawn(outcome: 'spawn' | 'error' | 'silent' = 'spawn') {
  const calls: { cmd: string; args: string[]; opts: Record<string, unknown> }[] = [];
  let unrefs = 0;
  const spawn = (cmd: string, args: string[], opts: Record<string, unknown>) => {
    calls.push({ cmd, args, opts });
    const child = {
      unref() { unrefs++; },
      on(evt: string, fn: (err?: Error) => void) {
        if (evt === 'spawn' && outcome === 'spawn') queueMicrotask(() => fn());
        if (evt === 'error' && outcome === 'error') {
          queueMicrotask(() => fn(Object.assign(new Error('spawn gone.exe ENOENT'), { code: 'ENOENT' })));
        }
        return child;
      },
    };
    return child;
  };
  return { spawn, calls, unrefs: () => unrefs };
}

// ------------------------------------------------------------ .env

test('readEnvToken reads TABLETDOCK_TOKEN from .env text', () => {
  expect(readEnvToken('GROQ_API_KEY=x\nTABLETDOCK_TOKEN=abc123\n')).toBe('abc123');
  expect(readEnvToken('TABLETDOCK_TOKEN="quoted value"\r\n')).toBe('quoted value');
  expect(readEnvToken("TABLETDOCK_TOKEN='single'")).toBe('single');
  expect(readEnvToken('  TABLETDOCK_TOKEN = spaced  ')).toBe('spaced');
  expect(readEnvToken('# TABLETDOCK_TOKEN=commented')).toBeNull();
  expect(readEnvToken('TABLETDOCK_TOKEN=')).toBeNull();
  expect(readEnvToken('OTHER_TABLETDOCK_TOKEN=nope')).toBeNull();
  expect(readEnvToken('')).toBeNull();
  expect(readEnvVar('TABLETDOCK_SERVER_URL=ws://x:1/helper/ws', 'TABLETDOCK_SERVER_URL')).toBe('ws://x:1/helper/ws');
});

// ------------------------------------------------------------ apps

test('launch only runs listed apps', async () => {
  const s = fakeSpawn();
  const entries = [app(), app({ id: 'browser', label: 'Browser', icon: 'globe', args: ['https://www.google.com'] })];
  expect(await launchApp(entries, 'nope', s.spawn)).toEqual({ ok: false, error: 'Not on the PC list' });
  expect((await launchApp(entries, '..\\..\\cmd', s.spawn)).ok).toBe(false);
  expect((await launchApp(entries, 'explorer.exe', s.spawn)).ok).toBe(false);
  expect(s.calls).toHaveLength(0);

  expect(await launchApp(entries, 'browser', s.spawn)).toEqual({ ok: true });
  expect(s.calls).toHaveLength(1);
  expect(s.calls[0].cmd).toBe('explorer.exe');
  expect(s.calls[0].args).toEqual(['https://www.google.com']);
  expect(s.calls[0].opts).toMatchObject({ shell: false, detached: true, stdio: 'ignore' });
  expect(s.unrefs()).toBe(1);
});

test('launch reports a spawn that throws', async () => {
  const spawn = () => { throw Object.assign(new Error('spawn EINVAL'), { code: 'EINVAL' }); };
  expect(await launchApp([app()], 'files', spawn)).toEqual({ ok: false, error: "The PC couldn't open it" });
});

test('a .cmd command is refused', async () => {
  const file = path.join(dir, 'desk-apps.json');
  fs.writeFileSync(file, JSON.stringify([
    app({ id: 'code', command: 'C:\\Users\\sam\\AppData\\Local\\Programs\\Microsoft VS Code\\bin\\code.cmd' }),
    app({ id: 'batty', command: 'C:\\tools\\run.BAT' }),
    app({ id: 'spaced', command: 'run.cmd ' }),
    app({ id: 'files' }),
  ]));
  const apps = loadApps(fs, file, () => { throw new Error('defaults must not run'); });
  expect(apps.map(a => a.id)).toEqual(['files']);

  // launchApp refuses one too, even if it reached the list some other way.
  const s = fakeSpawn();
  expect((await launchApp([app({ id: 'code', command: 'code.cmd' })], 'code', s.spawn)).ok).toBe(false);
  expect((await launchApp([app({ id: 'b', command: 'x.bat' })], 'b', s.spawn)).ok).toBe(false);
  expect(s.calls).toHaveLength(0);
});

/**
 * A fake fs for resolveDefaults: lstatSync succeeds only for the given paths, the way an App Execution Alias
 * (a reparse point) behaves. existsSync is always false, as it is for such an alias on Node 26.
 */
function lstatFs(present: string[], seen?: string[]) {
  return {
    existsSync: () => false,
    lstatSync: (p: string) => {
      seen?.push(p);
      if (present.includes(p)) return {};
      throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
    },
  };
}

const EXPLORER = 'C:\\WINDOWS\\explorer.exe';
const SYS = { SystemRoot: 'C:\\WINDOWS' };

test('defaults skip apps that are not found', () => {
  const noFs = lstatFs([]);
  const apps = resolveDefaults({ ...SYS, LOCALAPPDATA: 'C:\\Users\\sam\\AppData\\Local' }, noFs, []);
  const ids = apps.map(a => a.id);
  expect(ids).not.toContain('vscode');
  expect(ids).not.toContain('claude');
  expect(ids).not.toContain('spotify');
  expect(ids).not.toContain('terminal'); // no wt.exe in WindowsApps
  expect(apps).toEqual([
    { id: 'browser', label: 'Browser', icon: 'globe', command: EXPLORER, args: ['https://www.google.com'] },
    { id: 'files', label: 'Files', icon: 'folder', command: EXPLORER, args: [] },
  ]);
  // No SystemRoot or LOCALAPPDATA at all: explorer.exe from C:\Windows, no VS Code or Terminal, and no crash.
  expect(resolveDefaults({}, noFs, null)).toEqual([
    { id: 'browser', label: 'Browser', icon: 'globe', command: 'C:\\Windows\\explorer.exe', args: ['https://www.google.com'] },
    { id: 'files', label: 'Files', icon: 'folder', command: 'C:\\Windows\\explorer.exe', args: [] },
  ]);
});

test('defaults use absolute paths, never a bare name', () => {
  const local = 'C:\\Users\\sam\\AppData\\Local';
  const wtExe = path.win32.join(local, 'Microsoft', 'WindowsApps', 'wt.exe');
  const apps = resolveDefaults({ ...SYS, LOCALAPPDATA: local }, lstatFs([wtExe]),
    parseStartApps('{"Name":"Claude","AppID":"A!B"}'));
  expect(apps.find(a => a.id === 'terminal')).toEqual({ id: 'terminal', label: 'Terminal', icon: 'terminal', command: wtExe, args: [] });
  expect(apps.map(a => a.id)).toEqual(['claude', 'terminal', 'browser', 'files']);
  for (const a of apps) expect(path.win32.isAbsolute(a.command)).toBe(true);
});

test('Terminal is kept when wt.exe is an App Execution Alias', () => {
  // The alias is a reparse point: existsSync says false and statSync throws EACCES, but lstatSync succeeds.
  const local = 'C:\\Users\\sam\\AppData\\Local';
  const wtExe = path.win32.join(local, 'Microsoft', 'WindowsApps', 'wt.exe');
  const aliasFs = {
    existsSync: () => false,
    statSync: () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); },
    lstatSync: (p: string) => {
      if (p === wtExe) return { isSymbolicLink: () => false };
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    },
  };
  expect(resolveDefaults({ ...SYS, LOCALAPPDATA: local }, aliasFs, []).find(a => a.id === 'terminal'))
    .toEqual({ id: 'terminal', label: 'Terminal', icon: 'terminal', command: wtExe, args: [] });
});

test('VS Code is a default when Code.exe exists', () => {
  const codeExe = path.win32.join('C:\\Users\\sam\\AppData\\Local', 'Programs', 'Microsoft VS Code', 'Code.exe');
  const seen: string[] = [];
  const someFs = lstatFs([codeExe], seen);
  const apps = resolveDefaults({ LOCALAPPDATA: 'C:\\Users\\sam\\AppData\\Local' }, someFs, []);
  expect(apps.find(a => a.id === 'vscode')).toEqual({ id: 'vscode', label: 'VS Code', icon: 'code', command: codeExe, args: [] });
  expect(seen).toContain(codeExe);
});

test('packaged apps use shell:AppsFolder', () => {
  const startApps = parseStartApps(JSON.stringify([
    { Name: 'Claude', AppID: 'Claude_pzs8sxrjxfjjc!Claude' },
    { Name: 'Spotify', AppID: 'SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify' },
    { Name: 'Claude Code Helper', AppID: 'wrong!one' },
  ]));
  const apps = resolveDefaults(SYS, lstatFs([]), startApps);
  expect(apps.find(a => a.id === 'claude')).toEqual({
    id: 'claude', label: 'Claude', icon: 'claude', command: EXPLORER,
    args: ['shell:AppsFolder\\Claude_pzs8sxrjxfjjc!Claude'],
  });
  expect(apps.find(a => a.id === 'spotify')).toEqual({
    id: 'spotify', label: 'Spotify', icon: 'music', command: EXPLORER,
    args: ['shell:AppsFolder\\SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify'],
  });
  // ConvertTo-Json gives a bare object for one app; names match case-insensitively.
  expect(parseStartApps(JSON.stringify({ Name: 'claude', AppID: 'A!B' }))).toEqual([{ name: 'claude', appId: 'A!B' }]);
  expect(resolveDefaults({}, lstatFs([]), parseStartApps('{"Name":"claude","AppID":"A!B"}'))
    .find(a => a.id === 'claude')?.args).toEqual(['shell:AppsFolder\\A!B']);
  expect(parseStartApps('not json')).toEqual([]);
  expect(parseStartApps('')).toEqual([]);
  expect(parseStartApps(JSON.stringify([{ Name: 'Claude' }, null, 5, { Name: 'X', AppID: '' }]))).toEqual([]);
});

test('bad app entries are dropped', () => {
  const file = path.join(dir, 'desk-apps.json');
  fs.writeFileSync(file, JSON.stringify([
    { id: 'nocmd', label: 'No command', icon: 'app' },
    { id: 'blank', label: 'Blank', icon: 'app', command: '   ' },
    { id: 'Bad Id', label: 'Bad', icon: 'app', command: 'x.exe' },
    { id: '..\\..\\cmd', label: 'Bad', icon: 'app', command: 'x.exe' },
    { id: 'nolabel', icon: 'app', command: 'x.exe' },
    { id: 'badargs', label: 'Bad args', icon: 'app', command: 'x.exe', args: ['ok', 5] },
    'not an object',
    null,
    { id: 'files', label: 'Files', icon: 'folder', command: 'explorer.exe' },
    { id: 'files', label: 'Files again', icon: 'folder', command: 'explorer.exe' },
    { id: 'odd-icon', label: 'Odd', icon: 'rocket', command: 'odd.exe', args: ['--x'] },
  ]));
  const lines: string[] = [];
  const apps = loadApps(fs, file, () => [], (l: string) => lines.push(l));
  expect(apps).toEqual([
    { id: 'files', label: 'Files', icon: 'folder', command: 'explorer.exe', args: [] },
    { id: 'odd-icon', label: 'Odd', icon: 'app', command: 'odd.exe', args: ['--x'] },
  ]);
  expect(lines.some(l => /dropped/i.test(l))).toBe(true);

  // A file that isn't a JSON array gives no apps and is never overwritten.
  fs.writeFileSync(file, '{ broken');
  expect(loadApps(fs, file, () => [app()])).toEqual([]);
  expect(fs.readFileSync(file, 'utf8')).toBe('{ broken');
});

test('apps stop at 12', () => {
  const file = path.join(dir, 'desk-apps.json');
  fs.writeFileSync(file, JSON.stringify(Array.from({ length: 20 }, (_, i) => app({ id: `a${i}` }))));
  expect(loadApps(fs, file, () => [])).toHaveLength(12);
});

test('defaults are written on first run', () => {
  const file = path.join(dir, 'data', 'desk-apps.json');
  let calls = 0;
  const defaults = () => { calls++; return [app(), app({ id: 'terminal', label: 'Terminal', icon: 'terminal', command: 'wt.exe' })]; };
  const first = loadApps(fs, file, defaults);
  expect(first.map(a => a.id)).toEqual(['files', 'terminal']);
  expect(calls).toBe(1);
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(first);
  // The second run reads the file and never resolves defaults again.
  expect(loadApps(fs, file, defaults)).toEqual(first);
  expect(calls).toBe(1);
});

// ------------------------------------------------------------ stats

const cpu = (user: number, idle: number) => ({ model: 'x', speed: 1, times: { user, nice: 0, sys: 0, idle, irq: 0 } });

test('cpu percent from two samples', () => {
  const prev = [cpu(100, 900), cpu(200, 800)];
  const next = [cpu(150, 950), cpu(300, 900)]; // busy 150 of 300
  expect(cpuPct(prev, next)).toBe(50);
  expect(cpuPct(prev, prev)).toBeNull(); // no time passed
  expect(cpuPct(null, next)).toBeNull();
  expect(cpuPct([cpu(0, 0)], [cpu(0, 100)])).toBe(0);
});

test('memory and disk stats in GB', () => {
  const GB = 1024 ** 3;
  expect(memStats({ totalmem: () => 16 * GB, freemem: () => 6 * GB })).toEqual({ memUsedGb: 10, memTotalGb: 16 });
  const statfs = () => ({ bsize: 4096, blocks: (500 * GB) / 4096, bavail: (123.46 * GB) / 4096 });
  expect(diskStats({ statfsSync: statfs }, 'C:\\')).toEqual({ diskFreeGb: 123.5, diskTotalGb: 500 });
  expect(diskStats({ statfsSync: () => { throw new Error('no'); } }, 'C:\\')).toEqual({ diskFreeGb: null, diskTotalGb: null });
});

test('parsePsStats handles no battery', () => {
  // A desktop: no Win32_Battery, so both battery fields are null.
  expect(parsePsStats('{"batteryPct":null,"batteryStatus":null,"netDownBps":2097152,"netUpBps":4096}'))
    .toEqual({ batteryPct: null, charging: null, netDownBps: 2097152, netUpBps: 4096 });
  expect(parsePsStats('{"batteryPct":81,"batteryStatus":1,"netDownBps":0,"netUpBps":0}'))
    .toEqual({ batteryPct: 81, charging: false, netDownBps: 0, netUpBps: 0 });
  expect(parsePsStats('{"batteryPct":40,"batteryStatus":2,"netDownBps":null}'))
    .toEqual({ batteryPct: 40, charging: true, netDownBps: null, netUpBps: null });
  expect(parsePsStats('{"batteryPct":40,"batteryStatus":6}').charging).toBe(true);
  const none = { batteryPct: null, charging: null, netDownBps: null, netUpBps: null };
  expect(parsePsStats('garbage')).toEqual(none);
  expect(parsePsStats('')).toEqual(none);
});

test('the network is whole bytes per second, down and up, so idle Wi-Fi is not 0', () => {
  // About 3.8 KB/s idle: the old MB/s figure rounded this to 0.00.
  expect(parsePsStats('{"netDownBps":3891.6,"netUpBps":1210.2}')).toMatchObject({ netDownBps: 3892, netUpBps: 1210 });
  expect(parsePsStats('{"netDownBps":-5,"netUpBps":"12"}')).toMatchObject({ netDownBps: null, netUpBps: null });
  expect('netDownMBps' in parsePsStats('{"netBytesPerSec":1048576}')).toBe(false); // the old field is gone
  // One query, both sums.
  expect(PS_STATS).toContain('BytesReceivedPersec');
  expect(PS_STATS).toContain('BytesSentPersec');
  expect(PS_STATS).toContain('netDownBps');
  expect(PS_STATS).toContain('netUpBps');
  expect(PS_STATS.match(/Win32_PerfFormattedData_Tcpip_NetworkInterface/g)).toHaveLength(1);
  // Reports carry both and no longer the MB/s field.
  const report = buildReport({ netDownBps: 3892, netUpBps: 1210 }, new Map(), null);
  expect(report.stats).toMatchObject({ netDownBps: 3892, netUpBps: 1210 });
  expect('netDownMBps' in report.stats).toBe(false);
});

test('LibreHardwareMonitor absent gives null temperature', async () => {
  const refused = () => Promise.reject(new TypeError('fetch failed'));
  expect(await fetchLhmTemp(refused)).toBeNull();
  const notJson = () => Promise.resolve({ ok: true, json: () => Promise.reject(new SyntaxError('bad')) });
  expect(await fetchLhmTemp(notJson)).toBeNull();
  const urls: string[] = [];
  const tree = {
    Text: 'Sensor', Children: [{ Text: 'DESKTOP', Children: [{ Text: 'Intel Core i7', Children: [
      { Text: 'Powers', Children: [{ Text: 'CPU Package', Value: '12.3 W' }] },
      { Text: 'Temperatures', Children: [{ Text: 'CPU Core #1', Value: '50.0 °C' }, { Text: 'CPU Package', Value: '57,5 °C' }] },
    ] }] }],
  };
  const lhm = (u: string) => { urls.push(u); return Promise.resolve({ ok: true, json: () => Promise.resolve(tree) }); };
  expect(await fetchLhmTemp(lhm)).toBe(57.5);
  expect(urls).toEqual(['http://127.0.0.1:8085/data.json']);
  expect(parseLhmTemp(tree)).toBe(57.5);
  expect(parseLhmTemp({ Text: 'Sensor', Children: [] })).toBeNull();
  expect(parseLhmTemp(null)).toBeNull();
});

// ------------------------------------------------------------ sessions

test('labels from cwd', () => {
  expect(labelFor(`${ROOT}\\.worktrees\\lane-c`)).toBe('Lane C');
  expect(labelFor(`${ROOT}\\.worktrees\\lane-c\\server`)).toBe('server');
  expect(labelFor('c:/users/sam/garden/.worktrees/lane-b')).toBe('Lane B');
  expect(labelFor(`${ROOT}\\.worktrees\\fix-login`)).toBe('Fix Login');
  expect(labelFor(ROOT)).toBe('Garden');
  expect(labelFor(`${ROOT}\\`)).toBe('Garden');
  expect(labelFor(`${ROOT}\\server`)).toBe('server');
  expect(labelFor('C:\\Users\\sam\\Garden-old')).toBe('Garden-old');
  expect(labelFor('D:\\work\\side-project')).toBe('side-project');
  expect(labelFor(`${ROOT}\\.worktrees\\lane-c`, 'Privacy pass')).toBe('Privacy pass');
  expect(labelFor(`${ROOT}\\.worktrees\\lane-c`, '   ')).toBe('Lane C');
  expect(labelFor('')).toBe('Claude Code');
  expect(labelFor('D:\\x', 'y'.repeat(60))).toHaveLength(40);
});

test('a session in any other folder is labelled with that folder name', () => {
  expect(labelFor('C:\\Users\\sam\\code\\garden-app')).toBe('garden-app');
  expect(labelFor('C:\\Users\\sam\\code\\garden-app\\src')).toBe('src');
  expect(labelFor('/home/sam/code/garden-app/')).toBe('garden-app');
});

test('hook events map to states', () => {
  const sessions = new Map<string, HelperSession>();
  const cwd = `${ROOT}\\.worktrees\\lane-c`;
  let t = Date.parse('2026-11-27T10:00:00Z');
  const ev = (event: string, extra: Record<string, unknown> = {}) =>
    applyHookEvent(sessions, { sessionId: 's1', cwd, event, ...extra }, (t += 1000));
  const state = () => sessions.get('s1')?.state;

  expect(ev('SessionStart')).toBe(true);
  expect(sessions.get('s1')).toEqual({ id: 's1', label: 'Lane C', state: 'idle', doing: '', updatedAt: new Date(t).toISOString() });
  ev('UserPromptSubmit'); expect(state()).toBe('working');
  ev('PreToolUse', { doing: 'Running Bash' }); expect(state()).toBe('working');
  expect(sessions.get('s1')?.doing).toBe('Running Bash');
  ev('PostToolUse', { doing: 'Task 3 of 9: Privacy' }); expect(state()).toBe('working');
  expect(sessions.get('s1')?.doing).toBe('Task 3 of 9: Privacy');
  ev('Notification', { notificationType: 'permission_prompt', doing: 'Claude needs your permission to use Bash' });
  expect(state()).toBe('approve');
  expect(sessions.get('s1')?.doing).toBe('Claude needs your permission to use Bash');
  ev('UserPromptSubmit'); expect(state()).toBe('working');
  ev('Notification', { notificationType: 'agent_needs_input' }); expect(state()).toBe('approve');
  ev('Notification', { notificationType: 'idle_prompt' }); expect(state()).toBe('done');
  ev('UserPromptSubmit');
  ev('Stop'); expect(state()).toBe('done');
  expect(sessions.get('s1')?.updatedAt).toBe(new Date(t).toISOString());

  // Unknown events and notification types change nothing.
  const before = { ...sessions.get('s1') };
  expect(ev('Notification', { notificationType: 'auth_success' })).toBe(false);
  expect(ev('SubagentStop')).toBe(false);
  expect(sessions.get('s1')).toEqual(before);

  // A title wins over the cwd label and sticks for later events without one.
  ev('SessionStart', { title: 'Privacy pass' });
  expect(sessions.get('s1')?.label).toBe('Privacy pass');
  ev('UserPromptSubmit');
  expect(sessions.get('s1')?.label).toBe('Privacy pass');

  // An event for a session the helper never saw starts it (the helper restarted mid-session).
  applyHookEvent(sessions, { sessionId: 's2', cwd: ROOT, event: 'PreToolUse', doing: 'Running Read' }, t);
  expect(sessions.get('s2')).toMatchObject({ label: 'Garden', state: 'working', doing: 'Running Read' });

  expect(ev('SessionEnd')).toBe(true);
  expect(sessions.has('s1')).toBe(false);
  expect(applyHookEvent(sessions, { sessionId: 'never', cwd, event: 'SessionEnd' }, t)).toBe(false);

  // Bad events are ignored.
  for (const bad of [null, 'x', {}, { sessionId: '', cwd, event: 'Stop' }, { sessionId: 5, event: 'Stop' },
    { sessionId: 'x'.repeat(129), cwd, event: 'Stop' }, { sessionId: 's3', cwd, event: 'Nope' }]) {
    expect(applyHookEvent(sessions, bad, t)).toBe(false);
  }
  expect([...sessions.keys()]).toEqual(['s2']);
});

test('a provided doing string is stored and capped at 120 characters', () => {
  const sessions = new Map<string, HelperSession>();
  const t = Date.parse('2026-11-27T10:00:00Z');
  applyHookEvent(sessions, { sessionId: 's1', cwd: ROOT, event: 'PreToolUse', doing: `  ${'a'.repeat(200)}  ` }, t);
  expect(sessions.get('s1')?.doing).toBe('a'.repeat(120));
  applyHookEvent(sessions, { sessionId: 's1', cwd: ROOT, event: 'PreToolUse', doing: 'line one\nline\ttwo' }, t);
  expect(sessions.get('s1')?.doing).toBe('line one line two');
  // No doing keeps the last one; a non-string is ignored.
  applyHookEvent(sessions, { sessionId: 's1', cwd: ROOT, event: 'Stop', doing: 42 }, t);
  expect(sessions.get('s1')?.doing).toBe('line one line two');
  // SessionStart clears it.
  applyHookEvent(sessions, { sessionId: 's1', cwd: ROOT, event: 'SessionStart' }, t);
  expect(sessions.get('s1')?.doing).toBe('');
});

test('old sessions are pruned and the list is capped', () => {
  const sessions = new Map<string, HelperSession>();
  const t0 = Date.parse('2026-11-27T00:00:00Z');
  applyHookEvent(sessions, { sessionId: 'old-working', cwd: ROOT, event: 'PreToolUse' }, t0);
  applyHookEvent(sessions, { sessionId: 'old-done', cwd: ROOT, event: 'Stop' }, t0);
  pruneSessions(sessions, t0 + 7 * 3600_000);
  expect([...sessions.keys()]).toEqual(['old-done']);
  pruneSessions(sessions, t0 + 13 * 3600_000);
  expect(sessions.size).toBe(0);
  for (let i = 0; i < 40; i++) applyHookEvent(sessions, { sessionId: `s${i}`, cwd: ROOT, event: 'Stop' }, t0 + i);
  pruneSessions(sessions, t0 + 100);
  expect(sessions.size).toBe(32);
  expect(sessions.has('s0')).toBe(false);
  expect(sessions.has('s39')).toBe(true);
});

test('the report matches HelperReport', () => {
  const sessions = new Map<string, HelperSession>();
  const t = Date.parse('2026-11-27T10:00:00Z');
  applyHookEvent(sessions, { sessionId: 'a', cwd: ROOT, event: 'Stop' }, t);
  applyHookEvent(sessions, { sessionId: 'b', cwd: ROOT, event: 'PreToolUse' }, t + 5000);
  const stats = { cpuPct: 12.5, memUsedGb: 8, memTotalGb: 16, diskFreeGb: 100, diskTotalGb: 500,
    netDownBps: null, netUpBps: null, batteryPct: null, charging: null, cpuTempC: null };
  const report = buildReport(stats, sessions, null);
  expect('apps' in report).toBe(false); // the apps go in the catalog frame now
  expect(report.usage).toBeNull();
  expect(report.sessions.map(s => s.id)).toEqual(['b', 'a']); // newest first
  // The shared parser drops usage and the network fields until a later change; sessions already match.
  expect(parseHelperReport(report)).toMatchObject({ sessions: report.sessions });
  const usage = { fiveHour: { pct: 40, resetsAt: 1_800_000_000 }, sevenDay: null, at: '2026-11-28T10:00:00.000Z' };
  expect(buildReport(stats, sessions, usage).usage).toEqual(usage);
});

// ------------------------------------------------------------ the local listener

async function withServer(onEvent: (e: unknown) => void, fn: (port: number) => Promise<void>) {
  const server = createHookServer(http, onEvent);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  try { await fn((server.address() as { port: number }).port); } finally {
    server.closeAllConnections?.();
    await new Promise<void>(r => server.close(() => r()));
  }
}

test('the listener refuses non-hook paths and big bodies', async () => {
  const events: unknown[] = [];
  await withServer(e => events.push(e), async (port) => {
    const url = (p: string) => `http://127.0.0.1:${port}${p}`;
    const body = JSON.stringify({ sessionId: 's1', cwd: ROOT, event: 'Stop' });
    expect((await fetch(url('/hook'), { method: 'GET' })).status).toBe(404);
    expect((await fetch(url('/other'), { method: 'POST', body })).status).toBe(404);
    expect((await fetch(url('/hook/x'), { method: 'POST', body })).status).toBe(404);
    expect((await fetch(url('/'), { method: 'POST', body })).status).toBe(404);
    expect((await fetch(url('/hook'), { method: 'POST', body: 'not json' })).status).toBe(400);
    expect((await fetch(url('/hook'), { method: 'POST', body: '[1,2]' })).status).toBe(400);
    const big = JSON.stringify({ sessionId: 's1', cwd: ROOT, event: 'Stop', doing: 'x'.repeat(HOOK_MAX_BYTES) });
    // Too big by Content-Length, and too big while streaming (chunked, no Content-Length): a real 413 both times.
    expect((await fetch(url('/hook'), { method: 'POST', body: big })).status).toBe(413);
    const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(big)); c.close(); } });
    expect((await fetch(url('/hook'), { method: 'POST', body: stream, duplex: 'half' } as RequestInit)).status).toBe(413);
    // A web page in a browser sends an Origin; the hook script never does.
    expect((await fetch(url('/hook'), { method: 'POST', body, headers: { Origin: 'https://evil.example' } })).status).toBe(403);
    expect(events).toHaveLength(0);

    expect((await fetch(url('/hook'), { method: 'POST', body })).status).toBe(204);
    expect(events).toEqual([{ sessionId: 's1', cwd: ROOT, event: 'Stop' }]);
  });
  expect(HOOK_MAX_BYTES).toBe(16 * 1024);
});

test('the listener uses port 8917 and a 5 s request timeout', () => {
  expect(HOOK_PORT).toBe(8917);
  const server = createHookServer(http, () => {});
  expect(server.requestTimeout).toBe(5000);
});

// ------------------------------------------------------------ the server socket

/** A stand-in for the WebSocket client: tests drive open, message and close by hand. */
class FakeWs {
  static all: FakeWs[] = [];
  sent: string[] = [];
  listeners: Record<string, ((e: any) => void)[]> = {};
  readyState = 0;
  closed = false;
  constructor(public url: string) { FakeWs.all.push(this); }
  addEventListener(type: string, fn: (e: any) => void) { (this.listeners[type] ??= []).push(fn); }
  send(data: string) { this.sent.push(data); }
  close() { this.closed = true; }
  fire(type: string, e: any = {}) { if (type === 'open') this.readyState = 1; for (const fn of this.listeners[type] ?? []) fn(e); }
}

function fakeTimers() {
  let t = 0;
  let id = 0;
  const due = new Map<number, { at: number; fn: () => void; every?: number }>();
  const timers = {
    setTimeout: (fn: () => void, ms: number) => { due.set(++id, { at: t + ms, fn }); return id; },
    clearTimeout: (h: unknown) => { due.delete(h as number); },
    setInterval: (fn: () => void, ms: number) => { due.set(++id, { at: t + ms, fn, every: ms }); return id; },
    clearInterval: (h: unknown) => { due.delete(h as number); },
    now: () => t,
    advance(ms: number) {
      const end = t + ms;
      for (;;) {
        const next = [...due.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > end) break;
        t = next[1].at;
        const [k, d] = next;
        if (d.every) d.at += d.every; else due.delete(k);
        d.fn();
      }
      t = end;
    },
    pending: () => due.size,
  };
  return timers;
}

beforeEach(() => { FakeWs.all = []; });

test('reconnect backoff is 1, 2, 4 ... 30 s', () => {
  expect([1, 2, 3, 4, 5, 6, 7, 20].map(backoffMs)).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
});

test('the socket says hello, reports every 5 s and answers launches', () => {
  const timers = fakeTimers();
  const launches: string[] = [];
  let reports = 0;
  const loop = connectLoop({
    url: 'ws://127.0.0.1:8789/helper/ws', token: 'tok-1', WebSocket: FakeWs as never, timers, log: () => {},
    getReport: () => { reports++; return { stats: {}, sessions: [], apps: [] }; },
    onLaunch: (id: string) => { launches.push(id); return id === 'files' ? { ok: true } : { ok: false, error: 'Not on the PC list' }; },
  });
  const ws = FakeWs.all[0];
  expect(ws.url).toBe('ws://127.0.0.1:8789/helper/ws');
  ws.fire('open');
  expect(JSON.parse(ws.sent[0])).toEqual({ type: 'hello', token: 'tok-1' });
  expect(Buffer.byteLength(ws.sent[0])).toBeLessThan(1024);
  expect(JSON.parse(ws.sent[1]).type).toBe('report'); // one right away, so stats show quickly
  timers.advance(5000);
  timers.advance(5000);
  expect(ws.sent.filter(s => JSON.parse(s).type === 'report')).toHaveLength(3);
  expect(reports).toBe(3);

  ws.fire('message', { data: JSON.stringify({ type: 'launch', app: 'files', requestId: 'r1' }) });
  ws.fire('message', { data: JSON.stringify({ type: 'launch', app: 'nope', requestId: 'r2' }) });
  ws.fire('message', { data: 'not json' });
  ws.fire('message', { data: JSON.stringify({ type: 'launch', app: 5, requestId: 'r3' }) });
  expect(launches).toEqual(['files', 'nope']);
  const answers = ws.sent.map(s => JSON.parse(s)).filter(m => m.type === 'launched');
  expect(answers).toEqual([
    { type: 'launched', requestId: 'r1', ok: true },
    { type: 'launched', requestId: 'r2', ok: false, error: 'Not on the PC list' },
  ]);
  loop.stop();
  expect(ws.closed).toBe(true);
  expect(timers.pending()).toBe(0);
});

test('a refused token backs off instead of hammering', () => {
  const timers = fakeTimers();
  const lines: string[] = [];
  const loop = connectLoop({
    url: 'ws://x/helper/ws', token: 'tok-1', WebSocket: FakeWs as never, timers, log: (l: string) => lines.push(l),
    getReport: () => ({ stats: {}, sessions: [], apps: [] }), onLaunch: () => ({ ok: true }),
  });
  const waits: number[] = [];
  for (let i = 0; i < 7; i++) {
    const ws = FakeWs.all[i];
    ws.fire('open');
    ws.fire('close', { code: 4401 });
    const before = timers.now();
    const count = FakeWs.all.length;
    while (FakeWs.all.length === count) timers.advance(500);
    waits.push(timers.now() - before);
  }
  expect(waits).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
  expect(lines.some(l => /refused the token/.test(l))).toBe(true);
  // A connection that stays up resets the backoff.
  const ws = FakeWs.all[FakeWs.all.length - 1];
  ws.fire('open');
  timers.advance(60_000);
  ws.fire('close', { code: 1006 });
  const before = timers.now();
  const count = FakeWs.all.length;
  while (FakeWs.all.length === count) timers.advance(500);
  expect(timers.now() - before).toBe(1000);
  loop.stop();
});

test('a constructor that throws (a bad URL) retries with backoff', () => {
  const timers = fakeTimers();
  let tries = 0;
  class Throws { constructor() { tries++; throw new SyntaxError('Invalid URL'); } }
  const loop = connectLoop({
    url: 'nope', token: 't', WebSocket: Throws as never, timers, log: () => {},
    getReport: () => ({ stats: {}, sessions: [], apps: [] }), onLaunch: () => ({ ok: true }),
  });
  expect(tries).toBe(1);
  timers.advance(1000);
  expect(tries).toBe(2);
  loop.stop();
  timers.advance(60_000);
  expect(tries).toBe(2);
});

// ------------------------------------------------------------ the whole helper

const START_APPS_CMD = 'Get-StartApps | Select-Object Name, AppID | ConvertTo-Json -Compress';
const isStartAppsCall = (args: string[]) => args.includes(START_APPS_CMD);
type ExecCb = (e: Error | null, out: string) => void;

function helperDeps(envText: string | null, extra: Record<string, unknown> = {}) {
  const root = dir;
  if (envText !== null) fs.writeFileSync(path.join(root, '.env'), envText);
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'desk-apps.json'), JSON.stringify([app()]));
  const lines: unknown[] = [];
  const timers = fakeTimers();
  return {
    lines,
    timers,
    deps: {
      root,
      env: {},
      platform: 'win32',
      fs,
      os: { cpus: () => [cpu(1, 1)], totalmem: () => 8 * 1024 ** 3, freemem: () => 4 * 1024 ** 3 },
      http,
      hookPort: 0,
      execFile: (_c: string, a: string[], _o: unknown, cb: ExecCb) =>
        cb(null, isStartAppsCall(a) ? '[]' : '{"batteryPct":50,"batteryStatus":1,"netDownBps":0,"netUpBps":0}'),
      spawn: fakeSpawn().spawn,
      fetch: () => Promise.reject(new Error('no LHM')),
      WebSocket: FakeWs,
      timers,
      log: (...args: unknown[]) => { lines.push(...args); },
      ...extra,
    },
  };
}

test('a plain ws: URL to another machine logs one warning, without credentials or the token', async () => {
  const { deps, lines, timers } = helperDeps('TABLETDOCK_TOKEN=tok-abc\n',
    { env: { TABLETDOCK_SERVER_URL: 'ws://sam:hunter2@192.168.1.5:8787/helper/ws' } });
  const h = await startHelper(deps as never);
  timers.advance(31_000);
  await h!.stop();
  const warns = lines.map(String).filter(l => /not encrypted/.test(l));
  expect(warns).toHaveLength(1);
  expect(warns[0]).toContain('192.168.1.5');
  for (const l of lines.map(String)) { expect(l).not.toContain('hunter2'); expect(l).not.toContain('tok-abc'); }
  for (const url of ['ws://127.0.0.1:8916/helper/ws', 'ws://localhost:8787/helper/ws', 'ws://[::1]:8787/helper/ws',
    'wss://aria.example/helper/ws']) {
    const again = helperDeps('TABLETDOCK_TOKEN=tok-abc\n', { env: { TABLETDOCK_SERVER_URL: url } });
    const h2 = await startHelper(again.deps as never);
    await h2!.stop();
    expect(again.lines.map(String).filter(l => /not encrypted/.test(l))).toEqual([]);
  }
});

test('no token means the helper is off', async () => {
  const { deps, lines } = helperDeps('GROQ_API_KEY=x\n');
  expect(await startHelper(deps as never)).toBeNull();
  expect(lines).toEqual([NO_TOKEN_MESSAGE]);
  expect(NO_TOKEN_MESSAGE).toBe('Desk helper off: no TABLETDOCK_TOKEN in .env');
  expect(FakeWs.all).toHaveLength(0);
  // No .env at all is the same.
  const again = helperDeps(null);
  fs.rmSync(path.join(dir, '.env'), { force: true });
  expect(await startHelper(again.deps as never)).toBeNull();
});

test('the token is never logged', async () => {
  const token = 'super-secret-token-9f8e7d';
  const { deps, lines, timers } = helperDeps(`TABLETDOCK_TOKEN=${token}\nTABLETDOCK_SERVER_URL=ws://127.0.0.1:8789/helper/ws\n`);
  const h = await startHelper(deps as never);
  expect(h).not.toBeNull();
  const ws = FakeWs.all[0];
  expect(ws.url).toBe('ws://127.0.0.1:8789/helper/ws');
  ws.fire('open');
  expect(JSON.parse(ws.sent[0])).toEqual({ type: 'hello', token });
  ws.fire('message', { data: JSON.stringify({ type: 'launch', app: 'files', requestId: 'r1' }) });
  ws.fire('message', { data: JSON.stringify({ type: 'launch', app: 'nope', requestId: 'r2' }) });
  ws.fire('error', { message: `boom ${token}` });
  ws.fire('close', { code: 4401, reason: 'unauthorized' });
  timers.advance(1000);
  FakeWs.all[1].fire('close', { code: 4000 });
  timers.advance(31_000);
  await h!.stop();
  expect(lines.length).toBeGreaterThan(0);
  for (const l of lines) expect(String(typeof l === 'string' ? l : JSON.stringify(l))).not.toContain(token);
});

test('an env TABLETDOCK_TOKEN wins over .env, and the report carries stats', async () => {
  const { deps, timers } = helperDeps('TABLETDOCK_TOKEN=from-file\n', { env: { TABLETDOCK_TOKEN: 'from-env' } });
  const h = await startHelper(deps as never);
  await new Promise(r => setTimeout(r, 10)); // let the first slow sample (fake PowerShell, fake LHM) settle
  const ws = FakeWs.all[0];
  expect(ws.url).toBe('ws://127.0.0.1:8916/helper/ws');
  ws.fire('open');
  expect(JSON.parse(ws.sent[0]).token).toBe('from-env');
  timers.advance(5000);
  const report = JSON.parse(ws.sent[ws.sent.length - 1]).report;
  // The shared parser drops usage and the network fields until a later change; sessions already match.
  expect(parseHelperReport(report)).toMatchObject({ sessions: report.sessions });
  expect(report.stats).toMatchObject({ memUsedGb: 4, memTotalGb: 8, batteryPct: 50, charging: false, cpuTempC: null });
  expect('apps' in report).toBe(false);
  expect(report.usage).toBeNull();
  await h!.stop();
});

// ------------------------------------------------------------ the supervisor watchdog

test('the helper exits when its supervisor is gone', async () => {
  let gone = false;
  const exits: number[] = [];
  const probes: unknown[][] = [];
  const { deps, lines, timers } = helperDeps('TABLETDOCK_TOKEN=tok-1\n', {
    env: { TABLETDOCK_PARENT_PID: '4242' },
    kill: (pid: number, sig: number) => {
      probes.push([pid, sig]);
      if (gone) throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
      if (probes.length === 2) throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' }); // alive
      return true;
    },
    exit: (code: number) => { exits.push(code); },
  });
  const h = await startHelper(deps as never);
  expect(h).not.toBeNull();
  timers.advance(5000);
  timers.advance(5000);
  expect(probes).toEqual([[4242, 0], [4242, 0]]);
  expect(exits).toEqual([]);
  gone = true;
  timers.advance(5000);
  await new Promise(r => setTimeout(r, 10)); // the helper's own stop runs first, then the exit
  expect(exits).toEqual([0]);
  expect(lines.map(String).some(l => l.includes('TabletDock (pid 4242)'))).toBe(true);
  // Everything was stopped: no timers left, no more probes.
  expect(timers.pending()).toBe(0);
});

test('no supervisor pid, no watchdog (helper)', async () => {
  const probes: unknown[] = [];
  const { deps, timers } = helperDeps('TABLETDOCK_TOKEN=tok-1\n', {
    kill: (...args: unknown[]) => { probes.push(args); throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' }); },
    exit: () => { throw new Error('must not exit'); },
  });
  const h = await startHelper(deps as never);
  timers.advance(60_000);
  expect(probes).toEqual([]);
  await h!.stop();
});

// ------------------------------------------------------------ review fixes

test('a launched app never inherits TABLETDOCK_PARENT_PID', async () => {
  // launchApp strips it from the env it passes...
  const s = fakeSpawn();
  expect(await launchApp([app()], 'files', s.spawn, undefined, { TABLETDOCK_PARENT_PID: '4242', PATH: 'p' })).toEqual({ ok: true });
  const env = (s.calls[0].opts as { env?: Record<string, string> }).env!;
  expect(env).toBeDefined();
  expect('TABLETDOCK_PARENT_PID' in env).toBe(false);
  expect(env.PATH).toBe('p');

  // ...and the helper drops it from its own environment once read (the watchdog keeps the pid).
  const procEnv: Record<string, string | undefined> = { TABLETDOCK_PARENT_PID: '4242' };
  const probes: unknown[] = [];
  const { deps, timers } = helperDeps('TABLETDOCK_TOKEN=tok-1\n', {
    env: procEnv,
    kill: (...args: unknown[]) => { probes.push(args); return true; },
    exit: () => {},
  });
  const h = await startHelper(deps as never);
  expect('TABLETDOCK_PARENT_PID' in procEnv).toBe(false);
  timers.advance(5000);
  expect(probes).toEqual([[4242, 0]]);
  await h!.stop();
});

test('a tool call keeps the task line', () => {
  const sessions = new Map<string, HelperSession>();
  let t = Date.parse('2026-11-27T10:00:00Z');
  const ev = (event: string, extra: Record<string, unknown> = {}) =>
    applyHookEvent(sessions, { sessionId: 's1', cwd: ROOT, event, ...extra }, (t += 1000));
  const doing = () => sessions.get('s1')?.doing;
  const state = () => sessions.get('s1')?.state;

  ev('SessionStart');
  ev('PreToolUse', { doing: 'Running Bash' });
  expect(doing()).toBe('Running Bash'); // no task yet: the tool shows
  ev('PostToolUse', { doing: 'Task 3 of 9: Privacy' });
  ev('PreToolUse', { doing: 'Running Read' });
  expect(state()).toBe('working');
  expect(doing()).toBe('Task 3 of 9: Privacy');
  // A TaskUpdate subject is a task line too.
  ev('PostToolUse', { doing: 'Write the desk docs' });
  ev('PreToolUse', { doing: 'Running Edit' });
  expect(doing()).toBe('Write the desk docs');
  // An approval shows its message, and the task comes back after it.
  ev('Notification', { notificationType: 'permission_prompt', doing: 'Claude needs your permission to use Bash' });
  expect(doing()).toBe('Claude needs your permission to use Bash');
  ev('PreToolUse', { doing: 'Running Bash' });
  expect(doing()).toBe('Write the desk docs');
  // Stop clears the task: the next turn's tool calls show again.
  ev('Stop');
  ev('UserPromptSubmit');
  ev('PreToolUse', { doing: 'Running Grep' });
  expect(doing()).toBe('Running Grep');
  // So do idle_prompt and SessionStart.
  ev('PostToolUse', { doing: 'Task 1 of 2: A' });
  ev('Notification', { notificationType: 'idle_prompt' });
  ev('PreToolUse', { doing: 'Running Glob' });
  expect(doing()).toBe('Running Glob');
  ev('PostToolUse', { doing: 'Task 1 of 2: A' });
  ev('SessionStart');
  ev('PreToolUse', { doing: 'Running Glob' });
  expect(doing()).toBe('Running Glob');
  // The task is never reported as its own field.
  expect(Object.keys(buildReport({}, sessions, null).sessions[0]).sort()).toEqual(['doing', 'id', 'label', 'state', 'updatedAt']);
});

// ------------------------------------------------------------ final review fixes

test('an opened app never inherits TABLETDOCK_TOKEN, in any case', async () => {
  const s = fakeSpawn();
  const env = { TABLETDOCK_TOKEN: 'tok-secret', tabletdock_token: 'tok-lower', TABLETDOCK_PARENT_PID: '1', TABLETDOCK_SERVER_URL: 'ws://x', PATH: 'p' };
  expect(await launchApp([app()], 'files', s.spawn, undefined, env)).toEqual({ ok: true });
  const passed = (s.calls[0].opts as { env: Record<string, string> }).env;
  expect(Object.keys(passed).sort()).toEqual(['PATH', 'TABLETDOCK_SERVER_URL']);
  expect(JSON.stringify(passed)).not.toContain('tok-');
  expect(appEnv(null)).toEqual({});
  expect(env.TABLETDOCK_TOKEN).toBe('tok-secret'); // the helper's own copy is untouched
});

test('a child that fails to start answers ok: false with a plain message', async () => {
  const s = fakeSpawn('error');
  const errors: string[] = [];
  const r = await launchApp([app()], 'files', s.spawn, (_e, err) => errors.push(err.message));
  expect(r).toEqual({ ok: false, error: "The PC couldn't open it" });
  expect(errors).toEqual(['spawn gone.exe ENOENT']);
});

test('a child that says nothing counts as started after the short cap', async () => {
  const timers = fakeTimers();
  let done: unknown = null;
  void launchApp([app()], 'files', fakeSpawn('silent').spawn, undefined, {}, timers).then(r => { done = r; });
  timers.advance(LAUNCH_WAIT_MS - 1);
  await Promise.resolve();
  expect(done).toBeNull();
  timers.advance(1);
  await new Promise(r => setTimeout(r, 0));
  expect(done).toEqual({ ok: true });
  expect(LAUNCH_WAIT_MS).toBeLessThan(5000); // under the server's launch timeout
  expect(timers.pending()).toBe(0);
});

test('the socket answers a launch only once the child started or failed', async () => {
  const timers = fakeTimers();
  let finish!: (r: { ok: boolean; error?: string }) => void;
  const loop = connectLoop({
    url: 'ws://x/helper/ws', token: 't', WebSocket: FakeWs as never, timers, log: () => {},
    getReport: () => ({ stats: {}, sessions: [], apps: [] }),
    onLaunch: () => new Promise(r => { finish = r; }),
  });
  const ws = FakeWs.all[0];
  ws.fire('open');
  ws.fire('message', { data: JSON.stringify({ type: 'launch', app: 'files', requestId: 'r1' }) });
  const answers = () => ws.sent.map(x => JSON.parse(x)).filter(m => m.type === 'launched');
  expect(answers()).toEqual([]);
  finish({ ok: false, error: "The PC couldn't open it" });
  await new Promise(r => setTimeout(r, 0));
  expect(answers()).toEqual([{ type: 'launched', requestId: 'r1', ok: false, error: "The PC couldn't open it" }]);
  loop.stop();
});

test('the helper answers ok: false for a missing .exe and does not log "Opened"', async () => {
  const { deps, lines } = helperDeps('TABLETDOCK_TOKEN=tok-1\n', { spawn: fakeSpawn('error').spawn });
  const h = await startHelper(deps as never);
  const ws = FakeWs.all[0];
  ws.fire('open');
  ws.fire('message', { data: JSON.stringify({ type: 'launch', app: 'files', requestId: 'r1' }) });
  await new Promise(r => setTimeout(r, 10));
  const answer = ws.sent.map(x => JSON.parse(x)).find(m => m.type === 'launched');
  expect(answer).toEqual({ type: 'launched', requestId: 'r1', ok: false, error: "The PC couldn't open it" });
  expect(lines.map(String).some(l => /Opened/.test(l))).toBe(false);
  expect(lines.map(String).some(l => /Files failed to start/.test(l))).toBe(true);
  await h!.stop();
});

test('a launch never regenerates a missing desk-apps.json; it uses the cached list', async () => {
  let startAppsCalls = 0;
  const s = fakeSpawn();
  const { deps } = helperDeps('TABLETDOCK_TOKEN=tok-1\n', {
    spawn: s.spawn,
    execFile: (_c: string, a: string[], _o: unknown, cb: ExecCb) => {
      if (isStartAppsCall(a)) startAppsCalls++;
      cb(null, isStartAppsCall(a) ? '[]' : '{}');
    },
  });
  const h = await startHelper(deps as never);
  expect(startAppsCalls).toBe(1); // the one on start
  startAppsCalls = 0;
  const file = path.join(dir, 'data', 'desk-apps.json');
  const ws = FakeWs.all[0];
  ws.fire('open');

  // Gone: the launch runs from the cached list, and neither Get-StartApps nor a write happens.
  fs.rmSync(file);
  ws.fire('message', { data: JSON.stringify({ type: 'launch', app: 'files', requestId: 'r1' }) });
  await new Promise(r => setTimeout(r, 10));
  expect(ws.sent.map(x => JSON.parse(x)).find(m => m.requestId === 'r1')).toEqual({ type: 'launched', requestId: 'r1', ok: true });
  expect(startAppsCalls).toBe(0);
  expect(fs.existsSync(file)).toBe(false);

  // Back and edited: the launch path reads it again.
  fs.writeFileSync(file, JSON.stringify([app({ id: 'term', label: 'Terminal', icon: 'terminal', command: 'wt.exe' })]));
  fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
  ws.fire('message', { data: JSON.stringify({ type: 'launch', app: 'term', requestId: 'r2' }) });
  await new Promise(r => setTimeout(r, 10));
  expect(ws.sent.map(x => JSON.parse(x)).find(m => m.requestId === 'r2')).toEqual({ type: 'launched', requestId: 'r2', ok: true });
  expect(s.calls.at(-1)!.cmd).toBe('wt.exe');
  expect(startAppsCalls).toBe(0);
  await h!.stop();
});

test('loadApps with create: false gives null for a missing file and never resolves defaults', () => {
  const file = path.join(dir, 'nope', 'desk-apps.json');
  expect(loadApps(fs, file, () => { throw new Error('must not run'); }, undefined, { create: false })).toBeNull();
  expect(fs.existsSync(file)).toBe(false);
});

// ------------------------------------------------------------ the catalog

const sha8 = (s: string) => createHash('sha1').update(s, 'utf8').digest('hex').slice(0, 8);
const start = (name: string, appId: string) => ({ name, appId });

test('a Start-menu id is a label slug, a dash and 8 hex of the AppID hash, and it is stable', () => {
  expect(startAppId('Visual Studio Code', 'Microsoft.VisualStudioCode')).toBe(`visual-studio-code-${sha8('Microsoft.VisualStudioCode')}`);
  expect(startAppId('Visual Studio Code', 'Microsoft.VisualStudioCode')).toBe(startAppId('Visual Studio Code', 'Microsoft.VisualStudioCode'));
  expect(startAppId('Notes', 'A!B')).not.toBe(startAppId('Notes', 'A!C'));
  // A long label is cut to 23 characters; a dash left at the cut is dropped.
  expect(startAppId('Microsoft Office Word 2016 Professional', 'x')).toBe(`microsoft-office-word-2-${sha8('x')}`);
  expect(startAppId('abcdefghijklmnopqrstuv w', 'x')).toBe(`abcdefghijklmnopqrstuv-${sha8('x')}`);
  // Accents fold, symbols become dashes, and a label with nothing left is 'app'.
  expect(startAppId('Café  (Beta)!', 'y')).toBe(`cafe-beta-${sha8('y')}`);
  expect(startAppId('***', 'z')).toBe(`app-${sha8('z')}`);
  for (const id of [startAppId('Microsoft Office Word 2016 Professional', 'x'), startAppId('***', 'z'),
    startAppId('x'.repeat(80), 'q'.repeat(500))]) {
    expect(APP_ID.test(id)).toBe(true);
    expect(id.length).toBeLessThanOrEqual(32);
  }
});

test('the catalog filters out URLs, uninstallers and help pages', () => {
  const catalog = buildCatalog([], [
    start('Microsoft Edge', 'MSEdge'),
    start('Docs site', 'https://example.com/docs'),
    start('Old site', 'http://example.com'),
    start('Settings page', 'ms-settings:display'),
    start('A game', 'steam://rungameid/1'),
    start('Uninstall Foo', '{GUID}\\Foo\\uninstall.exe'),
    start('Foo Readme', '{GUID}\\Foo\\readme.txt'),
    start('Foo Help', 'Foo.Help'),
    start('Foo Documentation', 'Foo.Docs'),
    start('Foo Release Notes', 'Foo.Notes'),
    start('Foo Website', 'Foo.Web'),
    start('Notepad++', '{7C5A40EF-A0FB-4BFC-874A-C0F2E0B9FA8E}\\Notepad++\\notepad++.exe'),
    start('Local tool', 'C:\\tools\\tool.exe'),
    start('   ', 'Blank.Label'),
  ], SYS);
  expect(catalog.map(e => e.label)).toEqual(['Microsoft Edge', 'Notepad++', 'Local tool']);
  expect(catalog.map(e => e.icon)).toEqual(['globe', 'app', 'app']);
  expect(startAppIcon('Windows Terminal')).toBe('terminal');
  expect(startAppIcon('Visual Studio Code')).toBe('code');
  expect(startAppIcon('File Explorer')).toBe('folder');
  expect(startAppIcon('Claude')).toBe('claude');
  expect(startAppIcon('Calculator')).toBe('app');
});

test('file entries come first; a Start app that collides by id or label is dropped', () => {
  const clash = startAppId('Notes', 'Notes!App');
  const files = [app(), app({ id: clash, label: 'My notes', icon: 'app', command: 'C:\\notes.exe' }),
    app({ id: 'claude', label: 'Claude', icon: 'claude', command: EXPLORER, args: ['shell:AppsFolder\\C!C'] })];
  const catalog = buildCatalog(files, [
    start('Notes', 'Notes!App'), // same id as a file entry
    start('claude', 'C!C'), // same label as a file entry (case-insensitive)
    start('Paint', 'Paint!App'),
    start('Paint', 'Paint!Other'), // a second Paint: the first one wins
    start('Paint', 'Paint!App'), // an exact repeat
  ], SYS);
  expect(catalog.map(e => e.id)).toEqual(['files', clash, 'claude', startAppId('Paint', 'Paint!App')]);
  expect(catalog.find(e => e.id === clash)?.command).toBe('C:\\notes.exe'); // the file wins
  expect(publicCatalog(catalog)).toEqual({
    apps: catalog.map(({ id, label, icon }) => ({ id, label, icon })),
    defaults: ['files', clash, 'claude'],
  });
  expect(JSON.stringify(publicCatalog(catalog))).not.toContain('shell:'); // never a command or args
  expect(JSON.stringify(publicCatalog(catalog))).not.toContain('notes.exe');
});

test('the catalog holds at most 400 entries', () => {
  const many = Array.from({ length: 500 }, (_, i) => start(`App ${i}`, `Pkg${i}!App`));
  const catalog = buildCatalog([app()], many, SYS);
  expect(catalog).toHaveLength(MAX_CATALOG);
  expect(MAX_CATALOG).toBe(400);
  expect(catalog[0].id).toBe('files');
});

test('a Start app opens only as the absolute explorer.exe with exactly one arg', async () => {
  const catalog = buildCatalog([], [start('Paint', 'Microsoft.Paint_8wekyb3d8bbwe!App')], SYS);
  const s = fakeSpawn();
  expect(await launchApp(catalog, catalog[0].id, s.spawn)).toEqual({ ok: true });
  expect(s.calls).toHaveLength(1);
  expect(s.calls[0].cmd).toBe(EXPLORER);
  expect(path.win32.isAbsolute(s.calls[0].cmd)).toBe(true);
  expect(s.calls[0].args).toEqual(['shell:AppsFolder\\Microsoft.Paint_8wekyb3d8bbwe!App']);
  expect(s.calls[0].opts).toMatchObject({ shell: false });
  // No SystemRoot: still absolute.
  expect(buildCatalog([], [start('Paint', 'P!A')], {})[0].command).toBe('C:\\Windows\\explorer.exe');
});

test('an id that is not in the catalog is refused', async () => {
  const catalog = buildCatalog([app()], [start('Paint', 'P!A')], SYS);
  const s = fakeSpawn();
  for (const id of ['nope', 'paint', 'P!A', 'shell:AppsFolder\\P!A', 'C:\\Windows\\explorer.exe', 5, null]) {
    expect(await launchApp(catalog, id, s.spawn)).toEqual({ ok: false, error: 'Not on the PC list' });
  }
  expect(s.calls).toHaveLength(0);
});

test('the catalog frame is trimmed from the Start tail to fit 64 KB; file entries stay', () => {
  const files = Array.from({ length: 12 }, (_, i) => app({ id: `f${i}`, label: `File ${i}` }));
  // Labels JSON has to escape (6 bytes a character): 400 of them come to well over 64 KB.
  const wide = Array.from({ length: 400 }, (_, i) => start(`${'\ud800'.repeat(36)} ${i}`, `Pkg${i}!App`));
  const full = buildCatalog(files, wide, SYS);
  const frameBytes = (c: typeof full) => Buffer.byteLength(JSON.stringify({ type: 'catalog', catalog: publicCatalog(c) }), 'utf8');
  expect(frameBytes(full)).toBeGreaterThan(CATALOG_MAX_BYTES);
  const fitted = fitCatalog(full);
  expect(frameBytes(fitted)).toBeLessThanOrEqual(CATALOG_MAX_BYTES);
  expect(frameBytes(full.slice(0, fitted.length + 1))).toBeGreaterThan(CATALOG_MAX_BYTES); // as many as fit
  expect(fitted).toEqual(full.slice(0, fitted.length)); // the tail went, in order
  expect(fitted.slice(0, 12).map(e => e.id)).toEqual(files.map(f => f.id));
  expect(CATALOG_MAX_BYTES).toBe(64 * 1024);
  // A catalog that fits is left as it is; a tiny cap still keeps every file entry.
  const small = buildCatalog(files, wide.slice(0, 3), SYS);
  expect(fitCatalog(small)).toBe(small);
  expect(fitCatalog(full, 10).map(e => e.id)).toEqual(files.map(f => f.id));
});

test('the catalog frame goes out after the first report of each connection, then only on change', () => {
  const timers = fakeTimers();
  let catalog = { apps: [{ id: 'files', label: 'Files', icon: 'folder' as const }], defaults: ['files'] };
  const loop = connectLoop({
    url: 'ws://x/helper/ws', token: 't', WebSocket: FakeWs as never, timers, log: () => {},
    getReport: () => ({ stats: {}, sessions: [], usage: null }), getCatalog: () => catalog, onLaunch: () => ({ ok: true }),
  });
  const types = (ws: FakeWs) => ws.sent.map(s => JSON.parse(s).type);
  const ws = FakeWs.all[0];
  ws.fire('open');
  expect(types(ws)).toEqual(['hello', 'report', 'catalog']);
  expect(JSON.parse(ws.sent[2])).toEqual({ type: 'catalog', catalog });
  timers.advance(15_000);
  expect(types(ws)).toEqual(['hello', 'report', 'catalog', 'report', 'report', 'report']);
  // A new object with the same JSON is not a change.
  catalog = JSON.parse(JSON.stringify(catalog));
  timers.advance(5000);
  expect(types(ws).filter(t => t === 'catalog')).toHaveLength(1);
  catalog = { apps: [...catalog.apps, { id: 'paint-12345678', label: 'Paint', icon: 'app' as never }], defaults: ['files'] };
  timers.advance(5000);
  expect(types(ws).filter(t => t === 'catalog')).toHaveLength(2);
  expect(JSON.parse(ws.sent.at(-1)!)).toEqual({ type: 'catalog', catalog });
  timers.advance(5000);
  expect(types(ws).filter(t => t === 'catalog')).toHaveLength(2);
  // A new connection gets it again, changed or not.
  ws.fire('close', { code: 1006 });
  timers.advance(1000);
  const ws2 = FakeWs.all[1];
  ws2.fire('open');
  expect(types(ws2)).toEqual(['hello', 'report', 'catalog']);
  loop.stop();
});

/** An execFile fake whose Get-StartApps answers are queued by the test (a string, or an Error); the last repeats. */
function startAppsExec(answers: (string | Error)[], opts: { defer?: boolean } = {}) {
  const calls: string[][] = [];
  const pending: (() => void)[] = [];
  const execFile = (_c: string, a: string[], _o: unknown, cb: ExecCb) => {
    if (!isStartAppsCall(a)) { cb(null, '{}'); return; }
    calls.push(a);
    const next = answers.length > 1 ? answers.shift()! : answers[0];
    const run = () => (next instanceof Error ? cb(next, '') : cb(null, next));
    if (opts.defer) pending.push(run); else run();
  };
  return { execFile, calls, flush: () => { while (pending.length) pending.shift()!(); } };
}

const catalogFrames = (ws: FakeWs) => ws.sent.map(s => JSON.parse(s)).filter(m => m.type === 'catalog').map(m => m.catalog);

test('the helper sends its catalog (file then Start menu) and opens a Start app through explorer', async () => {
  const exec = startAppsExec([JSON.stringify([{ Name: 'Paint', AppID: 'Microsoft.Paint!App' }, { Name: 'Files', AppID: 'Dup!App' }])]);
  const s = fakeSpawn();
  const { deps } = helperDeps('TABLETDOCK_TOKEN=tok-1\n', { execFile: exec.execFile, spawn: s.spawn, env: { ...SYS } });
  const h = await startHelper(deps as never);
  const ws = FakeWs.all[0];
  ws.fire('open');
  const paint = startAppId('Paint', 'Microsoft.Paint!App');
  expect(catalogFrames(ws)).toEqual([{
    apps: [{ id: 'files', label: 'Files', icon: 'folder' }, { id: paint, label: 'Paint', icon: 'app' }],
    defaults: ['files'],
  }]);
  ws.fire('message', { data: JSON.stringify({ type: 'launch', app: paint, requestId: 'r1' }) });
  ws.fire('message', { data: JSON.stringify({ type: 'launch', app: 'nope', requestId: 'r2' }) });
  await new Promise(r => setTimeout(r, 10));
  const answers = ws.sent.map(x => JSON.parse(x)).filter(m => m.type === 'launched')
    .sort((a, b) => a.requestId.localeCompare(b.requestId)); // a refusal answers before a start does
  expect(answers).toEqual([
    { type: 'launched', requestId: 'r1', ok: true },
    { type: 'launched', requestId: 'r2', ok: false, error: 'Not on the PC list' },
  ]);
  // The Windows media reader is the only other child: launches never go through PowerShell.
  expect(s.calls.filter(c => c.cmd !== 'powershell.exe'))
    .toEqual([expect.objectContaining({ cmd: EXPLORER, args: ['shell:AppsFolder\\Microsoft.Paint!App'] })]);
  expect(s.calls.filter(c => c.cmd === 'powershell.exe')).toEqual([expect.objectContaining({ args: [...MEDIA_ARGS] })]);
  await h!.stop();
});

test('Get-StartApps runs async on start and every 10 minutes; a failed call keeps the last catalog', async () => {
  const exec = startAppsExec([
    JSON.stringify([{ Name: 'Paint', AppID: 'P!A' }]),
    new Error('timed out'),
    'not json',
    JSON.stringify([{ Name: 'Paint', AppID: 'P!A' }, { Name: 'Notes', AppID: 'N!A' }]),
  ]);
  const { deps, lines, timers } = helperDeps('TABLETDOCK_TOKEN=tok-1\n', { execFile: exec.execFile });
  const h = await startHelper(deps as never);
  const ws = FakeWs.all[0];
  ws.fire('open');
  expect(exec.calls).toHaveLength(1);
  const labels = () => catalogFrames(ws).at(-1).apps.map((a: { label: string }) => a.label);
  expect(labels()).toEqual(['Files', 'Paint']);
  timers.advance(START_APPS_EVERY_MS); // fails
  timers.advance(START_APPS_EVERY_MS); // garbage
  expect(exec.calls).toHaveLength(3);
  expect(START_APPS_EVERY_MS).toBe(10 * 60_000);
  expect(labels()).toEqual(['Files', 'Paint']);
  expect(catalogFrames(ws)).toHaveLength(1); // nothing changed, nothing sent
  expect(lines.map(String).filter(l => /Get-StartApps failed/.test(l))).toHaveLength(1); // logged once
  timers.advance(START_APPS_EVERY_MS);
  expect(labels()).toEqual(['Files', 'Paint', 'Notes']);
  await h!.stop();
});

test('first-run defaults wait for the async Start list, then use it', async () => {
  const exec = startAppsExec([JSON.stringify([{ Name: 'Claude', AppID: 'Claude_x!Claude' }])], { defer: true });
  const { deps } = helperDeps('TABLETDOCK_TOKEN=tok-1\n', { execFile: exec.execFile, env: { ...SYS } });
  const file = path.join(dir, 'data', 'desk-apps.json');
  fs.rmSync(file);
  const h = await startHelper(deps as never);
  expect(fs.existsSync(file)).toBe(false); // Get-StartApps has not answered yet
  exec.flush();
  const written = JSON.parse(fs.readFileSync(file, 'utf8'));
  expect(written[0]).toEqual({ id: 'claude', label: 'Claude', icon: 'claude', command: EXPLORER, args: ['shell:AppsFolder\\Claude_x!Claude'] });
  const ws = FakeWs.all[0];
  ws.fire('open');
  // The Start menu's own Claude has the same label as the file's, so it is not listed twice.
  const cat = catalogFrames(ws)[0];
  expect(cat.apps.filter((a: { label: string }) => a.label === 'Claude')).toHaveLength(1);
  expect(cat.defaults).toEqual(written.map((w: { id: string }) => w.id));
  await h!.stop();
});

// ------------------------------------------------------------ Claude usage

test('usage bodies are clamped, and anything else is dropped', () => {
  expect(parseUsage({ fiveHour: { pct: 150, resetsAt: 1_800_000_000, extra: 'x' }, sevenDay: { pct: -3, resetsAt: 1_800_500_000 }, model: 'm' }))
    .toEqual({ fiveHour: { pct: 100, resetsAt: 1_800_000_000 }, sevenDay: { pct: 0, resetsAt: 1_800_500_000 } });
  expect(parseUsage({ fiveHour: { pct: 42.5, resetsAt: 1 } })).toEqual({ fiveHour: { pct: 42.5, resetsAt: 1 }, sevenDay: null });
  expect(parseUsage({ fiveHour: { pct: 10, resetsAt: Infinity }, sevenDay: { pct: '5', resetsAt: 1 } })).toBeNull();
  expect(parseUsage({ fiveHour: { pct: 10 }, sevenDay: null })).toBeNull();
  expect(parseUsage({ fiveHour: { pct: NaN, resetsAt: 1 } })).toBeNull();
  expect(parseUsage({})).toBeNull();
  expect(parseUsage(null)).toBeNull();
  expect(parseUsage([{ pct: 1, resetsAt: 1 }])).toBeNull();
});

test('usage is saved with an atomic rename and loaded back the same way it is checked', () => {
  const file = path.join(dir, 'data', 'desk-usage.json');
  const ops: string[] = [];
  const spyFs = {
    ...fs,
    writeFileSync: (p: string, d: string) => { ops.push(`write ${path.basename(p)}`); fs.writeFileSync(p, d); },
    renameSync: (a: string, b: string) => { ops.push(`rename ${path.basename(a)} ${path.basename(b)}`); fs.renameSync(a, b); },
  };
  const usage = { fiveHour: { pct: 12, resetsAt: 1_800_000_000 }, sevenDay: null, at: '2026-11-28T10:00:00.000Z' };
  expect(saveUsage(spyFs as never, file, { ...usage, secret: 'x' } as never)).toBe(true);
  expect(ops).toEqual(['write desk-usage.json.tmp', 'rename desk-usage.json.tmp desk-usage.json']);
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(usage);
  expect(fs.existsSync(`${file}.tmp`)).toBe(false);
  expect(loadUsage(fs, file)).toEqual(usage);

  fs.writeFileSync(file, JSON.stringify({ fiveHour: { pct: 900, resetsAt: 5, note: 'n' }, sevenDay: 'x', at: '2026-11-28T10:00:00Z', more: 1 }));
  expect(loadUsage(fs, file)).toEqual({ fiveHour: { pct: 100, resetsAt: 5 }, sevenDay: null, at: '2026-11-28T10:00:00.000Z' });
  for (const bad of ['{ broken', '[]', JSON.stringify({ fiveHour: { pct: 1, resetsAt: 1 } }),
    JSON.stringify({ fiveHour: { pct: 1, resetsAt: 1 }, at: 'never' })]) {
    fs.writeFileSync(file, bad);
    expect(loadUsage(fs, file)).toBeNull();
  }
  expect(loadUsage(fs, path.join(dir, 'missing.json'))).toBeNull();
});

test('POST /usage has the same guards as /hook', async () => {
  const bodies: unknown[] = [];
  const hooks: unknown[] = [];
  const server = createHookServer(http, e => hooks.push(e), b => bodies.push(b));
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  try {
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/usage`;
    const body = JSON.stringify({ fiveHour: { pct: 10, resetsAt: 1 } });
    expect((await fetch(url, { method: 'GET' })).status).toBe(404);
    expect((await fetch(`${url}/x`, { method: 'POST', body })).status).toBe(404);
    expect((await fetch(url, { method: 'POST', body, headers: { Origin: 'https://evil.example' } })).status).toBe(403);
    expect((await fetch(url, { method: 'POST', body: JSON.stringify({ pad: 'x'.repeat(HOOK_MAX_BYTES) }) })).status).toBe(413);
    expect((await fetch(url, { method: 'POST', body: 'not json' })).status).toBe(400);
    expect((await fetch(url, { method: 'POST', body: '[1]' })).status).toBe(400);
    expect((await fetch(url, { method: 'POST', body: '"text"' })).status).toBe(400);
    expect(bodies).toEqual([]);
    expect((await fetch(url, { method: 'POST', body })).status).toBe(204);
    expect(bodies).toEqual([{ fiveHour: { pct: 10, resetsAt: 1 } }]);
    expect(hooks).toEqual([]);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>(r => server.close(() => r()));
  }
  // Without an onUsage callback, /usage is not there.
  await withServer(() => {}, async (port) => {
    expect((await fetch(`http://127.0.0.1:${port}/usage`, { method: 'POST', body: '{}' })).status).toBe(404);
  });
});

const hookPortFrom = (lines: unknown[]) => Number(/127\.0\.0\.1:(\d+)/.exec(lines.map(String).find(l => /listening/.test(l))!)![1]);

test('usage flows into reports, persists at most once a minute, loads back, and never reaches the log', async () => {
  const file = path.join(dir, 'data', 'desk-usage.json');
  const { deps, lines, timers } = helperDeps('TABLETDOCK_TOKEN=tok-1\n');
  const h = await startHelper(deps as never);
  const ws = FakeWs.all[0];
  ws.fire('open');
  const url = `http://127.0.0.1:${hookPortFrom(lines)}/usage`;
  const post = (b: unknown) => fetch(url, { method: 'POST', body: JSON.stringify(b) });
  const lastReport = () => ws.sent.map(x => JSON.parse(x)).filter(m => m.type === 'report').at(-1).report;

  // Neither window valid: ignored.
  expect((await post({ fiveHour: { pct: 'x', resetsAt: 1 }, model: 'secret-model' })).status).toBe(204);
  expect(fs.existsSync(file)).toBe(false);
  expect(lines.map(String).some(l => /usage updated/.test(l))).toBe(false);

  await post({
    fiveHour: { pct: 120, resetsAt: 1_800_000_000, cost: 'secret-cost' }, sevenDay: { pct: 33.3, resetsAt: 1_800_400_000 },
    model: 'secret-model', cwd: 'C:\\secret-dir', session_id: 'secret-session', transcript_path: 'secret-transcript',
  });
  const first = { fiveHour: { pct: 100, resetsAt: 1_800_000_000 }, sevenDay: { pct: 33.3, resetsAt: 1_800_400_000 }, at: new Date(0).toISOString() };
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(first);
  timers.advance(1000); // the nudge
  expect(lastReport().usage).toEqual(first);

  // A second post inside the minute: kept and reported, but written only once the minute is up, and not logged.
  timers.advance(9000);
  await post({ fiveHour: { pct: 50, resetsAt: 1_800_000_000 } });
  const second = { fiveHour: { pct: 50, resetsAt: 1_800_000_000 }, sevenDay: null, at: new Date(10_000).toISOString() };
  timers.advance(5000);
  expect(lastReport().usage).toEqual(second);
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(first);
  timers.advance(USAGE_WRITE_EVERY_MS - 15_000);
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(second);
  expect(lines.map(String).filter(l => /usage updated/.test(l))).toHaveLength(1);
  expect(USAGE_WRITE_EVERY_MS).toBe(60_000);
  await h!.stop();

  // Nothing from a body ever reaches the log, and only the clamped fields reach the file.
  expect(lines.map(String).join('\n')).not.toMatch(/secret|1800000000|33\.3|pct|fiveHour/);
  expect(fs.readFileSync(file, 'utf8')).not.toContain('secret');

  // A restart reads it back and reports it before any new post.
  FakeWs.all = [];
  const again = helperDeps('TABLETDOCK_TOKEN=tok-1\n');
  const h2 = await startHelper(again.deps as never);
  FakeWs.all[0].fire('open');
  const report = FakeWs.all[0].sent.map(x => JSON.parse(x)).find(m => m.type === 'report').report;
  expect(report.usage).toEqual(second);
  await h2!.stop();
});

test('a usage write still pending when the helper stops is not lost', async () => {
  const file = path.join(dir, 'data', 'desk-usage.json');
  const { deps, lines, timers } = helperDeps('TABLETDOCK_TOKEN=tok-1\n');
  const h = await startHelper(deps as never);
  const url = `http://127.0.0.1:${hookPortFrom(lines)}/usage`;
  await fetch(url, { method: 'POST', body: JSON.stringify({ fiveHour: { pct: 1, resetsAt: 1 } }) });
  timers.advance(2000);
  await fetch(url, { method: 'POST', body: JSON.stringify({ fiveHour: { pct: 2, resetsAt: 1 } }) });
  expect(JSON.parse(fs.readFileSync(file, 'utf8')).fiveHour.pct).toBe(1);
  await h!.stop();
  expect(JSON.parse(fs.readFileSync(file, 'utf8')).fiveHour.pct).toBe(2);
  expect(timers.pending()).toBe(0);
});

// ------------------------------------------------------------ closed Claude Code windows leave Desk

const esrch = () => Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
const eperm = () => Object.assign(new Error('kill EPERM'), { code: 'EPERM' });

test('a session keeps its pid: the first one seen, replaced by a different one, kept when an event has none', () => {
  const sessions = new Map<string, HelperSession>();
  const t = Date.parse('2026-11-28T10:00:00Z');
  const ev = (event: string, extra: Record<string, unknown> = {}) =>
    applyHookEvent(sessions, { sessionId: 's1', cwd: ROOT, event, ...extra }, t);
  ev('SessionStart', { pid: 4242 });
  expect(sessions.get('s1')?.pid).toBe(4242);
  ev('PreToolUse');
  expect(sessions.get('s1')?.pid).toBe(4242);
  ev('PreToolUse', { pid: 5151 });
  expect(sessions.get('s1')?.pid).toBe(5151);
  for (const bad of [0, -1, 1.5, '4242', null, Number.MAX_SAFE_INTEGER + 1, NaN]) {
    ev('PreToolUse', { pid: bad });
    expect(sessions.get('s1')?.pid).toBe(5151);
  }
  applyHookEvent(sessions, { sessionId: 's2', cwd: ROOT, event: 'Stop', pid: 'x' }, t);
  expect('pid' in sessions.get('s2')!).toBe(false);
  // Never reported.
  expect(buildReport({}, sessions, null).sessions.every(s => !('pid' in s))).toBe(true);
});

test('a dead pid drops the row; EPERM keeps it; a row without a pid is left alone', () => {
  const sessions = new Map<string, HelperSession>();
  const t = Date.parse('2026-11-28T10:00:00Z');
  applyHookEvent(sessions, { sessionId: 'dead', cwd: ROOT, event: 'Stop', pid: 11 }, t);
  applyHookEvent(sessions, { sessionId: 'other-user', cwd: ROOT, event: 'Stop', pid: 22 }, t);
  applyHookEvent(sessions, { sessionId: 'alive', cwd: ROOT, event: 'Stop', pid: 33 }, t);
  applyHookEvent(sessions, { sessionId: 'no-pid', cwd: ROOT, event: 'Stop' }, t);
  const probes: unknown[][] = [];
  const kill = (pid: number, sig?: number | string) => {
    probes.push([pid, sig]);
    if (pid === 11) throw esrch();
    if (pid === 22) throw eperm();
    return true;
  };
  expect(dropGoneSessions(sessions, kill)).toBe(true);
  expect([...sessions.keys()]).toEqual(['other-user', 'alive', 'no-pid']);
  expect(probes).toEqual([[11, 0], [22, 0], [33, 0]]); // signal 0 only, and never for a row without a pid
  expect(dropGoneSessions(sessions, kill)).toBe(false);
});

test('a session without a pid keeps the 6 and 12 hour timeouts', () => {
  const sessions = new Map<string, HelperSession>();
  const t0 = Date.parse('2026-11-28T00:00:00Z');
  applyHookEvent(sessions, { sessionId: 'working', cwd: ROOT, event: 'PreToolUse' }, t0);
  applyHookEvent(sessions, { sessionId: 'done', cwd: ROOT, event: 'Stop' }, t0);
  dropGoneSessions(sessions, () => { throw esrch(); });
  expect(sessions.size).toBe(2);
  pruneSessions(sessions, t0 + 7 * 3600_000);
  expect([...sessions.keys()]).toEqual(['done']);
  pruneSessions(sessions, t0 + 13 * 3600_000);
  expect(sessions.size).toBe(0);
});

test('the helper checks session pids every 60 s and a closed window leaves the next report', async () => {
  let gone = false;
  const probes: unknown[][] = [];
  const { deps, lines, timers } = helperDeps('TABLETDOCK_TOKEN=tok-1\n', {
    kill: (pid: number, sig: number) => { probes.push([pid, sig]); if (gone) throw esrch(); return true; },
  });
  const h = await startHelper(deps as never);
  const ws = FakeWs.all[0];
  ws.fire('open');
  const port = Number(/127\.0\.0\.1:(\d+)/.exec(lines.map(String).find(l => /listening/.test(l))!)![1]);
  const res = await fetch(`http://127.0.0.1:${port}/hook`, {
    method: 'POST', body: JSON.stringify({ sessionId: 's1', cwd: ROOT, event: 'SessionStart', pid: 4242 }),
  });
  expect(res.status).toBe(204);
  const lastSessions = () => ws.sent.map(x => JSON.parse(x)).filter(m => m.type === 'report').at(-1).report.sessions;
  timers.advance(1000);
  expect(lastSessions().map((s: { id: string }) => s.id)).toEqual(['s1']);
  expect(JSON.stringify(lastSessions())).not.toContain('4242'); // the pid never leaves the laptop
  timers.advance(PID_CHECK_EVERY_MS);
  expect(probes).toEqual([[4242, 0]]);
  expect(lastSessions()).toHaveLength(1);
  gone = true;
  timers.advance(PID_CHECK_EVERY_MS);
  expect(probes).toEqual([[4242, 0], [4242, 0]]);
  timers.advance(1000); // the nudge
  expect(lastSessions()).toEqual([]);
  expect(PID_CHECK_EVERY_MS).toBe(60_000);
  await h!.stop();
  expect(timers.pending()).toBe(0);
});

// ------------------------------------------------------------ hardening

test('an AppID with a quote or a control character is refused, in parseStartApps and in buildCatalog', () => {
  const rows = [
    { Name: 'Quoted', AppID: 'Evil"App!x' },
    { Name: 'Tab', AppID: 'Tab\tApp!x' },
    { Name: 'Del', AppID: 'Del\u007fApp!x' },
    { Name: 'Paint', AppID: 'Microsoft.Paint!App' },
  ];
  expect(parseStartApps(JSON.stringify(rows))).toEqual([{ name: 'Paint', appId: 'Microsoft.Paint!App' }]);
  // buildCatalog is exported, so it checks again on its own.
  const catalog = buildCatalog([], [
    start('Quoted', 'Evil"App!x'), start('Newline', 'New\nLine!x'), start('Del', 'Del\u007f!x'),
    start('Long', 'x'.repeat(513)), start('Blank', '   '), start('Paint', 'Microsoft.Paint!App'),
  ], SYS);
  expect(catalog.map(e => e.label)).toEqual(['Paint']);
  expect(JSON.stringify(catalog)).not.toContain('Evil');
});

test('a SystemRoot that is not an absolute path falls back to C:\\Windows', () => {
  for (const SystemRoot of ['Windows', '.\\Windows', 'C:Windows', '..\\..\\x', '', undefined]) {
    expect(explorerPath({ SystemRoot })).toBe('C:\\Windows\\explorer.exe');
  }
  expect(explorerPath(null)).toBe('C:\\Windows\\explorer.exe');
  expect(explorerPath({ SystemRoot: 'D:\\WINNT' })).toBe('D:\\WINNT\\explorer.exe');
  expect(buildCatalog([], [start('Paint', 'P!A')], { SystemRoot: 'Windows' })[0].command).toBe('C:\\Windows\\explorer.exe');
  expect(resolveDefaults({ SystemRoot: 'relative' }, lstatFs([]), []).find(a => a.id === 'files')?.command)
    .toBe('C:\\Windows\\explorer.exe');
});

test('resetsAt must be epoch seconds: 0 < resetsAt < 1e11, so milliseconds are refused', () => {
  const w = (resetsAt: number) => parseUsage({ fiveHour: { pct: 10, resetsAt } })?.fiveHour ?? null;
  expect(w(1_800_000_000)).toEqual({ pct: 10, resetsAt: 1_800_000_000 });
  expect(w(1)).toEqual({ pct: 10, resetsAt: 1 });
  expect(w(99_999_999_999)).toEqual({ pct: 10, resetsAt: 99_999_999_999 });
  for (const bad of [1_800_000_000_000, 1e11, 0, -1]) expect(w(bad)).toBeNull();
  // The same rule on load.
  const file = path.join(dir, 'desk-usage.json');
  fs.writeFileSync(file, JSON.stringify({ fiveHour: { pct: 1, resetsAt: Date.now() }, sevenDay: null, at: '2026-11-28T10:00:00Z' }));
  expect(loadUsage(fs, file)).toBeNull();
});

test('an oversize catalog frame is logged once per distinct frame, not on every report', () => {
  const timers = fakeTimers();
  const lines: string[] = [];
  const huge = (tag: string) => ({ apps: [{ id: 'x', label: tag + 'y'.repeat(CATALOG_MAX_BYTES), icon: 'app' as const }], defaults: [] });
  let catalog = huge('a');
  const loop = connectLoop({
    url: 'ws://x/helper/ws', token: 't', WebSocket: FakeWs as never, timers, log: (l: string) => lines.push(l),
    getReport: () => ({ stats: {}, sessions: [], usage: null }), getCatalog: () => catalog, onLaunch: () => ({ ok: true }),
  });
  const ws = FakeWs.all[0];
  ws.fire('open');
  timers.advance(30_000);
  const tooBig = () => lines.filter(l => /too big/.test(l));
  expect(tooBig()).toHaveLength(1);
  expect(ws.sent.some(s => JSON.parse(s).type === 'catalog')).toBe(false);
  catalog = huge('b'); // a different oversize frame is logged once too
  timers.advance(30_000);
  expect(tooBig()).toHaveLength(2);
  loop.stop();
});

test('the helper source holds no literal BOM', () => {
  const src = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../helper/desk-helper.mjs'), 'utf8');
  expect(src.includes('\uFEFF')).toBe(false);
});

// ------------------------------------------------------------ app icons

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const fakePng = (n = 200, seed = 1) => Buffer.from([...PNG_SIG, ...Array.from({ length: n - 8 }, (_, i) => (i * 13 + seed) & 255)]);
const sha12 = (b: Uint8Array) => createHash('sha1').update(b).digest('hex').slice(0, 12);
const isIconCall = (a: string[]) => a.includes('-EncodedCommand');
const entry = (over: Partial<DeskAppEntry & { start: boolean }> = {}) => ({ ...app(), start: false, ...over });

test('an icon target is shell:AppsFolder for Start and packaged apps, the .exe for file apps, and none for URLs or folders', () => {
  const start = [{ name: 'Terminal', appId: 'Microsoft.WindowsTerminal_8wekyb3d8bbwe!App' }];
  expect(iconTarget(entry({ command: EXPLORER, args: ['shell:AppsFolder\\Microsoft.Paint!App'], start: true }))).toBe('shell:AppsFolder\\Microsoft.Paint!App');
  expect(iconTarget(entry({ command: 'C:\\Code\\Code.exe' }))).toBe('C:\\Code\\Code.exe');
  expect(iconTarget(entry({ command: EXPLORER, args: ['https://www.google.com'] }))).toBeNull();
  expect(iconTarget(entry({ command: EXPLORER, args: [] }))).toBeNull();
  expect(iconTarget(entry({ command: EXPLORER, args: ['C:\\Users'] }))).toBeNull();
  expect(iconTarget(entry({ command: 'notepad.exe' }))).toBeNull(); // a bare name: never an absolute target
  expect(iconTarget(entry({ command: 'C:\\x\\tool.com' }))).toBeNull();
  // An App Execution Alias uses the Start app with the same label; without one, the alias itself.
  const wt = 'C:\\Users\\sam\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe';
  expect(iconTarget(entry({ label: 'Terminal', command: wt }), start)).toBe('shell:AppsFolder\\Microsoft.WindowsTerminal_8wekyb3d8bbwe!App');
  expect(iconTarget(entry({ label: 'Terminal', command: wt }), [])).toBe(wt);
  expect(iconTarget(entry({ label: 'VS Code', command: 'C:\\Code\\Code.exe' }), [{ name: 'VS Code', appId: 'X!Y' }])).toBe('C:\\Code\\Code.exe');
});

test('icons are extracted only for new or changed targets, or a lost file; a failed one is not retried', () => {
  const cat = [
    entry({ id: 'code', command: 'C:\\Code\\Code.exe' }),
    entry({ id: 'paint-12345678', command: EXPLORER, args: ['shell:AppsFolder\\P!A'], start: true }),
    entry({ id: 'files', command: EXPLORER, args: [] }),
    entry({ id: 'gone', command: 'C:\\Gone\\gone.exe' }),
    entry({ id: 'lost', command: 'C:\\Lost\\lost.exe' }),
  ];
  const index = {
    code: { target: 'C:\\Old\\Code.exe', hash: 'aaaaaaaaaaaa' }, // the target changed
    gone: { target: 'C:\\Gone\\gone.exe', hash: null }, // tried, no icon: not again
    lost: { target: 'C:\\Lost\\lost.exe', hash: 'bbbbbbbbbbbb' }, // its PNG went missing
    'paint-12345678': { target: 'shell:AppsFolder\\P!A', hash: 'cccccccccccc' },
  };
  const has = (id: string) => id === 'paint-12345678';
  expect(planIconJobs(cat, index, has)).toEqual([
    { id: 'code', target: 'C:\\Code\\Code.exe' },
    { id: 'lost', target: 'C:\\Lost\\lost.exe' },
  ]);
  expect(planIconJobs(cat, {}, () => false).map(j => j.id)).toEqual(['code', 'paint-12345678', 'gone', 'lost']);
});

/** An execFile fake for the icon call: it reads the job file the way the script does and writes outputs. */
function iconExec(write: (job: { id: string; name: string; out: string; px: number }) => Buffer | null, opts: { fail?: Error } = {}) {
  const calls: { args: string[]; opts: Record<string, any>; jobs: any[] }[] = [];
  const execFile = (cmd: string, args: string[], o: Record<string, any>, cb: ExecCb) => {
    if (!isIconCall(args)) { cb(null, isStartAppsCall(args) ? '[]' : '{}'); return; }
    expect(cmd).toBe('powershell.exe');
    const jobs = JSON.parse(fs.readFileSync(o.env.TABLETDOCK_ICON_JOBS, 'utf8'));
    calls.push({ args, opts: o, jobs });
    if (opts.fail) { cb(opts.fail, ''); return; }
    for (const j of jobs) {
      const bytes = write(j);
      if (bytes) fs.writeFileSync(j.out, bytes);
    }
    cb(null, String(jobs.length));
  };
  return { execFile, calls };
}

test('the extraction script is a constant: ids and targets reach it only as data in the job file', async () => {
  const iconDir = path.join(dir, 'icons');
  // Targets that would break out of a pasted command string.
  const evil = `C:\\x\\a'; Remove-Item -Recurse C:\\ ; $(calc) "q".exe`;
  const evil2 = 'shell:AppsFolder\\A`$(whoami)!App';
  const exec = iconExec(() => fakePng());
  const res = await extractIcons([{ id: 'zq-one', target: evil }, { id: 'zq-two', target: evil2 }],
    { fs, execFile: exec.execFile, dir: iconDir, env: { SystemRoot: 'C:\\Windows' } });
  expect(res.ok).toBe(true);
  const call = exec.calls[0];
  expect(call.args).toEqual([...ICON_ARGS]);
  expect(call.args.slice(0, 2)).toEqual(['-NoProfile', '-NonInteractive']);
  const script = Buffer.from(call.args.at(-1)!, 'base64').toString('utf16le');
  expect(script).toBe(ICON_SCRIPT);
  for (const s of [...call.args, script]) {
    expect(s).not.toContain('Remove-Item');
    expect(s).not.toContain('whoami');
    expect(s).not.toContain('zq-');
  }
  // The job file holds them exactly, JSON-escaped, and is removed after the call.
  expect(call.jobs).toEqual([
    { id: 'zq-one', name: evil, out: path.join(iconDir, 'zq-one.new.png'), px: 128 },
    { id: 'zq-two', name: evil2, out: path.join(iconDir, 'zq-two.new.png'), px: 128 },
  ]);
  expect(fs.existsSync(call.opts.env.TABLETDOCK_ICON_JOBS)).toBe(false);
  expect(call.opts).toMatchObject({ windowsHide: true, timeout: ICON_TIMEOUT_MS });
  expect(ICON_TIMEOUT_MS).toBe(60_000);
  expect(call.opts.env.SystemRoot).toBe('C:\\Windows'); // PowerShell gets the helper's environment
  // The script reads the job file only through the variable, and uses the shell's icon factory.
  expect(ICON_SCRIPT).toContain('$env:TABLETDOCK_ICON_JOBS');
  expect(ICON_SCRIPT).toContain('IShellItemImageFactory');
  expect(ICON_SCRIPT).toContain('SHCreateItemFromParsingName');
  expect(ICON_SCRIPT).not.toContain('FromHbitmap'); // drops the alpha: black corners
});

test('a failed, oversized or non-PNG icon keeps the token (null); a good one is kept as <id>.png with its hash', async () => {
  const iconDir = path.join(dir, 'icons');
  fs.mkdirSync(iconDir, { recursive: true });
  fs.writeFileSync(path.join(iconDir, 'big.png'), fakePng(100)); // an older icon for a target that changed
  const good = fakePng(ICON_MAX_BYTES, 3); // exactly 46 KB is fine
  const exec = iconExec((j) => ({
    good, big: fakePng(ICON_MAX_BYTES + 1), gif: Buffer.from('GIF89a........'), none: null,
  } as Record<string, Buffer | null>)[j.id]);
  const res = await extractIcons(['good', 'big', 'gif', 'none'].map(id => ({ id, target: `C:\\${id}.exe` })),
    { fs, execFile: exec.execFile, dir: iconDir });
  expect(res).toEqual({ ok: true, icons: { good: sha12(good), big: null, gif: null, none: null } });
  expect(fs.readdirSync(iconDir).sort()).toEqual(['good.png']);
  expect(fs.readFileSync(path.join(iconDir, 'good.png')).equals(good)).toBe(true);
  expect(ICON_MAX_BYTES).toBe(46 * 1024);
});

test('a failed or timed-out PowerShell call changes nothing', async () => {
  const iconDir = path.join(dir, 'icons');
  fs.mkdirSync(iconDir, { recursive: true });
  const old = fakePng(100);
  fs.writeFileSync(path.join(iconDir, 'code.png'), old);
  const exec = iconExec(() => fakePng(), { fail: Object.assign(new Error('Command failed: powershell.exe C:\\secret'), { killed: true }) });
  const res = await extractIcons([{ id: 'code', target: 'C:\\Code\\Code.exe' }], { fs, execFile: exec.execFile, dir: iconDir });
  expect(res).toEqual({ ok: false, reason: 'timed out' });
  expect(fs.readdirSync(iconDir)).toEqual(['code.png']);
  expect(fs.readFileSync(path.join(iconDir, 'code.png')).equals(old)).toBe(true);
});

test('a 46 KB icon frame fits the helper icon cap, which is under the server 64 KB frame cap', () => {
  const frame = JSON.stringify({ type: 'icon', id: 'x'.repeat(32), hash: 'a'.repeat(12), png: fakePng(ICON_MAX_BYTES).toString('base64') });
  expect(Buffer.byteLength(frame)).toBe(62_894);
  expect(Buffer.byteLength(frame)).toBeLessThanOrEqual(ICON_FRAME_MAX_BYTES);
  expect(ICON_FRAME_MAX_BYTES).toBeLessThan(64 * 1024);
});

/** A connectLoop with icons; the test changes `icons` and the catalog. */
function iconLoop(icons: Record<string, string>, catalogIds: string[]) {
  const timers = fakeTimers();
  const lines: string[] = [];
  const reads: string[] = [];
  const state = { icons, catalog: { apps: catalogIds.map(id => ({ id, label: id, icon: 'app' as const })), defaults: [] as string[] } };
  const loop = connectLoop({
    url: 'ws://x/helper/ws', token: 't', WebSocket: FakeWs as never, timers, log: (l: string) => lines.push(l),
    getReport: () => ({ stats: {}, sessions: [], usage: null }), getCatalog: () => state.catalog,
    getIcons: () => state.icons, readIcon: (id: string) => { reads.push(id); return Buffer.from(`png-${id}`).toString('base64'); },
    onLaunch: () => ({ ok: true }),
  });
  const iconFrames = (ws: FakeWs) => ws.sent.map(s => JSON.parse(s)).filter(m => m.type === 'icon');
  return { timers, lines, reads, state, loop, iconFrames };
}

test('after icons-have, only icons whose hash differs are sent, at most 10 frames a second', () => {
  const ids = Array.from({ length: 25 }, (_, i) => `app-${i}`);
  const icons = Object.fromEntries(ids.map((id, i) => [id, i.toString(16).padStart(12, '0')]));
  const t = iconLoop(icons, [...ids, 'no-icon']);
  const ws = FakeWs.all[0];
  ws.fire('open');
  expect(t.iconFrames(ws)).toEqual([]); // nothing before the server answers
  // The server holds app-0 at the same hash, app-1 at an old one, and something not ours.
  ws.fire('message', { data: JSON.stringify({ type: 'icons-have', hashes: { 'app-0': icons['app-0'], 'app-1': 'ffffffffffff', other: 'aaaaaaaaaaaa', 'Bad Id': 'x' } }) });
  expect(t.iconFrames(ws)).toHaveLength(1); // the first goes at once
  t.timers.advance(999);
  expect(t.iconFrames(ws)).toHaveLength(10); // then one per 100 ms
  t.timers.advance(1000);
  expect(t.iconFrames(ws)).toHaveLength(20);
  t.timers.advance(5000);
  const sent = t.iconFrames(ws);
  expect(sent.map(f => f.id)).toEqual(ids.slice(1)); // app-0 was the same: not sent
  expect(sent[0]).toEqual({ type: 'icon', id: 'app-1', hash: icons['app-1'], png: Buffer.from('png-app-1').toString('base64') });
  // A changed icon later goes out on iconsChanged, alone.
  t.state.icons = { ...icons, 'app-3': '0000000000ff', 'not-in-catalog': '0000000000aa' };
  t.loop.iconsChanged();
  t.timers.advance(1000);
  expect(t.iconFrames(ws).slice(sent.length).map(f => f.id)).toEqual(['app-3']);
  t.loop.stop();
});

test('icon frames stop on a drop, and a reconnect waits for a new icons-have', () => {
  const icons = { a: '000000000001', b: '000000000002', c: '000000000003' };
  const t = iconLoop(icons, ['a', 'b', 'c']);
  const ws = FakeWs.all[0];
  ws.fire('open');
  ws.fire('message', { data: JSON.stringify({ type: 'icons-have', hashes: {} }) });
  expect(t.iconFrames(ws).map(f => f.id)).toEqual(['a']);
  ws.fire('close', { code: 1006 });
  t.timers.advance(1000); // the reconnect, and no more frames on the old socket
  expect(t.iconFrames(ws).map(f => f.id)).toEqual(['a']);
  const ws2 = FakeWs.all[1];
  ws2.fire('open');
  t.loop.iconsChanged(); // no icons-have yet on this connection: nothing goes
  t.timers.advance(1000);
  expect(t.iconFrames(ws2)).toEqual([]);
  ws2.fire('message', { data: JSON.stringify({ type: 'icons-have', hashes: { a: icons.a } }) });
  t.timers.advance(1000);
  expect(t.iconFrames(ws2).map(f => f.id)).toEqual(['b', 'c']);
  t.loop.stop();
});

test('an icon frame over the icon cap is skipped and logged once', () => {
  const timers = fakeTimers();
  const lines: string[] = [];
  const l = connectLoop({
    url: 'ws://x/helper/ws', token: 't', WebSocket: FakeWs as never, timers, log: (x: string) => lines.push(x),
    getReport: () => ({ stats: {}, sessions: [], usage: null }),
    getCatalog: () => ({ apps: [{ id: 'big', label: 'Big', icon: 'app' }], defaults: [] }),
    getIcons: () => ({ big: '000000000001' }), readIcon: () => 'A'.repeat(ICON_FRAME_MAX_BYTES),
    onLaunch: () => ({ ok: true }),
  });
  const w = FakeWs.all.at(-1)!;
  w.fire('open');
  w.fire('message', { data: JSON.stringify({ type: 'icons-have', hashes: {} }) });
  w.fire('message', { data: JSON.stringify({ type: 'icons-have', hashes: {} }) });
  timers.advance(2000);
  expect(w.sent.map(s => JSON.parse(s).type).filter(x => x === 'icon')).toEqual([]);
  expect(lines.filter(x => /too big/.test(x))).toHaveLength(1);
  l.stop();
});

test('the helper extracts icons once, caches them across restarts, and sends them after the server answers', async () => {
  const code = 'C:\\Code\\Code.exe';
  const bytes = fakePng(300, 5);
  const exec = iconExec(() => bytes);
  const { deps, lines } = helperDeps(null, { execFile: exec.execFile, env: { TABLETDOCK_TOKEN: 'tok-env', SystemRoot: 'C:\\Windows' } });
  fs.writeFileSync(path.join(dir, 'data', 'desk-apps.json'), JSON.stringify([app(), app({ id: 'code', label: 'VS Code', icon: 'code', command: code })]));
  const h = await startHelper(deps as never);
  await new Promise(r => setTimeout(r, 10));
  expect(exec.calls).toHaveLength(1);
  expect(exec.calls[0].opts.env.TABLETDOCK_TOKEN).toBeUndefined(); // PowerShell never gets the token
  expect(exec.calls[0].opts.env.SystemRoot).toBe('C:\\Windows');
  expect(exec.calls[0].jobs.map((j: { id: string }) => j.id)).toEqual(['code']); // Files (plain explorer) has none
  const localDir = path.join(dir, 'data', 'desk-icons-local');
  expect(JSON.parse(fs.readFileSync(path.join(localDir, 'index.json'), 'utf8'))).toEqual({ code: { target: code, hash: sha12(bytes) } });
  const ws = FakeWs.all[0];
  ws.fire('open');
  ws.fire('message', { data: JSON.stringify({ type: 'icons-have', hashes: {} }) });
  const icons = ws.sent.map(s => JSON.parse(s)).filter(m => m.type === 'icon');
  expect(icons).toEqual([{ type: 'icon', id: 'code', hash: sha12(bytes), png: bytes.toString('base64') }]);
  // Never a target in the log.
  expect(lines.map(String).join('\n')).not.toContain('Code.exe');
  await h!.stop();

  // A restart with the same target extracts nothing.
  FakeWs.all = [];
  const again = helperDeps('TABLETDOCK_TOKEN=tok-1\n', { execFile: exec.execFile });
  fs.writeFileSync(path.join(dir, 'data', 'desk-apps.json'), JSON.stringify([app(), app({ id: 'code', label: 'VS Code', icon: 'code', command: code })]));
  const h2 = await startHelper(again.deps as never);
  await new Promise(r => setTimeout(r, 10));
  expect(exec.calls).toHaveLength(1);
  const ws2 = FakeWs.all[0];
  ws2.fire('open');
  ws2.fire('message', { data: JSON.stringify({ type: 'icons-have', hashes: { code: sha12(bytes) } }) });
  expect(ws2.sent.map(s => JSON.parse(s)).filter(m => m.type === 'icon')).toEqual([]); // the server has it
  await h2!.stop();
});

test('a failed extraction keeps the last icons and is logged once, without any target', async () => {
  const code = 'C:\\Users\\sam\\Secret Folder\\Code.exe';
  const exec = iconExec(() => null, { fail: new Error(`Command failed: ${code}`) });
  const { deps, lines, timers } = helperDeps('TABLETDOCK_TOKEN=tok-1\n', { execFile: exec.execFile });
  const localDir = path.join(dir, 'data', 'desk-icons-local');
  fs.mkdirSync(localDir, { recursive: true });
  const old = fakePng(150, 2);
  fs.writeFileSync(path.join(localDir, 'old.png'), old);
  fs.writeFileSync(path.join(dir, 'data', 'desk-apps.json'), JSON.stringify([app({ id: 'code', label: 'VS Code', icon: 'code', command: code })]));
  const h = await startHelper(deps as never);
  await new Promise(r => setTimeout(r, 10));
  timers.advance(START_APPS_EVERY_MS); // the next refresh: the catalog did not change, so no new job is planned
  fs.writeFileSync(path.join(dir, 'data', 'desk-apps.json'), JSON.stringify([app({ id: 'code', label: 'VS Code', icon: 'code', command: `${code.slice(0, -4)}2.exe` })]));
  timers.advance(31_000); // the file changed: a new refresh, which fails again
  await new Promise(r => setTimeout(r, 10));
  expect(exec.calls.length).toBeGreaterThanOrEqual(2);
  const log = lines.map(String);
  expect(log.filter(l => /could not read the app icons/.test(l))).toHaveLength(1);
  expect(log.join('\n')).not.toContain('Secret Folder');
  expect(fs.existsSync(path.join(localDir, 'index.json'))).toBe(false); // nothing recorded, so it is tried again
  expect(fs.readFileSync(path.join(localDir, 'old.png')).equals(old)).toBe(true);
  await h!.stop();
});

// ------------------------------------------------------------ app icon fixes

test('a UNC .exe gets no icon target, so it keeps its token', () => {
  expect(iconTarget(entry({ command: '\\\\server\\share\\tool.exe' }))).toBeNull();
  expect(iconTarget(entry({ command: '//server/share/tool.exe' }))).toBeNull();
  expect(iconTarget(entry({ command: '\\\\?\\C:\\x\\tool.exe' }))).toBeNull();
  expect(planIconJobs([entry({ id: 'unc', command: '\\\\server\\share\\tool.exe' })], {}, () => false)).toEqual([]);
  expect(iconTarget(entry({ command: 'C:\\x\\tool.exe' }))).toBe('C:\\x\\tool.exe');
});

/** An execFile fake that holds the Get-StartApps and icon calls until the test answers them. */
function heldExec() {
  const start: ExecCb[] = [];
  const icon: { cb: ExecCb; jobs: { id: string }[]; child: { kill: () => void; killed: number } }[] = [];
  const execFile = (_c: string, a: string[], o: Record<string, any>, cb: ExecCb) => {
    if (isStartAppsCall(a)) { start.push(cb); return undefined; }
    if (isIconCall(a)) {
      const child = { killed: 0, kill() { this.killed++; } };
      icon.push({ cb, jobs: JSON.parse(fs.readFileSync(o.env.TABLETDOCK_ICON_JOBS, 'utf8')), child });
      return child;
    }
    cb(null, '{}');
    return undefined;
  };
  return { execFile, start, icon };
}

test('a refresh queued during a failed extraction still runs (Windows first run); a plain failure is not retried', async () => {
  const exec = heldExec();
  const { deps, timers } = helperDeps('TABLETDOCK_TOKEN=tok-1\n', { execFile: exec.execFile, env: { ...SYS } });
  fs.writeFileSync(path.join(dir, 'data', 'desk-apps.json'), JSON.stringify([app({ id: 'code', label: 'VS Code', icon: 'code', command: 'C:\\Code\\Code.exe' })]));
  const h = await startHelper(deps as never);
  // The file entry's icon call is running; Get-StartApps has not answered.
  expect(exec.icon.map(c => c.jobs.map(j => j.id))).toEqual([['code']]);
  // The Start list arrives during that call: its refresh is queued, not run alongside.
  exec.start.shift()!(null, JSON.stringify([{ Name: 'Paint', AppID: 'Microsoft.Paint!App' }]));
  expect(exec.icon).toHaveLength(1);
  // The first call fails; the queued refresh still runs, and tries the Start app (and the file entry again).
  exec.icon[0].cb(new Error('PowerShell failed'), '');
  await new Promise(r => setTimeout(r, 10));
  const paint = startAppId('Paint', 'Microsoft.Paint!App');
  expect(exec.icon).toHaveLength(2);
  expect(exec.icon[1].jobs.map(j => j.id)).toEqual(['code', paint]);
  // That one fails too, with nothing queued: no retry, so a failure never loops.
  exec.icon[1].cb(new Error('PowerShell failed'), '');
  await new Promise(r => setTimeout(r, 10));
  timers.advance(31_000); // a slow tick with no change
  await new Promise(r => setTimeout(r, 10));
  expect(exec.icon).toHaveLength(2);
  await h!.stop();
});

test('stop() kills a PowerShell extraction that is still running, and its late answer changes nothing', async () => {
  const exec = heldExec();
  const { deps } = helperDeps('TABLETDOCK_TOKEN=tok-1\n', { execFile: exec.execFile });
  fs.writeFileSync(path.join(dir, 'data', 'desk-apps.json'), JSON.stringify([app({ id: 'code', label: 'VS Code', icon: 'code', command: 'C:\\Code\\Code.exe' })]));
  const h = await startHelper(deps as never);
  expect(exec.icon).toHaveLength(1);
  await h!.stop();
  expect(exec.icon[0].child.killed).toBe(1);
  exec.icon[0].cb(Object.assign(new Error('killed'), { killed: true, signal: 'SIGTERM' }), '');
  await new Promise(r => setTimeout(r, 10));
  expect(exec.icon).toHaveLength(1);
  expect(fs.existsSync(path.join(dir, 'data', 'desk-icons-local', 'index.json'))).toBe(false);
});

// ------------------------------------------------------------ final review fixes

test('on Windows no catalog goes out until Get-StartApps answers, so a file-only catalog never prunes Start logos', async () => {
  const exec = startAppsExec([JSON.stringify([{ Name: 'Paint', AppID: 'Microsoft.Paint!App' }])], { defer: true });
  const { deps, timers } = helperDeps('TABLETDOCK_TOKEN=tok-1\n', { execFile: exec.execFile, env: { ...SYS } });
  const h = await startHelper(deps as never);
  const ws = FakeWs.all[0];
  ws.fire('open');
  timers.advance(31_000);
  expect(catalogFrames(ws)).toEqual([]); // the Start list is pending: no partial catalog
  exec.flush();
  timers.advance(31_000);
  const paint = startAppId('Paint', 'Microsoft.Paint!App');
  expect(catalogFrames(ws)).toHaveLength(1);
  expect(catalogFrames(ws)[0].apps.map((a: { id: string }) => a.id)).toEqual(['files', paint]);
  await h!.stop();
});

test('a failed first Get-StartApps still lets the file catalog go out', async () => {
  const exec = startAppsExec([new Error('shell not ready')], { defer: true });
  const { deps, timers } = helperDeps('TABLETDOCK_TOKEN=tok-1\n', { execFile: exec.execFile, env: { ...SYS } });
  const h = await startHelper(deps as never);
  const ws = FakeWs.all[0];
  ws.fire('open');
  expect(catalogFrames(ws)).toEqual([]);
  exec.flush();
  timers.advance(31_000);
  expect(catalogFrames(ws).map(c => c.apps.map((a: { id: string }) => a.id))).toEqual([['files']]);
  await h!.stop();
});

test('loadIconIndex drops null-hash tombstones, so a failed icon is retried once per helper start', () => {
  const file = path.join(dir, 'index.json');
  const hash = 'a'.repeat(12);
  fs.writeFileSync(file, JSON.stringify({
    code: { target: 'C:\\Code\\Code.exe', hash: null },
    paint: { target: 'shell:AppsFolder\\P!A', hash },
  }));
  const index = loadIconIndex(fs, file);
  expect(index).toEqual({ paint: { target: 'shell:AppsFolder\\P!A', hash } });
  expect(planIconJobs([entry({ id: 'code', command: 'C:\\Code\\Code.exe' })], index, () => false))
    .toEqual([{ id: 'code', target: 'C:\\Code\\Code.exe' }]);
});

test('a forward-slash .exe path becomes a backslash icon target the shell accepts', () => {
  expect(iconTarget(entry({ command: 'C:/x/y.exe' }))).toBe('C:\\x\\y.exe');
  expect(iconTarget(entry({ command: 'C:/x/../z/y.exe' }))).toBe('C:\\z\\y.exe');
  expect(iconTarget(entry({ command: '//server/share/tool.exe' }))).toBeNull();
});
