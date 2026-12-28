import { test, expect, afterEach } from 'vitest';
import http from 'node:http';
import path from 'node:path';
import nodeFs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { parseMusic, parseMusicLists } from '@shared';
import {
  createSpicetifyBridge, createAddonWatch, pickMusic, ensureSpicetifyToken,
  SPICETIFY_PORT, SPOTIFY_ORIGIN, SPICETIFY_HELLO_MS, SPICETIFY_FRAME_MAX_BYTES, ADDON_MISSING_MS, SPOTIFY_CHECK_EVERY_MS,
  SPICETIFY_SEEN_MAX,
} from '../helper/desk-helper.mjs';
import { installSpicetify, EXTENSION_FILE, TOKEN_PLACEHOLDER } from '../helper/spicetify-install.mjs';

// The `ws` package has no type declarations in this repo; the tests only need its runtime.
const { WebSocket: WsClient, WebSocketServer } = createRequire(import.meta.url)('ws') as {
  WebSocket: new (url: string, opts?: Record<string, unknown>) => any; WebSocketServer: unknown;
};

const TOKEN = '0123456789abcdef0123456789abcdef';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLAYLIST = 'spotify:playlist:37i9dQZF1DXcBWIGoYBM5M';
const OTHER = 'spotify:playlist:37i9dQZF1DX0XUsuxWHRQd';
const TRACK = 'spotify:track:4uLU6hMCjMI75M1A2tKUQC';

function fakeTimers() {
  let t = Date.parse('2026-12-07T12:00:00.000Z');
  let id = 0;
  const due = new Map<number, { at: number; fn: () => void; every?: number }>();
  return {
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
  };
}

const stops: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (stops.length) await stops.pop()!();
});

async function bridgeSetup() {
  const timers = fakeTimers();
  const lines: string[] = [];
  const bridge = createSpicetifyBridge({ http, WebSocketServer, token: TOKEN, timers, say: (m: string) => lines.push(m), port: 0 });
  await bridge.start();
  stops.push(() => bridge.stop());
  const url = `ws://127.0.0.1:${bridge.port()}/spicetify`;
  return { bridge, timers, lines, url };
}

interface Client { ws: any; frames: any[]; closed: Promise<number>; send(v: unknown): void }

/** Opens a client with the Spotify origin; resolves once open. */
function open(url: string, origin: string | null = SPOTIFY_ORIGIN): Promise<Client> {
  return new Promise((resolve, reject) => {
    const ws = new WsClient(url, origin === null ? {} : { origin });
    const frames: any[] = [];
    const closed = new Promise<number>(res => ws.on('close', (code: number) => res(code)));
    stops.push(() => { try { ws.terminate(); } catch { /* gone */ } });
    ws.on('message', (d: Buffer) => frames.push(JSON.parse(String(d))));
    ws.on('open', () => resolve({ ws, frames, closed, send: v => ws.send(JSON.stringify(v)) }));
    ws.on('unexpected-response', (_req: unknown, res: { statusCode: number }) => reject(Object.assign(new Error('refused'), { status: res.statusCode })));
    ws.on('error', (err: Error) => reject(err));
  });
}

async function hello(url: string, token = TOKEN): Promise<Client> {
  const c = await open(url);
  c.send({ type: 'hello', token });
  return c;
}

const until = async (fn: () => boolean, ms = 2000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise(r => setTimeout(r, 5));
  }
};

const addonState = (over: Record<string, unknown> = {}) => ({
  title: 'Song', artist: 'Band', album: 'Record', durationMs: 200_000, uri: TRACK, kind: 'track',
  playing: true, positionMs: 1000, shuffle: false, repeat: 'off', device: null, art: null,
  can: { play: true, next: true, prev: true, seek: true, shuffle: true, repeat: true, lists: true, playUri: true }, ...over,
});

test('bridge refuses a browser origin', async () => {
  const { url, bridge } = await bridgeSetup();
  await expect(open(url, 'https://evil.example')).rejects.toMatchObject({ status: 403 });
  await expect(open(url, null)).rejects.toMatchObject({ status: 403 });
  expect(bridge.connected()).toBe(false);
  expect(SPICETIFY_PORT).toBe(8918);
  expect(SPOTIFY_ORIGIN).toBe('https://xpui.app.spotify.com');
});

