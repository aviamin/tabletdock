import { expect, test } from 'vitest';
import {
  DESK_COLS, DESK_CORE, DESK_DEFAULT_PLACE, DESK_PAGE_PRESETS, DESK_PAGES_MAX, DESK_PANELS, DESK_PRESET_NAMES, DESK_PRESETS, DESK_ROWS, defaultDeskLayout, deskArrangementOf, deskPreset,
  sanitizeDeskLayout, type DeskLayoutDTO, type Rect,
} from '@shared';

const overlap = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

test('every preset stays in the grid, never overlaps, fills 12 x 8 and is already sanitized', () => {
  for (const name of DESK_PRESET_NAMES) {
    const l = deskPreset(name);
    expect(l.panels).toContain('clock');
    const rects = l.panels.map(id => l.place[id]!);
    let area = 0;
    for (const r of rects) {
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.y).toBeGreaterThanOrEqual(0);
      expect(r.x + r.w).toBeLessThanOrEqual(DESK_COLS);
      expect(r.y + r.h).toBeLessThanOrEqual(DESK_ROWS);
      area += r.w * r.h;
    }
    for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) expect(overlap(rects[i], rects[j]), `${name} ${i} ${j}`).toBe(false);
    expect(area, name).toBe(DESK_COLS * DESK_ROWS);
    expect(sanitizeDeskLayout(l), name).toEqual(l); // already valid: sanitizing changes nothing
  }
  expect(DESK_PRESETS.beside.music).toEqual({ x: 7, y: 0, w: 5, h: 4 });
});

test('the new presets show these panels', () => {
  expect(DESK_PRESET_NAMES).toEqual(['everyday', 'bottom', 'beside', 'command', 'focus', 'overview', 'glance', 'monitor', 'controls', 'study', 'planner', 'maker', 'morning', 'recap', 'frame']);
  expect(DESK_PAGE_PRESETS).toHaveLength(DESK_PAGES_MAX);
  // Every panel is in at least one ready-made layout, so it can be found without editing.
  for (const id of DESK_PANELS) expect(DESK_PRESET_NAMES.some(n => deskPreset(n).panels.includes(id)), id).toBe(true);
  expect(deskPreset('focus').panels).toEqual(['clock', 'weather', 'today', 'music', 'apps']);
  expect(deskPreset('glance').panels).toEqual(['clock', 'weather', 'sessions', 'today', 'music']);
  expect(deskPreset('command').panels).toEqual([...DESK_CORE]);
  expect(deskPreset('overview').panels).toEqual([...DESK_CORE]);
});

test('exact rects', () => {
  expect(DESK_PRESETS.glance.clock).toEqual({ x: 0, y: 0, w: 12, h: 4 });
  expect(DESK_PRESETS.command.sessions).toEqual({ x: 4, y: 0, w: 5, h: 4 });
});

test('deskArrangementOf names a preset and says mine otherwise', () => {
  for (const n of DESK_PRESET_NAMES) expect(deskArrangementOf(deskPreset(n))).toBe(n);
  expect(deskArrangementOf(defaultDeskLayout())).toBe('everyday');
  const moved = deskPreset('bottom');
  moved.place.apps = { ...moved.place.apps!, x: 1, w: 11 };
  expect(deskArrangementOf(moved)).toBe('mine');
  const extra = deskPreset('focus');
  extra.panels.push('stats');
  extra.place.stats = { x: 0, y: 0, w: 1, h: 1 };
  expect(deskArrangementOf(extra)).toBe('mine');
});

test('a layout saved earlier loads unchanged', () => {
  const noMusic = defaultDeskLayout();
  noMusic.panels = noMusic.panels.filter(p => p !== 'music');
  delete noMusic.place.music;
  const copy = JSON.parse(JSON.stringify(noMusic));
  expect(sanitizeDeskLayout(copy)).toEqual(noMusic);
  expect(deskArrangementOf(noMusic)).toBe('mine');
  const beside = deskPreset('beside');
  expect(sanitizeDeskLayout(JSON.parse(JSON.stringify(beside)))).toEqual(beside);
  expect(deskArrangementOf(beside)).toBe('beside');
});

test('the default is Everyday, with no coding panels', () => {
  expect(defaultDeskLayout()).toEqual(deskPreset('everyday'));
  expect(defaultDeskLayout().panels).not.toContain('sessions');
  expect(defaultDeskLayout().panels).not.toContain('usage');
  expect(DESK_DEFAULT_PLACE).toMatchObject(DESK_PRESETS.bottom);
  expect(DESK_PRESETS.bottom.music).toEqual({ x: 0, y: 4, w: 12, h: 3 });
  expect(deskPreset('bottom').place.clock).not.toBe(deskPreset('bottom').place.clock); // fresh copies
});

test('a saved layout without music loads unchanged', () => {
  const old: DeskLayoutDTO = {
    v: 1, panels: ['clock', 'stats', 'usage', 'weather', 'sessions', 'today', 'apps'],
    place: {
      clock: { x: 0, y: 0, w: 7, h: 2 }, weather: { x: 0, y: 2, w: 3, h: 2 }, stats: { x: 3, y: 2, w: 4, h: 2 },
      usage: { x: 0, y: 4, w: 7, h: 2 }, sessions: { x: 7, y: 0, w: 5, h: 4 },
      today: { x: 7, y: 4, w: 5, h: 2 }, apps: { x: 0, y: 6, w: 12, h: 2 },
    },
  };
  const l = sanitizeDeskLayout(JSON.parse(JSON.stringify(old)));
  expect(l).toEqual(old);
  expect(l.panels).not.toContain('music');
  expect(l.place.music).toBeUndefined();
});
