import { describe, expect, it } from 'vitest';
import { DESK_COLS, DESK_DEFAULT_PLACE, deskPreset, DESK_ROWS, defaultDeskLayout, type DeskLayoutDTO, type Rect } from '@shared';
import { GAP, toPx } from '../web/src/grid/model';
import { deskMetrics, placements, resetDeskLayout, snapMove, snapResize, withPanels, withRect } from '../web/src/desk/layout';

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w - 1e-6 && b.x < a.x + a.w - 1e-6 && a.y < b.y + b.h - 1e-6 && b.y < a.y + a.h - 1e-6;
const noOverlaps = (l: DeskLayoutDTO) => {
  const ids = l.panels;
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
    expect(overlaps(l.place[ids[i]]!, l.place[ids[j]]!), `${ids[i]} and ${ids[j]}`).toBe(false);
  }
};
const close = (a: Rect | undefined, b: Rect) => {
  expect(a).toBeDefined();
  for (const k of ['x', 'y', 'w', 'h'] as const) expect(a![k], k).toBeCloseTo(b[k], 6);
};

describe('desk metrics', () => {
  it('fit the whole grid into the box: 12 columns and every row, gaps between', () => {
    const m = deskMetrics(1280, 800);
    expect(m.cw).toBeCloseTo((1280 - 11 * GAP) / 12, 9);
    expect(m.rh).toBeCloseTo((800 - (DESK_ROWS - 1) * GAP) / DESK_ROWS, 9);
    // The bottom right panel ends exactly at the box's edges: Desk never scrolls.
    const px = toPx({ x: 0, y: 0, w: DESK_COLS, h: DESK_ROWS }, m);
    expect(px.w).toBeCloseTo(1280, 6);
    expect(px.h).toBeCloseTo(800, 6);
    // A box too small for the gaps never gives a negative size.
    expect(deskMetrics(10, 10)).toEqual({ cw: 0, rh: 0 });
  });
});

describe('placements and pack', () => {
  it('a full layout keeps every place; reset gives a fresh default', () => {
    expect(placements(deskPreset('bottom'))).toEqual(DESK_DEFAULT_PLACE);
    const r = resetDeskLayout();
    expect(r).toEqual(defaultDeskLayout());
    r.place.clock!.x = 3;
    expect(resetDeskLayout().place.clock!.x).toBe(0);
  });

  it('placements fills in a panel with no rect without moving the placed ones', () => {
    const l: DeskLayoutDTO = { v: 1, panels: ['clock', 'apps', 'today'], place: { clock: { x: 0, y: 0, w: 12, h: 4 }, apps: { x: 0, y: 4, w: 6, h: 2 } } };
    const p = placements(l);
    expect(p.clock).toEqual({ x: 0, y: 0, w: 12, h: 4 });
    expect(p.apps).toEqual({ x: 0, y: 4, w: 6, h: 2 });
    expect(p.today).toBeDefined();
    noOverlaps({ ...l, place: p });
  });

  it('withPanels adds a panel into free space, drops a removed one, and keeps the clock', () => {
    const base: DeskLayoutDTO = { v: 1, panels: ['clock', 'stats'], place: { clock: { ...DESK_DEFAULT_PLACE.clock }, stats: { x: 0, y: 4, w: 4, h: 2 } } };
    const added = withPanels(base, ['clock', 'stats', 'apps']);
    expect(added.panels).toEqual(['clock', 'stats', 'apps']);
    expect(added.place.stats).toEqual({ x: 0, y: 4, w: 4, h: 2 }); // untouched
    expect(added.place.apps).toEqual(DESK_DEFAULT_PLACE.apps); // its default spot is free
    const removed = withPanels(added, ['apps']);
    expect(removed.panels).toEqual(['clock', 'apps']);
    expect(Object.keys(removed.place).sort()).toEqual(['apps', 'clock']);
  });
});

describe('move and resize', () => {
  it('withRect moves a panel; a panel in its way is re-packed, the moved one keeps its spot', () => {
    const l = defaultDeskLayout();
    const next = withRect(l, 'today', { x: 0, y: 0, w: 5, h: 2 }); // onto the clock
    expect(next.place.today).toEqual({ x: 0, y: 0, w: 5, h: 2 });
    expect(next.place.clock).not.toEqual(DESK_DEFAULT_PLACE.clock);
    noOverlaps(next);
    expect(l).toEqual(defaultDeskLayout()); // the input is never changed
  });

  it('withRect clamps into the grid, and refuses a move that leaves no room', () => {
    const l = defaultDeskLayout();
    expect(withRect(l, 'apps', { x: 9, y: 7, w: 6, h: 2 }).place.apps).toEqual({ x: 6, y: 6, w: 6, h: 2 });
    // The clock over the whole grid leaves nowhere for the rest: nothing changes.
    expect(withRect(l, 'clock', { x: 0, y: 0, w: 12, h: DESK_ROWS })).toBe(l);
  });

  it('snapMove snaps a dragged box to the grid and returns the guides', () => {
    const l: DeskLayoutDTO = { v: 1, panels: ['clock', 'apps'], place: { clock: { x: 0, y: 0, w: 4, h: 2 }, apps: { x: 0, y: 6, w: 12, h: 2 } } };
    const m = deskMetrics(1280, 800);
    // Drag the clock to a little off column 6, row 3: far from any edge, so the grid rounds it.
    const px = toPx({ x: 6.2, y: 3.1, w: 4, h: 2 }, m);
    const { layout, guides } = snapMove(l, 'clock', px, m);
    close(layout.place.clock, { x: 6, y: 3, w: 4, h: 2 });
    expect(Array.isArray(guides)).toBe(true);
    // Near the apps panel's top edge (less than SNAP px off), the clock's bottom snaps to sit one gap above it.
    const near = toPx({ x: 0, y: 4, w: 4, h: 2 }, m);
    const snapped = snapMove(l, 'clock', { ...near, t: near.t - 5 }, m);
    close(snapped.layout.place.clock, { x: 0, y: 4, w: 4, h: 2 });
    expect(snapped.guides.length).toBeGreaterThan(0);
    // free: no snapping at all.
    const free = snapMove(l, 'clock', { ...near, t: near.t - 5 }, m, true);
    expect(free.layout.place.clock!.y).toBeLessThan(4);
    expect(free.guides).toEqual([]);
  });

  it('snapResize sizes from the corner to whole cells, at least one cell', () => {
    const l: DeskLayoutDTO = { v: 1, panels: ['clock'], place: { clock: { x: 0, y: 0, w: 4, h: 2 } } };
    const m = deskMetrics(1280, 800);
    const px = toPx({ x: 0, y: 0, w: 5.8, h: 3.2 }, m);
    close(snapResize(l, 'clock', px, m).layout.place.clock, { x: 0, y: 0, w: 6, h: 3 });
    close(snapResize(l, 'clock', { ...px, w: 3, h: 3 }, m).layout.place.clock, { x: 0, y: 0, w: 1, h: 1 });
  });
});
