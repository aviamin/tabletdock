import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Context, Hono } from 'hono';
import {
  daysAgo, dayKey, DEFAULT_BUTTONS, FEEDS, HISTORY_MAX, NOTE_MAX, parseButtons, parseCountdowns, parseHabits, parsePcCommand, parseZones, webUrl,
  type AgendaDTO, type ButtonDef, type CountdownDTO, type DeskStatsDTO, type ExtrasDTO, type FocusDTO, type GithubDTO, type HabitDTO, type JobDTO, type NewsDTO, type SampleDTO, type ServerEvent,
} from '../shared';
import { demoExtras } from './demoExtras';
import { fetchAgenda, fetchGithub, getText, parseFeed } from './feeds';
import type { Pc } from './pc';
import { objectBody, readJson, writeSetting } from './store';

export const SAMPLE_MS = 5000;
const FEEDS_EVERY_MS = 10 * 60_000;
/** No key or mouse for this long: the time isn't counted as screen time. */
const AWAY_S = 120;
const PHOTO_MAX = 20 * 1024 * 1024, PHOTOS = 1000;
const MIME: Record<string, string> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif' };

/** Start with Windows, done by helper/startup.mjs. */
export interface Startup { on(): boolean; set(on: boolean): Promise<boolean> }
export interface ExtrasOptions {
  app: Hono; db: DatabaseSync; pc: Pc | null; demo: boolean; /** The folder of photos; the demo's can't be added to. */
  photoDir: string | null; startup?: Startup; fetchFn: typeof fetch; now?: () => number;
  stats(): DeskStatsDTO | null; isLocal(c: Context): boolean; emit(e: ServerEvent): void; badBody(c: Context, err: unknown): Response;
}

interface FocusStore { focusMin: number; breakMin: number; days: Record<string, [minutes: number, rounds: number]> }
interface TimeStore { date: string; apps: Record<string, number>; hours: number[]; days: Record<string, number> }

/** An image by its first bytes: the extension to save it under, or null. */
export function imageExt(b: Uint8Array): string | null {
  const s = String.fromCharCode(...b.slice(0, 12));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return '.jpg';
  if (s.startsWith('\x89PNG\r\n\x1a\n')) return '.png';
  if (s.startsWith('RIFF') && s.slice(8) === 'WEBP') return '.webp';
  return s.startsWith('GIF8') ? '.gif' : null;
}

