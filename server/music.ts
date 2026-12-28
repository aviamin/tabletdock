import type { DatabaseSync } from 'node:sqlite';
import {
  MUSIC_ART_MAX_BYTES, MUSIC_RECENT_DAYS, MUSIC_RECENT_MAX, SPOTIFY_URI, trackKey,
  type MusicDTO, type MusicRecent, type MusicTrack,
} from '../shared';
import { readSetting, writeSetting } from './store';
import { deskIconHash } from './icons';

// ------------------------------------------------------------ covers

/** Covers held in memory; the least recently used goes first. Queue (30) + playlists (100) + the track fit. */
export const MUSIC_ART_HELD = 200;
export const MUSIC_ART_ID = /^[0-9a-f]{12}$/;

export interface MusicArt { bytes: Buffer; mime: 'image/jpeg' }

export interface MusicArtCache {
  has(hash: string): boolean;
  /** The cover, or null; a read makes it the most recent. */
  get(hash: string): MusicArt | null;
  /** Stores a JPEG of at most 46 KB under its own hash (the first 12 hex of SHA-1) and returns it; null when refused. */
  put(bytes: Uint8Array): string | null;
}

const isJpeg = (b: Uint8Array): boolean => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

/** In memory only: covers come back from the helper after a restart (it answers music-art-have). */
export function createMusicArtCache(max = MUSIC_ART_HELD): MusicArtCache {
  const held = new Map<string, MusicArt>();
  return {
    has(hash) { return held.has(hash); },
    get(hash) {
      const a = held.get(hash);
      if (!a) return null;
      held.delete(hash);
      held.set(hash, a);
      return a;
    },
    put(bytes) {
      if (!bytes.length || bytes.length > MUSIC_ART_MAX_BYTES || !isJpeg(bytes)) return null;
      const hash = deskIconHash(bytes);
      held.delete(hash);
      held.set(hash, { bytes: Buffer.from(bytes), mime: 'image/jpeg' });
      while (held.size > max) held.delete(held.keys().next().value!);
      return hash;
    },
  };
}

// ------------------------------------------------------------ Recently played

/** The setting Recently played lives in: a JSON array of MusicRecent, newest first. No migration. */
export const MUSIC_RECENT_KEY = 'desk.music.recent';
/** A track counts as played after this much play time, or once it played to its end (shorter tracks). */
export const MUSIC_PLAYED_MS = 30_000;
/** "Its end": within this much of the duration. */
const END_SLACK_MS = 2000;
/** A recorded track that jumps back to before this position is being played again. */
const REPLAY_START_MS = 5000;
const DAY_MS = 24 * 3600_000;

const str = (v: unknown, max = 200): string | null => (typeof v === 'string' ? v.slice(0, max) : null);

/** Saved rows carry durationMs too (for trackKey); the DTO leaves it out. */
type SavedRecent = MusicRecent & { durationMs: number };

/** One saved row, checked (a hand-edited or old setting can't break the list), or null. */
function parseRecent(v: unknown): SavedRecent | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  const title = str(r.title), artist = str(r.artist), album = str(r.album), playedAt = str(r.playedAt, 40);
  if (title === null || artist === null || album === null || playedAt === null || !Number.isFinite(Date.parse(playedAt))) return null;
  const uri = typeof r.uri === 'string' && SPOTIFY_URI.test(r.uri) ? r.uri : null;
  const art = typeof r.art === 'string' && MUSIC_ART_ID.test(r.art) ? r.art : null;
  const durationMs = typeof r.durationMs === 'number' && Number.isFinite(r.durationMs) && r.durationMs >= 0 ? r.durationMs : 0;
  return { title, artist, album, uri, art, playedAt, durationMs };
}

