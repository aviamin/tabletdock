import { test, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { parseMusic } from '@shared';
import { createWindowsMedia, isSpotifyApp, mediaBackoffMs, MEDIA_SCRIPT, MEDIA_COMMAND_TIMEOUT_MS, MEDIA_OWED_MS } from '../helper/desk-helper.mjs';
import { openStore as openDb } from '../server/store';
import { createPlayTracker, getRecent } from '../server/music';

function fakeTimers() {
  let t = Date.parse('2026-12-07T12:00:00.000Z');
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

class FakeChild extends EventEmitter {
  stdout = Object.assign(new EventEmitter(), { setEncoding() {} });
  written: string[] = [];
  stdin = { writable: true, write: (s: string) => { this.written.push(s); return true; } };
  killed = 0;
  kill() { this.killed++; return true; }
  /** Sends text on stdout, as the script would (lines end with a newline). */
  out(text: string) { this.stdout.emit('data', text); }
  line(obj: unknown) { this.out(JSON.stringify(obj) + '\n'); }
}

function fakeSpawn() {
  const calls: { cmd: string; args: string[]; opts: Record<string, unknown> }[] = [];
  const children: FakeChild[] = [];
  const spawn = (cmd: string, args: string[], opts: Record<string, unknown>) => {
    calls.push({ cmd, args, opts });
    const child = new FakeChild();
    children.push(child);
    return child;
  };
  return { spawn, calls, children };
}

function setup(platform = 'win32') {
  const timers = fakeTimers();
  const sp = fakeSpawn();
  const logs: string[] = [];
  const media = createWindowsMedia({ spawn: sp.spawn, timers, say: (m: string) => logs.push(m), platform });
  return { timers, sp, logs, media };
}

const CAN_ALL = { play: true, pause: true, next: true, prev: true, seek: true, shuffle: true, repeat: true };
const line = (over: Record<string, unknown> = {}) => ({
  app: 'Spotify.exe', title: 'Song', artist: 'Band', album: 'Record', durationMs: 200000, positionMs: 1500,
  playing: true, shuffle: false, repeat: 'List', can: CAN_ALL, ...over,
});

/** A small JPEG-looking buffer (the FF D8 FF start is what the helper checks). */
const jpeg = (fill: number, size = 64) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(size, fill)]);

test('windows media parses a line into latest()', () => {
  const { sp, media, timers } = setup();
  media.start();
  expect(sp.calls).toHaveLength(1);
  const { cmd, args, opts } = sp.calls[0];
  expect(cmd).toBe('powershell.exe');
  expect(args).toEqual(['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', MEDIA_SCRIPT]);
  expect(path.isAbsolute(MEDIA_SCRIPT)).toBe(true);
  expect(MEDIA_SCRIPT.endsWith('desk-media.ps1')).toBe(true);
  expect(opts.windowsHide).toBe(true);
  expect(opts.shell).toBeFalsy();
  expect(media.latest()).toBeNull();

  const changes: unknown[] = [];
  media.onChange(() => changes.push(media.latest()));
  // A line can arrive in two chunks.
  const text = JSON.stringify(line()) + '\n';
  sp.children[0].out(text.slice(0, 20));
  expect(media.latest()).toBeNull();
  sp.children[0].out(text.slice(20));
  const got = media.latest();
  expect(got).toEqual({
    source: 'windows', app: 'Spotify.exe', device: null, playing: true, positionMs: 1500,
    at: new Date(timers.now()).toISOString(), shuffle: false, repeat: 'all',
    track: { title: 'Song', artist: 'Band', album: 'Record', durationMs: 200000, kind: 'track', uri: null, art: null },
    can: { play: true, next: true, prev: true, seek: true, shuffle: true, repeat: true, lists: false, playUri: false },
  });
  expect(parseMusic(got)).toEqual(got);
  expect(changes).toHaveLength(1);

  // Repeat maps from the PowerShell enum; a missing artist makes it 'other'.
  sp.children[0].line(line({ repeat: 'Track', artist: '' }));
  expect(media.latest()?.repeat).toBe('one');
  expect(media.latest()?.track.kind).toBe('other');
  sp.children[0].line(line({ repeat: 'None', title: '  ' }));
  expect(media.latest()?.repeat).toBe('off');
  expect(media.latest()?.track.kind).toBe('other');
  expect(changes).toHaveLength(3);

  // Only pause allowed still counts as the play toggle; missing flags are false.
  sp.children[0].line(line({ can: { pause: true } }));
  expect(media.latest()?.can).toEqual({ play: true, next: false, prev: false, seek: false, shuffle: false, repeat: false, lists: false, playUri: false });

  // The same line again (a later time only) is not a change.
  const before = changes.length;
  timers.advance(1000);
  sp.children[0].line(line({ can: { pause: true } }));
  expect(changes).toHaveLength(before);

  // No session: latest() is null.
  sp.children[0].line({ none: true });
  expect(media.latest()).toBeNull();
  expect(changes.at(-1)).toBeNull();
});

