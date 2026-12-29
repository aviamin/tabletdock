import { test, expect } from 'vitest';
import {
  DESK_COLS, DESK_CORE, DESK_DEFAULT_PLACE, DESK_PANELS, DESK_ROWS, defaultDeskLayout, packDesk, sanitizeDeskLayout, type DeskPanelId, type Rect,
} from '@shared';

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Every placed rect is inside the grid, no two overlap, and exactly the listed panels are placed. */
function valid(l: ReturnType<typeof sanitizeDeskLayout>) {
  const ids = Object.keys(l.place) as DeskPanelId[];
  expect(ids.sort()).toEqual([...l.panels].sort());
  for (const id of ids) {
    const r = l.place[id]!;
    expect(r.w, id).toBeGreaterThanOrEqual(1);
    expect(r.h, id).toBeGreaterThanOrEqual(1);
    expect(r.x, id).toBeGreaterThanOrEqual(0);
    expect(r.y, id).toBeGreaterThanOrEqual(0);
    expect(r.x + r.w, id).toBeLessThanOrEqual(DESK_COLS);
    expect(r.y + r.h, id).toBeLessThanOrEqual(DESK_ROWS);
  }
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      expect(overlaps(l.place[ids[i]]!, l.place[ids[j]]!), `${ids[i]} and ${ids[j]}`).toBe(false);
    }
  }
}

test('desk: the catalog and the default', () => {
  expect(DESK_CORE).toEqual(['clock', 'stats', 'usage', 'weather', 'sessions', 'today', 'music', 'apps']);
  expect(DESK_PANELS.slice(0, 8)).toEqual([...DESK_CORE]); // saved layouts name these
  expect(new Set(DESK_PANELS).size).toBe(26);
  expect(DESK_COLS).toBe(12);
  const d = defaultDeskLayout();
  valid(d);
  const core = (ids: readonly DeskPanelId[]) => Object.fromEntries(ids.map(id => [id, DESK_DEFAULT_PLACE[id]]));
  valid({ v: 1, panels: [...DESK_CORE], place: core(DESK_CORE) });
  for (const id of DESK_PANELS) valid(sanitizeDeskLayout({ panels: ['clock', id] }));
  // A fresh copy each time.
  d.place.clock!.x = 5;
  expect(defaultDeskLayout().place.clock!.x).toBe(0);
});

test('desk: garbage gives the default; it never throws', () => {
  for (const raw of [null, undefined, 42, 'x', [], true, { v: 2 }]) expect(sanitizeDeskLayout(raw)).toEqual(defaultDeskLayout());
  const hostile = new Proxy({}, { get() { throw new Error('boom'); }, ownKeys() { throw new Error('boom'); } });
  expect(sanitizeDeskLayout(hostile)).toEqual(defaultDeskLayout());
  valid(sanitizeDeskLayout({ panels: hostile, place: hostile }));
});

test('desk: a missing clock comes back; unknown and duplicate ids are dropped', () => {
  const l = sanitizeDeskLayout({ panels: ['stats', 'bogus', 'stats', 7, 'apps', 'constructor'] });
  expect(l.panels).toEqual(['clock', 'stats', 'apps']);
  valid(l);
  // An empty list is the clock alone, not the defaults: every other panel can be switched off.
  const only = sanitizeDeskLayout({ panels: [] });
  expect(only.panels).toEqual(['clock']);
  expect(only.place).toEqual({ clock: DESK_DEFAULT_PLACE.clock });
  // Unknown ids in place are dropped, and so are rects of panels not shown.
  const l2 = sanitizeDeskLayout({ panels: ['clock'], place: { bogus: { x: 0, y: 0, w: 1, h: 1 }, apps: { x: 0, y: 6, w: 12, h: 2 } } });
  expect(Object.keys(l2.place)).toEqual(['clock']);
});

test('desk: a panel with no rect takes its default spot when free', () => {
  const l = sanitizeDeskLayout({ panels: [...DESK_CORE] });
  expect(l.place).toEqual(Object.fromEntries(DESK_CORE.map(id => [id, DESK_DEFAULT_PLACE[id]])));
  expect(sanitizeDeskLayout({ place: {} }).panels).toEqual([...DESK_CORE]); // no list: the first eight, not all 26
  const two = sanitizeDeskLayout({ panels: ['clock', 'apps'] });
  expect(two.place).toEqual({ clock: DESK_DEFAULT_PLACE.clock, apps: DESK_DEFAULT_PLACE.apps });
});