export function registerExtras(o: ExtrasOptions) {
  const { app, db, pc, demo, fetchFn, emit } = o;
  const now = o.now ?? Date.now;
  const save = (k: string, v: unknown) => writeSetting(db, k, JSON.stringify(v));
  const text = (k: string) => { const v = readJson(db, k); return typeof v === 'string' ? v : ''; };
  const obj = <T extends object>(k: string, d: T): T => { const v = readJson(db, k); return v && typeof v === 'object' && !Array.isArray(v) ? { ...d, ...v } : d; };
  const timers: ReturnType<typeof setInterval>[] = [];
  const every = (ms: number, fn: () => void) => { const t = setInterval(fn, ms); t.unref(); timers.push(t); };

  // ---- the PC and its graphs

  const history: SampleDTO[] = [];
  const sample = () => {
    const s = o.stats(), p = pc?.state();
    if (!s && !p) return;
    const x: SampleDTO = {
      t: now(), cpu: s?.cpuPct ?? null, mem: s?.memUsedGb != null && s.memTotalGb ? Math.round((s.memUsedGb / s.memTotalGb) * 1000) / 10 : null, temp: s?.cpuTempC ?? null,
      gpu: p?.gpu ?? null, down: p?.downBps ?? s?.netDownBps ?? null, up: p?.upBps ?? s?.netUpBps ?? null, disk: p ? (p.readBps ?? 0) + (p.writeBps ?? 0) : null, ping: p?.ping ?? null,
    };
    history.push(x);
    if (history.length > HISTORY_MAX) history.shift();
    emit({ type: 'sample', sample: x });
  };
  if (demo) history.push(...demoExtras.history(now()));
  every(SAMPLE_MS, sample);

  let lastPc = 0, pcTimer: ReturnType<typeof setTimeout> | null = null, asked = 0;
  const sendPc = () => { pcTimer = null; lastPc = now(); emit({ type: 'pc', pc: pc?.state() ?? null }); };
  // Every 3 s, or at once after someone moved a slider.
  pc?.onChange(() => { if (!pcTimer) pcTimer = setTimeout(sendPc, now() - asked < 4000 ? 0 : Math.max(0, 3000 - (now() - lastPc))); });

  app.get('/api/history', c => c.json(history));
  app.get('/api/pc', c => c.json({ pc: pc?.state() ?? null }));
  app.post('/api/pc', c => body(c, 20_000, (b) => {
    const cmd = parsePcCommand(b);
    if (!cmd) return c.json({ error: 'not a PC command' }, 400);
    asked = now();
    return pc?.send(cmd) ? c.json({ ok: true }) : c.json({ error: "The PC controls aren't running." }, 409);
  }));

  // ---- the shared state

  let buttons: ButtonDef[] = parseButtons(readJson(db, 'buttons')) ?? DEFAULT_BUTTONS.map(b => ({ ...b }));
  let jobs: JobDTO[] = demo ? demoExtras.jobs(now()) : [];
  let agenda: AgendaDTO = demo ? demoExtras.agenda(now()) : { set: text('ics') !== '', error: false, events: [] };
  let github: GithubDTO = demo ? demoExtras.github(now()) : { user: text('github'), error: false, total: null, days: [] };
  let news: NewsDTO = demo ? demoExtras.news(now()) : { feed: text('feed'), name: '', error: false, items: [] };
  let countdowns: CountdownDTO[] = parseCountdowns(readJson(db, 'countdowns')) ?? (demo ? demoExtras.countdowns(now()) : []);
  let habits: HabitDTO[] = parseHabits(readJson(db, 'habits')) ?? (demo ? demoExtras.habits(now()) : []);
  let zones: string[] = parseZones(readJson(db, 'zones')) ?? (demo ? ['Europe/London', 'Asia/Tokyo', 'America/Los_Angeles'] : []);
  let notes = text('notes') || (demo ? 'Ask about the robotics budget\nOffice Wi-Fi changes on Friday' : '');

  // The focus timer runs here, so every screen shows the same one and it ends even if none is open.
  const fs0 = obj<FocusStore>('focus', { focusMin: 25, breakMin: 5, days: {} });
  let focus = { mode: 'focus' as FocusDTO['mode'], endsAt: null as number | null, leftMs: fs0.focusMin * 60_000 };
  let focusTimer: ReturnType<typeof setTimeout> | null = null;
  const full = (m: FocusDTO['mode']) => (m === 'focus' ? fs0.focusMin : fs0.breakMin) * 60_000;
  const focusDto = (): FocusDTO => {
    const d = new Date(now());
    return { mode: focus.mode, running: focus.endsAt !== null, endsAt: focus.endsAt, leftMs: focus.leftMs, focusMin: fs0.focusMin, breakMin: fs0.breakMin,
      week: Array.from({ length: 7 }, (_, i) => fs0.days[dayKey(daysAgo(d, 6 - i))]?.[0] ?? (demo && i < 6 ? [50, 75, 25, 100, 0, 60][i]! : 0)), doneToday: fs0.days[dayKey(d)]?.[1] ?? 0 };
  };
  const focusStart = () => {
    focus.endsAt = now() + focus.leftMs;
    if (focusTimer) clearTimeout(focusTimer);
    focusTimer = setTimeout(focusEnd, focus.leftMs);
  };
  const focusStop = (leftMs: number) => { if (focusTimer) clearTimeout(focusTimer); focusTimer = null; focus.endsAt = null; focus.leftMs = leftMs; };
  function focusEnd() {
    const was = focus.mode;
    if (was === 'focus') {
      const k = dayKey(new Date(now())), [m, n] = fs0.days[k] ?? [0, 0];
      fs0.days = Object.fromEntries([...Object.entries(fs0.days), [k, [m + fs0.focusMin, n + 1] as [number, number]]].sort((a, b) => (a[0] as string).localeCompare(b[0] as string)).slice(-60)) as FocusStore['days'];
      save('focus', fs0);
    }
    const next = was === 'focus' ? 'break' : 'focus';
    focus = { mode: next, endsAt: null, leftMs: full(next) };
    if (next === 'break') focusStart(); else focusStop(focus.leftMs);
    emit({ type: 'notice', text: was === 'focus' ? `Nice work. Take ${fs0.breakMin} minutes.` : 'Break over. Ready when you are.', good: true });
    changed();
  }

  // Screen time: minutes per app, kept on this PC only, and only once it is turned on here.
  let timeOn = demo || readJson(db, 'screentime-on') === true;
  const time = obj<TimeStore>('screentime', { date: '', apps: {}, hours: [], days: {} });
  let timeDirty = false;
  const countTime = () => {
    const front = pc?.state()?.front;
    if (demo || !timeOn || !front || pc!.idle() > AWAY_S) return;
    const d = new Date(now()), k = dayKey(d);
    if (time.date !== k) Object.assign(time, { date: k, apps: {}, hours: [] });
    const add = SAMPLE_MS / 60_000;
    time.apps[front] = (time.apps[front] ?? 0) + add;
    time.hours = Array.from({ length: 24 }, (_, h) => (time.hours[h] ?? 0) + (h === d.getHours() ? add : 0));
    time.days = Object.fromEntries(Object.entries({ ...time.days, [k]: (time.days[k] ?? 0) + add }).sort((a, b) => a[0].localeCompare(b[0])).slice(-8));
    timeDirty = true;
  };
  every(SAMPLE_MS, countTime);
  every(60_000, () => { if (timeDirty) { timeDirty = false; save('screentime', time); changed(); } });
  const timeDto = (): ExtrasDTO['screenTime'] => {
    if (demo) return demoExtras.screenTime;
    const d = new Date(now()), today = time.date === dayKey(d);
    return { on: timeOn, apps: today ? Object.entries(time.apps).map(([name, min]) => ({ name, min })).sort((a, b) => b.min - a.min).slice(0, 8) : [],
      hours: Array.from({ length: 24 }, (_, h) => (today ? time.hours[h] ?? 0 : 0)), week: Array.from({ length: 7 }, (_, i) => time.days[dayKey(daysAgo(d, 6 - i))] ?? 0) };
  };

  // Photos: files in one folder, or sent from a paired phone. A request names an id from the last look, never a path.
  let photos = new Map<string, string>();
  const scan = () => {
    const dir = o.photoDir;
    if (!dir) return;
    let names: string[] = [];
    try { names = fs.readdirSync(dir).filter(n => Object.hasOwn(MIME, path.extname(n).toLowerCase())).slice(0, PHOTOS); } catch { /* no folder yet */ }
    const next = new Map(names.map(n => [createHash('sha1').update(n).digest('hex').slice(0, 12), n]));
    const differs = [...next.keys()].join() !== [...photos.keys()].join();
    photos = next;
    if (differs) changed();
  };
  every(30_000, () => scan());

  const dto = (): ExtrasDTO => ({
    focus: focusDto(), notes, agenda, github, news, jobs, countdowns, habits, zones, screenTime: timeDto(), photos: [...photos.keys()],
    buttons: buttons.map(({ id, label, icon }) => ({ id, label, icon })),
  });
  let emitTimer: ReturnType<typeof setTimeout> | null = null;
  function changed() { emitTimer ??= setTimeout(() => { emitTimer = null; emit({ type: 'extras', extras: dto() }); }, 30); }

  // ---- things from the internet, only once someone chose them

  const loadAgenda = async () => { const url = text('ics'); if (demo) return; const a = url ? await fetchAgenda(url, fetchFn, now()) : { set: false, error: false, events: [] }; if (text('ics') === url) { agenda = a.error && agenda.events.length ? { ...agenda, error: true } : a; changed(); } };
  const loadGithub = async () => { const user = text('github'); if (demo) return; const g = user ? await fetchGithub(user, fetchFn) : { user: '', error: false, total: null, days: [] }; if (text('github') === user) { github = g.error && github.user === user && github.days.length ? { ...github, error: true } : g; changed(); } };
  const loadNews = async () => {
    const feed = text('feed');
    if (demo) return;
    const url = FEEDS.find(f => f.id === feed)?.url ?? webUrl(feed);
    const xml = url ? await getText(url, fetchFn) : null, items = xml ? parseFeed(xml) : [];
    if (text('feed') !== feed) return;
    const name = FEEDS.find(f => f.id === feed)?.name ?? (url ? new URL(url).hostname.replace(/^www\./, '') : '');
    news = { feed, name, error: !!feed && !items.length, items: items.length ? items : news.feed === feed ? news.items : [] };
    changed();
  };
  const loadAll = () => { void loadAgenda(); void loadGithub(); void loadNews(); };
  scan(); loadAll();
  every(FEEDS_EVERY_MS, loadAll);

  // ---- routes for every paired screen

  const body = async (c: Context, max: number, fn: (b: Record<string, unknown>) => Response | Promise<Response>): Promise<Response> => {
    let b: Record<string, unknown>;
    try { b = await objectBody(c, max); } catch (err) { return o.badBody(c, err); }
    return fn(b);
  };
  const bad = (c: Context, error: string) => c.json({ error }, 400);
  const reply = (c: Context) => { changed(); return c.json(dto()); };

  app.get('/api/extras', c => c.json(dto()));
  app.post('/api/focus', c => body(c, 1024, (b) => {
    const min = (v: unknown, max: number) => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= max ? v : null);
    if (b.do === 'start') { if (focus.endsAt === null) focusStart(); }
    else if (b.do === 'pause') { if (focus.endsAt !== null) focusStop(Math.max(1000, focus.endsAt - now())); }
    else if (b.do === 'reset') { focus.mode = 'focus'; focusStop(full('focus')); }
    else if (b.do === 'set') {
      const f = min(b.focusMin, 180), r = min(b.breakMin, 60);
      if (!f || !r) return bad(c, 'minutes must be whole numbers');
      Object.assign(fs0, { focusMin: f, breakMin: r });
      save('focus', fs0);
      if (focus.endsAt === null) focus.leftMs = full(focus.mode);
    } else return bad(c, 'unknown focus action');
    return reply(c);
  }));
  app.put('/api/notes', c => body(c, 20_000, (b) => {
    if (typeof b.notes !== 'string' || b.notes.length > NOTE_MAX) return bad(c, 'notes must be a short text');
    notes = b.notes; save('notes', notes);
    return reply(c);
  }));
  app.put('/api/lists', c => body(c, 128 * 1024, (b) => {
    const cd = 'countdowns' in b ? parseCountdowns(b.countdowns) : countdowns, hb = 'habits' in b ? parseHabits(b.habits) : habits, zn = 'zones' in b ? parseZones(b.zones) : zones;
    if (!cd || !hb || !zn) return bad(c, "That list isn't right.");
    [countdowns, habits, zones] = [cd, hb, zn];
    for (const [k, v] of [['countdowns', cd], ['habits', hb], ['zones', zn]] as const) if (k in b) save(k, v);
    return reply(c);
  }));
  // A tablet may pick one of the listed news sources or a GitHub name. Any other address is set on the PC, so a tablet can't make the PC fetch one.
  app.put('/api/sources', c => body(c, 4096, async (b) => {
    if (demo) return bad(c, 'The demo has made-up news and events.');
    if ('github' in b) {
      if (typeof b.github !== 'string' || !/^([a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38})?$/i.test(b.github)) return bad(c, "That isn't a GitHub username.");
      save('github', b.github); github = { user: b.github, error: false, total: null, days: [] }; await loadGithub();
      if (b.github && github.error) { save('github', ''); github = { user: '', error: false, total: null, days: [] }; return bad(c, "Couldn't find that GitHub user."); }
    }
    if ('feed' in b) {
      const known = b.feed === '' || FEEDS.some(f => f.id === b.feed);
      const url = known ? null : webUrl(b.feed);
      if (!known && !o.isLocal(c)) return c.json({ error: 'Set your own feed on the PC.' }, 403);
      if (!known && !url) return bad(c, "That isn't a web address.");
      save('feed', url ?? b.feed); await loadNews();
      if (news.error) { save('feed', ''); news = { feed: '', name: '', error: false, items: [] }; return bad(c, "Couldn't read that feed."); }
    }
    return reply(c);
  }));
  app.post('/api/buttons/press', c => body(c, 1024, (b) => {
    const hit = buttons.find(x => x.id === b.id);
    if (!hit) return c.json({ error: 'no such button' }, 404);
    asked = now();
    return pc?.press(hit.action) ? c.json({ ok: true }) : c.json({ error: "The PC controls aren't running." }, 409);
  }));
  app.get('/api/photos/:id', (c) => {
    const name = photos.get(c.req.param('id') ?? '');
    try {
      if (!name || !o.photoDir) throw new Error('none');
      const file = path.join(o.photoDir, name);
      if (fs.statSync(file).size > 2 * PHOTO_MAX) throw new Error('too big');
      return c.body(new Uint8Array(fs.readFileSync(file)), 200, { 'Content-Type': MIME[path.extname(name).toLowerCase()]!, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=86400' });
    } catch { return c.json({ error: 'no such photo' }, 404); }
  });
  app.post('/api/photos', async (c) => {
    if (!o.photoDir || demo) return bad(c, "The demo doesn't keep photos.");
    if (!(Number(c.req.header('content-length')) <= PHOTO_MAX)) return c.json({ error: 'That photo is too big (20 MB at most).' }, 413);
    const b = new Uint8Array(await c.req.arrayBuffer()), ext = imageExt(b);
    if (b.length > PHOTO_MAX) return c.json({ error: 'That photo is too big (20 MB at most).' }, 413);
    if (!ext) return bad(c, 'Send a JPEG, PNG, WebP or GIF.');
    if (photos.size >= PHOTOS) return bad(c, 'The photo folder is full.');
    fs.mkdirSync(o.photoDir, { recursive: true });
    fs.writeFileSync(path.join(o.photoDir, `${createHash('sha1').update(b).digest('hex').slice(0, 20)}${ext}`), b);
    scan();
    return c.json(dto());
  });

  // ---- routes for the PC itself

  app.use('/api/setup/*', async (c, next) => (o.isLocal(c) ? next() : c.json({ error: 'Open TabletDock on your PC to do that.' }, 403)));
  const setup = (c: Context) => c.json({ buttons, ics: text('ics') !== '', feed: text('feed'), screenTime: timeOn, startup: o.startup ? o.startup.on() : null, photos: o.photoDir !== null && !demo });
  app.get('/api/setup/all', setup);
  app.put('/api/setup/buttons', c => body(c, 64 * 1024, (b) => {
    const next = b.buttons === null ? DEFAULT_BUTTONS.map(x => ({ ...x })) : parseButtons(b.buttons);
    if (!next) return bad(c, "One of those buttons isn't right.");
    buttons = next; save('buttons', b.buttons === null ? null : next); changed();
    return setup(c);
  }));
  app.put('/api/setup/calendar', c => body(c, 4096, async (b) => {
    if (demo) return bad(c, 'The demo has made-up events.');
    const url = b.url === '' ? '' : webUrl(b.url);
    if (url === null) return bad(c, "That isn't a web address.");
    if (url) { const a = await fetchAgenda(url, fetchFn, now()); if (a.error) return bad(c, "That link isn't a calendar. It usually ends in .ics."); }
    save('ics', url); await loadAgenda();
    return setup(c);
  }));
  app.put('/api/setup/screentime', c => body(c, 1024, (b) => {
    if (typeof b.on !== 'boolean') return bad(c, 'on must be true or false');
    if (demo) return setup(c);
    timeOn = b.on; save('screentime-on', timeOn);
    if (!timeOn) { Object.assign(time, { date: '', apps: {}, hours: [], days: {} }); save('screentime', time); }
    changed();
    return setup(c);
  }));
  app.put('/api/setup/startup', c => body(c, 1024, async b => (typeof b.on === 'boolean' && o.startup && await o.startup.set(b.on) ? setup(c) : bad(c, "Couldn't change that on this PC."))));
  app.post('/api/setup/photos', (c) => {
    if (!o.photoDir || demo) return bad(c, "The demo doesn't keep photos.");
    fs.mkdirSync(o.photoDir, { recursive: true });
    const cmd = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe') : process.platform === 'darwin' ? 'open' : 'xdg-open';
    spawn(cmd, [o.photoDir], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
    return c.json({ ok: true });
  });
  // `tabletdock say` and `tabletdock run`.
  app.post('/api/setup/notice', c => body(c, 4096, (b) => {
    const t = typeof b.text === 'string' ? b.text.trim().slice(0, 200) : '';
    if (!t) return bad(c, 'nothing to say');
    emit({ type: 'notice', text: t, good: typeof b.good === 'boolean' ? b.good : null });
    return c.json({ ok: true });
  }));
  app.post('/api/setup/job', c => body(c, 4096, (b) => {
    if (typeof b.id !== 'string' || !/^[a-z0-9-]{1,40}$/.test(b.id)) return bad(c, 'bad id');
    if (b.state === 'running') jobs = [{ id: b.id, label: String(b.label ?? 'Job').slice(0, 80), state: 'running' as const, startedAt: now(), endedAt: null }, ...jobs.filter(j => j.id !== b.id)].slice(0, 12);
    else {
      const j = jobs.find(x => x.id === b.id);
      if (!j) return c.json({ error: 'no such job' }, 404);
      jobs = jobs.map(x => (x === j ? { ...j, state: b.state === 'ok' ? 'ok' : 'failed', endedAt: now() } : x));
      emit({ type: 'notice', text: b.state === 'ok' ? `Done: ${j.label}` : `Failed: ${j.label}`, good: b.state === 'ok' });
    }
    changed();
    return c.json({ ok: true });
  }));

  return { sample, countTime, focusEnd, dto, close() { timers.forEach(clearInterval); for (const t of [pcTimer, emitTimer, focusTimer]) if (t) clearTimeout(t); if (timeDirty) save('screentime', time); } };
}
