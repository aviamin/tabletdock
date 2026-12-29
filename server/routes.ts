import { randomUUID } from 'node:crypto';
import type { Context, Hono } from 'hono';
import type { WSContext } from 'hono/ws';
import type { NodeWebSocket } from '@hono/node-ws';
import {
  DESK_APP_ID, DESK_PAGES_MAX, DESK_STALE_MS, MUSIC_ART_MAX_BYTES, MUSIC_RECENT_MAX, parseHelperCatalog, parseHelperIcon, parseHelperReport, parseMusic,
  parseMusicCommand, parseMusicLists, type DeskAppsDTO, type MusicAddon, type MusicCan, type MusicCommand, type MusicDTO,
  type LyricsDTO, type MusicFixState, type MusicListsDTO, type ServerEvent, trackKey,
} from '../shared';
import type { DatabaseSync } from 'node:sqlite';
import type { DeskState } from './state';
import { deskIconHash, type DeskIconStore } from './icons';
import { BodyTooLargeError, deviceId, InputError, objectBody, safeEqual } from './store';
import { DeskAppsInputError, getDeskApps, setDeskApps } from './dockApps';
import { getDeskLayout, putDeskLayout } from './layouts';
import { createPlayTracker, getRecent, MUSIC_ART_ID, type MusicArtCache } from './music';
import type { Lyrics } from './lyrics';

/** The timer calls the desk routes use; tests inject a fake so the 5 s and 2 s waits are deterministic. */
export interface DeskTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const REAL_TIMERS: DeskTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

/** No hello, a wrong token or an oversize hello: the helper must not retry quickly with the same token. */
export const HELPER_CLOSE_AUTH = 4401;
/** A newer authenticated helper took over. */
export const HELPER_CLOSE_REPLACED = 4000;
/** A frame after the hello that is too big or not text. */
export const HELPER_CLOSE_TOO_BIG = 1009;
export const HELLO_TIMEOUT_MS = 5000;
export const MAX_HELLO_BYTES = 1024;
/**
 * A report (stats, at most 64 session rows, usage), a catalog frame (the helper trims its catalog to fit), or an
 * icon frame (a 46 KB PNG in base64 plus its JSON is 62,894 bytes at most).
 */
export const MAX_FRAME_BYTES = 64 * 1024;
/** The web gets at most one desk event per this long (trailing, so the last state always goes out). */
export const DESK_EMIT_MS = 2000;
/** Music changes skip that wait, but still go out at most once per this long. */
export const MUSIC_EMIT_MS = 250;
export const LAUNCH_TIMEOUT_MS = 5000;
/** A music command the helper hasn't answered by then is 504. */
export const MUSIC_CMD_TIMEOUT_MS = 5000;
/** A playlist's playUri: the helper's SPICETIFY_PLAYLIST_TIMEOUT_MS (32 s) plus a little. */
export const MUSIC_PLAYLIST_TIMEOUT_MS = 34_000;
/** The longest command body (a playUri with its uri) fits well inside this. */
const MAX_MUSIC_BODY_BYTES = 1024;
const MUSIC_ADDONS: readonly MusicAddon[] = ['connected', 'missing', 'off'];
/** A Fix the helper hasn't answered by then is 504 and failed (the helper kills spicetify at 120 s). */
export const MUSIC_FIX_TIMEOUT_MS = 125_000;
/** A Fix runs at most once per this long, counted from the last run's start (spicetify apply restarts Spotify). */
export const MUSIC_FIX_COOLDOWN_MS = 10 * 60_000;
/** A Fix that succeeded but whose add-on hasn't said hello by then is stillMissing. */
export const MUSIC_FIX_STILL_MISSING_MS = 60_000;
/** A refused helper (wrong or unset token) writes one activity row per this long; it is closed with 4401 every time. */
export const AUTH_LOG_EVERY_MS = 10 * 60_000;
const MAX_LAUNCH_BODY_BYTES = 1024;
/** 12 ids of at most 32 characters, quoted, fit well inside this. */
const MAX_APPS_BODY_BYTES = 2048;
const MAX_LAUNCH_ERROR = 200;
/** Eight panels with four numbers each, plus the envelope, fit well inside this. */
const MAX_LAYOUT_BODY_BYTES = 4096;

const NO_ANSWER = "The PC didn't answer";

