/** What a screen's look comes to right now: the theme by day or night, the tint, and codes for sharing a look. */
import { useEffect, useState } from 'react';
import { sanitizeDeskLayout, type DeskLayoutDTO, type WeatherDTO } from '@shared';
import { asset } from '../lib/asset';
import { BACKDROPS, FACES, getPref, setPref, type BackdropChoice, type Remix } from '../lib/devicePrefs';
import { DESIGN_INFO, DESK_DESIGNS, type ClockFace, type DeskDesign } from './designs';

const minutes = (d: Date) => d.getHours() * 60 + d.getMinutes();
/** Between sunset and sunrise, by the weather's city when it is known, else 7 PM to 7 AM. */
export function isNight(now: Date, w: WeatherDTO | null): boolean {
  const up = w?.sunrise ? minutes(new Date(w.sunrise)) : 7 * 60, down = w?.sunset ? minutes(new Date(w.sunset)) : 19 * 60, m = minutes(now);
  return up < down ? m < up || m >= down : m >= down && m < up;
}

export const isLight = (d: DeskDesign): boolean => DESIGN_INFO[d].group === 'Light' || d === 'latte';

// ---- colours

type Rgb = [number, number, number];
const toHsl = ([r, g, b]: Rgb): Rgb => {
  const [x, y, z] = [r / 255, g / 255, b / 255], hi = Math.max(x, y, z), lo = Math.min(x, y, z), d = hi - lo, l = (hi + lo) / 2;
  const h = !d ? 0 : hi === x ? ((y - z) / d + 6) % 6 : hi === y ? (z - x) / d + 2 : (x - y) / d + 4;
  return [h * 60, d ? d / (1 - Math.abs(2 * l - 1)) : 0, l];
};
/** The strongest colours in some pixels (RGBA bytes), at most three, no two alike. Grey covers give none. */
export function palette(px: ArrayLike<number>): Rgb[] {
  const bins = new Map<number, { w: number; h: number; s: number; l: number }>();
  for (let i = 0; i + 3 < px.length; i += 4) {
    const [h, s, l] = toHsl([px[i]!, px[i + 1]!, px[i + 2]!]);
    if (s < 0.18 || l < 0.12 || l > 0.93) continue;
    const k = Math.floor(h / 24), b = bins.get(k) ?? { w: 0, h: 0, s: 0, l: 0 }, w = s * (1 - Math.abs(l - 0.55));
    bins.set(k, { w: b.w + w, h: b.h + h * w, s: b.s + s * w, l: b.l + l * w });
  }
  return [...bins.values()].sort((a, b) => b.w - a.w).slice(0, 3).map(b => [b.h / b.w, b.s / b.w, b.l / b.w]);
}
/** A colour (h, s, l) made readable on a dark or a light theme. */
export const readable = ([h, s, l]: Rgb, light: boolean): string =>
  `hsl(${Math.round(h)} ${Math.round(Math.min(0.9, Math.max(0.45, s)) * 100)}% ${Math.round((light ? Math.min(0.4, l) : Math.min(0.8, Math.max(0.66, l))) * 100)}%)`;

/** The album cover's colours, or null when there is none (or it is grey). */
export function useAlbumColors(art: string | null, on: boolean): Rgb[] | null {
  const [got, setGot] = useState<{ art: string; colors: Rgb[] } | null>(null);
  useEffect(() => {
    if (!art || !on || got?.art === art) return undefined;
    let live = true;
    const img = new Image();
    img.onload = () => {
      if (!live) return;
      try {
        const c = document.createElement('canvas');
        c.width = c.height = 32;
        const g = c.getContext('2d', { willReadFrequently: true })!;
        g.drawImage(img, 0, 0, 32, 32);
        setGot({ art, colors: palette(g.getImageData(0, 0, 32, 32).data) });
      } catch { /* no canvas: the theme's own colours stay */ }
    };
    img.src = asset(`/api/desk/music/art/${art}`);
    return () => { live = false; };
  }, [art, on, got]);
  return on && art && got?.colors.length ? got.colors : null;
}

/** The style that tints a theme: the album's colours first, else the person's own accent. */
export function tintStyle(album: Rgb[] | null, remix: Remix, light: boolean): Record<string, string> | null {
  const out: Record<string, string> = {};
  if (remix.radius !== null) { out['--card-r'] = `${remix.radius}px`; }
  if (album) {
    const [a, b = a, c = b] = album as [Rgb, Rgb?, Rgb?];
    Object.assign(out, { '--tint': readable(a, light), '--accent': readable(a, light), '--graph': readable(a, light), '--graph-2': readable(b!, light), '--ring': readable(a, light) });
    [a, b!, c!].forEach(([h, s], i) => { out[`--glow-${i + 1}`] = `hsl(${Math.round(h)} ${Math.round(Math.min(0.75, s) * 100)}% ${light ? 70 : 34}%)`; });
  } else if (remix.accent) Object.assign(out, { '--tint': remix.accent, '--accent': remix.accent, '--graph': remix.accent, '--ring': remix.accent });
  return Object.keys(out).length ? out : null;
}

// ---- share codes

export interface Look { design: DeskDesign; night: DeskDesign | null; back: BackdropChoice; face: ClockFace | 'theme'; remix: Remix; layout: DeskLayoutDTO | null }
const PREFIX = 'TD1.';

export function lookCode(l: Look): string {
  const j = JSON.stringify({ d: l.design, n: l.night, b: l.back, f: l.face, a: l.remix.accent, r: l.remix.radius, l: l.layout && Object.entries(l.layout.place).map(([id, r]) => [id, r!.x, r!.y, r!.w, r!.h].map(v => (typeof v === 'number' ? Math.round(v * 100) / 100 : v))) });
  return PREFIX + btoa(j).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
/** A look from a pasted code, or null. Everything in it is checked: a code comes from someone else. */
export function readLook(code: string): Look | null {
  const m = /TD1\.([A-Za-z0-9_-]{10,6000})/.exec(code);
  if (!m) return null;
  try {
    const o = JSON.parse(atob(m[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as Record<string, unknown>;
    const design = (v: unknown) => DESK_DESIGNS.find(d => d === v) ?? null;
    const d = design(o.d);
    if (!d) return null;
    const rows = Array.isArray(o.l) ? (o.l as unknown[]).filter((r): r is [string, number, number, number, number] => Array.isArray(r) && typeof r[0] === 'string') : null;
    return {
      design: d, night: design(o.n), back: BACKDROPS.find(b => b === o.b) ?? 'theme', face: FACES.find(f => f === o.f) ?? 'theme',
      remix: { accent: typeof o.a === 'string' && /^#[0-9a-f]{6}$/i.test(o.a) ? o.a : null, radius: typeof o.r === 'number' && o.r >= 0 && o.r <= 40 ? o.r : null },
      layout: rows ? sanitizeDeskLayout({ v: 1, panels: rows.map(r => r[0]), place: Object.fromEntries(rows.map(([id, x, y, w, h]) => [id, { x, y, w, h }])) }) : null,
    };
  } catch { return null; }
}
export const currentLook = (layout: DeskLayoutDTO | null): Look => ({ design: getPref('deskDesign'), night: getPref('nightDesign'), back: getPref('backdrop'), face: getPref('clockFace'), remix: getPref('remix'), layout });
export function applyLook(l: Look): void {
  setPref('deskDesign', l.design); setPref('nightDesign', l.night); setPref('backdrop', l.back); setPref('clockFace', l.face); setPref('remix', l.remix);
}