test('desk: out-of-grid rects are clamped into the grid', () => {
  const l = sanitizeDeskLayout({
    panels: ['clock', 'stats', 'apps', 'today'],
    place: {
      clock: { x: -3, y: -1, w: 40, h: 2 }, // too wide and off the top left
      stats: { x: 11, y: 7, w: 3, h: 3 }, // past the bottom right corner
      apps: { x: 0, y: 4, w: 0.2, h: -1 }, // below one cell
      today: { x: 0, y: 2, w: 'wide', h: 2 }, // not a rect: re-packed
    },
  });
  expect(l.place.clock).toEqual({ x: 0, y: 0, w: DESK_COLS, h: 2 });
  expect(l.place.stats).toEqual({ x: DESK_COLS - 3, y: DESK_ROWS - 3, w: 3, h: 3 });
  expect(l.place.apps).toEqual({ x: 0, y: 4, w: 1, h: 1 });
  expect(l.place.today).toBeDefined();
  valid(l);
  for (const bad of [NaN, Infinity, null, '1']) {
    const r = sanitizeDeskLayout({ panels: ['clock'], place: { clock: { x: bad, y: 0, w: 4, h: 2 } } });
    expect(r.place.clock).toEqual(DESK_DEFAULT_PLACE.clock);
  }
});

test('desk: overlaps are resolved by re-packing the later panel', () => {
  const l = sanitizeDeskLayout({
    panels: ['clock', 'stats', 'sessions'],
    place: { clock: { x: 0, y: 0, w: 6, h: 4 }, stats: { x: 2, y: 2, w: 4, h: 2 }, sessions: { x: 6, y: 0, w: 6, h: 4 } },
  });
  expect(l.place.clock).toEqual({ x: 0, y: 0, w: 6, h: 4 }); // the earlier panel keeps its spot
  expect(l.place.sessions).toEqual({ x: 6, y: 0, w: 6, h: 4 });
  expect(l.place.stats).toMatchObject({ w: 4, h: 2 }); // re-packed at its own size
  valid(l);
});

test('desk: a full grid shrinks the re-packed panel, and with no room at all falls back to the default spots', () => {
  // The clock fills all but one cell: stats shrinks into it.
  const tight = sanitizeDeskLayout({
    panels: ['clock', 'stats'],
    place: { clock: { x: 0, y: 0, w: 12, h: DESK_ROWS - 1 }, stats: { x: 0, y: 0, w: 4, h: 2 } },
  });
  expect(tight.place.clock).toEqual({ x: 0, y: 0, w: 12, h: DESK_ROWS - 1 });
  expect(tight.place.stats).toEqual({ x: 0, y: DESK_ROWS - 1, w: 4, h: 1 });
  valid(tight);
  // The clock fills everything: stats can't fit, so every panel goes to its default spot.
  const full = sanitizeDeskLayout({
    panels: ['clock', 'stats'],
    place: { clock: { x: 0, y: 0, w: 12, h: DESK_ROWS }, stats: { x: 0, y: 0, w: 4, h: 2 } },
  });
  expect(full.place).toEqual({ clock: DESK_DEFAULT_PLACE.clock, stats: DESK_DEFAULT_PLACE.stats });
});

test('desk: sanitizing is stable (a sanitized layout comes back unchanged)', () => {
  const once = sanitizeDeskLayout({
    panels: ['today', 'clock', 'apps'],
    place: { today: { x: 0, y: 0, w: 5.5, h: 3.25 }, clock: { x: 1, y: 1, w: 4, h: 2 }, apps: { x: 6, y: 6, w: 6, h: 2 } },
  });
  expect(once.panels).toEqual(['today', 'clock', 'apps']); // order is kept: the clock need not be first
  expect(sanitizeDeskLayout(once)).toEqual(once);
  expect(sanitizeDeskLayout(JSON.parse(JSON.stringify(once)))).toEqual(once);
});

test('desk: packDesk puts the first panel first, and is null when there is no room', () => {
  const place = { clock: { x: 0, y: 0, w: 6, h: 2 }, stats: { x: 4, y: 0, w: 4, h: 2 } };
  // stats wins: the clock moves out of its way, at its own size.
  const p = packDesk(['clock', 'stats'], place, 'stats')!;
  expect(p.stats).toEqual({ x: 4, y: 0, w: 4, h: 2 });
  expect(p.clock).toMatchObject({ w: 6, h: 2 });
  expect(overlaps(p.clock!, p.stats!)).toBe(false);
  expect(Object.keys(p)).toEqual(['clock', 'stats']); // panel order, not packing order
  expect(packDesk(['clock', 'stats'], { clock: { x: 0, y: 0, w: 12, h: DESK_ROWS } }, 'clock')).toBeNull();
});

test('desk: more panels than a page can hold keeps the clock and as many as fit', () => {
  const l = sanitizeDeskLayout({ panels: [...DESK_PANELS] });
  valid(l);
  expect(l.panels).toContain('clock');
  expect(l.panels).toEqual([...DESK_CORE]); // the first eight fill the page
  const big = sanitizeDeskLayout({ panels: [...DESK_PANELS], place: Object.fromEntries(DESK_PANELS.map(id => [id, { x: 0, y: 0, w: 12, h: 8 }])) });
  valid(big);
  expect(sanitizeDeskLayout(l)).toEqual(l);
});
