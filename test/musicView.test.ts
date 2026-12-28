import { describe, expect, it } from 'vitest';
import { trackKey, type MusicDTO } from '@shared';
import { HIDE_GRACE_MS, hideKey, musicView, pausedStamp } from '../web/src/desk/music/musicView';
import { DEFAULT_MUSIC_PREFS, getPref, setPref, type MusicPrefs } from '../web/src/lib/devicePrefs';

const T0 = 1_000_000;
const TRACK = { title: 'Low Tide Static', artist: 'Harbor Lights', album: 'Signals', durationMs: 214_000, kind: 'track' as const, uri: null, art: null };
const OTHER = { ...TRACK, title: 'Paper Planets', artist: 'Mira Vale' };
const ALL = { play: true, next: true, prev: true, seek: true, shuffle: true, repeat: true, lists: true, playUri: true };
const music = (over: Partial<MusicDTO> = {}): MusicDTO => ({
  source: 'spicetify', app: 'Spotify', device: null, playing: true, positionMs: 0, at: new Date(T0).toISOString(),
  shuffle: false, repeat: 'off', track: TRACK, can: ALL, ...over,
});
const BUTTON: MusicPrefs = { ...DEFAULT_MUSIC_PREFS, hide: 'button' };
const PAUSED: MusicPrefs = { ...DEFAULT_MUSIC_PREFS, hide: 'paused' };
const KEY = trackKey(TRACK);
const HIDE = hideKey(TRACK);

describe('musicView, button mode', () => {
  it('hides the same track, playing or paused; a new track clears it', () => {
    expect(musicView(music(), BUTTON, HIDE, null, T0)).toEqual({ hidden: true, clearHidden: false });
    expect(musicView(music({ playing: false }), BUTTON, HIDE, { key: KEY, at: T0 }, T0)).toEqual({ hidden: true, clearHidden: false });
    expect(musicView(music({ track: OTHER }), BUTTON, HIDE, null, T0)).toEqual({ hidden: false, clearHidden: true });
    expect(musicView(music(), BUTTON, null, null, T0)).toEqual({ hidden: false, clearHidden: false });
  });

  it('a long pause alone never hides in button mode', () => {
    expect(musicView(music({ playing: false }), BUTTON, null, { key: KEY, at: T0 }, T0 + 60_000)).toEqual({ hidden: false, clearHidden: false });
  });
});

describe('musicView, paused mode', () => {
  it('is not hidden under 2 s paused, hidden at 2 s, shown on resume', () => {
    const paused = music({ playing: false });
    const since = { key: KEY, at: T0 };
    expect(musicView(paused, PAUSED, null, since, T0 + HIDE_GRACE_MS - 1).hidden).toBe(false);
    expect(musicView(paused, PAUSED, null, since, T0 + HIDE_GRACE_MS).hidden).toBe(true);
    expect(musicView(music(), PAUSED, null, null, T0 + 10_000).hidden).toBe(false);
    expect(HIDE_GRACE_MS).toBe(2000);
  });

  it('a track change with a paused blink never hides: the stamp is per track', () => {
    // Track A paused long ago; track B arrives paused for a blink. A's stamp doesn't count for B.
    const stale = { key: KEY, at: T0 };
    expect(musicView(music({ playing: false, track: OTHER }), PAUSED, null, stale, T0 + 10_000).hidden).toBe(false);
    // Through pausedStamp, B gets its own stamp from now.
    const b = pausedStamp(stale, music({ playing: false, track: OTHER }), T0 + 10_000);
    expect(b).toEqual({ key: trackKey(OTHER), at: T0 + 10_000 });
    expect(musicView(music({ playing: false, track: OTHER }), PAUSED, null, b, T0 + 10_500).hidden).toBe(false);
  });

  it('musicHidden is ignored in paused mode', () => {
    expect(musicView(music(), PAUSED, HIDE, null, T0)).toEqual({ hidden: false, clearHidden: false });
    expect(musicView(music({ track: OTHER }), PAUSED, HIDE, null, T0)).toEqual({ hidden: false, clearHidden: false });
  });
});

describe('hideKey: artist and title only, lowercased', () => {
  it('is artist and title joined by a NUL, lowercased', () => {
    expect(hideKey(TRACK)).toBe('harbor lights\u0000low tide static');
  });

  it('three 200-character fields: Hide works and the song stays hidden (the stored key reads back)', () => {
    const long = { ...TRACK, title: 'T'.repeat(200), artist: 'A'.repeat(200), album: 'B'.repeat(200) };
    const k = hideKey(long);
    expect(k.length).toBeLessThanOrEqual(401);
    setPref('musicHidden', k);
    expect(getPref('musicHidden')).toBe(k);
    expect(musicView(music({ track: long }), BUTTON, getPref('musicHidden'), null, T0)).toEqual({ hidden: true, clearHidden: false });
    setPref('musicHidden', null);
  });

  it('a source switch that changes album or duration stays hidden', () => {
    expect(musicView(music({ source: 'windows', track: { ...TRACK, album: '' } }), BUTTON, HIDE, null, T0)).toEqual({ hidden: true, clearHidden: false });
    expect(musicView(music({ track: { ...TRACK, album: 'Signals (Deluxe)', durationMs: 215_400 } }), BUTTON, HIDE, null, T0)).toEqual({ hidden: true, clearHidden: false });
  });

  it('a different title clears it', () => {
    expect(musicView(music({ track: { ...TRACK, title: 'Low Tide Static II' } }), BUTTON, HIDE, null, T0)).toEqual({ hidden: false, clearHidden: true });
  });

  it('a difference in case only stays hidden', () => {
    expect(musicView(music({ track: { ...TRACK, title: 'LOW TIDE STATIC', artist: 'harbor LIGHTS' } }), BUTTON, HIDE, null, T0)).toEqual({ hidden: true, clearHidden: false });
  });
});

describe('musicView with nothing playing', () => {
  it('button mode: a hidden song stays hidden while nothing plays, whatever idle says; it is not cleared', () => {
    for (const idle of ['apps', 'last', 'hide'] as const) {
      expect(musicView(null, { ...BUTTON, idle }, HIDE, null, T0)).toEqual({ hidden: true, clearHidden: false });
    }
  });

  it('button mode, nothing hidden: nothing playing is not hidden', () => {
    expect(musicView(null, { ...BUTTON, idle: 'last' }, null, null, T0)).toEqual({ hidden: false, clearHidden: false });
  });

  it('paused mode: idle Last played counts as hidden while nothing plays (apps, big); apps and hide are left alone', () => {
    expect(musicView(null, { ...PAUSED, idle: 'last' }, null, null, T0)).toEqual({ hidden: true, clearHidden: false });
    expect(musicView(null, { ...PAUSED, idle: 'apps' }, null, null, T0)).toEqual({ hidden: false, clearHidden: false });
    expect(musicView(null, { ...PAUSED, idle: 'hide' }, null, null, T0)).toEqual({ hidden: false, clearHidden: false });
  });
});

describe('pausedStamp', () => {
  it('starts when a song is paused, keeps its time while the same song stays paused, and ends on play or nothing', () => {
    const p = music({ playing: false });
    const s = pausedStamp(null, p, T0);
    expect(s).toEqual({ key: KEY, at: T0 });
    expect(pausedStamp(s, p, T0 + 5000)).toBe(s);
    expect(pausedStamp(s, music(), T0 + 5000)).toBeNull();
    expect(pausedStamp(s, null, T0 + 5000)).toBeNull();
    expect(pausedStamp(null, music(), T0)).toBeNull();
  });
});
