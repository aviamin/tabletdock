import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { HttpBindings } from '@hono/node-server';
import { createNodeWebSocket } from '@hono/node-ws';
import { Hono, type Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import type { WSContext } from 'hono/ws';
import QRCode from 'qrcode';
import { parseTodos, type AppSettingsDTO, type MeDTO, type PairDTO, type ServerEvent, type TodoDTO, type WeatherDTO } from '../shared';
import { getDeskApps } from './dockApps';
import { registerExtras, type Startup } from './extras';
import { createDeskIconStore } from './icons';
import { createLyrics, type Lyrics } from './lyrics';
import { createMusicArtCache } from './music';
import { allowedHost, hostName, isLoopbackAddress, isLoopbackName, lanAddresses } from './net';
import { createPairing, type Pairing } from './pairing';
import type { Pc } from './pc';
import { registerDeskRoutes } from './routes';
import { createDeskState } from './state';
import { createStaticServer, SECURITY_HEADERS, type StaticFile } from './static';
import { BodyTooLargeError, InputError, objectBody, readJson, writeSetting } from './store';
import { demoForecast, fetchWeather, findCity } from './weather';

export const COOKIE = 'tabletdock';
/** The socket close code that means "pair again". */
export const CLOSE_UNPAIRED = 4401;
const WEATHER_EVERY_MS = 15 * 60_000;
const MAX_CITY = 100;

export interface AppOptions {
  db: DatabaseSync; helperToken: string; port: number; demo: boolean; webDir: string; dataDir: string;
  lyrics?: Lyrics; pc?: Pc | null; photoDir?: string | null; startup?: Startup; log(line: string): void; fetchFn?: typeof fetch;
  /** Tests stand in for the socket's address. */
  remoteAddress?: (c: Context) => string | undefined;
}

export function createApp(o: AppOptions) {
  const { db, demo } = o;
  const fetchFn = o.fetchFn ?? fetch;
  const app = new Hono<{ Bindings: HttpBindings }>();
  const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app });
  const pairing: Pairing = createPairing(db);
  const remote = o.remoteAddress ?? ((c: Context) => (c.env as HttpBindings | undefined)?.incoming?.socket?.remoteAddress);

  // ---- who may use it

  /** The PC itself: a loopback connection to a loopback name, not passed on by a proxy or tunnel. */
  const isLocal = (c: Context): boolean => isLoopbackAddress(remote(c)) && isLoopbackName(hostName(c.req.header('host') ?? ''))
    && !c.req.header('x-forwarded-for') && !c.req.header('forwarded');
  const pairedId = (c: Context) => pairing.who(getCookie(c, COOKIE));

  app.use('*', async (c, next) => {
    const host = c.req.header('host') ?? '';
    if (!allowedHost(hostName(host))) return c.text('TabletDock does not answer to this address.', 421);
    // Another website's page may not post here or open a socket, even with a paired tablet's cookie.
    const origin = c.req.header('origin');
    const reads = c.req.method === 'GET' && !c.req.path.endsWith('/ws') && c.req.path !== '/ws';
    if (origin && !reads) {
      let same = false;
      try { same = new URL(origin).host === host; } catch { /* "null" and junk are refused */ }
      if (!same) return c.json({ error: 'wrong origin' }, 403);
    }
    await next();
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!c.res.headers.has(k)) c.res.headers.set(k, v);
  });

  app.post('/api/pair', async (c) => {
    try {
      const b = await objectBody(c, 1024);
      const token = pairing.redeem(typeof b.code === 'string' ? b.code.slice(0, 40) : '', typeof b.name === 'string' ? b.name : '');
      if (token === 'busy') return c.json({ error: 'Too many tries. Wait a minute, then try again.' }, 429);
      if (!token) return c.json({ error: "That code didn't work. Get a new one on your PC." }, 403);
      setCookie(c, COOKIE, token, { httpOnly: true, sameSite: 'Strict', path: '/', maxAge: 400 * 86400 });
      o.log('A new screen was paired.');
      return c.json({ ok: true });
    } catch (err) { return badBody(c, err); }
  });

  app.use('/api/*', async (c, next) => (isLocal(c) || pairedId(c) ? next() : c.json({ error: 'not paired' }, 401)));
  app.use('/helper/*', async (c, next) => (isLocal(c) ? next() : c.text('not found', 404)));

  // ---- live updates

  const sockets = new Map<WSContext, string | null>();
  const emit = (e: ServerEvent) => {
    const s = JSON.stringify(e);
    for (const ws of sockets.keys()) { try { ws.send(s); } catch { /* its close follows */ } }
  };
  app.get('/ws', upgradeWebSocket((c) => {
    const id = pairedId(c);
    const ok = id !== null || isLocal(c);
    return {
      onOpen(_e, ws) { if (ok) sockets.set(ws, id); else ws.close(CLOSE_UNPAIRED, 'not paired'); },
      onClose(_e, ws) { sockets.delete(ws); },
      onError(_e, ws) { sockets.delete(ws); },
    };
  }));

  // ---- pairing, from the PC only

  app.get('/api/me', c => c.json({ ok: true, local: isLocal(c), demo } satisfies MeDTO));
  app.use('/api/screens/*', async (c, next) => (isLocal(c) ? next() : c.json({ error: 'Open TabletDock on your PC to do that.' }, 403)));
  app.get('/api/screens/code', async (c) => {
    const { code, expiresAt } = pairing.code();
    const urls = lanAddresses().map(ip => `http://${ip}:${o.port}`);
    const link = urls[0] ? `${urls[0]}/#pair=${code}` : '';
    const qr = link ? await QRCode.toDataURL(link, { margin: 2, width: 480 }) : '';
    return c.json({ url: urls[0] ?? '', others: urls.slice(1), code, expiresAt, qr } satisfies PairDTO);
  });
  app.get('/api/screens/list', c => c.json(pairing.list(pairedId(c))));
  app.delete('/api/screens/:id', (c) => {
    const id = c.req.param('id');
    if (!pairing.remove(id)) return c.json({ error: 'no such screen' }, 404);
    for (const [ws, who] of sockets) if (who === id) { sockets.delete(ws); try { ws.close(CLOSE_UNPAIRED, 'removed'); } catch { /* gone */ } }
    return c.json(pairing.list(pairedId(c)));
  });

  // ---- to-dos

  let todos: TodoDTO[] = parseTodos(readJson(db, 'todos')) ?? (demo ? [
    { id: 'a', text: 'Finish the lab report', done: false }, { id: 'b', text: 'Reply to Sam', done: false }, { id: 'c', text: 'Order more coffee', done: true },
  ] : []);
  app.get('/api/todos', c => c.json(todos));
  app.put('/api/todos', async (c) => {
    try {
      const next = parseTodos((await objectBody(c, 32 * 1024)).todos);
      if (!next) return c.json({ error: 'todos must be a list' }, 400);
      todos = next;
      writeSetting(db, 'todos', JSON.stringify(todos));
      emit({ type: 'todos', todos });
      return c.json(todos);
    } catch (err) { return badBody(c, err); }
  });

  // ---- weather and its city

  const savedCity = () => { const v = readJson(db, 'city'); return typeof v === 'string' ? v : ''; };
  let weather: WeatherDTO | null = demo ? { city: 'Demo City', updatedAt: new Date().toISOString(), now: { tempC: 18, highC: 21, lowC: 12, condition: 'Partly cloudy' }, ...demoForecast(Date.now()) } : null;
  const settings = (): AppSettingsDTO => ({ city: demo ? 'Demo City' : savedCity() });
  const refreshWeather = async () => {
    const city = savedCity();
    if (demo || !city) return;
    const w = await fetchWeather(city, fetchFn);
    if (!w || savedCity() !== city) return; // keep the last good one; a changed city never gets the old one's
    weather = w;
    emit({ type: 'weather', weather });
  };
  void refreshWeather();
  const weatherTimer = setInterval(() => { void refreshWeather(); }, WEATHER_EVERY_MS);
  weatherTimer.unref();

  app.get('/api/weather', c => c.json({ weather }));
  app.get('/api/settings', c => c.json(settings()));
  app.put('/api/settings', async (c) => {
    try {
      const raw = (await objectBody(c, 1024)).city;
      if (typeof raw !== 'string' || raw.length > MAX_CITY) return c.json({ error: 'city must be a short text' }, 400);
      if (demo) return c.json({ error: 'The demo has a made-up city.' }, 400);
      let city = '';
      if (raw.trim()) {
        const hit = await findCity(raw.trim(), fetchFn);
        if (!hit) return c.json({ error: "Couldn't find that city. Check the spelling and your internet." }, 400);
        city = hit.label;
      }
      writeSetting(db, 'city', JSON.stringify(city));
      weather = null;
      emit({ type: 'weather', weather });
      emit({ type: 'settings', settings: settings() });
      void refreshWeather();
      return c.json(settings());
    } catch (err) { return badBody(c, err); }
  });

  // ---- the desk itself

  const icons = createDeskIconStore(o.dataDir ? path.join(o.dataDir, 'desk-icons') : null);
  const musicArt = createMusicArtCache();
  const now = () => new Date();
  const desk = createDeskState({ now, chosen: () => getDeskApps(db), img: id => icons.hash(id), artHeld: h => musicArt.has(h) });
  const lyrics = o.lyrics ?? createLyrics({ fetch: fetchFn, now, file: o.dataDir ? path.join(o.dataDir, 'lyrics-cache.json') : null });
  registerDeskRoutes(app as unknown as Hono, {
    db, bus: { emit }, activity: { log: (_kind, line) => o.log(line) }, cfg: { helperToken: o.helperToken }, desk, icons, musicArt, lyrics, upgradeWebSocket, now,
  });
  const extras = registerExtras({
    app: app as unknown as Hono, db, pc: o.pc ?? null, demo, photoDir: o.photoDir ?? null, startup: o.startup, fetchFn, emit, isLocal, badBody, stats: () => desk.dto().stats,
  });
  app.all('/api/*', c => c.json({ error: 'not found' }, 404));

  // ---- the web app

  const files = createStaticServer(o.webDir);
  const send = (c: Context, f: StaticFile) => c.body(new Uint8Array(f.body), 200, f.headers);
  app.get('*', (c) => {
    const f = files.file(c.req.path) ?? (path.posix.extname(c.req.path) ? null : files.index());
    return f ? send(c, f) : c.text('not found', 404);
  });
  app.onError((err, c) => { o.log(`error: ${err.message}`); return c.json({ error: 'Something went wrong on the PC.' }, 500); });

  return { app, injectWebSocket, pairing, close() { clearInterval(weatherTimer); extras.close(); for (const ws of sockets.keys()) { try { ws.close(1001, 'stopping'); } catch { /* gone */ } } } };
}

function badBody(c: Context, err: unknown) {
  if (err instanceof BodyTooLargeError) return c.json({ error: 'body too large' }, 413);
  if (err instanceof InputError) return c.json({ error: err.message }, 400);
  throw err;
}
