/**
 * Hide music: the one pure rule for whether music is hidden on this device's Desk. Desk, the
 * music panel and the auto-open effect all read its answer. The hide is per device: the server keeps sending music.
 *
 * - `button`: hidden while `musicHidden` (set by the panel's Hide button) equals the current song's hideKey, its
 *   artist and title. Pause and play of that song stay hidden; a different song asks Desk to clear `musicHidden`
 *   (`clearHidden`). While nothing plays, a set `musicHidden` stays hidden too, whatever `idle` says, so the song
 *   never comes back as Last played once Spotify closes; only Show or a different song clears it.
 * - `paused`: hidden while a song is loaded but not playing, once it has been paused for HIDE_GRACE_MS, so a
 *   track change that blinks "paused" never flickers the panel. `musicHidden` is ignored. While nothing plays, idle
 *   Last played counts as hidden: in paused mode a song only shows while it plays. Idle apps and hide apply as set.
 *
 * Otherwise nothing playing is not "hidden": the panel's own idle choice applies then.
 */
import { MUSIC_TEXT_MAX, trackKey, type MusicDTO, type MusicTrack } from '@shared';
import type { MusicPrefs } from '../../lib/devicePrefs';

/**
 * The key a button hide is kept under: the song's artist and title only, each lowercased and capped at
 * MUSIC_TEXT_MAX, joined by a NUL. Album and duration are left out, so a source switch mid-song (Spicetify to the
 * Windows fallback) that changes them keeps the song hidden; the cost is that two songs with the same artist and
 * title (a remaster) hide together, and Show fixes that.
 */
export function hideKey(t: Pick<MusicTrack, 'artist' | 'title'>): string {
  return `${t.artist.toLowerCase().slice(0, MUSIC_TEXT_MAX)}\u0000${t.title.toLowerCase().slice(0, MUSIC_TEXT_MAX)}`;
}

/** In paused mode, how long a song must stay paused before music hides. */
export const HIDE_GRACE_MS = 2000;

/** When the song `key` was first seen paused (this tablet's clock). Kept per track, so another song's pause never counts. */
export interface PausedStamp { key: string; at: number }

export interface MusicView {
  /** Desk draws the music cell as the apps: no player, no lyrics, no auto-open. */
  hidden: boolean;
  /** `musicHidden` belongs to another song: Desk sets it back to null. */
  clearHidden: boolean;
}

/**
 * Whether music is hidden at `now`, for this device's prefs (`hide`, and `idle` for nothing playing), its
 * `musicHidden` (hiddenKey, a hideKey) and the paused stamp (kept per trackKey).
 */
export function musicView(
  music: MusicDTO | null, prefs: Pick<MusicPrefs, 'hide' | 'idle'>, hiddenKey: string | null, pausedSince: PausedStamp | null, now: number,
): MusicView {
  if (prefs.hide === 'paused') {
    if (!music) return { hidden: prefs.idle === 'last', clearHidden: false };
    const key = trackKey(music.track);
    const hidden = !music.playing && pausedSince !== null && pausedSince.key === key && now - pausedSince.at >= HIDE_GRACE_MS;
    return { hidden, clearHidden: false };
  }
  if (hiddenKey === null) return { hidden: false, clearHidden: false };
  if (!music) return { hidden: true, clearHidden: false };
  return hiddenKey === hideKey(music.track) ? { hidden: true, clearHidden: false } : { hidden: false, clearHidden: true };
}

/**
 * The next paused stamp: null while playing or with nothing loaded; the same stamp while the same song stays paused;
 * a new one from `now` when a song is first seen paused (a new song included).
 */
export function pausedStamp(prev: PausedStamp | null, music: MusicDTO | null, now: number): PausedStamp | null {
  if (!music || music.playing) return null;
  const key = trackKey(music.track);
  return prev?.key === key ? prev : { key, at: now };
}
