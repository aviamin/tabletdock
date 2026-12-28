/**
 * The tablet's music state. The laptop's frame comes with the desk state (DeskDTO.music, null
 * when your PC is off or nothing plays), but only on a meaningful change, never every second: so the position
 * runs on while playing, from when this tablet received the frame, on its own clock (a wrong tablet clock can't
 * shift the bar). The server runs the position on while playing, so a frame (a mount, a reconnect, a push) is right as of its
 * `at`, which only tells a new delivery from the same one sent again. A play or pause that your PC accepted flips
 * `playing` at once, until the song or its playing state changes, so the button answers the tap.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { trackKey, type LyricsDTO, type MusicCommand, type MusicDTO } from '@shared';
import { api } from '../../lib/api';
import { useDesk } from '../useDesk';

/** How often the position moves on while playing. */
export const MUSIC_TICK_MS = 250;
/** The same command again within this long is a double tap: dropped, not sent. */
export const MUSIC_DUP_MS = 400;

/** Where the song is at `now`: `positionMs` as of `since` (both tablet time), run on while playing, never past the end. */
export function positionAt(m: Pick<MusicDTO, 'playing' | 'positionMs' | 'track'>, since: number, now: number): number {
  if (!m.playing) return m.positionMs;
  const p = m.positionMs + Math.max(0, now - since);
  return m.track.durationMs > 0 ? Math.min(m.track.durationMs, p) : p;
}

/**
 * Which frame this is, by content rather than object identity: every desk event (stats, sessions) replaces the
 * snapshot, music included, without the music having changed.
 */
export const frameSig = (m: MusicDTO | null): string => (m ? `${trackKey(m.track)}|${m.at}|${m.playing}` : '');
/**
 * The song and whether it plays, without the frame's `at` or position: the server runs the position on, so `at`
 * changes with every desk event. A play or pause flip lasts until this changes (your PC's own news).
 */
export const stateSig = (m: MusicDTO | null): string => (m ? `${trackKey(m.track)}|${m.playing}` : '');

/** A play or pause your PC accepted, laid over the frame `sig` until another frame arrives. */
interface Flip { sig: string; playing: boolean; positionMs: number; since: number }

export function useMusic(): { music: MusicDTO | null; positionMs: number; send(c: MusicCommand): Promise<boolean> } {
  const { desk } = useDesk();
  const frame = desk?.music ?? null;
  const frameKey = frameSig(frame);
  const sig = stateSig(frame);
  // When this tablet first saw this frame (set while rendering, so the first render already counts from it).
  const [seen, setSeen] = useState<{ sig: string; at: number }>(() => ({ sig: frameKey, at: Date.now() }));
  let received = seen.at;
  if (seen.sig !== frameKey) {
    received = Date.now();
    setSeen({ sig: frameKey, at: received });
  }
  const [flip, setFlip] = useState<Flip | null>(null);
  // The laptop's own news (another song, or play and pause changed) ends the flip for good.
  if (flip && flip.sig !== sig) setFlip(null);
  const flipped = frame !== null && flip?.sig === sig ? flip : null;
  const music = useMemo(
    () => (frame && flipped ? { ...frame, playing: flipped.playing, positionMs: flipped.positionMs } : frame),
    [frame, flipped],
  );
  const since = flipped ? flipped.since : received;

  // While playing, a re-render every tick; the position itself is read from the clock as it renders.
  const [, setTick] = useState(0);
  const playing = music?.playing === true;
  useEffect(() => {
    if (!playing) return undefined;
    const t = setInterval(() => setTick(n => n + 1), MUSIC_TICK_MS);
    return () => clearInterval(t);
  }, [playing]);
  const positionMs = music ? positionAt(music, since, Date.now()) : 0;

  const latest = useRef({ sig, music, since });
  latest.current = { sig, music, since };
  const last = useRef<{ json: string; t: number } | null>(null);
  const send = useCallback(async (c: MusicCommand) => {
    const json = JSON.stringify(c);
    const t = Date.now();
    if (last.current && last.current.json === json && t - last.current.t < MUSIC_DUP_MS) return false;
    last.current = { json, t };
    let ok: boolean;
    try {
      ok = (await api.sendMusic(c))?.ok !== false;
    } catch {
      return false; // offline (409), not allowed (422) or no answer (504): the next frame shows the truth
    }
    if (ok && (c.cmd === 'play' || c.cmd === 'pause')) {
      const { sig: s, music: m, since: from } = latest.current;
      const want = c.cmd === 'play';
      if (m && m.playing !== want) {
        const now = Date.now();
        setFlip({ sig: s, playing: want, positionMs: positionAt(m, from, now), since: now });
      }
    }
    return ok;
  }, []);

  return { music, positionMs, send };
}

/**
 * Lyrics for the song playing now, fetched once per song (its trackKey): never polled. The server caches them, and
 * answers none when LRCLIB can't be reached (not cached), so asking again on the next song is the right cadence.
 * An answer for another song (your PC moved on meanwhile) or a failed request reads as none.
 */
export function useLyrics(music: MusicDTO | null): LyricsDTO | null {
  const key = music ? trackKey(music.track) : '';
  const [got, setGot] = useState<LyricsDTO | null>(null);
  useEffect(() => {
    if (!key) return undefined;
    let live = true;
    const none: LyricsDTO = { key, kind: 'none', lines: [] };
    api.getLyrics().then(
      l => { if (live) setGot(l && l.key === key && Array.isArray(l.lines) ? l : none); },
      () => { if (live) setGot(none); },
    );
    return () => { live = false; };
  }, [key]);
  return key && got?.key === key ? got : null;
}
