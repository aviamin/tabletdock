/**
 * The online demo: the real app with a pretend PC inside the page. Nothing is sent anywhere: fetch and the live socket
 * are answered here, and changes last until the page is reloaded. Built by vite.demo.config.ts, never part of the app.
 */
import {
  DEFAULT_BUTTONS, parseCountdowns, parseHabits, parsePcCommand, parseTodos, parseZones,
  type DeskAppDTO, type DeskDTO, type ExtrasDTO, type LyricsDTO, type MusicDTO, type MusicTrack, type PcDTO, type SampleDTO, type ServerEvent, type TodoDTO,
} from '@shared';
import { demoExtras } from '../../../server/demoExtras';
import { demoForecast } from '../../../server/weather';
import { setAssets } from '../lib/asset';

declare const __COVERS__: string[];
declare const __PHOTOS__: string[];

const base = new URL('.', location.href).pathname;
setAssets(p => `${base}${p.slice(1)}.jpg`);

const t0 = Date.now(), now = Date.now;
const wave = (mid: number, amp: number, sec: number) => Math.max(0, mid + amp * Math.sin((now() - t0) / 1000 / sec) + amp * 0.4 * Math.sin((now() - t0) / 1000 / (sec * 0.37)));
const sockets = new Set<FakeSocket>();
const emit = (e: ServerEvent) => { for (const s of sockets) s.onmessage?.({ data: JSON.stringify(e) }); };

// ---- music

const uri = (i: number) => `spotify:track:${String(i).padStart(22, 'D')}`;
const SONGS: MusicTrack[] = ([['Low Tide', 'Paper Lanterns', 'Harbor Lights', 214_000], ['Second Window', 'North Avenue', 'Late Trains', 187_000], ['Glass Weather', 'Paper Lanterns', 'Harbor Lights', 236_000]] as const)
  .map(([title, artist, album, durationMs], i) => ({ title, artist, album, durationMs, kind: 'track', uri: uri(i), art: __COVERS__[i % __COVERS__.length] ?? null }));
const LINES = ['The harbor lights are low tonight', 'And every boat is home', 'I count the windows, left to right', 'And leave the last alone', '', 'So let the water hold the sky', 'Let morning take its time', 'We have nowhere else to be', 'And all the way to climb', '', 'Low tide, low tide', 'Bring me back around', 'Low tide, low tide', 'Set me gently down'];
let song = 0, playing = true, from = 41_000, since = now(), shuffle = false, repeat: MusicDTO['repeat'] = 'off';
const position = () => Math.min(SONGS[song]!.durationMs, from + (playing ? now() - since : 0));
const jump = (i: number, at = 0) => { song = (i + SONGS.length) % SONGS.length; from = at; since = now(); };
const lyrics = (): LyricsDTO => { const t = SONGS[song]!; return { key: `${t.artist}\u0000${t.title}\u0000${t.album}\u0000${Math.round(t.durationMs / 1000)}`.toLowerCase(), kind: 'synced', lines: Array.from({ length: 48 }, (_, i) => ({ ms: 6000 + i * 4300, text: LINES[i % LINES.length]! })) }; };
function music(c: Record<string, unknown>) {
  if (c.cmd === 'play' && !playing) { since = now(); playing = true; }
  if (c.cmd === 'pause' && playing) { from = position(); playing = false; }
  if (c.cmd === 'next') jump(song + 1);
  if (c.cmd === 'previous') jump(position() > 3000 ? song : song - 1);
  if (c.cmd === 'seek') jump(song, Number(c.ms));
  if (c.cmd === 'shuffle') shuffle = c.on === true;
  if (c.cmd === 'repeat') repeat = c.mode as MusicDTO['repeat'];
  if (c.cmd === 'playUri') { const i = SONGS.findIndex(s => s.uri === c.uri); if (i >= 0) { jump(i); playing = true; } }
}

// ---- the PC