test('bridge refuses no hello or a wrong token', async () => {
  const { url, bridge, timers } = await bridgeSetup();
  const silent = await open(url);
  await new Promise(r => setTimeout(r, 20));
  timers.advance(SPICETIFY_HELLO_MS);
  expect(await silent.closed).toBe(4401);

  const wrong = await hello(url, 'f'.repeat(32));
  expect(await wrong.closed).toBe(4401);

  const notHello = await open(url);
  notHello.send({ type: 'state', state: addonState() });
  expect(await notHello.closed).toBe(4401);

  expect(bridge.connected()).toBe(false);
  expect(bridge.latest()).toBeNull();
});

test('bridge keeps one socket', async () => {
  const { url, bridge } = await bridgeSetup();
  const a = await hello(url);
  await until(() => bridge.connected());
  const b = await hello(url);
  expect(await a.closed).toBe(4000);
  expect(bridge.connected()).toBe(true);
  b.send({ type: 'lists', queue: [], playlists: [{ uri: PLAYLIST, name: 'Mix', count: 3, art: null }] });
  await until(() => bridge.lists() !== null);
  const done = bridge.command({ cmd: 'next' });
  await until(() => b.frames.length > 0);
  expect(b.frames[0]).toMatchObject({ type: 'cmd', command: { cmd: 'next' } });
  b.send({ type: 'done', requestId: b.frames[0].requestId, ok: true });
  expect(await done).toBe(true);
});

test('bridge caps frames at 64 KB', async () => {
  const { url, bridge } = await bridgeSetup();
  expect(SPICETIFY_FRAME_MAX_BYTES).toBe(64 * 1024);
  const c = await hello(url);
  await until(() => bridge.connected());
  c.ws.send(JSON.stringify({ type: 'state', state: addonState({ title: 'x'.repeat(65 * 1024) }) }));
  expect(await c.closed).toBe(1009);
  await until(() => !bridge.connected());
  expect(bridge.latest()).toBeNull();
});

test('bridge state, lists and art are checked and shaped for the server', async () => {
  const { url, bridge, timers } = await bridgeSetup();
  const c = await hello(url);
  await until(() => bridge.connected());
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100, 7)]);
  const hash = createHash('sha1').update(jpeg).digest('hex').slice(0, 12);
  c.send({ type: 'state', state: addonState({ art: hash, device: 'Phone' }) });
  await until(() => bridge.latest() !== null);
  expect(bridge.latest()!.track.art).toBeNull(); // not held yet
  c.send({ type: 'art', hash: 'aaaaaaaaaaaa', b64: jpeg.toString('base64') }); // a lying hash is dropped
  c.send({ type: 'art', hash, b64: Buffer.from('not a jpeg').toString('base64') });
  c.send({ type: 'art', hash, b64: Buffer.concat([jpeg, Buffer.alloc(46 * 1024)]).toString('base64') });
  c.send({ type: 'art', hash, b64: jpeg.toString('base64') });
  await until(() => bridge.art(hash) !== null);
  expect(bridge.art('aaaaaaaaaaaa')).toBeNull();
  expect(bridge.art(hash)).toMatchObject({ mime: 'image/jpeg' });
  const m = bridge.latest()!;
  expect(parseMusic(m)).toEqual(m);
  expect(m).toMatchObject({ source: 'spicetify', device: 'Phone', at: new Date(timers.now()).toISOString(), track: { art: hash, uri: TRACK } });
  c.send({ type: 'lists', queue: Array.from({ length: 40 }, () => ({ title: 'Q', artist: 'A', album: '', durationMs: 1, uri: TRACK, kind: 'track', art: null })), playlists: [{ uri: 'bad', name: 'x' }, { uri: PLAYLIST, name: 'Mix', count: 2, art: null }] });
  await until(() => bridge.lists() !== null);
  const l = bridge.lists()!;
  expect(parseMusicLists(l)).toEqual(l);
  expect(l.queue).toHaveLength(30);
  expect(l.playlists).toEqual([{ uri: PLAYLIST, name: 'Mix', count: 2, art: null }]);
});