test('a garbage line is ignored', () => {
  const { sp, media } = setup();
  media.start();
  let changes = 0;
  media.onChange(() => changes++);
  sp.children[0].line(line());
  const good = media.latest();
  sp.children[0].out('not json\n');
  sp.children[0].out('[1,2,3]\n');
  sp.children[0].out('null\n');
  sp.children[0].line(line({ playing: 'yes' }));
  sp.children[0].line(line({ positionMs: -5 }));
  sp.children[0].line({ art: 12 });
  sp.children[0].line({ art: Buffer.from('not a jpeg').toString('base64') });
  sp.children[0].line({ done: true }); // nothing pending: ignored
  sp.children[0].out('\r\n\n');
  expect(media.latest()).toEqual(good);
  expect(media.art()).toBeNull();
  expect(changes).toBe(1);
  // A long line without a newline is dropped, not kept growing; the next good line still parses.
  sp.children[0].out('x'.repeat(300 * 1024));
  sp.children[0].out('\n');
  sp.children[0].line(line({ positionMs: 9000 }));
  expect(media.latest()?.positionMs).toBe(9000);
});

test('art is hashed and kept for the current track only', () => {
  const { sp, media } = setup();
  media.start();
  let changes = 0;
  media.onChange(() => changes++);
  const c = sp.children[0];
  // Art before any track is ignored.
  c.line({ art: jpeg(1).toString('base64') });
  expect(media.art()).toBeNull();

  c.line(line());
  const bytes = jpeg(7);
  c.line({ art: bytes.toString('base64') });
  const hash = createHash('sha1').update(bytes).digest('hex').slice(0, 12);
  expect(media.art()).toEqual({ hash, bytes, mime: 'image/jpeg' });
  expect(media.latest()?.track.art).toBe(hash);
  expect(changes).toBe(2);

  // Same track, a later position: the art stays.
  c.line(line({ positionMs: 2500 }));
  expect(media.latest()?.track.art).toBe(hash);

  // Art over 46 KB is refused.
  c.line({ art: jpeg(3, 47 * 1024).toString('base64') });
  expect(media.art()?.hash).toBe(hash);

  // A new track drops the old art.
  c.line(line({ title: 'Other song' }));
  expect(media.art()).toBeNull();
  expect(media.latest()?.track.art).toBeNull();

  // No session drops it too.
  c.line({ art: jpeg(9).toString('base64') });
  expect(media.art()).not.toBeNull();
  c.line({ none: true });
  expect(media.art()).toBeNull();
});