const APPS: DeskAppDTO[] = ([['vscode', 'VS Code', 'code'], ['terminal', 'Terminal', 'terminal'], ['browser', 'Browser', 'globe'], ['files', 'Files', 'folder'], ['spotify', 'Spotify', 'music'], ['claude', 'Claude', 'claude'], ['notes', 'Notes', 'app']] as const).map(([id, label, icon]) => ({ id, label, icon, img: null }));
let dock: string[] | null = null;
const desk = (): DeskDTO => ({
  laptop: { online: true, lastSeenAt: new Date().toISOString() },
  stats: { cpuPct: wave(27, 9, 7), memUsedGb: wave(11.4, 0.4, 19), memTotalGb: 32, diskFreeGb: 412, diskTotalGb: 953, netDownBps: wave(3.1e6, 2.2e6, 5), netUpBps: wave(2.4e5, 1.1e5, 6), batteryPct: 84, charging: true, cpuTempC: wave(54, 4, 11) },
  sessions: [
    { id: 'demo-1', label: 'weather-app', state: 'approve', doing: 'Claude needs your permission to use Bash', updatedAt: new Date(now() - 40_000).toISOString() },
    { id: 'demo-2', label: 'portfolio', state: 'working', doing: 'Task 3 of 5: Write the tests', updatedAt: new Date().toISOString() },
    { id: 'demo-3', label: 'game-jam', state: 'done', doing: '', updatedAt: new Date(t0 - 12 * 60_000).toISOString() },
  ],
  apps: (dock ?? APPS.map(a => a.id)).flatMap(id => APPS.filter(a => a.id === id)),
  usage: { fiveHour: { pct: 38, resetsAt: new Date(t0 + 8_640_000).toISOString() }, sevenDay: { pct: 61, resetsAt: new Date(t0 + 259_200_000).toISOString() }, at: new Date().toISOString() },
  music: { source: 'spicetify', app: 'Spotify', device: null, playing, positionMs: Math.round(position()), at: new Date().toISOString(), shuffle, repeat, track: SONGS[song]!, can: { play: true, next: true, prev: true, seek: true, shuffle: true, repeat: true, lists: true, playUri: true } },
  musicAddon: 'connected', musicFix: 'idle',
});
const own = { volume: 42, muted: false, mic: false, brightness: 70, apps: [{ name: 'Spotify', volume: 80, muted: false }, { name: 'Chrome', volume: 55, muted: false }, { name: 'Discord', volume: 100, muted: false }] };
const pc = (): PcDTO => ({
  ...own, gpu: wave(34, 18, 9), readBps: wave(8e6, 7e6, 6), writeBps: wave(3e6, 2.6e6, 8), downBps: wave(3.1e6, 2.2e6, 5), upBps: wave(2.4e5, 1.1e5, 6), ping: Math.round(wave(12, 4, 13)), uptime: 187_000, front: 'VS Code',
  procs: ([['Chrome', 6.2, 2140], ['VS Code', 4.1, 1320], ['Spotify', 1.3, 412], ['Discord', 0.9, 388], ['node', 2.7, 296], ['explorer', 0.4, 210], ['Terminal', 0.2, 120], ['Notion', 0.3, 350]] as const).map(([name, cpu, mb], i) => ({ name, cpu: wave(cpu, cpu / 3, 5 + i), mb })),
});
function command(body: unknown) {
  const c = parsePcCommand(body);
  if (!c) return;
  if (c.cmd === 'volume') Object.assign(own, { volume: c.value, muted: false });
  if (c.cmd === 'brightness') own.brightness = c.value;
  if (c.cmd === 'mute') own.muted = c.on;
  if (c.cmd === 'mic') own.mic = c.on;
  if (c.cmd === 'appVolume') own.apps = own.apps.map(a => (a.name === c.name ? { ...a, volume: c.value } : a));
  if (c.cmd === 'appMute') own.apps = own.apps.map(a => (a.name === c.name ? { ...a, muted: c.on } : a));
}
const history: SampleDTO[] = demoExtras.history(t0);

// ---- everything else

let todos: TodoDTO[] = [{ id: 'a', text: 'Finish the lab report', done: false }, { id: 'b', text: 'Reply to Sam', done: false }, { id: 'c', text: 'Order more coffee', done: true }];
const layouts = new Map<string, { layout: unknown; version: number }>();
const x: ExtrasDTO = {
  focus: { mode: 'focus', running: false, endsAt: null, leftMs: 1_500_000, focusMin: 25, breakMin: 5, week: [50, 75, 25, 100, 0, 60, 25], doneToday: 1 },
  notes: 'Tap anything. This is the real app with a pretend PC.', agenda: demoExtras.agenda(t0), github: demoExtras.github(t0), news: demoExtras.news(t0), jobs: demoExtras.jobs(t0),
  countdowns: demoExtras.countdowns(t0), habits: demoExtras.habits(t0), zones: ['Europe/London', 'Asia/Tokyo', 'America/Los_Angeles'], screenTime: demoExtras.screenTime,
  photos: __PHOTOS__, buttons: DEFAULT_BUTTONS.map(({ id, label, icon }) => ({ id, label, icon })),
};
function focus(b: Record<string, unknown>) {
  const f = x.focus, full = () => (f.mode === 'focus' ? f.focusMin : f.breakMin) * 60_000;
  if (b.do === 'set') { f.focusMin = Number(b.focusMin); f.breakMin = Number(b.breakMin); if (!f.running) f.leftMs = full(); }
  if (b.do === 'start') { f.running = true; f.endsAt = now() + f.leftMs; }
  if (b.do === 'pause' && f.endsAt) { f.leftMs = Math.max(1000, f.endsAt - now()); f.running = false; f.endsAt = null; }
  if (b.do === 'reset') { f.mode = 'focus'; f.running = false; f.endsAt = null; f.leftMs = full(); }
}