test('a diag frame changes nothing and is never logged', async () => {
  const { url, bridge, lines } = await bridgeSetup();
  const c = await hello(url);
  await until(() => bridge.connected());
  c.send({ type: 'state', state: addonState() });
  c.send({ type: 'lists', queue: [], playlists: [{ uri: PLAYLIST, name: 'Mix', count: 1, art: null }] });
  await until(() => bridge.latest() !== null && bridge.lists() !== null);
  const before = { music: bridge.latest(), lists: bridge.lists(), lines: lines.length };
  let changes = 0;
  bridge.onChange(() => { changes++; });
  c.send({ type: 'diag', apis: { Queue: { type: 'object', keys: ['nextTracks'] } }, queue: { step: null, errors: {} } });
  c.send({ type: 'state', state: addonState({ title: 'After' }) }); // frames are handled in order: diag came first
  await until(() => bridge.latest()!.track.title === 'After');
  expect(changes).toBe(1);
  expect(bridge.connected()).toBe(true);
  expect(bridge.lists()).toEqual(before.lists);
  expect(lines.length).toBe(before.lines);
});

test('pickMusic prefers fresh spicetify', () => {
  const now = Date.parse('2026-12-07T12:00:10.000Z');
  const sp = { source: 'spicetify', at: new Date(now - 4000).toISOString() };
  const win = { source: 'windows', at: new Date(now).toISOString() };
  const lists = { queue: [], playlists: [], recent: [] };
  const spicetify = { connected: () => true, latest: () => sp, lists: () => lists };
  const windows = { latest: () => win };
  expect(pickMusic(spicetify as never, windows as never, now)).toEqual({ music: sp, lists });
});

test('pickMusic falls back to windows when spicetify is 6 s stale or disconnected', () => {
  const now = Date.parse('2026-12-07T12:00:10.000Z');
  const win = { source: 'windows', at: new Date(now).toISOString() };
  const lists = { queue: [], playlists: [], recent: [] };
  const windows = { latest: () => win };
  const stale = { connected: () => true, latest: () => ({ source: 'spicetify', at: new Date(now - 6000).toISOString() }), lists: () => lists };
  expect(pickMusic(stale as never, windows as never, now)).toEqual({ music: win, lists: null });
  const gone = { connected: () => false, latest: () => ({ source: 'spicetify', at: new Date(now).toISOString() }), lists: () => lists };
  expect(pickMusic(gone as never, windows as never, now)).toEqual({ music: win, lists: null });
  const none = { connected: () => false, latest: () => null, lists: () => null };
  expect(pickMusic(none as never, { latest: () => null } as never, now)).toEqual({ music: null, lists: null });
});

test('playUri for a uri not in the last lists is refused by the helper', async () => {
  const { url, bridge } = await bridgeSetup();
  const c = await hello(url);
  await until(() => bridge.connected());
  c.send({ type: 'lists', queue: [], playlists: [{ uri: PLAYLIST, name: 'Mix', count: 1, art: null }] });
  await until(() => bridge.lists() !== null);
  expect(await bridge.command({ cmd: 'playUri', uri: OTHER })).toBe(false);
  const ok = bridge.command({ cmd: 'playUri', uri: PLAYLIST });
  await until(() => c.frames.length > 0);
  expect(c.frames).toHaveLength(1);
  expect(c.frames[0].command).toEqual({ cmd: 'playUri', uri: PLAYLIST });
  c.send({ type: 'done', requestId: c.frames[0].requestId, ok: true });
  expect(await ok).toBe(true);
  // A new lists frame without it: refused again.
  c.send({ type: 'lists', queue: [], playlists: [] });
  await until(() => bridge.lists()!.playlists.length === 0);
  expect(await bridge.command({ cmd: 'playUri', uri: PLAYLIST })).toBe(false);
  expect(c.frames).toHaveLength(1);
});

test('a playlist playUri waits past the 3 s command limit (the add-on checks it started)', async () => {
  const { url, bridge } = await bridgeSetup();
  const c = await hello(url);
  await until(() => bridge.connected());
  c.send({ type: 'lists', queue: [], playlists: [{ uri: PLAYLIST, name: 'Mix', count: 1, art: null }] });
  await until(() => bridge.lists() !== null);
  const ok = bridge.command({ cmd: 'playUri', uri: PLAYLIST });
  await until(() => c.frames.length > 0);
  await new Promise(r => setTimeout(r, 3500));
  c.send({ type: 'done', requestId: c.frames[0].requestId, ok: true });
  expect(await ok).toBe(true);
}, 10_000);

