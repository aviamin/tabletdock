import { test, expect } from 'vitest';
import { parseHelperCatalog, parseHelperIcon, parseHelperReport, DESK_ICON_MAX_BYTES, DESK_STALE_MS, DESK_SESSION_IDLE_MS, DESK_SESSION_DONE_MS, DESK_MAX_SESSIONS, type HelperCatalog, type HelperReport, type DeskSessionDTO } from '@shared';
import { createDeskState } from '../server/state';

/** A clock the test moves by hand. */
function clock(start = '2026-11-27T12:00:00.000Z') {
  let t = Date.parse(start);
  return { now: () => new Date(t), advance: (ms: number) => { t += ms; }, iso: (plusMs = 0) => new Date(t + plusMs).toISOString() };
}

const stats = { cpuPct: 12, memUsedGb: 9.5, memTotalGb: 16, diskFreeGb: 200, diskTotalGb: 512, netDownBps: 1258291, netUpBps: 4096, batteryPct: 80, charging: true, cpuTempC: 55 };

function report(over: Partial<HelperReport> = {}, at = '2026-11-27T12:00:00.000Z'): HelperReport {
  return {
    stats,
    sessions: [{ id: 's1', label: 'Lane C', state: 'working', doing: 'Running Bash', updatedAt: at }],
    usage: null,
    ...over,
  };
}

const CATALOG: HelperCatalog = { apps: [{ id: 'vscode', label: 'VS Code', icon: 'code', img: null }], defaults: ['vscode'] };

test('starts offline with no stats', () => {
  const c = clock();
  const d = createDeskState({ now: c.now });
  expect(d.dto()).toEqual({ laptop: { online: false, lastSeenAt: null }, stats: null, sessions: [], apps: [], usage: null, music: null, musicAddon: 'off', musicFix: 'idle' });
  expect(d.hasApp('vscode')).toBe(false);
});

test('a report makes it online with stats, sessions and apps', () => {
  const c = clock();
  const d = createDeskState({ now: c.now });
  d.connected(true);
  d.catalog(CATALOG);
  d.report(report());
  const dto = d.dto();
  expect(dto.laptop).toEqual({ online: true, lastSeenAt: c.iso() });
  expect(dto.stats).toEqual(stats);
  expect(dto.sessions).toEqual([{ id: 's1', label: 'Lane C', state: 'working', doing: 'Running Bash', updatedAt: '2026-11-27T12:00:00.000Z' }]);
  expect(dto.apps).toEqual([{ id: 'vscode', label: 'VS Code', icon: 'code', img: null }]);
  expect(d.hasApp('vscode')).toBe(true);
  expect(d.hasApp('spotify')).toBe(false);
});

test('stale reports mean offline', () => {
  const c = clock();
  const d = createDeskState({ now: c.now });
  d.connected(true);
  d.catalog(CATALOG);
  d.report(report());
  c.advance(DESK_STALE_MS);
  expect(d.dto().laptop.online).toBe(true);
  c.advance(1);
  expect(d.dto().laptop).toEqual({ online: false, lastSeenAt: '2026-11-27T12:00:00.000Z' });
  expect(d.hasApp('vscode')).toBe(false);
  d.report(report());
  expect(d.dto().laptop.online).toBe(true);
});

test('disconnect means offline at once', () => {
  const c = clock();
  const d = createDeskState({ now: c.now });
  d.connected(true);
  d.catalog(CATALOG);
  d.report(report());
  d.connected(false);
  expect(d.dto().laptop.online).toBe(false);
  expect(d.hasApp('vscode')).toBe(false);
  // A new connection alone isn't enough: online needs a fresh report on it.
  d.connected(true);
  expect(d.dto().laptop.online).toBe(false);
  d.report(report());
  expect(d.dto().laptop.online).toBe(true);
  expect(d.hasApp('vscode')).toBe(false); // the new connection hasn't sent its catalog yet
});