test('command writes exactly one JSON line and resolves from the done line', async () => {
  const { sp, media } = setup();
  media.start();
  const c = sp.children[0];
  const p1 = media.command({ cmd: 'seek', ms: 61000.4 });
  expect(c.written).toEqual(['{"cmd":"seek","ms":61000}\n']);
  const p2 = media.command({ cmd: 'repeat', mode: 'one' });
  expect(c.written[1]).toBe('{"cmd":"repeat","mode":"one"}\n');
  c.line({ done: true });
  c.line({ done: false });
  await expect(p1).resolves.toBe(true);
  await expect(p2).resolves.toBe(false);

  for (const cmd of [{ cmd: 'play' }, { cmd: 'pause' }, { cmd: 'next' }, { cmd: 'previous' }, { cmd: 'shuffle', on: true }] as const) {
    const p = media.command(cmd);
    c.line({ done: true });
    await expect(p).resolves.toBe(true);
  }
  expect(c.written.slice(2)).toEqual([
    '{"cmd":"play"}\n', '{"cmd":"pause"}\n', '{"cmd":"next"}\n', '{"cmd":"previous"}\n', '{"cmd":"shuffle","on":true}\n',
  ]);

  // Refused without writing: playUri (the Windows source can't), unknown or bad commands.
  const n = c.written.length;
  const bad: unknown[] = [
    { cmd: 'playUri', uri: 'spotify:track:0123456789abcdefghijkl' }, { cmd: 'stop' }, { cmd: 'seek', ms: -1 },
    { cmd: 'seek', ms: 'x' }, { cmd: 'shuffle', on: 'yes' }, { cmd: 'repeat', mode: 'twice' }, null, 'play',
  ];
  for (const b of bad) await expect(media.command(b as never)).resolves.toBe(false);
  expect(c.written).toHaveLength(n);
});

test('command resolves false after 3 s without done', async () => {
  const { sp, media, timers } = setup();
  // Not started: nothing to write to.
  await expect(media.command({ cmd: 'play' })).resolves.toBe(false);
  media.start();
  const p = media.command({ cmd: 'play' });
  let settled: boolean | null = null;
  p.then(v => { settled = v; });
  timers.advance(MEDIA_COMMAND_TIMEOUT_MS - 1);
  await Promise.resolve();
  expect(settled).toBeNull();
  timers.advance(1);
  await expect(p).resolves.toBe(false);
  expect(MEDIA_COMMAND_TIMEOUT_MS).toBe(3000);
  // A late done is not given to the next command.
  sp.children[0].line({ done: true });
  const p2 = media.command({ cmd: 'next' });
  sp.children[0].line({ done: true });
  await expect(p2).resolves.toBe(true);
  // A child that exits answers its pending commands false.
  const p3 = media.command({ cmd: 'pause' });
  sp.children[0].emit('exit', 1, null);
  await expect(p3).resolves.toBe(false);
});

