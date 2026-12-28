import type { Rect } from '@shared';

/** The gap between panels, and how close an edge must be to snap (px). */
export const GAP = 14;
export const SNAP = 8;
export interface Metrics { cw: number; rh: number }
export interface Px { l: number; t: number; w: number; h: number }

export const toPx = (r: Rect, m: Metrics): Px => ({
  l: r.x * (m.cw + GAP), t: r.y * (m.rh + GAP), w: r.w * m.cw + (r.w - 1) * GAP, h: r.h * m.rh + (r.h - 1) * GAP,
});

export const fromPx = (px: Px, m: Metrics): Rect => ({
  x: px.l / (m.cw + GAP), y: px.t / (m.rh + GAP), w: (px.w + GAP) / (m.cw + GAP), h: (px.h + GAP) / (m.rh + GAP),
});