test('sessions expire', () => {
  const c = clock();
  const d = createDeskState({ now: c.now });
  const s = (id: string, state: DeskSessionDTO['state'], agoMs: number): DeskSessionDTO =>
    ({ id, label: id, state, doing: '', updatedAt: c.iso(-agoMs) });
  d.connected(true);
  d.report(report({
    sessions: [
      s('idle-old', 'idle', DESK_SESSION_IDLE_MS + 1),
      s('working-old', 'working', DESK_SESSION_IDLE_MS + 1),
      s('approve-edge', 'approve', DESK_SESSION_IDLE_MS),
      s('done-mid', 'done', DESK_SESSION_IDLE_MS + 1),
      s('done-old', 'done', DESK_SESSION_DONE_MS + 1),
      ...Array.from({ length: 8 }, (_, i) => s(`n${i}`, 'working', (i + 1) * 60_000)),
    ],
  }));
  const ids = d.dto().sessions.map(x => x.id);
  expect(ids).toHaveLength(DESK_MAX_SESSIONS);
  expect(ids).toEqual(['n0', 'n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7']);

  // With fewer fresh ones, the order is newest first and the expired ones stay out.
  d.report(report({ sessions: [s('done-mid', 'done', DESK_SESSION_IDLE_MS + 1), s('idle-old', 'idle', DESK_SESSION_IDLE_MS + 1), s('approve-edge', 'approve', DESK_SESSION_IDLE_MS), s('a', 'working', 1000), s('done-old', 'done', DESK_SESSION_DONE_MS + 1)] }));
  expect(d.dto().sessions.map(x => x.id)).toEqual(['a', 'approve-edge', 'done-mid']);

  // Time passing expires them too, without a new report.
  c.advance(1);
  expect(d.dto().sessions.map(x => x.id)).toEqual(['a', 'done-mid']);
});

test('parseHelperReport drops bad rows', () => {
  const r = parseHelperReport({
    stats: { cpuPct: 'high', memUsedGb: 4, memTotalGb: Infinity, charging: 'yes' },
    sessions: [
      { id: 's1', label: 'Lane C', state: 'working', doing: 'x'.repeat(500), updatedAt: '2026-11-27T12:00:00.000Z' },
      { id: 's2', label: 'L'.repeat(100), state: 'idle', doing: 'ok', updatedAt: '2026-11-27T11:00:00Z' },
      { id: 's3', label: 'bad state', state: 'sleeping', doing: '', updatedAt: '2026-11-27T12:00:00.000Z' },
      { id: 's4', label: 'bad time', state: 'done', doing: '', updatedAt: 'yesterday' },
      { label: 'no id', state: 'done', doing: '', updatedAt: '2026-11-27T12:00:00.000Z' },
      { id: 's1', label: 'duplicate', state: 'done', doing: '', updatedAt: '2026-11-27T12:00:00.000Z' },
      null, 'nope',
    ],
    apps: [{ id: 'code', label: 'VS Code', icon: 'code' }],
    netDownMBps: 3,
  });
  expect(r).not.toBeNull();
  expect(r!.stats).toEqual({ cpuPct: null, memUsedGb: 4, memTotalGb: null, diskFreeGb: null, diskTotalGb: null, netDownBps: null, netUpBps: null, batteryPct: null, charging: null, cpuTempC: null });
  expect(r!.sessions.map(s => s.id)).toEqual(['s1', 's2']);
  expect(r!.sessions[0].doing).toHaveLength(120);
  expect(r!.sessions[1].label).toHaveLength(40);
  expect(r!.sessions[1].updatedAt).toBe('2026-11-27T11:00:00.000Z');
  expect('apps' in r!).toBe(false); // the apps come in the catalog frame now
  expect(r!.usage).toBeNull();

  expect(parseHelperReport(null)).toBeNull();
  expect(parseHelperReport('report')).toBeNull();
  expect(parseHelperReport(42)).toBeNull();
  expect(parseHelperReport([])).toBeNull();
  expect(parseHelperReport({})).toEqual({ stats: { cpuPct: null, memUsedGb: null, memTotalGb: null, diskFreeGb: null, diskTotalGb: null, netDownBps: null, netUpBps: null, batteryPct: null, charging: null, cpuTempC: null }, sessions: [], usage: null });
  const evil = new Proxy({}, { get() { throw new Error('boom'); } });
  expect(parseHelperReport(evil)).toBeNull();
});

