/** The music contract: what the laptop helper reports about playback, and what the tablet sends back. */

export type MusicSource = 'spicetify' | 'windows';
/** Whether the Spicetify add-on is talking to the helper: off means Spotify isn't running. */
export type MusicAddon = 'connected' | 'missing' | 'off';
/** The Fix button's state: re-applying Spicetify after a Spotify update. */
export type MusicFixState = 'idle' | 'running' | 'failed' | 'stillMissing';
export type RepeatMode = 'off' | 'all' | 'one';
export type MusicKind = 'track' | 'episode' | 'other';
/** One track. `art` is an opaque short id for the cover the server holds (12 lower hex characters), or null. */
export interface MusicTrack { title: string; artist: string; album: string; durationMs: number; kind: MusicKind; uri: string | null; art: string | null }
export interface MusicCan { play: boolean; next: boolean; prev: boolean; seek: boolean; shuffle: boolean; repeat: boolean; lists: boolean; playUri: boolean }
/** What is playing. `positionMs` was true at `at` (ISO); the tablet runs the clock forward from there while playing. */
export interface MusicDTO { source: MusicSource; app: string; device: string | null; playing: boolean; positionMs: number; at: string; shuffle: boolean; repeat: RepeatMode; track: MusicTrack; can: MusicCan }
export interface MusicPlaylist { uri: string; name: string; count: number | null; art: string | null }
export interface MusicRecent { title: string; artist: string; album: string; uri: string | null; art: string | null; playedAt: string }
export interface MusicListsDTO { queue: MusicTrack[]; playlists: MusicPlaylist[]; recent: MusicRecent[] }
export type MusicCommand =
  | { cmd: 'play' } | { cmd: 'pause' } | { cmd: 'next' } | { cmd: 'previous' }
  | { cmd: 'seek'; ms: number } | { cmd: 'shuffle'; on: boolean } | { cmd: 'repeat'; mode: RepeatMode }
  | { cmd: 'playUri'; uri: string };
export interface LyricLine { ms: number | null; text: string }
export interface LyricsDTO { key: string; kind: 'synced' | 'plain' | 'none'; lines: LyricLine[] }

export const MUSIC_TEXT_MAX = 200, MUSIC_QUEUE_MAX = 30, MUSIC_PLAYLISTS_MAX = 100, MUSIC_RECENT_MAX = 50;
export const MUSIC_RECENT_DAYS = 30, MUSIC_ART_MAX_BYTES = 46 * 1024;
/** A Spotify uri TabletDock will pass on: a track, episode, album, playlist, artist or show id, or a user's Liked Songs. */
export const SPOTIFY_URI = /^spotify:(?:(?:track|episode|album|playlist|artist|show):[A-Za-z0-9]{22}|user:[A-Za-z0-9._-]{1,64}:collection)$/;

/** A cover id: the first 12 hex characters of a hash, as the server makes it. */
const ART_ID = /^[0-9a-f]{12}$/;
/** A seek never goes past 24 hours. */
const SEEK_MAX_MS = 24 * 3600_000;
/** A cap on rows read from one frame, so a huge array costs little. */
const MAX_ROWS = 400;
const SOURCES: readonly MusicSource[] = ['spicetify', 'windows'];
const REPEATS: readonly RepeatMode[] = ['off', 'all', 'one'];
const KINDS: readonly MusicKind[] = ['track', 'episode', 'other'];
const CAN_KEYS = ['play', 'next', 'prev', 'seek', 'shuffle', 'repeat', 'lists', 'playUri'] as const;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** A trimmed string cut to max characters, or null when it isn't a string. */
function text(v: unknown, max = MUSIC_TEXT_MAX): string | null {
  return typeof v === 'string' ? v.trim().slice(0, max) : null;
}