test('the child is restarted with backoff and only one runs', () => {
  expect([1, 2, 3, 4, 5, 9].map(mediaBackoffMs)).toEqual([2000, 4000, 8000, 60000, 60000, 60000]);
  const { sp, media, timers, logs } = setup();
  media.start();
  media.start();
  expect(sp.calls).toHaveLength(1);
  sp.children[0].line(line());
  expect(media.latest()).not.toBeNull();

  // Exit: the state goes with it, a restart is planned after 2 s, and start() does not race it.
  sp.children[0].emit('exit', 1, null);
  expect(media.latest()).toBeNull();
  media.start();
  expect(sp.calls).toHaveLength(1);
  timers.advance(1999);
  expect(sp.calls).toHaveLength(1);
  timers.advance(1);
  expect(sp.calls).toHaveLength(2);

  // An 'error' then 'exit' from the same child counts once.
  sp.children[1].emit('error', new Error('boom'));
  sp.children[1].emit('exit', null, null);
  timers.advance(3999);
  expect(sp.calls).toHaveLength(2);
  timers.advance(1);
  expect(sp.calls).toHaveLength(3);

  sp.children[2].emit('exit', 1, null);
  timers.advance(8000);
  expect(sp.calls).toHaveLength(4);
  sp.children[3].emit('exit', 1, null);
  timers.advance(59_999);
  expect(sp.calls).toHaveLength(4);
  timers.advance(1);
  expect(sp.calls).toHaveLength(5);
  sp.children[4].emit('exit', 1, null);
  timers.advance(60_000);
  expect(sp.calls).toHaveLength(6);

  // A child that stays up a while resets the backoff to 2 s.
  timers.advance(120_000);
  sp.children[5].emit('exit', 1, null);
  timers.advance(2000);
  expect(sp.calls).toHaveLength(7);

  // A spawn that throws is retried the same way.
  let throwing = true;
  const timers2 = fakeTimers();
  let spawns = 0;
  const m2 = createWindowsMedia({
    spawn: () => { spawns++; if (throwing) throw new Error('EINVAL'); return new FakeChild(); },
    timers: timers2, say: () => {}, platform: 'win32',
  });
  m2.start();
  expect(spawns).toBe(1);
  throwing = false;
  timers2.advance(2000);
  expect(spawns).toBe(2);
  // Logs never carry track text.
  expect(logs.join('\n')).not.toMatch(/Song|Band|Record/);
});

test('nothing spawns when platform is not win32', async () => {
  const { sp, media, timers } = setup('linux');
  media.start();
  timers.advance(120_000);
  expect(sp.calls).toHaveLength(0);
  expect(media.latest()).toBeNull();
  expect(media.art()).toBeNull();
  await expect(media.command({ cmd: 'play' })).resolves.toBe(false);
});

test('stop() kills the child and stops restarts', async () => {
  const { sp, media, timers } = setup();
  media.start();
  sp.children[0].line(line());
  let changes = 0;
  media.onChange(() => changes++);
  const p = media.command({ cmd: 'play' });
  media.stop();
  expect(changes).toBe(1);
  expect(sp.children[0].killed).toBe(1);
  await expect(p).resolves.toBe(false);
  expect(media.latest()).toBeNull();
  // The kill makes the child exit; that does not plan a restart.
  sp.children[0].emit('exit', null, 'SIGTERM');
  timers.advance(600_000);
  expect(sp.calls).toHaveLength(1);
  expect(timers.pending()).toBe(0);

  // stop() during a planned restart cancels it.
  const s2 = setup();
  s2.media.start();
  s2.sp.children[0].emit('exit', 1, null);
  s2.media.stop();
  s2.timers.advance(600_000);
  expect(s2.sp.calls).toHaveLength(1);
});

test('output from a reader that is no longer current is ignored', () => {
  const { sp, media, timers } = setup();
  let changes = 0;
  media.onChange(() => changes++);
  media.start();
  const old = sp.children[0];
  old.line(line());
  expect(changes).toBe(1);
  // Half a line, then the reader exits and flushes the rest and one more line after 'exit'.
  old.out('{"app":"Spotify.exe","tit');
  old.emit('exit', 1, null);
  expect(media.latest()).toBeNull();
  expect(changes).toBe(2);
  old.out('le":"x"}\n');
  old.line(line({ positionMs: 5000 }));
  expect(media.latest()).toBeNull();
  expect(changes).toBe(2);

  // The next reader has its own buffer: the old one's trailing bytes can't corrupt its first line.
  timers.advance(2000);
  const next = sp.children[1];
  old.out('{"app":"Spot');
  next.line(line({ positionMs: 7000 }));
  expect(media.latest()?.positionMs).toBe(7000);
  expect(changes).toBe(3);

  // After stop(), a last line from the killed reader changes nothing and fires nothing.
  media.stop();
  expect(changes).toBe(4);
  next.line(line({ positionMs: 9000 }));
  expect(media.latest()).toBeNull();
  expect(changes).toBe(4);

  // stop() then start(): the new reader works, the stopped one's output is still dropped.
  media.start();
  const third = sp.children[2];
  next.out('garbage-without-newline');
  third.line(line({ positionMs: 11000 }));
  expect(media.latest()?.positionMs).toBe(11000);
  next.line(line({ positionMs: 1 }));
  expect(media.latest()?.positionMs).toBe(11000);
});

