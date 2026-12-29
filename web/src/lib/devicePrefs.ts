/** Per-device preferences in localStorage (keys `tabletdock.<name>`). Every access is guarded; any failure gives the default. */

import { useCallback, useRef, useSyncExternalStore } from 'react';
import { DESK_PAGES_MAX, GRAPHS, HHMM, MUSIC_TEXT_MAX, type GraphId } from '@shared';
import { DESK_DESIGNS, type BackdropName, type ClockFace, type DeskDesign } from '../desk/designs';

export interface DevicePrefs {
  /** This screen's theme. */
  deskDesign: DeskDesign;
  /** A second theme from sunset to sunrise (7 PM to 7 AM when the weather isn't known). null: the same all day. */
  nightDesign: DeskDesign | null;
  /** The accent, backdrop and graphs take their colours from the album cover while music plays. */
  albumColors: boolean;
  /** What moves behind the panels: the theme's own, nothing, the real weather, your photos, or one picked. */
  backdrop: BackdropChoice;
  clockFace: ClockFace | 'theme';
  /** Your own touches on top of a theme. */
  remix: Remix;
  /** Moving backdrops and spinning records. */
  motion: boolean;
  graphs: GraphId[];
  pages: PagesPrefs;
  /** Photos fill the screen after this many minutes without a touch. 0: never. */
  photosAfter: 0 | 2 | 10 | 30;
  /** Banners when the PC runs hot or low on something. */
  alerts: boolean;
  /** A short sound when a Claude Code session needs approval or finishes. */
  deskPing: boolean;
  /** The screen is black in these hours (local, may pass midnight). null: never. */
  deskScreenOff: DeskScreenOff | null;
  /** The screen is dimmed in these hours. null: never. */
  deskDim: DeskScreenOff | null;
  /** 17:30 instead of 5:30. */
  clock24: boolean;
  tempUnit: 'f' | 'c';
  /** This screen's Music screen and music panel settings. */
  music: MusicPrefs;
  /** The hideKey (music/musicView.ts) of the song that was playing when Hide was tapped here, or null. */
  musicHidden: string | null;
}

export type BackdropChoice = 'theme' | 'weather' | 'photos' | BackdropName;
export const BACKDROPS: readonly BackdropChoice[] = ['theme', 'none', 'weather', 'photos', 'glow', 'stars', 'synth', 'rain', 'radar', 'orbit'];
export const FACES: readonly (ClockFace | 'theme')[] = ['theme', 'digits', 'analog', 'flip', 'ring', 'words', 'binary'];
/** An accent colour (#rrggbb) and a corner radius in px; null leaves the theme's own. */
export interface Remix { accent: string | null; radius: number | null }
/** How many pages, how often they turn by themselves (seconds, 0: never), and the apps that bring each page up. */
export interface PagesPrefs { n: number; turn: 0 | 15 | 60 | 300; apps: string[] }

export interface DeskScreenOff { from: string; to: string }

/**
 * Music on Desk, per device. The Music screen: its style (big lyrics, or controls and info), lyrics on it,
 * the song list shown when lyrics are off or none (`side`), the shuffle and repeat buttons, the queue tab, opening
 * by itself when music starts, and going back to Desk after this many minutes paused (0: never). On Desk: what the
 * music panel shows when nothing plays, and its lyrics. `hide`: how music is hidden on this
 * device's Desk, by the quick Hide button (`button`) or whenever a song is paused (`paused`).
 */
export interface MusicPrefs {
  style: 'lyrics' | 'info';
  lyrics: boolean;
  side: 'off' | 'recent' | 'next';
  shufRep: boolean;
  queueTab: boolean;
  autoOpen: boolean;
  backAfterMin: 0 | 1 | 5;
  idle: 'apps' | 'last' | 'hide';
  deskLyrics: 'off' | 'one' | 'two' | 'scroll';
  hide: 'button' | 'paused';
}

export const DEFAULT_MUSIC_PREFS: Readonly<MusicPrefs> = {
  style: 'lyrics', lyrics: true, side: 'recent', shufRep: true, queueTab: true, autoOpen: false, backAfterMin: 5, idle: 'apps', deskLyrics: 'scroll', hide: 'button',
};

const MUSIC_CHOICES: { [K in keyof MusicPrefs]: readonly MusicPrefs[K][] } = {
  style: ['lyrics', 'info'], lyrics: [true, false], side: ['off', 'recent', 'next'], shufRep: [true, false],
  queueTab: [true, false], autoOpen: [true, false], backAfterMin: [0, 1, 5], idle: ['apps', 'last', 'hide'],
  deskLyrics: ['off', 'one', 'two', 'scroll'], hide: ['button', 'paused'],
};

/** Each field on its own: a bad or missing one takes its default, and the rest are kept. */
function normaliseMusic(v: unknown): MusicPrefs | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  const out = { ...DEFAULT_MUSIC_PREFS } as Record<keyof MusicPrefs, unknown>;
  for (const k of Object.keys(MUSIC_CHOICES) as (keyof MusicPrefs)[]) {
    if ((MUSIC_CHOICES[k] as readonly unknown[]).includes(o[k])) out[k] = o[k];
  }
  return out as unknown as MusicPrefs;
}

