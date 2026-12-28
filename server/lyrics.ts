import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { trackKey, type LyricLine, type LyricsDTO, type MusicTrack } from '../shared';

/**
 * Lyrics for the song playing on the laptop, from LRCLIB (lrclib.net: free, no key).
 * LRCLIB gets only the artist, title, album and duration; nothing else about the user leaves this PC.
 */

export const LYRICS_URL = 'https://lrclib.net/api/get';
/** No contact details, by rule. */
export const LYRICS_USER_AGENT = 'TabletDock (https://github.com/aviamin/tabletdock)';
/** LRCLIB answers that asking again won't change: cached as no lyrics. */
const LYRICS_FINAL_4XX = new Set([400, 404, 410, 422]);
export const LYRICS_TIMEOUT_MS = 5000;
/** Least recently used entries go first past this many. */
export const LYRICS_CACHE_MAX = 500;
const DAY_MS = 24 * 60 * 60_000;
/** How long found lyrics (synced or plain) are kept. */
export const LYRICS_HIT_MS = 90 * DAY_MS;
/** How long "no lyrics" (a 404, an instrumental, or empty lyrics) is kept before LRCLIB is asked again. */
export const LYRICS_NONE_MS = 7 * DAY_MS;
/** Caps on what one song can store: LRCLIB's answer is outside data. */
const MAX_LINES = 1000;
const MAX_LINE_CHARS = 500;

export interface Lyrics {
  /** Lyrics for a track: from the cache when fresh, else from LRCLIB. A failed request answers none and isn't cached. */
  forTrack(t: MusicTrack): Promise<LyricsDTO>;
}

const STAMP = /^\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/;

/**
 * LRC text to timed lines: `[mm:ss.xx] text` (also `[mm:ss]`, `[mm:ss.xxx]`, `[mm:ss:xx]`, and several stamps on
 * one line). A stamp with no text is kept as an empty line (a pause); tag lines such as `[ar:...]` and untimed lines
 * are dropped. Sorted by time, ties kept in file order.
 */
export function parseLrc(synced: string): LyricLine[] {
  const out: Array<LyricLine & { ms: number }> = [];
  for (const raw of synced.split(/\r?\n/)) {
    let rest = raw.trim();
    const times: number[] = [];
    for (let m = STAMP.exec(rest); m; m = STAMP.exec(rest)) {
      const frac = m[3] ? Number(m[3].padEnd(3, '0')) : 0;
      times.push((Number(m[1]) * 60 + Number(m[2])) * 1000 + frac);
      rest = rest.slice(m[0].length).trimStart();
    }
    const text = rest.trim().slice(0, MAX_LINE_CHARS);
    for (const ms of times) out.push({ ms, text });
  }
  return out.sort((a, b) => a.ms - b.ms).slice(0, MAX_LINES);
}

function plainLines(plain: string): LyricLine[] {
  const lines = plain.replace(/\s+$/, '').split(/\r?\n/).map(l => ({ ms: null, text: l.trim().slice(0, MAX_LINE_CHARS) }));
  return lines.slice(0, MAX_LINES);
}

type Kind = LyricsDTO['kind'];
interface Entry { key: string; at: number; kind: Kind; lines: LyricLine[] }

const KINDS: readonly Kind[] = ['synced', 'plain', 'none'];

function validEntry(v: unknown): v is Entry {
  if (!v || typeof v !== 'object') return false;
  const e = v as Record<string, unknown>;
  return typeof e.key === 'string' && typeof e.at === 'number' && Number.isFinite(e.at)
    && KINDS.includes(e.kind as Kind) && Array.isArray(e.lines)
    && e.lines.every(l => l && typeof l === 'object' && typeof (l as LyricLine).text === 'string'
      && ((l as LyricLine).ms === null || (typeof (l as LyricLine).ms === 'number' && Number.isFinite((l as LyricLine).ms))));
}

/** The cache file's entries, oldest use first. Missing, unreadable or corrupt reads as empty; bad entries are skipped. */
function load(file: string | null): Map<string, Entry> {
  const map = new Map<string, Entry>();
  if (!file) return map;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { entries?: unknown };
    if (raw && typeof raw === 'object' && Array.isArray(raw.entries)) {
      for (const e of raw.entries) if (validEntry(e)) { map.delete(e.key); map.set(e.key, e); }
    }
  } catch { /* read as empty */ }
  while (map.size > LYRICS_CACHE_MAX) map.delete(map.keys().next().value!);
  return map;
}