test('a done line that never comes stops being owed after 10 s', async () => {
  const { sp, media, timers } = setup();
  media.start();
  const c = sp.children[0];
  const lost = media.command({ cmd: 'play' });
  timers.advance(MEDIA_COMMAND_TIMEOUT_MS);
  await expect(lost).resolves.toBe(false);
  // Its done line never comes. Within the window a done is still taken as the late one...
  const p1 = media.command({ cmd: 'next' });
  c.line({ done: true });
  timers.advance(MEDIA_COMMAND_TIMEOUT_MS);
  await expect(p1).resolves.toBe(false);
  // ...but once both are past MEDIA_OWED_MS, a command gets its own answer again.
  timers.advance(MEDIA_OWED_MS);
  const p2 = media.command({ cmd: 'pause' });
  c.line({ done: true });
  await expect(p2).resolves.toBe(true);
  expect(MEDIA_OWED_MS).toBe(10_000);
});

// ------------------------------------------------------------ Spotify only

test('isSpotifyApp takes only the Spotify media session ids', () => {
  for (const app of [
    'Spotify.exe', 'spotify.exe', 'SPOTIFY.EXE',
    'C:\\Users\\sam\\AppData\\Roaming\\Spotify\\Spotify.exe',
    'SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify', 'spotifyab.spotifymusic_zpdnekdrzrea0!spotify',
  ]) expect(isSpotifyApp(app), app).toBe(true);
  for (const app of [
    'chrome.exe', 'MSEdge', 'Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic', 'notSpotify.exe',
    'Spotify', 'Spotify.exe.bak', 'C:\\x\\notSpotify.exe', 'SpotifyAB.SpotifyMusic_!Spotify',
    'SpotifyAB.SpotifyMusic_zpdnekdrzrea0!App', '', null, undefined, 5,
  ]) expect(isSpotifyApp(app), String(app)).toBe(false);
});

test('a browser frame clears the music; Spotify frames still pass', () => {
  const { sp, media } = setup();
  media.start();
  const changes: unknown[] = [];
  media.onChange(() => changes.push(media.latest()));
  const c = sp.children[0];
  c.line(line());
  expect(media.latest()?.app).toBe('Spotify.exe');
  c.line({ art: jpeg(1).toString('base64') });
  expect(media.art()).not.toBeNull();

  // A browser tab took the current session: the Desk music goes, as for { none: true }, cover included.
  c.line(line({ app: 'chrome.exe', title: 'A video', artist: 'A channel' }));
  expect(media.latest()).toBeNull();
  expect(media.art()).toBeNull();
  expect(changes.at(-1)).toBeNull();
  const n = changes.length;
  c.line(line({ app: 'MSEdge', title: 'Another video' }));
  c.line({ art: jpeg(2).toString('base64') }); // a cover with no state is dropped
  c.line(line({ app: '' }));
  expect(media.latest()).toBeNull();
  expect(media.art()).toBeNull();
  expect(changes).toHaveLength(n);

  // Spotify again: shown, desktop path and Store ids too.
  c.line(line({ positionMs: 5000 }));
  expect(media.latest()?.positionMs).toBe(5000);
  c.line(line({ app: 'C:\\Users\\sam\\AppData\\Roaming\\Spotify\\Spotify.exe' }));
  expect(media.latest()?.app).toBe('C:\\Users\\sam\\AppData\\Roaming\\Spotify\\Spotify.exe');
  c.line(line({ app: 'SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify' }));
  expect(media.latest()?.source).toBe('windows');
});