/** Fahrenheit and a 12-hour clock where people use them, by the browser's language. */
const US = /^en-(US|LR|KY|BS|BZ|PW)$/i.test(globalThis.navigator?.language ?? 'en-US');
export const DEFAULT_PREFS: Readonly<DevicePrefs> = {
  deskDesign: 'studio', nightDesign: null, albumColors: false, backdrop: 'theme', clockFace: 'theme', remix: { accent: null, radius: null }, motion: true,
  graphs: ['cpu', 'mem', 'gpu', 'net'], pages: { n: 3, turn: 0, apps: [] }, photosAfter: 0, alerts: true, deskPing: false, deskScreenOff: null, deskDim: null, clock24: !/^(en-(US|CA|AU|NZ|IN|PH)|hi|ko)/i.test(globalThis.navigator?.language ?? 'en-US'),
  tempUnit: US ? 'f' : 'c', music: DEFAULT_MUSIC_PREFS, musicHidden: null,
};

const PREFIX = 'tabletdock.';
/** The longest `musicHidden` kept (a hideKey: artist, a NUL, title, each at most MUSIC_TEXT_MAX); anything longer reads as null. */
const MUSIC_HIDDEN_MAX = 2 * MUSIC_TEXT_MAX + 1;

const bool = (v: unknown) => (typeof v === 'boolean' ? v : undefined);
const hours = (v: unknown): DeskScreenOff | null | undefined => {
  if (v === null) return null;
  if (!v || typeof v !== 'object') return undefined;
  const { from, to } = v as Record<string, unknown>;
  return typeof from === 'string' && typeof to === 'string' && HHMM.test(from) && HHMM.test(to) ? { from, to } : undefined;
};

const design = (v: unknown) => (typeof v === 'string' && (DESK_DESIGNS as readonly string[]).includes(v) ? (v as DeskDesign) : undefined);
const oneOf = <T,>(list: readonly T[]) => (v: unknown): T | undefined => ((list as readonly unknown[]).includes(v) ? v as T : undefined);

/** Each pref's validator: returns the value to use (normalised), or undefined to fall back to the default. */
const NORMALISE: { [K in keyof DevicePrefs]: (v: unknown) => DevicePrefs[K] | undefined } = {
  deskDesign: design, nightDesign: v => (v === null ? null : design(v)), albumColors: bool, motion: bool, alerts: bool,
  backdrop: oneOf(BACKDROPS), clockFace: oneOf(FACES), photosAfter: oneOf([0, 2, 10, 30] as const),
  remix: (v) => {
    if (!v || typeof v !== 'object') return undefined;
    const { accent, radius } = v as Record<string, unknown>;
    return { accent: typeof accent === 'string' && /^#[0-9a-f]{6}$/i.test(accent) ? accent : null, radius: typeof radius === 'number' && radius >= 0 && radius <= 40 ? Math.round(radius) : null };
  },
  graphs: v => (Array.isArray(v) ? GRAPHS.filter(g => v.includes(g)) : undefined),
  pages: (v) => {
    if (!v || typeof v !== 'object') return undefined;
    const { n, turn, apps } = v as Record<string, unknown>;
    return {
      n: typeof n === 'number' && Number.isInteger(n) ? Math.min(DESK_PAGES_MAX, Math.max(1, n)) : 3, turn: oneOf([0, 15, 60, 300] as const)(turn) ?? 0,
      apps: Array.isArray(apps) ? Array.from({ length: Math.min(apps.length, DESK_PAGES_MAX) }, (_, i) => (typeof apps[i] === 'string' ? (apps[i] as string).slice(0, 200) : '')) : [],
    };
  },
  deskPing: bool, clock24: bool, deskScreenOff: hours, deskDim: hours,
  tempUnit: v => (v === 'f' || v === 'c' ? v : undefined),
  music: normaliseMusic,
  musicHidden: v => (v === null || (typeof v === 'string' && v.length <= MUSIC_HIDDEN_MAX) ? v : undefined),
};

export function getPref<K extends keyof DevicePrefs>(k: K): DevicePrefs[K] {
  try {
    if (k in memory) return memory[k] as DevicePrefs[K];
    const raw = localStorage.getItem(PREFIX + k);
    if (raw === null) return DEFAULT_PREFS[k];
    const v: unknown = JSON.parse(raw);
    return NORMALISE[k](v) ?? DEFAULT_PREFS[k];
  } catch {
    return DEFAULT_PREFS[k];
  }
}

const listeners = new Set<(k: keyof DevicePrefs) => void>();
/** In-memory copy for when localStorage throws: the change still shows for this page's life. */
const memory: Partial<DevicePrefs> = {};

export function setPref<K extends keyof DevicePrefs>(k: K, v: DevicePrefs[K]): void {
  try {
    localStorage.setItem(PREFIX + k, JSON.stringify(v));
    delete memory[k];
  } catch {
    // Private mode or quota: the pref won't persist, but this page still sees it.
    memory[k] = v;
  }
  for (const cb of [...listeners]) cb(k);
}

/** Called with the pref's name after every setPref, from anywhere in the app. Returns an unsubscribe. */
export function onPrefChange(cb: (k: keyof DevicePrefs) => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

/**
 * A pref as React state: re-renders on every setPref of that key (one source of truth across the app). An object
 * pref (`keys`) parses to a new object on every read, so the snapshot is cached by its JSON: the same value gives
 * the same object, as useSyncExternalStore needs.
 */
export function usePref<K extends keyof DevicePrefs>(k: K): DevicePrefs[K] {
  const subscribe = useCallback((cb: () => void) => onPrefChange(changed => { if (changed === k) cb(); }), [k]);
  const snap = useRef<{ json: string; value: DevicePrefs[K] } | null>(null);
  const get = useCallback(() => {
    const v = getPref(k);
    if (typeof v !== 'object' || v === null) return v;
    const json = JSON.stringify(v);
    if (snap.current?.json !== json) snap.current = { json, value: v };
    return snap.current.value;
  }, [k]);
  return useSyncExternalStore(subscribe, get);
}