function readRecent(db: DatabaseSync, now: Date): SavedRecent[] {
  const raw = readSetting(db, MUSIC_RECENT_KEY);
  if (raw === null) return [];
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(v)) return [];
  const cutoff = now.getTime() - MUSIC_RECENT_DAYS * DAY_MS;
  return v.map(parseRecent).filter((r): r is SavedRecent => r !== null && Date.parse(r.playedAt) >= cutoff)
    .slice(0, MUSIC_RECENT_MAX);
}

/** Recently played, newest first: at most 50, none older than 30 days. */
export function getRecent(db: DatabaseSync, now: Date): MusicRecent[] {
  return readRecent(db, now).map(({ durationMs: _d, ...r }) => r);
}

/**
 * Adds a track that has played (the caller decides that: createPlayTracker, 30 s of play or its end) at the top of
 * Recently played. A track is kept once, by trackKey (the older row goes); at most 50 rows; rows older than 30 days
 * are dropped.
 */
export function recordPlayed(db: DatabaseSync, t: MusicTrack, now: Date): void {
  const key = trackKey(t);
  const row: SavedRecent = {
    title: t.title, artist: t.artist, album: t.album, uri: t.uri, art: t.art, playedAt: now.toISOString(), durationMs: t.durationMs,
  };
  const rest = readRecent(db, now).filter(r => trackKey(r) !== key);
  writeSetting(db, MUSIC_RECENT_KEY, JSON.stringify([row, ...rest].slice(0, MUSIC_RECENT_MAX)));
}

export interface PlayTracker {
  /** Each music state the server takes from the helper (null: nothing playing, or the laptop went away). */
  frame(m: MusicDTO | null): void;
  /** Count play time up to now (GET lists calls it, so a long track shows without waiting for the next frame). */
  flush(): void;
}

/**
 * Where "played" is measured: on the server, from the music frames. The helper sends a frame
 * only on a meaningful change, so between frames a playing track counts the server's own clock, capped at what is
 * left of the track (a sleeping laptop can't add hours). Paused time doesn't count. A track is recorded once it has
 * 30 s of play, or once it played (any amount) up to within 2 s of its end: a short track, or one resumed near its
 * end. A replay (repeat one, or back to the start, after it was recorded) counts as a new play, so it moves to the
 * top of Recently played with a new playedAt once it plays again.
 */
export function createPlayTracker(opts: { db: DatabaseSync; now: () => Date }): PlayTracker {
  let cur: { key: string; track: MusicTrack; playing: boolean; since: number; pos: number; played: number; done: boolean } | null = null;

  const count = (now: number) => {
    if (!cur) return;
    if (cur.playing) {
      let dt = Math.max(0, now - cur.since);
      if (cur.track.durationMs > 0) dt = Math.min(dt, Math.max(0, cur.track.durationMs - cur.pos));
      cur.played += dt;
      cur.pos += dt;
    }
    cur.since = now;
    const atEnd = cur.played > 0 && cur.track.durationMs > 0 && cur.pos >= cur.track.durationMs - END_SLACK_MS;
    if (!cur.done && (cur.played >= MUSIC_PLAYED_MS || atEnd)) {
      cur.done = true;
      recordPlayed(opts.db, cur.track, new Date(now));
    }
  };

  return {
    frame(m) {
      const now = opts.now().getTime();
      count(now);
      if (!m) { cur = null; return; }
      const key = trackKey(m.track);
      if (!cur || cur.key !== key) {
        cur = { key, track: { ...m.track }, playing: m.playing, since: now, pos: m.positionMs, played: 0, done: false };
        return;
      }
      // Back to the start of a track already recorded: a new play.
      if (cur.done && m.positionMs < REPLAY_START_MS && m.positionMs + END_SLACK_MS < cur.pos) {
        cur.played = 0;
        cur.done = false;
      }
      cur.playing = m.playing;
      cur.pos = m.positionMs;
      // A cover that arrived later is kept with the row.
      if (m.track.art) cur.track = { ...cur.track, art: m.track.art };
    },
    flush() { count(opts.now().getTime()); },
  };
}