function nonNegative(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

function oneOf<T extends string>(v: unknown, list: readonly T[]): T | null {
  return typeof v === 'string' && (list as readonly string[]).includes(v) ? v as T : null;
}

const uriOrNull = (v: unknown) => (typeof v === 'string' && SPOTIFY_URI.test(v) ? v : null);
const artOrNull = (v: unknown) => (typeof v === 'string' && ART_ID.test(v) ? v : null);

/** A track, or null when the duration isn't a finite number of at least zero. Text is capped, a bad uri or art becomes null. */
function parseTrack(v: unknown): MusicTrack | null {
  if (!isObject(v) || !nonNegative(v.durationMs)) return null;
  return {
    title: text(v.title) ?? '', artist: text(v.artist) ?? '', album: text(v.album) ?? '',
    durationMs: v.durationMs, kind: oneOf(v.kind, KINDS) ?? 'other', uri: uriOrNull(v.uri), art: artOrNull(v.art),
  };
}

function parsePlaylist(v: unknown): MusicPlaylist | null {
  if (!isObject(v) || typeof v.uri !== 'string' || !SPOTIFY_URI.test(v.uri)) return null;
  const count = nonNegative(v.count) && Number.isInteger(v.count) ? v.count : null;
  return { uri: v.uri, name: text(v.name) ?? '', count, art: artOrNull(v.art) };
}

/**
 * The helper's playback frame, strict and total: never throws. A bad source, a non-boolean `playing`, a negative or
 * non-finite position or duration, a bad `at` or a missing track gives null. Text is capped at 200 characters (not
 * refused); a bad uri or art becomes null; other soft fields fall back (repeat 'off', shuffle false, a missing `can`
 * flag false). The Windows source can never list or play a uri, whatever it claims.
 */
export function parseMusic(v: unknown): MusicDTO | null {
  try { return parseMusicFrame(v); } catch { return null; } // a throwing getter or proxy can't break the caller
}

function parseMusicFrame(v: unknown): MusicDTO | null {
  if (!isObject(v)) return null;
  const source = oneOf(v.source, SOURCES);
  if (!source || typeof v.playing !== 'boolean' || !nonNegative(v.positionMs) || typeof v.at !== 'string') return null;
  const at = Date.parse(v.at);
  if (!Number.isFinite(at)) return null;
  const track = parseTrack(v.track);
  if (!track) return null;
  const rawCan = isObject(v.can) ? v.can : {};
  const can = {} as MusicCan;
  for (const k of CAN_KEYS) can[k] = rawCan[k] === true;
  if (source === 'windows') { can.lists = false; can.playUri = false; }
  return {
    source, app: text(v.app) ?? '', device: text(v.device) || null, playing: v.playing, positionMs: v.positionMs,
    at: new Date(at).toISOString(), shuffle: v.shuffle === true, repeat: oneOf(v.repeat, REPEATS) ?? 'off', track, can,
  };
}

/**
 * The helper's lists frame, strict and total: never throws, and a non-object gives null. Bad queue tracks are dropped
 * and the queue stops at 30; playlists without a Spotify uri are dropped and the list stops at 100. `recent` is
 * always empty: the helper never sends it (the server keeps its own).
 */
export function parseMusicLists(v: unknown): MusicListsDTO | null {
  try { return parseLists(v); } catch { return null; }
}

function parseLists(v: unknown): MusicListsDTO | null {
  if (!isObject(v)) return null;
  return {
    queue: collect(v.queue, parseTrack, MUSIC_QUEUE_MAX),
    playlists: collect(v.playlists, parsePlaylist, MUSIC_PLAYLISTS_MAX),
    recent: [],
  };
}

function collect<T>(rows: unknown, parse: (v: unknown) => T | null, max: number): T[] {
  const out: T[] = [];
  const list = Array.isArray(rows) ? rows.slice(0, MAX_ROWS) : [];
  for (let i = 0; i < list.length && out.length < max; i++) {
    const row = parse(list[i]);
    if (row) out.push(row);
  }
  return out;
}

/**
 * A command from the tablet, strict and total: never throws. Unknown commands, a seek outside 0-24 h (rounded to
 * whole milliseconds), a non-boolean shuffle, an unknown repeat mode or a playUri without a Spotify uri give null.
 * Extra fields are dropped.
 */
export function parseMusicCommand(v: unknown): MusicCommand | null {
  try { return parseCommand(v); } catch { return null; }
}

function parseCommand(v: unknown): MusicCommand | null {
  if (!isObject(v)) return null;
  switch (v.cmd) {
    case 'play': case 'pause': case 'next': case 'previous':
      return { cmd: v.cmd };
    case 'seek':
      return nonNegative(v.ms) && v.ms <= SEEK_MAX_MS ? { cmd: 'seek', ms: Math.round(v.ms) } : null;
    case 'shuffle':
      return typeof v.on === 'boolean' ? { cmd: 'shuffle', on: v.on } : null;
    case 'repeat': {
      const mode = oneOf(v.mode, REPEATS);
      return mode ? { cmd: 'repeat', mode } : null;
    }
    case 'playUri':
      return typeof v.uri === 'string' && SPOTIFY_URI.test(v.uri) ? { cmd: 'playUri', uri: v.uri } : null;
    default:
      return null;
  }
}

/** A track's identity across sources and small timing drift: lowercased artist, title, album and whole seconds. */
export function trackKey(t: Pick<MusicTrack, 'title' | 'artist' | 'album' | 'durationMs'>): string {
  return `${t.artist}\u0000${t.title}\u0000${t.album}\u0000${Math.round(t.durationMs / 1000)}`.toLowerCase();
}