test('playUri also plays a track the add-on reported playing (the last 50), across a reconnect', async () => {
  const { url, bridge } = await bridgeSetup();
  const c = await hello(url);
  await until(() => bridge.connected());
  const uriOf = (i: number) => `spotify:track:${String(i).padStart(22, '0')}`;
  c.send({ type: 'state', state: addonState({ uri: TRACK }) });
  await until(() => bridge.latest()?.track.uri === TRACK);
  for (let i = 0; i < SPICETIFY_SEEN_MAX; i++) c.send({ type: 'state', state: addonState({ uri: uriOf(i) }) });
  await until(() => bridge.latest()?.track.uri === uriOf(SPICETIFY_SEEN_MAX - 1));
  // TRACK was pushed out by 50 newer tracks; the oldest of those is still playable.
  expect(await bridge.command({ cmd: 'playUri', uri: TRACK })).toBe(false);
  expect(c.frames).toHaveLength(0);
  c.ws.close();
  await until(() => !bridge.connected());
  const d = await hello(url);
  await until(() => bridge.connected());
  // The new socket is told what the helper has seen, so its own (in-memory) set is the same.
  await until(() => d.frames.length > 0);
  expect(d.frames[0]).toEqual({ type: 'seen', uris: Array.from({ length: SPICETIFY_SEEN_MAX }, (_, i) => uriOf(i)) });
  const ok = bridge.command({ cmd: 'playUri', uri: uriOf(0) });
  await until(() => d.frames.length > 1);
  expect(d.frames[1].command).toEqual({ cmd: 'playUri', uri: uriOf(0) });
  d.send({ type: 'done', requestId: d.frames[1].requestId, ok: true });
  expect(await ok).toBe(true);
  // A playlist uri in a state frame is never remembered.
  d.send({ type: 'state', state: addonState({ uri: OTHER }) });
  await until(() => bridge.latest()?.track.uri === OTHER);
  expect(await bridge.command({ cmd: 'playUri', uri: OTHER })).toBe(false);
});

// ------------------------------------------------------------ the install script