test('a future-dated session is clamped to now and still expires 6 h from now', () => {
  const c = clock();
  const d = createDeskState({ now: c.now });
  d.connected(true);
  d.report(report({ sessions: [{ id: 'f', label: 'F', state: 'working', doing: '', updatedAt: c.iso(10 * 24 * 3600_000) }] }));
  expect(d.dto().sessions).toEqual([{ id: 'f', label: 'F', state: 'working', doing: '', updatedAt: c.iso() }]);
  c.advance(DESK_SESSION_IDLE_MS);
  expect(d.dto().sessions.map(x => x.id)).toEqual(['f']);
  c.advance(1);
  expect(d.dto().sessions).toEqual([]);
});

// ---------------------------------------------------------------- the catalog, the dock and usage

test('parseHelperCatalog drops bad apps, caps at 400 and keeps known defaults in order', () => {
  const c = parseHelperCatalog({
    apps: [
      { id: '..\\x', label: 'Escape', icon: 'app' },
      { id: 'has space', label: 'Space', icon: 'app' },
      { id: 'spotify', label: 'Spotify', icon: 'rocket' },
      { id: 'code', label: 'VS Code', icon: 'code', img: null },
      { id: 'code', label: 'Duplicate', icon: 'code' },
      { id: 'nolabel', icon: 'app' },
      { id: 'long', label: 'L'.repeat(100), icon: 'app', command: 'C:\\evil.exe' },
      null, 'nope', 7,
    ],
    defaults: ['code', 'missing', 'spotify', 'code', 5, '..\\x'],
  });
  expect(c).toEqual({
    apps: [
      { id: 'spotify', label: 'Spotify', icon: 'app', img: null },
      { id: 'code', label: 'VS Code', icon: 'code', img: null },
      { id: 'long', label: 'L'.repeat(40), icon: 'app', img: null },
    ],
    defaults: ['code', 'spotify'],
  });

  const many = parseHelperCatalog({
    apps: Array.from({ length: 450 }, (_, i) => ({ id: `app-${i}`, label: `App ${i}`, icon: 'app' })),
    defaults: Array.from({ length: 20 }, (_, i) => `app-${i}`),
  })!;
  expect(many.apps).toHaveLength(400);
  expect(many.apps.at(-1)!.id).toBe('app-399');
  expect(many.defaults).toEqual(Array.from({ length: 12 }, (_, i) => `app-${i}`));

  expect(parseHelperCatalog({})).toEqual({ apps: [], defaults: [] });
  expect(parseHelperCatalog({ apps: 'x', defaults: {} })).toEqual({ apps: [], defaults: [] });
  for (const bad of [null, 'catalog', 42, []]) expect(parseHelperCatalog(bad)).toBeNull();
  expect(parseHelperCatalog(new Proxy({}, { get() { throw new Error('boom'); } }))).toBeNull();
});

test('parseHelperReport clamps usage, turns resetsAt into ISO and drops a bad window', () => {
  const at = '2026-11-28T12:00:00.000Z';
  const resets = Date.parse('2026-11-28T16:30:00.000Z') / 1000;
  const iso = '2026-11-28T16:30:00.000Z';
  const usage = (u: unknown) => parseHelperReport({ usage: u })!.usage;
  expect(usage({ fiveHour: { pct: 140, resetsAt: resets }, sevenDay: { pct: -3, resetsAt: resets, extra: 'x' }, at, model: 'opus' }))
    .toEqual({ fiveHour: { pct: 100, resetsAt: iso }, sevenDay: { pct: 0, resetsAt: iso }, at });
  // A missing or bad window is null; the other stays.
  expect(usage({ fiveHour: { pct: 42, resetsAt: resets }, at })).toEqual({ fiveHour: { pct: 42, resetsAt: iso }, sevenDay: null, at });
  for (const bad of [{ pct: 'high', resetsAt: resets }, { pct: 10, resetsAt: resets * 1000 }, { pct: 10, resetsAt: 0 }, { pct: 10 }, { pct: NaN, resetsAt: resets }, null]) {
    expect(usage({ fiveHour: { pct: 1, resetsAt: resets }, sevenDay: bad, at })!.sevenDay, JSON.stringify(bad)).toBeNull();
  }
  // No usable window, or no real time, is no usage.
  expect(usage({ fiveHour: null, sevenDay: null, at })).toBeNull();
  expect(usage({ fiveHour: { pct: 1, resetsAt: resets }, at: 'soon' })).toBeNull();
  expect(usage({ fiveHour: { pct: 1, resetsAt: resets } })).toBeNull();
  expect(usage('lots')).toBeNull();
  expect(usage({ fiveHour: { pct: 1, resetsAt: resets }, at: '2026-11-28T12:00:00Z' })!.at).toBe(at);
});