export type DeskRouteDeps = {
  db: DatabaseSync;
  bus: { emit(e: ServerEvent): void };
  activity: { log(kind: string, summary: string): void };
  cfg: { helperToken: string };
  desk: DeskState;
  /** The app logos the helper sends. */
  icons: DeskIconStore;
  /** The music covers the helper sends, in memory. */
  musicArt: MusicArtCache;
  /** Lyrics from LRCLIB, cached. */
  lyrics: Lyrics;
  upgradeWebSocket: NodeWebSocket['upgradeWebSocket'];
  now: () => Date;
  timers?: DeskTimers;
};

type LaunchResult = { ok: true } | { ok: false; error: string } | null;
interface Pending { ws: WSContext; timer: unknown; resolve(r: LaunchResult): void }
/** A music command waiting for its music-done: true or false as the helper said, null for no answer. */
interface MusicPending { ws: WSContext; timer: unknown; resolve(ok: boolean | null): void }
/** music-cmd and music-fix wait the same way (keyed by request id, failed when their helper goes). */
type FixPending = MusicPending;

/** Whether the source allows this command (the tablet hides what `can` forbids; the server refuses it too). */
function canDo(can: MusicCan, c: MusicCommand): boolean {
  switch (c.cmd) {
    case 'play': case 'pause': return can.play;
    case 'next': return can.next;
    case 'previous': return can.prev;
    case 'seek': return can.seek;
    case 'shuffle': return can.shuffle;
    case 'repeat': return can.repeat;
    case 'playUri': return can.playUri;
  }
}

/** The cover ids a music state and lists refer to (as sent, held or not). */
function artRefs(m: MusicDTO | null, l: MusicListsDTO | null): Set<string> {
  const out = new Set<string>();
  if (m?.track.art) out.add(m.track.art);
  for (const t of l?.queue ?? []) if (t.art) out.add(t.art);
  for (const p of l?.playlists ?? []) if (p.art) out.add(p.art);
  return out;
}

/** Strict base64 (no whitespace or URL alphabet), decoded; null when it isn't. */
function decodeB64(s: string): Buffer | null {
  if (s.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(s)) return null;
  return Buffer.from(s, 'base64');
}

function parseFrame(data: unknown, max: number): Record<string, unknown> | null {
  if (typeof data !== 'string' || Buffer.byteLength(data, 'utf8') > max) return null;
  try {
    const v: unknown = JSON.parse(data);
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : null;
  } catch { return null; }
}

/**
 * Desk mode. GET /api/desk and POST /api/desk/launch sit behind the session middleware.
 * /helper/ws is outside /api: the PC helper connects out to it and signs in with the helper token in its first
 * frame. Only one helper socket is live at a time; a newer authenticated one replaces the old.
 */