test('a browser frame never reaches the play tracker, so Recently played stays empty', () => {
  const { sp, media, timers } = setup();
  const db = openDb(':memory:');
  const tracker = createPlayTracker({ db, now: () => new Date(timers.now()) });
  media.onChange(() => tracker.frame(media.latest()));
  media.start();
  const c = sp.children[0];
  for (let i = 0; i < 90; i++) {
    c.line(line({ app: 'chrome.exe', title: 'A video', artist: 'A channel', positionMs: i * 1000 }));
    timers.advance(1000);
  }
  tracker.flush();
  expect(getRecent(db, new Date(timers.now()))).toEqual([]);

  // A Spotify track still counts.
  for (let i = 0; i < 40; i++) {
    c.line(line({ positionMs: i * 1000 }));
    timers.advance(1000);
  }
  tracker.flush();
  expect(getRecent(db, new Date(timers.now())).map(r => r.title)).toEqual(['Song']);
  db.close();
});

test('desk-media.ps1 picks the Spotify session from GetSessions and never the current session', () => {
  const src = fs.readFileSync(MEDIA_SCRIPT, 'utf8');
  // The script can't run in CI, so its text is pinned.
  expect(src).not.toMatch(/GetCurrentSession\s*\(/);
  expect(src).toContain(String.raw`'^(?:.*\\)?spotify\.exe$|^SpotifyAB\.SpotifyMusic_[a-z0-9]+!Spotify$'`);
  const fn = /function Get-DockSpotifySession \{([\s\S]*?)\n\}/.exec(src)?.[1] ?? '';
  expect(fn).toContain('$script:mgr.GetSessions()');
  // Among the Spotify sessions, a playing one is returned at once; the first match only after the walk.
  const playing = fn.search(/PlaybackStatus\) -eq 'Playing'\) \{ return \$s \}/);
  const first = fn.search(/return \$first/);
  expect(playing).toBeGreaterThan(-1);
  expect(first).toBeGreaterThan(playing);
  // Both the poll loop and the commands use it.
  expect(src.match(/= Get-DockSpotifySession\b/g)).toHaveLength(2);
  const cmd = /function Invoke-DockCommand[\s\S]*?\n\}/.exec(src)?.[0] ?? '';
  expect(cmd).toContain('$s = Get-DockSpotifySession');
});

test('desk-media.ps1 reads the cover on the first poll of a track, skips the cover of the track before, and re-reads once on the third', () => {
  const src = fs.readFileSync(MEDIA_SCRIPT, 'utf8');
  // The script can't run in CI, so its text is pinned (timed live: the cover now follows its state by one read).
  expect(src).not.toMatch(/\$trackPolls -ge 2/);
  expect(src).toContain('$recheck = $artSent -and -not $artChecked -and $trackPolls -ge 3 -and $trackPolls -le 8');
  expect(src).toContain('if ($recheck -or (-not $artSent -and $artTries -lt 10))');
  expect(src).toContain('if ($b64 -and $b64 -ne $artLast) {');
  // The previous track's cover, read right at the change, is skipped until the sixth poll (review finding 1).
  expect(src).toContain('if ($null -ne $artLast) { $artPrev = $artLast }');
  expect(src).toContain('if ($trackPolls -ge 3 -and $b64 -ne $artPrev) { $artChecked = $true }');
  expect(src).toContain("if ($b64 -and $b64 -eq $artPrev -and $trackPolls -lt 6) { throw");
});

test('a corrected cover for the same track replaces the first one', () => {
  const { sp, media } = setup();
  media.start();
  const c = sp.children[0];
  c.line(line());
  c.line({ art: jpeg(4).toString('base64') });
  const fixed = jpeg(5);
  c.line({ art: fixed.toString('base64') });
  const hash = createHash('sha1').update(fixed).digest('hex').slice(0, 12);
  expect(media.art()?.hash).toBe(hash);
  expect(media.latest()?.track.art).toBe(hash);
});