test('usage flows from a report to the DTO and survives a disconnect and a report with none', () => {
  const c = clock();
  const d = createDeskState({ now: c.now });
  const u = { fiveHour: { pct: 30, resetsAt: '2026-11-27T16:00:00.000Z' }, sevenDay: null, at: c.iso() };
  d.connected(true);
  d.report(report({ usage: u }));
  expect(d.dto().usage).toEqual(u);
  d.connected(false);
  expect(d.dto().usage).toEqual(u);
  d.connected(true);
  d.report(report({ usage: null })); // a restarted helper with no usage yet
  expect(d.dto().usage).toEqual(u);
  const newer = { fiveHour: null, sevenDay: { pct: 5, resetsAt: '2026-11-30T18:00:00.000Z' }, at: c.iso() };
  d.report(report({ usage: newer }));
  expect(d.dto().usage).toEqual(newer);
});

test('a future usage time is clamped to now', () => {
  const c = clock();
  const d = createDeskState({ now: c.now });
  const w = { pct: 30, resetsAt: '2026-11-27T16:00:00.000Z' };
  d.connected(true);
  d.report(report({ usage: { fiveHour: w, sevenDay: null, at: c.iso(3 * 3600_000) } }));
  expect(d.dto().usage).toEqual({ fiveHour: w, sevenDay: null, at: c.iso() });
  d.report(report({ usage: { fiveHour: w, sevenDay: null, at: c.iso(-60_000) } }));
  expect(d.dto().usage!.at).toBe(c.iso(-60_000)); // a past time is kept as it is
});

const app = (id: string) => ({ id, label: id.toUpperCase(), icon: 'app' as const, img: null });

test('the dock is the chosen list, else the defaults, matched against the catalog in order, at most 12', () => {
  const c = clock();
  let chosen: string[] | null = null;
  const d = createDeskState({ now: c.now, chosen: () => chosen });
  d.connected(true);
  d.report(report());
  expect(d.dto().apps).toEqual([]); // no catalog yet
  d.catalog({ apps: Array.from({ length: 20 }, (_, i) => app(`a${i}`)), defaults: ['a3', 'a1'] });
  expect(d.dto().apps.map(a => a.id)).toEqual(['a3', 'a1']);

  // A chosen list wins, in its order; an id not in the catalog is hidden.
  chosen = ['a5', 'gone', 'a0'];
  expect(d.dto().apps.map(a => a.id)).toEqual(['a5', 'a0']);
  expect(d.hasApp('a5')).toBe(true);
  expect(d.hasApp('a3')).toBe(false); // in the catalog, but not on the dock
  expect(d.hasApp('gone')).toBe(false);

  // An empty choice is an empty dock, not the defaults.
  chosen = [];
  expect(d.dto().apps).toEqual([]);

  // At most 12, even from a longer list.
  chosen = Array.from({ length: 15 }, (_, i) => `a${i}`);
  expect(d.dto().apps).toHaveLength(12);
  expect(d.dto().apps.at(-1)!.id).toBe('a11');

  // The catalog is cleared when the helper disconnects, and the dock with it.
  d.connected(false);
  expect(d.heldCatalog()).toBeNull();
  expect(d.dto().apps).toEqual([]);
});

test('the held catalog is a copy', () => {
  const d = createDeskState({ now: clock().now });
  const cat = { apps: [app('a')], defaults: ['a'] };
  d.catalog(cat);
  cat.apps[0].label = 'changed';
  cat.defaults.push('b');
  const held = d.heldCatalog()!;
  expect(held).toEqual({ apps: [app('a')], defaults: ['a'] });
  held.apps.pop();
  expect(d.heldCatalog()!.apps).toHaveLength(1);
});

