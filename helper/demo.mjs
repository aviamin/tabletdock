// A pretend PC for `tabletdock --demo`: it speaks the helper's protocol with made-up data, and opens nothing.
import { createHash } from 'node:crypto';
import fs from 'node:fs';

const APPS = [['vscode', 'VS Code', 'code'], ['terminal', 'Terminal', 'terminal'], ['browser', 'Browser', 'globe'], ['files', 'Files', 'folder'], ['spotify', 'Spotify', 'music'], ['claude', 'Claude', 'claude'], ['notes', 'Notes', 'app']]
  .map(([id, label, icon]) => ({ id, label, icon }));
const SONGS = [['Low Tide', 'Paper Lanterns', 'Harbor Lights', 214_000], ['Second Window', 'North Avenue', 'Late Trains', 187_000], ['Glass Weather', 'Paper Lanterns', 'Harbor Lights', 236_000]];

let covers = [];
try { covers = [1, 2].map(n => fs.readFileSync(new URL(`./demo-cover-${n}.jpg`, import.meta.url))); } catch { /* no covers: a music icon shows */ }
const hashOf = b => createHash('sha1').update(b).digest('hex').slice(0, 12);
const coverFor = i => (covers.length ? covers[i % covers.length] : null);
const uri = i => `spotify:track:${String(i).padStart(22, 'D')}`;

export function startDemo({ url, token }) {
  const t0 = Date.now();
  let song = 0, playing = true, base = 41_000, since = Date.now(), shuffle = false, repeat = 'off';
  const pos = () => Math.min(SONGS[song][3], base + (playing ? Date.now() - since : 0));
  const track = (i) => {
    const [title, artist, album, durationMs] = SONGS[i];
    const c = coverFor(i);
    return { title, artist, album, durationMs, kind: 'track', uri: uri(i), art: c ? hashOf(c) : null };
  };
  const wave = (mid, amp, sec) => mid + amp * Math.sin((Date.now() - t0) / 1000 / sec);
  const ws = new WebSocket(url);
  const send = o => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); };
  const music = () => {
    send({ type: 'music', addon: 'connected', music: {
      source: 'spicetify', app: 'Spotify', device: null, playing, positionMs: Math.round(pos()), at: new Date().toISOString(), shuffle, repeat, track: track(song),
      can: { play: true, next: true, prev: true, seek: true, shuffle: true, repeat: true, lists: true, playUri: true },
    } });
    send({ type: 'music-lists', lists: { queue: [1, 2].map(n => track((song + n) % SONGS.length)), playlists: [], recent: [] } });
  };
  const jump = (i, at = 0) => { song = (i + SONGS.length) % SONGS.length; base = at; since = Date.now(); };
  const report = () => send({ type: 'report', report: {
    stats: {
      cpuPct: wave(27, 9, 7), memUsedGb: wave(11.4, 0.4, 19), memTotalGb: 32, diskFreeGb: 412, diskTotalGb: 953,
      netDownBps: wave(3.1e6, 2.2e6, 5), netUpBps: wave(2.4e5, 1.1e5, 6), batteryPct: 84, charging: true, cpuTempC: wave(54, 4, 11),
    },
    sessions: [
      { id: 'demo-1', label: 'weather-app', state: 'approve', doing: 'Claude needs your permission to use Bash', updatedAt: new Date(Date.now() - 40_000).toISOString() },
      { id: 'demo-2', label: 'portfolio', state: 'working', doing: 'Task 3 of 5: Write the tests', updatedAt: new Date().toISOString() },
      { id: 'demo-3', label: 'game-jam', state: 'done', doing: '', updatedAt: new Date(t0 - 12 * 60_000).toISOString() },
    ],
    usage: {
      fiveHour: { pct: 38, resetsAt: Math.round((t0 + 2.4 * 3600_000) / 1000) },
      sevenDay: { pct: 61, resetsAt: Math.round((t0 + 3 * 86400_000) / 1000) }, at: new Date().toISOString(),
    },
  } });

  ws.onopen = () => { send({ type: 'hello', token }); report(); send({ type: 'catalog', catalog: { apps: APPS, defaults: APPS.map(a => a.id) } }); music(); };
  ws.onmessage = (e) => {
    let m;
    try { m = JSON.parse(String(e.data)); } catch { return; }
    if (m.type === 'launch') send({ type: 'launched', requestId: m.requestId, ok: true });
    if (m.type === 'music-art-have') {
      for (const b of covers) if (!m.hashes.includes(hashOf(b))) send({ type: 'music-art', hash: hashOf(b), mime: 'image/jpeg', b64: b.toString('base64') });
    }
    if (m.type !== 'music-cmd') return;
    const c = m.command;
    if (c.cmd === 'play' && !playing) { since = Date.now(); playing = true; }
    if (c.cmd === 'pause' && playing) { base = pos(); playing = false; }
    if (c.cmd === 'next') jump(song + 1);
    if (c.cmd === 'previous') jump(pos() > 3000 ? song : song - 1);
    if (c.cmd === 'seek') jump(song, c.ms);
    if (c.cmd === 'shuffle') shuffle = c.on;
    if (c.cmd === 'repeat') repeat = c.mode;
    if (c.cmd === 'playUri') { const i = SONGS.findIndex((_, n) => uri(n) === c.uri); if (i >= 0) jump(i); playing = true; }
    send({ type: 'music-done', requestId: m.requestId, ok: true });
    music();
  };
  const timers = [setInterval(report, 3000), setInterval(() => { if (playing && pos() >= SONGS[song][3]) { jump(song + 1); music(); } }, 1000)];
  return { stop() { timers.forEach(clearInterval); ws.close(); } };
}

const LINES = ['The harbor lights are low tonight', 'And every boat is home', 'I count the windows, left to right', 'And leave the last alone', '', 'So let the water hold the sky', 'Let morning take its time', 'We have nowhere else to be', 'And all the way to climb', '', 'Low tide, low tide', 'Bring me back around', 'Low tide, low tide', 'Set me gently down'];
/** Made-up words, so the demo needs no network and no one's real song. */
export const demoLyrics = { forTrack: async t => ({ key: `${t.artist}\u0000${t.title}\u0000${t.album}\u0000${Math.round(t.durationMs / 1000)}`.toLowerCase(), kind: 'synced', lines: Array.from({ length: 48 }, (_, i) => ({ ms: 6000 + i * 4300, text: LINES[i % LINES.length] })) }) };