const NOT_HERE = 'This is the online demo. Install TabletDock on your PC to use that.';
/** The PC's answer to one request: a status and a body. */
function answer(method: string, url: URL, b: Record<string, unknown>): [number, unknown] {
  const p = url.pathname, put = method !== 'GET';
  const extras = (): [number, unknown] => { emit({ type: 'extras', extras: x }); return [200, x]; };
  if (p === '/api/me') return [200, { ok: true, local: false, demo: true }];
  if (p === '/api/desk') return [200, desk()];
  if (p === '/api/desk/apps') { if (put) { dock = b.chosen as string[] | null; emit({ type: 'desk', desk: desk() }); } return [200, { catalog: APPS, chosen: dock, defaults: APPS.map(a => a.id) }]; }
  if (p === '/api/desk/music') { music(b); emit({ type: 'desk', desk: desk() }); return [200, { ok: true }]; }
  if (p === '/api/desk/music/lists') return [200, { queue: [1, 2].map(n => SONGS[(song + n) % 3]), playlists: [], recent: [] }];
  if (p === '/api/desk/lyrics') return [200, lyrics()];
  if (p === '/api/desk/launch' || p === '/api/buttons/press') { if (b.id === 'mic') { own.mic = !own.mic; emit({ type: 'pc', pc: pc() }); } return [200, { ok: true }]; }
  if (p.startsWith('/api/desk/layout/')) {
    const k = p + url.search, had = layouts.get(k) ?? { layout: null, version: 0 };
    if (!put) return [200, had];
    layouts.set(k, { layout: b.layout, version: had.version + 1 });
    return [200, { version: had.version + 1 }];
  }
  if (p === '/api/settings') return put ? [400, { error: NOT_HERE }] : [200, { city: 'Demo City' }];
  if (p === '/api/weather') return [200, { weather: { city: 'Demo City', updatedAt: new Date().toISOString(), now: { tempC: 18, highC: 21, lowC: 12, condition: 'Partly cloudy' }, ...demoForecast(now()) } }];
  if (p === '/api/todos') { if (put) todos = parseTodos(b.todos) ?? todos; return [200, todos]; }
  if (p === '/api/pc') { if (!put) return [200, { pc: pc() }]; command(b); emit({ type: 'pc', pc: pc() }); return [200, { ok: true }]; }
  if (p === '/api/history') return [200, history];
  if (p === '/api/extras') return [200, x];
  if (p === '/api/focus') { focus(b); return extras(); }
  if (p === '/api/notes') { x.notes = String(b.notes ?? '').slice(0, 4000); return extras(); }
  if (p === '/api/lists') { x.countdowns = parseCountdowns(b.countdowns) ?? x.countdowns; x.habits = parseHabits(b.habits) ?? x.habits; x.zones = parseZones(b.zones) ?? x.zones; return extras(); }
  return [400, { error: NOT_HERE }];
}

window.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input), location.origin);
  let b: Record<string, unknown> = {};
  try { b = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>; } catch { /* a photo */ }
  const [status, body] = answer(init?.method ?? 'GET', url, b);
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
};
class FakeSocket {
  onopen: (() => void) | null = null; onmessage: ((e: { data: string }) => void) | null = null; onclose: (() => void) | null = null; onerror: (() => void) | null = null;
  constructor() { sockets.add(this); setTimeout(() => this.onopen?.(), 0); }
  close() { sockets.delete(this); }
}
window.WebSocket = FakeSocket as unknown as typeof WebSocket;

setInterval(() => { if (playing && position() >= SONGS[song]!.durationMs) jump(song + 1); emit({ type: 'desk', desk: desk() }); emit({ type: 'pc', pc: pc() }); }, 3000);
setInterval(() => {
  const s = desk().stats!, p = pc();
  emit({ type: 'sample', sample: { t: now(), cpu: s.cpuPct, mem: (s.memUsedGb! / 32) * 100, gpu: p.gpu, down: p.downBps, up: p.upBps, disk: p.readBps! + p.writeBps!, temp: s.cpuTempC, ping: p.ping } });
  if (x.focus.endsAt && x.focus.endsAt <= now()) { focus({ do: 'reset' }); emit({ type: 'extras', extras: x }); emit({ type: 'notice', text: 'Nice work. Take 5 minutes.', good: true }); }
}, 5000);

void import('../main');