export function registerDeskRoutes(app: Hono, deps: DeskRouteDeps): void {
  const { db, bus, activity, cfg, desk, icons, musicArt, lyrics, upgradeWebSocket, now } = deps;
  const timers = deps.timers ?? REAL_TIMERS;

  let current: WSContext | null = null;
  const pending = new Map<string, Pending>();
  const musicPending = new Map<string, MusicPending>();
  const fixPending = new Map<string, FixPending>();
  /** When the last Fix was forwarded (the 10-minute wait counts from it). Kept across helper reconnects. */
  let lastFixAt = -Infinity;
  /** The 60 s check after a Fix that answered ok, and the helper socket it belongs to. */
  let stillMissingTimer: unknown = null;
  let stillMissingWs: WSContext | null = null;
  /** Recently played is measured here, from the music frames (see createPlayTracker). */
  const played = createPlayTracker({ db, now });

  // ------------------------------------------------------------ throttled desk events
  let lastEmit = -Infinity;
  let emitTimer: unknown = null;
  let staleTimer: unknown = null;
  /** Whether the last desk event the web got said online. */
  let emittedOnline = false;
  const emitNow = () => {
    lastEmit = now().getTime();
    const dto = desk.dto();
    emittedOnline = dto.laptop.online;
    bus.emit({ type: 'desk', desk: dto } satisfies ServerEvent);
  };
  const scheduleEmit = () => {
    if (emitTimer !== null) return; // a trailing emit is already due; it sends the state as it is then
    const wait = lastEmit + DESK_EMIT_MS - now().getTime();
    if (wait <= 0) { emitNow(); return; }
    emitTimer = timers.setTimeout(() => { emitTimer = null; emitNow(); }, wait);
  };
  /**
   * A music change goes out on the leading edge (a play or pause tap shows at once; the helper sends music frames rarely),
   * at most one per MUSIC_EMIT_MS. It takes the place of a pending trailing emit, which would send the same state.
   */
  const emitMusicSoon = () => {
    if (emitTimer !== null) { timers.clearTimeout(emitTimer); emitTimer = null; }
    const wait = lastEmit + MUSIC_EMIT_MS - now().getTime();
    if (wait <= 0) { emitNow(); return; }
    emitTimer = timers.setTimeout(() => { emitTimer = null; emitNow(); }, wait);
  };
  const clearStale = () => { if (staleTimer !== null) { timers.clearTimeout(staleTimer); staleTimer = null; } };
  /** A PC that sleeps keeps its socket open but stops reporting: tell the web once it counts as offline. */
  const armStale = () => {
    clearStale();
    staleTimer = timers.setTimeout(() => { staleTimer = null; scheduleEmit(); }, DESK_STALE_MS + 1);
  };

  const failPending = (ws: WSContext) => {
    for (const [id, p] of pending) {
      if (p.ws !== ws) continue;
      pending.delete(id);
      timers.clearTimeout(p.timer);
      p.resolve(null);
    }
    for (const map of [musicPending, fixPending]) {
      for (const [id, p] of map) {
        if (p.ws !== ws) continue;
        map.delete(id);
        timers.clearTimeout(p.timer);
        p.resolve(null);
      }
    }
    if (stillMissingWs === ws) clearStillMissing();
  };
  const clearStillMissing = () => {
    if (stillMissingTimer !== null) { timers.clearTimeout(stillMissingTimer); stillMissingTimer = null; }
    stillMissingWs = null;
  };
  /** Sets musicFix and tells the web at once when that changed what it shows. */
  const setFix = (f: MusicFixState) => {
    const before = desk.dto().musicFix;
    desk.musicFix(f);
    if (desk.dto().musicFix !== before) emitMusicSoon();
  };

  /**
   * The track and episode uris in Recently played, oldest first, at most 50, as the last { type: 'music-recent' } the
   * helper got. The helper's and the add-on's "seen" sets are in memory, so after Spotify's daily restart a row could
   * no longer play: the helper takes these back into them. They came from the helper's own reports. Sent when it
   * connects (if there are any) and whenever the list changes.
   */
  let sentRecent: string | null = null;
  const syncRecent = (ws: WSContext) => {
    const uris = getRecent(db, now()).map(r => r.uri)
      .filter((u): u is string => typeof u === 'string' && /^spotify:(?:track|episode):[A-Za-z0-9]{22}$/.test(u))
      .slice(0, MUSIC_RECENT_MAX).reverse();
    const json = JSON.stringify(uris);
    if (json === (sentRecent ?? '[]')) return;
    sentRecent = json;
    try { ws.send(JSON.stringify({ type: 'music-recent', uris })); } catch { /* the close handler runs */ }
  };

  const takeOver = (ws: WSContext) => {
    const old = current;
    current = ws;
    if (old) {
      failPending(old);
      try { old.close(HELPER_CLOSE_REPLACED, 'replaced'); } catch { /* already gone */ }
    }
    played.frame(null);
    desk.connected(true);
    sentRecent = null;
    syncRecent(ws);
    // A helper taking over from one the web saw online (a restart or a replacement) would flash "offline" until
    // its first report: let that report emit instead. If it never reports, the stale timer still says offline.
    if (!emittedOnline) scheduleEmit();
  };

  let lastAuthLog = -Infinity;
  /** A wrong token retries every 30 s at most; one row per 10 minutes is enough to tell the user. */
  const logRefusal = (summary: string) => {
    const t = now().getTime();
    if (t - lastAuthLog < AUTH_LOG_EVERY_MS) return;
    lastAuthLog = t;
    activity.log('auth', summary);
  };

  const dropped = (ws: WSContext) => {
    if (current !== ws) return;
    current = null;
    failPending(ws);
    clearStale();
    played.frame(null);
    desk.connected(false);
    scheduleEmit();
  };

  // ------------------------------------------------------------ music frames

  /**
   * { type: 'music', music, addon } and { type: 'music-lists', lists }. Each is checked with the shared guards; a
   * frame that fails is ignored (null is a real value: nothing playing, or a source without lists). The server
   * answers both with { type: 'music-art-have', hashes }: the covers they refer to that it already holds, so the
   * helper sends only the others (as the icons' have-or-send).
   */
  const onMusicFrame = (ws: WSContext, msg: Record<string, unknown>) => {
    if (msg.type === 'music') {
      const m = msg.music === null ? null : parseMusic(msg.music);
      if (msg.music !== null && !m) return;
      if (msg.addon !== undefined && !MUSIC_ADDONS.includes(msg.addon as MusicAddon)) return;
      const before = desk.dto({ still: true });
      played.frame(m);
      syncRecent(ws);
      desk.music(m);
      if (msg.addon !== undefined) desk.musicAddon(msg.addon as MusicAddon);
      const after = desk.dto({ still: true });
      if (msg.addon === 'connected') clearStillMissing();
      const shown = (d: typeof before) => JSON.stringify([d.music, d.musicAddon, d.musicFix]);
      if (shown(before) !== shown(after)) emitMusicSoon();
    } else {
      const l = msg.lists === null ? null : parseMusicLists(msg.lists);
      if (msg.lists !== null && !l) return;
      desk.musicLists(l);
    }
    const refs = artRefs(desk.heldMusic(), desk.heldLists());
    const hashes = [...refs].filter(h => musicArt.has(h));
    try { ws.send(JSON.stringify({ type: 'music-art-have', hashes })); } catch { /* the close handler runs */ }
  };

  /**
   * { type: 'music-art', hash, mime, b64 }: a JPEG of at most 46 KB, whose hash (recomputed, never trusted) is one the
   * held music or lists refer to. Anything else is dropped.
   */
  const onMusicArt = (msg: Record<string, unknown>) => {
    const { hash, mime, b64 } = msg;
    if (typeof hash !== 'string' || !MUSIC_ART_ID.test(hash) || mime !== 'image/jpeg') return;
    if (typeof b64 !== 'string' || b64.length > Math.ceil(MUSIC_ART_MAX_BYTES / 3) * 4) return;
    if (!artRefs(desk.heldMusic(), desk.heldLists()).has(hash)) return;
    const bytes = decodeB64(b64);
    if (!bytes || deskIconHash(bytes) !== hash) return;
    if (musicArt.has(hash)) return;
    if (musicArt.put(bytes) !== hash) return;
    // The playing song's cover goes out on the music edge (it usually lands just after its song change, which already
    // emitted art null); a queue or playlist cover keeps the 2 s throttle.
    if (desk.heldMusic()?.track.art === hash) emitMusicSoon();
    else scheduleEmit();
  };

  // ------------------------------------------------------------ the helper socket
  app.get('/helper/ws', upgradeWebSocket(() => {
    let authed = false;
    let closed = false;
    /** Set on the first refusal: pipelined frames after it get no second token compare and no second log row. */
    let refused = false;
    let helloTimer: unknown = null;
    const refuse = (ws: WSContext) => {
      refused = true;
      if (helloTimer !== null) { timers.clearTimeout(helloTimer); helloTimer = null; }
      try { ws.close(HELPER_CLOSE_AUTH, 'unauthorized'); } catch { /* already gone */ }
    };
    const done = (ws: WSContext) => {
      if (closed) return;
      closed = true;
      if (helloTimer !== null) { timers.clearTimeout(helloTimer); helloTimer = null; }
      dropped(ws);
    };
    return {
      onOpen(_evt, ws) {
        helloTimer = timers.setTimeout(() => { helloTimer = null; if (!authed) refuse(ws); }, HELLO_TIMEOUT_MS);
      },
      onMessage(evt, ws) {
        if (closed || refused) return;
        if (!authed) {
          // The size check comes first: an oversize hello is refused without its token ever being compared.
          const hello = parseFrame(evt.data, MAX_HELLO_BYTES);
          if (!hello || hello.type !== 'hello' || typeof hello.token !== 'string') { refuse(ws); return; }
          if (!cfg.helperToken) {
            logRefusal('Desk helper refused: the helper token is not set');
            refuse(ws);
            return;
          }
          if (!safeEqual(hello.token, cfg.helperToken)) {
            logRefusal('Desk helper refused: wrong token'); // never the token or the frame
            refuse(ws);
            return;
          }
          authed = true;
          if (helloTimer !== null) { timers.clearTimeout(helloTimer); helloTimer = null; }
          takeOver(ws);
          return;
        }
        if (current !== ws) return;
        const msg = parseFrame(evt.data, MAX_FRAME_BYTES);
        if (!msg) {
          if (typeof evt.data !== 'string' || Buffer.byteLength(evt.data, 'utf8') > MAX_FRAME_BYTES) {
            try { ws.close(HELPER_CLOSE_TOO_BIG, 'frame too big'); } catch { /* already gone */ }
          }
          return; // bad JSON is ignored
        }
        if (msg.type === 'report') {
          const r = parseHelperReport(msg.report);
          if (!r) return;
          desk.report(r);
          armStale();
          scheduleEmit();
          return;
        }
        if (msg.type === 'catalog') {
          // An empty or partial catalog (a Windows first run before Get-StartApps answers) only changes what is
          // shown: the saved dock choice is never written from a catalog.
          const cat = parseHelperCatalog(msg.catalog);
          if (!cat) return;
          desk.catalog(cat);
          const ids = cat.apps.map(a => a.id);
          // Never prune on an empty catalog, for the same reason (the helper's first run sends one).
          if (ids.length) icons.prune(new Set(ids));
          try { ws.send(JSON.stringify({ type: 'icons-have', hashes: icons.hashes(ids) })); } catch { /* the close handler runs */ }
          scheduleEmit();
          return;
        }
        if (msg.type === 'icon') {
          // Checked in order: the frame (id shape, base64, PNG signature, 46 KB), the id in the current catalog,
          // then the hash recomputed from the bytes. The helper's hash is never trusted on its own.
          const icon = parseHelperIcon(msg);
          if (!icon) return;
          if (!desk.heldCatalog()?.apps.some(a => a.id === icon.id)) return;
          if (deskIconHash(icon.png) !== icon.hash) return;
          if (icons.hash(icon.id) === icon.hash) return;
          if (icons.put(icon.id, icon.png)) scheduleEmit();
          return;
        }
        if (msg.type === 'music' || msg.type === 'music-lists') {
          onMusicFrame(ws, msg);
          return;
        }
        if (msg.type === 'music-art') {
          onMusicArt(msg);
          return;
        }
        if (msg.type === 'music-done' && typeof msg.requestId === 'string') {
          const p = musicPending.get(msg.requestId);
          if (!p || p.ws !== ws) return;
          musicPending.delete(msg.requestId);
          timers.clearTimeout(p.timer);
          p.resolve(msg.ok === true);
          return;
        }
        if (msg.type === 'music-fixed' && typeof msg.requestId === 'string') {
          const p = fixPending.get(msg.requestId);
          if (!p || p.ws !== ws) return;
          fixPending.delete(msg.requestId);
          timers.clearTimeout(p.timer);
          p.resolve(msg.ok === true);
          return;
        }
        if (msg.type === 'launched' && typeof msg.requestId === 'string') {
          const p = pending.get(msg.requestId);
          if (!p || p.ws !== ws) return;
          pending.delete(msg.requestId);
          timers.clearTimeout(p.timer);
          if (msg.ok === true) { p.resolve({ ok: true }); return; }
          const error = typeof msg.error === 'string' && msg.error.trim()
            ? msg.error.trim().slice(0, MAX_LAUNCH_ERROR) : "The PC couldn't open it";
          p.resolve({ ok: false, error });
        }
      },
      onClose(_evt, ws) { done(ws); },
      onError(_evt, ws) { done(ws); },
    };
  }));

  // ------------------------------------------------------------ the web routes
  app.get('/api/desk', (c) => c.json(desk.dto()));

  const appsDto = (): DeskAppsDTO => {
    const cat = desk.heldCatalog();
    return { catalog: cat ? cat.apps : null, chosen: getDeskApps(db), defaults: cat ? cat.defaults : [] };
  };

  app.get('/api/desk/apps', (c) => c.json(appsDto()));

  // An app logo. The rest of the path must be an app id: a slash, a dot or an escape never matches, so the
  // file name is always <valid id>.png inside data/desk-icons. The URL carries ?v=<hash>, so it can be cached.
  const ICON_PREFIX = '/api/desk/icons/';
  app.get(`${ICON_PREFIX}*`, (c) => {
    const id = c.req.path.slice(ICON_PREFIX.length);
    if (!DESK_APP_ID.test(id)) return c.json({ error: 'not an app id' }, 400);
    const png = icons.read(id);
    if (!png) return c.json({ error: 'no icon' }, 404);
    return c.body(new Uint8Array(png), 200, {
      'Content-Type': 'image/png',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=86400',
    });
  });

  app.put('/api/desk/apps', async (c) => {
    let body: Record<string, unknown>;
    try { body = await objectBody(c, MAX_APPS_BODY_BYTES); } catch (err) {
      if (err instanceof BodyTooLargeError) return c.json({ error: 'body too large' }, 413);
      if (err instanceof InputError) return c.json({ error: err.message }, 400);
      throw err;
    }
    if (!('chosen' in body)) return c.json({ error: 'chosen must be a list of app ids or null' }, 400);
    const before = getDeskApps(db);
    let after: string[] | null;
    try { after = setDeskApps(db, body.chosen); } catch (err) {
      if (err instanceof DeskAppsInputError) return c.json({ error: err.message }, 400);
      throw err;
    }
    // Saving the same list again (or resetting with no choice saved) is no change: no activity row, no emit.
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      activity.log('system', 'Desk apps changed');
      scheduleEmit();
    }
    return c.json(appsDto());
  });

  // Each device's Desk layout: the settings key desk.layout.<id>, with a version and a 409 on a stale one,
  // as Board layouts. GET reads while locked, as the Board layout GET does; PUT is 423 before the body is read.
  const layoutError = (c: Context, err: unknown) => {
    if (err instanceof BodyTooLargeError) return c.json({ error: 'body too large' }, 413);
    if (err instanceof InputError) return c.json({ error: err.message }, 400);
    throw err;
  };

  /** The device, and the page when it isn't the first (?page=1 to 5), which keeps layouts saved before pages. */
  const pageId = (c: Context): string => {
    const id = deviceId(c.req.param('id')), page = Number(c.req.query('page') ?? 0);
    if (!Number.isInteger(page) || page < 0 || page >= DESK_PAGES_MAX) throw new InputError('page must be a small whole number');
    return page ? `${id}.${page}` : id;
  };
  app.get('/api/desk/layout/:id', (c) => {
    try { return c.json(getDeskLayout(db, pageId(c))); } catch (err) { return layoutError(c, err); }
  });

  app.put('/api/desk/layout/:id', async (c) => {
    try {
      const id = pageId(c);
      const b = await objectBody(c, MAX_LAYOUT_BODY_BYTES);
      if (typeof b.layout !== 'object' || b.layout === null || Array.isArray(b.layout)) throw new InputError('layout must be an object');
      if (typeof b.version !== 'number' || !Number.isSafeInteger(b.version) || b.version < 0) {
        throw new InputError('version must be a non-negative integer');
      }
      const r = putDeskLayout(db, id, b.layout, b.version);
      return 'conflict' in r ? c.json(r.conflict, 409) : c.json(r);
    } catch (err) { return layoutError(c, err); }
  });

  // ------------------------------------------------------------ music

  /** The held queue and playlists (empty when offline or on the Windows source) and Recently played; covers only when held. */
  app.get('/api/desk/music/lists', (c) => {
    played.flush();
    const held = desk.heldLists();
    const art = (h: string | null) => (h && musicArt.has(h) ? h : null);
    return c.json({
      queue: (held?.queue ?? []).map(t => ({ ...t, art: art(t.art) })),
      playlists: (held?.playlists ?? []).map(p => ({ ...p, art: art(p.art) })),
      recent: getRecent(db, now()).map(r => ({ ...r, art: art(r.art) })),
    } satisfies MusicListsDTO);
  });

  /**
   * Lyrics for the song playing now, and only that one: the route reads no query parameters, so TabletDock isn't a lyrics
   * proxy. With nothing playing the key is ''. A duration of 0, a kind other than track (an episode, an ad, a
   * browser tab) or a player other than Spotify answers none without asking LRCLIB.
   */
  app.get('/api/desk/lyrics', async (c) => {
    const m = desk.heldMusic();
    const t = m?.track;
    if (!m || !t) return c.json({ key: '', kind: 'none', lines: [] } satisfies LyricsDTO);
    // Only Spotify's songs are asked for: another player's (a browser tab, a video) title isn't sent anywhere.
    if (m.source !== 'spicetify' && !/spotify/i.test(m.app)) return c.json({ key: trackKey(t), kind: 'none', lines: [] } satisfies LyricsDTO);
    if (t.kind !== 'track' || !(t.durationMs > 0)) return c.json({ key: trackKey(t), kind: 'none', lines: [] } satisfies LyricsDTO);
    return c.json(await lyrics.forTrack(t));
  });

  // A cover, by its content hash: the URL never changes meaning, so it is cached for a year.
  app.get('/api/desk/music/art/:hash', (c) => {
    const hash = c.req.param('hash');
    if (!MUSIC_ART_ID.test(hash)) return c.json({ error: 'not a cover id' }, 400);
    const a = musicArt.get(hash);
    if (!a) return c.json({ error: 'no cover' }, 404);
    return c.body(new Uint8Array(a.bytes), 200, {
      'Content-Type': a.mime,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=31536000, immutable',
    });
  });

  /**
   * A playback command (the body is the MusicCommand itself, such as { cmd: 'seek', ms: 61000 }). 423 while locked
   * (before the body is read), 400 for a bad command, 409 offline or nothing playing, 422 when the source's `can`
   * forbids it or a playUri isn't in the held queue, playlists or Recently played, 504 after 5 s with no answer, else
   * { ok } as the helper said. Commands aren't logged in activity.
   */
  app.post('/api/desk/music', async (c) => {
    let body: Record<string, unknown>;
    try { body = await objectBody(c, MAX_MUSIC_BODY_BYTES); } catch (err) {
      if (err instanceof BodyTooLargeError) return c.json({ error: 'body too large' }, 413);
      if (err instanceof InputError) return c.json({ error: err.message }, 400);
      throw err;
    }
    const command = parseMusicCommand(body);
    if (!command) return c.json({ error: 'not a music command' }, 400);
    const ws = current;
    const music = desk.heldMusic();
    // With nothing playing, the one command that can still work is a Recently played row (the Desk's last played
    // button): the add-on is connected, so it can start that song.
    const fromRecent = !music && ws && command.cmd === 'playUri' && desk.dto().laptop.online && desk.dto().musicAddon === 'connected';
    if (!ws || (!music && !fromRecent)) return c.json({ error: ws && desk.dto().laptop.online ? 'Nothing is playing' : 'The PC is off' }, 409);
    if (music && !canDo(music.can, command)) return c.json({ error: "That can't be done here" }, 422);
    if (command.cmd === 'playUri') {
      const recent = getRecent(db, now()).map(r => r.uri);
      if (!music) {
        if (!recent.includes(command.uri)) return c.json({ error: 'Nothing is playing' }, 409);
      } else {
        const lists = desk.heldLists();
        const known = new Set<string | null>([
          ...(lists?.queue ?? []).map(t => t.uri), ...(lists?.playlists ?? []).map(p => p.uri), ...recent,
        ]);
        if (!known.has(command.uri)) return c.json({ error: 'Not in the queue, playlists or Recently played' }, 422);
      }
    }

    const requestId = randomUUID();
    const ok = await new Promise<boolean | null>((resolve) => {
      const limit = command.cmd === 'playUri' && !/^spotify:(?:track|episode):/.test(command.uri)
        ? MUSIC_PLAYLIST_TIMEOUT_MS : MUSIC_CMD_TIMEOUT_MS;
      const timer = timers.setTimeout(() => { musicPending.delete(requestId); resolve(null); }, limit);
      musicPending.set(requestId, { ws, timer, resolve });
      try { ws.send(JSON.stringify({ type: 'music-cmd', requestId, command })); } catch {
        musicPending.delete(requestId);
        timers.clearTimeout(timer);
        resolve(null);
      }
    });
    if (ok === null) return c.json({ error: NO_ANSWER }, 504);
    return c.json({ ok });
  });

  /**
   * The Fix button: asks the helper to run `spicetify backup apply` (the helper fixes the arguments; the body is
   * never read, and nothing from it is sent). 423 while locked, 409 unless the add-on reads missing, 429 within
   * 10 minutes of the last run's start, else it forwards { type: 'music-fix', requestId } and answers { ok } as the
   * helper said, or 504 after 125 s. musicFix is running until the answer; failed on ok: false or no answer; after
   * ok: true, stillMissing if the add-on hasn't connected 60 s later (it may read off then, while Spotify restarts); idle once it connects. A helper that drops
   * mid-run answers 504 and leaves musicFix idle (the new connection starts from idle; the run may well have worked).
   * The 10-minute wait is not reset by a reconnect. Logged in activity like a launch.
   */
  app.post('/api/desk/music/fix', async (c) => {
    const ws = current;
    const dto = desk.dto();
    if (!ws || !dto.laptop.online) return c.json({ error: 'The PC is off' }, 409);
    if (dto.musicAddon !== 'missing') return c.json({ error: 'Nothing to fix' }, 409);
    if (now().getTime() - lastFixAt < MUSIC_FIX_COOLDOWN_MS) {
      return c.json({ error: 'Fix ran less than 10 minutes ago. Try again later.' }, 429);
    }

    const requestId = randomUUID();
    let sent = false;
    clearStillMissing();
    const ok = await new Promise<boolean | null>((resolve) => {
      const timer = timers.setTimeout(() => { fixPending.delete(requestId); resolve(null); }, MUSIC_FIX_TIMEOUT_MS);
      fixPending.set(requestId, { ws, timer, resolve });
      try { ws.send(JSON.stringify({ type: 'music-fix', requestId })); sent = true; } catch {
        fixPending.delete(requestId);
        timers.clearTimeout(timer);
        resolve(null);
        return;
      }
      lastFixAt = now().getTime();
      setFix('running');
    });
    if (ok === null) {
      if (!sent) return c.json({ error: NO_ANSWER }, 504);
      activity.log('system', "Asked the PC to re-apply Spicetify; it didn't answer");
      // Only a helper still connected timed out; one that dropped left musicFix idle with the rest of its state.
      if (current === ws) setFix('failed');
      return c.json({ error: NO_ANSWER }, 504);
    }
    if (!ok) {
      activity.log('system', "Couldn't re-apply Spicetify on the PC");
      setFix('failed');
      return c.json({ ok: false });
    }
    activity.log('system', 'Re-applied Spicetify on the PC');
    setFix('idle');
    if (desk.dto().musicAddon !== 'connected') {
      // Not 'missing' only: spicetify apply restarts Spotify near the end of the run, and the PC reads 'off'
      // until Spotify has run 60 s with no hello, so at this point it is usually 'off' and turns 'missing' later.
      // stillMissing is shown only while the add-on reads missing, and a hello (or a helper drop) clears it.
      stillMissingWs = ws;
      stillMissingTimer = timers.setTimeout(() => {
        stillMissingTimer = null;
        stillMissingWs = null;
        if (current === ws && desk.dto().musicAddon !== 'connected') setFix('stillMissing');
      }, MUSIC_FIX_STILL_MISSING_MS);
    }
    return c.json({ ok: true });
  });

  app.post('/api/desk/launch', async (c) => {
    let body: Record<string, unknown>;
    try { body = await objectBody(c, MAX_LAUNCH_BODY_BYTES); } catch (err) {
      if (err instanceof BodyTooLargeError) return c.json({ error: 'body too large' }, 413);
      if (err instanceof InputError) return c.json({ error: err.message }, 400);
      throw err;
    }
    const id = body.app;
    if (typeof id !== 'string' || !id) return c.json({ error: 'app must be an app id' }, 400);
    // Not an id shape (a path, a command line): it can't be on the list, and it is never sent.
    if (!DESK_APP_ID.test(id)) return c.json({ error: 'Not on the PC list' }, 404);
    const ws = current;
    if (!ws || !desk.dto().laptop.online) return c.json({ error: 'The PC is off' }, 409);
    if (!desk.hasApp(id)) return c.json({ error: 'Not on the PC list' }, 404);
    const label = desk.dto().apps.find(a => a.id === id)?.label ?? id;

    const requestId = randomUUID();
    let sent = false;
    const result = await new Promise<LaunchResult>((resolve) => {
      const timer = timers.setTimeout(() => { pending.delete(requestId); resolve(null); }, LAUNCH_TIMEOUT_MS);
      pending.set(requestId, { ws, timer, resolve });
      try { ws.send(JSON.stringify({ type: 'launch', app: id, requestId })); sent = true; } catch {
        pending.delete(requestId);
        timers.clearTimeout(timer);
        resolve(null);
      }
    });
    if (!result) {
      if (sent) activity.log('system', `Asked the PC to open ${label} from Desk; it didn't answer`);
      return c.json({ error: NO_ANSWER }, 504);
    }
    if (!result.ok) return c.json({ error: result.error }, 502);
    activity.log('system', `Opened ${label} on the PC from Desk`);
    return c.json({ ok: true });
  });
}
