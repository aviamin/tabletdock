/**
 * The layout model: pure functions over a DeskLayoutDTO, no DOM. Rects are in grid units: x and w in columns, y and h in
 * rows. The grid always fits the box it is drawn in, so the desk never scrolls.
 */
import {
  clampDeskRect, defaultDeskLayout, DESK_COLS, DESK_ROWS, packDesk, sanitizeDeskLayout,
} from '@shared';
import type { DeskLayoutDTO, DeskPanelId, DeskPlacement, Rect } from '@shared';
import { fromPx, GAP, toPx } from '../grid/model';
import { snapBox, type Box, type Guide } from '../grid/snap';

/** A column's width and a row's height in pixels. */
export interface DeskMetrics { cw: number; rh: number }

/** Sizes the grid to fill a width x height box exactly: 12 columns and every row, with GAP between. */
export function deskMetrics(width: number, height: number): DeskMetrics {
  return {
    cw: Math.max(0, (width - (DESK_COLS - 1) * GAP) / DESK_COLS),
    rh: Math.max(0, (height - (DESK_ROWS - 1) * GAP) / DESK_ROWS),
  };
}

/** Every shown panel's rect, in panel order. A sanitized layout comes back as is; a gap is packed. */
export function placements(l: DeskLayoutDTO): DeskPlacement {
  return packDesk(l.panels, l.place) ?? sanitizeDeskLayout(l).place;
}

/** Shows these panels (the clock always): placed ones keep their rects, new ones are packed into free space. */
export function withPanels(l: DeskLayoutDTO, panels: DeskPanelId[]): DeskLayoutDTO {
  return sanitizeDeskLayout({ v: 1, panels, place: l.place });
}

/**
 * Puts one panel at a rect (clamped into the grid). It keeps that spot; any panel in its way is re-packed. When
 * the others can't all fit, the edit is refused and the same layout object comes back.
 */
export function withRect(l: DeskLayoutDTO, id: DeskPanelId, r: Rect): DeskLayoutDTO {
  const rect = clampDeskRect(r);
  if (!rect || !l.panels.includes(id)) return l;
  const place = packDesk(l.panels, { ...placements(l), [id]: rect }, id);
  return place ? { ...l, panels: [...l.panels], place } : l;
}

export interface Snapped { layout: DeskLayoutDTO; guides: Guide[] }

function snapped(l: DeskLayoutDTO, id: DeskPanelId, box: Box, m: DeskMetrics, resize: boolean, free: boolean): Snapped {
  const place = placements(l);
  const others = l.panels.filter(p => p !== id && place[p]).map(p => toPx(place[p]!, m));
  const boardW = DESK_COLS * m.cw + (DESK_COLS - 1) * GAP;
  const s = snapBox(box, others, { resize, free, grid: { cw: m.cw, rh: m.rh }, boardW });
  return { layout: withRect(l, id, fromPx(s.box, m)), guides: s.guides };
}

/** A dragged panel's box (in pixels) snapped (edges, gaps, centres, else the grid); `free` skips snapping. */
export function snapMove(l: DeskLayoutDTO, id: DeskPanelId, box: Box, m: DeskMetrics, free = false): Snapped {
  return snapped(l, id, box, m, false, free);
}

/** A panel resized from its corner: the same snapping, on its right and bottom edges. */
export function snapResize(l: DeskLayoutDTO, id: DeskPanelId, box: Box, m: DeskMetrics, free = false): Snapped {
  return snapped(l, id, box, m, true, free);
}

/** The default layout (the Everyday preset), fresh. */
export function resetDeskLayout(): DeskLayoutDTO {
  return defaultDeskLayout();
}

/**
 * What Desk draws while nothing plays. With `idle: 'apps'` the dock's apps show as big tiles inside the music
 * panel, so the apps panel is not drawn; if its rect sits directly under music (same x and width), music grows over
 * it, otherwise that cell stays empty. With `idle: 'hide'` the music panel is not drawn. The saved layout is never
 * changed: edit mode and playing music use it as it is.
 */
export function idleLayout(l: DeskLayoutDTO, idle: 'apps' | 'last' | 'hide'): DeskLayoutDTO {
  if (!l.panels.includes('music') || idle === 'last') return l;
  if (idle === 'hide') return { ...l, panels: l.panels.filter(p => p !== 'music') };
  const place = placements(l);
  const music = place.music, apps = place.apps;
  const panels = l.panels.filter(p => p !== 'apps');
  const grown = music && apps && l.panels.includes('apps') && apps.x === music.x && apps.w === music.w && apps.y === music.y + music.h
    ? { ...music, h: music.h + apps.h } : music;
  return { ...l, panels, place: { ...place, ...(grown ? { music: grown } : {}) } };
}