function fakeFs(files: Record<string, string>) {
  const data = new Map(Object.entries(files).map(([k, v]) => [path.normalize(k), v]));
  const writes: string[] = [];
  const fs = {
    existsSync: (p: string) => data.has(path.normalize(p)),
    statSync: (p: string) => {
      if (!data.has(path.normalize(p))) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return { isFile: () => true };
    },
    readFileSync: (p: string) => {
      const v = data.get(path.normalize(p));
      if (v === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return v;
    },
    writeFileSync: (p: string, v: string) => { writes.push(path.normalize(p)); data.set(path.normalize(p), String(v)); },
    renameSync: (a: string, b: string) => { writes.push(path.normalize(b)); data.set(path.normalize(b), data.get(path.normalize(a))!); data.delete(path.normalize(a)); },
    mkdirSync: () => {},
    rmSync: (p: string) => { data.delete(path.normalize(p)); },
  };
  return { fs, data, writes };
}

const TEMPLATE = nodeFs.readFileSync(path.join(ROOT, 'helper', 'tabletdock-spotify.js'), 'utf8');
const APPDATA = 'C:\\Users\\me\\AppData\\Roaming';
const BIN = 'C:\\Users\\me\\AppData\\Local\\spicetify';
const tokenFile = path.join(ROOT, 'data', 'desk-spicetify-token');
const templateFile = path.join(ROOT, 'helper', 'tabletdock-spotify.js');

function installSetup({ onPath = true, fail = false, haveToken = true, pathEnv = `C:\\Windows\\System32;${BIN}` } = {}) {
  const files: Record<string, string> = { [templateFile]: TEMPLATE };
  if (haveToken) files[tokenFile] = `${TOKEN}\n`;
  if (onPath) files[path.join(BIN, 'spicetify.exe')] = 'exe';
  const f = fakeFs(files);
  const calls: { file: string; args: string[]; opts: Record<string, unknown> }[] = [];
  const execFile = (file: string, args: string[], opts: Record<string, unknown>, cb: (e: Error | null, out: string, err: string) => void) => {
    calls.push({ file, args, opts });
    if (fail) cb(new Error(`Command failed: spicetify ${args.join(' ')} ${TOKEN}`), `stdout ${TOKEN}`, `stderr ${TOKEN}`);
    else cb(null, `ok ${TOKEN}`, '');
  };
  const lines: string[] = [];
  const env = { Path: pathEnv, APPDATA };
  const deps = { root: ROOT, env, platform: 'win32', fs: f.fs, execFile, log: (l: string) => lines.push(l) };
  return { ...f, calls, lines, deps };
}

test('install script refuses when spicetify is not on PATH and changes nothing', async () => {
  const s = installSetup({ onPath: false });
  const res = await installSpicetify(s.deps as never);
  expect(res.ok).toBe(false);
  expect(s.writes).toEqual([]);
  expect(s.calls).toEqual([]);
  expect(s.lines.join('\n')).toMatch(/spicetify/i);
});

test('install script fills the token and calls execFile with argument arrays', async () => {
  const s = installSetup();
  expect(TEMPLATE.split(TOKEN_PLACEHOLDER)).toHaveLength(2);
  const res = await installSpicetify(s.deps as never);
  expect(res.ok).toBe(true);
  const out = path.join(APPDATA, 'spicetify', 'Extensions', EXTENSION_FILE);
  const written = s.data.get(path.normalize(out))!;
  expect(written).toContain(`'${TOKEN}'`);
  expect(written).not.toContain(TOKEN_PLACEHOLDER);
  const exe = path.join(BIN, 'spicetify.exe');
  expect(s.calls.map(c => [c.file, c.args])).toEqual([
    [exe, ['config', 'extensions', 'tabletdock-spotify.js']],
    [exe, ['apply']],
  ]);
  for (const c of s.calls) expect(c.opts).toMatchObject({ shell: false });
});

test('install script output never contains the token', async () => {
  for (const fail of [false, true]) {
    const s = installSetup({ fail });
    await installSpicetify(s.deps as never);
    expect(s.lines.length).toBeGreaterThan(0);
    expect(s.lines.join('\n')).not.toContain(TOKEN);
    expect(s.lines.join('\n')).toMatch(/token/i); // it says it filled one in
  }
});

test('install script skips a relative PATH entry', async () => {
  const s = installSetup({ onPath: false, pathEnv: 'spicetify-bin;.' });
  s.data.set(path.normalize(path.join('spicetify-bin', 'spicetify.exe')), 'exe');
  s.data.set(path.normalize(path.join('.', 'spicetify.exe')), 'exe');
  const res = await installSpicetify(s.deps as never);
  expect(res).toMatchObject({ ok: false, reason: 'no-spicetify' });
  expect(s.calls).toEqual([]);
  expect(s.writes).toEqual([]);
});

test('install script says to restart the helper when it made the token, and never prints it', async () => {
  const s = installSetup({ haveToken: false });
  const res = await installSpicetify(s.deps as never);
  expect(res.ok).toBe(true);
  const made = String(s.data.get(path.normalize(tokenFile))).trim();
  expect(made).toMatch(/^[0-9a-f]{32}$/);
  const all = s.lines.join('\n');
  expect(all).toMatch(/restart TabletDock/i);
  expect(all).not.toContain(made);
  const out = s.data.get(path.normalize(path.join(APPDATA, 'spicetify', 'Extensions', EXTENSION_FILE)))!;
  expect(out).toContain(`'${made}'`);

  const again = installSetup(); // the token was already there: no restart line
  await installSpicetify(again.deps as never);
  expect(again.lines.join('\n')).not.toMatch(/restart TabletDock/i);
});

test('refused hellos are logged at most 4 times in a row, and again after a good one', async () => {
  const { url, bridge, lines } = await bridgeSetup();
  const refusedLines = () => lines.filter(l => l.includes('refused')).length;
  for (let i = 0; i < 7; i++) {
    const c = await hello(url, 'e'.repeat(32));
    expect(await c.closed).toBe(4401);
  }
  expect(refusedLines()).toBe(4);
  expect(lines.filter(l => l.includes('not logging more'))).toHaveLength(1);
  const good = await hello(url);
  await until(() => bridge.connected());
  good.ws.close();
  await until(() => !bridge.connected());
  const bad = await hello(url, 'e'.repeat(32));
  expect(await bad.closed).toBe(4401);
  expect(refusedLines()).toBe(5);
});

// ------------------------------------------------------------ add-on detection and the token

test("addon is missing after 60 s with Spotify up and no hello; connected after a valid hello; off when Spotify isn't running", () => {
  const timers = fakeTimers();
  let up = false;
  let running = false;
  let winApp: string | null = null;
  const bridge = { connected: () => up };
  const windows = { latest: () => (winApp ? { app: winApp } : null) };
  const calls: { file: string; args: string[]; opts: Record<string, unknown> }[] = [];
  const execFile = (file: string, args: string[], opts: Record<string, unknown>, cb: (e: Error | null, out: string) => void) => {
    calls.push({ file, args, opts });
    cb(null, running ? 'Spotify.exe   1234 Console  1  300,000 K\r\n' : 'INFO: No tasks are running which match the specified criteria.\r\n');
  };
  const watch = createAddonWatch({ bridge, windows, execFile, timers, platform: 'win32' } as never);
  watch.start();
  stops.push(() => watch.stop());
  expect(calls[0]).toMatchObject({ file: 'tasklist', args: ['/FI', 'IMAGENAME eq Spotify.exe', '/NH'], opts: { shell: false } });
  expect(watch.addonState(timers.now())).toBe('off');

  running = true;
  timers.advance(SPOTIFY_CHECK_EVERY_MS); // the next check sees Spotify
  expect(watch.addonState(timers.now())).not.toBe('missing');
  timers.advance(ADDON_MISSING_MS - 1000);
  expect(watch.addonState(timers.now())).not.toBe('missing');
  timers.advance(2000);
  expect(watch.addonState(timers.now())).toBe('missing');

  up = true;
  expect(watch.addonState(timers.now())).toBe('connected');
  up = false; // the add-on went away: missing again only after another 60 s
  timers.advance(SPOTIFY_CHECK_EVERY_MS);
  expect(watch.addonState(timers.now())).not.toBe('missing');
  timers.advance(ADDON_MISSING_MS);
  expect(watch.addonState(timers.now())).toBe('missing');

  running = false;
  winApp = 'Spotify.exe'; // the Windows session app also counts as Spotify running
  timers.advance(SPOTIFY_CHECK_EVERY_MS);
  expect(watch.addonState(timers.now())).toBe('missing');
  winApp = null;
  expect(watch.addonState(timers.now())).toBe('off');
});

test('the add-on watch counts Spotify running only for a Spotify media session id', () => {
  const timers = fakeTimers();
  let winApp: string | null = null;
  const bridge = { connected: () => false };
  const windows = { latest: () => (winApp === null ? null : { app: winApp }) };
  const execFile = (_f: string, _a: string[], _o: unknown, cb: (e: Error | null, out: string) => void) =>
    cb(null, 'INFO: No tasks are running which match the specified criteria.\r\n');
  const watch = createAddonWatch({ bridge, windows, execFile, timers, platform: 'win32' } as never);
  watch.start();
  stops.push(() => watch.stop());
  for (const app of ['chrome.exe', 'MSEdge', 'Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic', 'notSpotify.exe', 'spotify-web']) {
    winApp = app;
    timers.advance(ADDON_MISSING_MS + SPOTIFY_CHECK_EVERY_MS);
    expect(watch.addonState(timers.now()), app).toBe('off');
  }
  for (const app of ['Spotify.exe', 'C:\\Users\\sam\\AppData\\Roaming\\Spotify\\Spotify.exe', 'SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify']) {
    winApp = null;
    expect(watch.addonState(timers.now())).toBe('off');
    winApp = app;
    timers.advance(ADDON_MISSING_MS + SPOTIFY_CHECK_EVERY_MS);
    expect(watch.addonState(timers.now()), app).toBe('missing');
  }
});

test('the helper never logs the token, even on a refused hello', async () => {
  const { url, bridge, lines } = await bridgeSetup();
  const wrongToken = 'abcdefabcdefabcdefabcdefabcdef12';
  const wrong = await hello(url, wrongToken);
  expect(await wrong.closed).toBe(4401);
  const right = await hello(url);
  await until(() => bridge.connected());
  right.ws.close();
  await until(() => !bridge.connected());
  expect(lines.length).toBeGreaterThan(0);
  const all = lines.join('\n');
  expect(all).not.toContain(TOKEN);
  expect(all).not.toContain(wrongToken);
});

test('the token file is made once, 32 hex, and read back after', () => {
  const f = fakeFs({});
  const file = path.join(ROOT, 'data', 'desk-spicetify-token');
  const t1 = ensureSpicetifyToken(f.fs as never, file);
  expect(t1).toMatch(/^[0-9a-f]{32}$/);
  expect(ensureSpicetifyToken(f.fs as never, file)).toBe(t1);
  f.data.set(path.normalize(file), 'junk');
  const t2 = ensureSpicetifyToken(f.fs as never, file);
  expect(t2).toMatch(/^[0-9a-f]{32}$/);
  expect(t2).not.toBe(t1);
});