test('parseHelperIcon decodes standard base64 to the exact PNG bytes and refuses anything else', () => {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (const n of [8, 9, 10, 11, 100, 257, DESK_ICON_MAX_BYTES]) {
    const bytes = Buffer.from([...sig, ...Array.from({ length: n - 8 }, (_, i) => (i * 7 + n) & 255)]);
    const got = parseHelperIcon({ type: 'icon', id: 'paint-1a2b3c4d', hash: 'abcdef012345', png: bytes.toString('base64') });
    expect(got && Buffer.from(got.png).equals(bytes), String(n)).toBe(true);
  }
  const ok = Buffer.from([...sig, 1, 2, 3]).toString('base64');
  const bad = [
    null, 'x', { id: 'a', hash: 'abcdef012345' },
    { id: 'Bad Id', hash: 'abcdef012345', png: ok },
    { id: 'a', hash: 'ABCDEF012345', png: ok }, // upper case
    { id: 'a', hash: 'abcdef01234', png: ok }, // 11 characters
    { id: 'a', hash: 'abcdef012345', png: ok.slice(0, -1) }, // not a multiple of 4
    { id: 'a', hash: 'abcdef012345', png: `${ok.slice(0, 4)}=${ok.slice(5)}` }, // padding in the middle
    { id: 'a', hash: 'abcdef012345', png: ok.replace(/./, '-') }, // URL-safe alphabet
    { id: 'a', hash: 'abcdef012345', png: Buffer.from('GIF89a-not-png').toString('base64') },
    { id: 'a', hash: 'abcdef012345', png: Buffer.from([...sig, ...new Array(DESK_ICON_MAX_BYTES - 7).fill(0)]).toString('base64') },
    { id: 'a', hash: 'abcdef012345', png: 'A'.repeat(80_000) },
  ];
  for (const v of bad) expect(parseHelperIcon(v), JSON.stringify(v)?.slice(0, 80)).toBeNull();
  const evil = new Proxy({}, { get() { throw new Error('boom'); } });
  expect(parseHelperIcon(evil)).toBeNull();
});

// Music position: a frame is sent only on a meaningful change, so reads run the position on.
const MUSIC_FRAME = (over: Record<string, unknown> = {}) => ({
  source: 'spicetify', app: 'Spotify', device: null, playing: true, positionMs: 10_000, at: '2026-11-27T12:00:00.000Z',
  shuffle: false, repeat: 'off',
  track: { title: 'T', artist: 'A', album: 'B', durationMs: 200_000, kind: 'track', uri: null, art: null },
  can: { play: true, next: true, prev: true, seek: true, shuffle: true, repeat: true, lists: true, playUri: true },
  ...over,
}) as any;

function onlineWithMusic(m: any) {
  const c = clock();
  const d = createDeskState({ now: c.now });
  d.connected(true);
  d.report(report());
  d.music(m);
  return { c, d };
}

test('music while playing runs the position on from its frame, capped at the length, and at becomes now', () => {
  const { c, d } = onlineWithMusic(MUSIC_FRAME());
  c.advance(120_000 - 1); // stay fresh: keep the report current
  d.report(report({}, c.iso()));
  const m = d.dto().music!;
  expect(m.positionMs).toBe(10_000 + 119_999);
  expect(m.at).toBe(c.iso());
  expect(d.heldMusic()!.positionMs).toBe(10_000 + 119_999);
  expect(d.heldMusic()!.at).toBe(c.iso());
  c.advance(300_000);
  d.report(report({}, c.iso()));
  expect(d.dto().music!.positionMs).toBe(200_000);
});

test('music while paused keeps its position and at; an unknown length is not capped', () => {
  const p = onlineWithMusic(MUSIC_FRAME({ playing: false }));
  p.c.advance(60_000);
  p.d.report(report({}, p.c.iso()));
  expect(p.d.dto().music!.positionMs).toBe(10_000);
  expect(p.d.dto().music!.at).toBe('2026-11-27T12:00:00.000Z');
  const u = onlineWithMusic(MUSIC_FRAME({ track: { ...MUSIC_FRAME().track, durationMs: 0 } }));
  u.c.advance(60_000);
  u.d.report(report({}, u.c.iso()));
  expect(u.d.dto().music!.positionMs).toBe(70_000);
});