/** What LRCLIB answered, or null when it couldn't be asked or answered something else (not cached). */
async function ask(fetchFn: typeof fetch, t: MusicTrack, key: string): Promise<LyricsDTO | null> {
  const q = new URLSearchParams({
    artist_name: t.artist, track_name: t.title, album_name: t.album, duration: String(Math.round(t.durationMs / 1000)),
  });
  let body: unknown;
  try {
    const res = await fetchFn(`${LYRICS_URL}?${q}`, {
      headers: { 'user-agent': LYRICS_USER_AGENT },
      signal: AbortSignal.timeout(LYRICS_TIMEOUT_MS),
    });
    // A 4xx that asking again won't change (400, 404, 410, 422: a bad query, not found) counts as no lyrics, kept 7
    // days. Anything else (a 401/403 block, a timeout or rate limit, any 5xx) is not cached.
    if (LYRICS_FINAL_4XX.has(res.status)) { await res.body?.cancel().catch(() => {}); return { key, kind: 'none', lines: [] }; }
    if (!res.ok) { await res.body?.cancel().catch(() => {}); return null; }
    body = await res.json();
  } catch {
    return null;
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const b = body as { syncedLyrics?: unknown; plainLyrics?: unknown; instrumental?: unknown };
  if (b.instrumental === true) return { key, kind: 'none', lines: [] };
  if (typeof b.syncedLyrics === 'string') {
    const lines = parseLrc(b.syncedLyrics);
    if (lines.some(l => l.text)) return { key, kind: 'synced', lines };
  }
  if (typeof b.plainLyrics === 'string' && b.plainLyrics.trim()) return { key, kind: 'plain', lines: plainLines(b.plainLyrics) };
  return { key, kind: 'none', lines: [] };
}

/**
 * The lyrics service. The cache lives in `file` (data/lyrics-cache.json; null keeps it in memory only), keyed by
 * trackKey, least recently used out past 500. It is read once, on the first request, and written after each change
 * (a new or refreshed entry), synchronously and atomically (a tmp file, then a rename), so two writes never interleave.
 * That is at most once per new song. A hit only moves the entry in memory; that order reaches the file with the next
 * change. Requests for a trackKey already being fetched share that fetch.
 */
export function createLyrics(opts: { fetch: typeof fetch; file: string | null; now: () => Date; log?: (msg: string) => void }): Lyrics {
  const { file } = opts;
  let cache: Map<string, Entry> | null = null;
  const inFlight = new Map<string, Promise<LyricsDTO>>();

  const save = (map: Map<string, Entry>) => {
    if (!file) return;
    const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify({ v: 1, entries: [...map.values()] }));
      fs.renameSync(tmp, file);
    } catch {
      try { fs.rmSync(tmp, { force: true }); } catch { /* left for the next start */ }
      opts.log?.('could not save the lyrics cache');
    }
  };

  const fresh = (e: Entry, now: number) => {
    const age = now - e.at;
    return age >= 0 && age < (e.kind === 'none' ? LYRICS_NONE_MS : LYRICS_HIT_MS);
  };

  return {
    forTrack(t) {
      const key = trackKey(t);
      if (t.kind !== 'track' || !(t.durationMs > 0)) return Promise.resolve({ key, kind: 'none', lines: [] });
      const map = (cache ??= load(file));
      const hit = map.get(key);
      if (hit && fresh(hit, opts.now().getTime())) {
        map.delete(key);
        map.set(key, hit);
        return Promise.resolve({ key, kind: hit.kind, lines: hit.lines.map(l => ({ ...l })) });
      }
      const running = inFlight.get(key);
      if (running) return running;
      const p = (async (): Promise<LyricsDTO> => {
        try {
          const got = await ask(opts.fetch, t, key);
          if (!got) return { key, kind: 'none', lines: [] };
          map.delete(key);
          map.set(key, { key, at: opts.now().getTime(), kind: got.kind, lines: got.lines });
          while (map.size > LYRICS_CACHE_MAX) map.delete(map.keys().next().value!);
          save(map);
          return { key, kind: got.kind, lines: got.lines.map(l => ({ ...l })) };
        } finally {
          inFlight.delete(key);
        }
      })();
      inFlight.set(key, p);
      return p;
    },
  };
}
