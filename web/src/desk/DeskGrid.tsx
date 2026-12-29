/**
 * The Desk grid: every shown panel placed on the 12-column grid, whose rows always fit the box,
 * so Desk never scrolls. The gesture machine, snapping and guides are in ../grid.
 *
 * Outside edit mode there are no outlines, grid lines or handles, and taps work as before. A long press on any
 * panel (450 ms, any pointer, still within 10 px) asks to edit; the tap that ends that press is swallowed, so a long
 * press on the clock never leaves Desk. In edit mode each panel's content is inert: a drag moves the panel (at once,
 * from 6 px: Desk never scrolls, so no long press is needed), the corner handle resizes it, both snapped
 * with guides. Nothing renders per pointer move: the box is written straight to the element
 * and the layout is edited once, on the drop.
 *
 * Below 740 px the panels stack in reading order (top row first, left to right), with no editing.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { DESK_COLS, DESK_ROWS, type DeskLayoutDTO, type DeskPanelId, type DeskPlacement } from '@shared';
import { createGesture } from '../grid/gesture';
import { GAP, toPx } from '../grid/model';
import { snapBox, type Box } from '../grid/snap';
import { Guides, type GuidesHandle } from '../grid/Guides';
import { writeBox } from '../grid/writeBox';
import { deskMetrics, placements, type DeskMetrics } from './layout';

/** Below this width Desk stacks, display only. */
export const DESK_NARROW_PX = 740;
/** A still press this long opens edit mode. */
export const DESK_LONG_PRESS_MS = 450;
/** Moving further than this before the long press completes makes it an ordinary press. */
const SLOP = 10;

/** The label tab a design may print on each panel. */
export const PANEL_TABS: Record<DeskPanelId, string> = {
  clock: 'Now', stats: 'PC', usage: 'Claude usage', weather: 'Weather',
  sessions: 'Sessions', today: 'To do', music: 'Music', apps: 'Apps',
  graphs: 'Graphs', procs: 'Processes', volume: 'Sound', deck: 'Buttons', focus: 'Focus', agenda: 'Next up', month: 'Calendar', forecast: 'Forecast', notes: 'Notes',
  photos: 'Photos', github: 'GitHub', news: 'News', jobs: 'Jobs', screentime: 'Screen time', world: 'World clock', countdown: 'Countdown', habits: 'Habits', sounds: 'Sounds',
};

type Boxes = Partial<Record<DeskPanelId, Box>>;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** True below DESK_NARROW_PX, following the window. */
export function useDeskNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => window.innerWidth < DESK_NARROW_PX);
  useEffect(() => {
    const on = () => setNarrow(window.innerWidth < DESK_NARROW_PX);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return narrow;
}

/** Under this height the panels would be cut, so the whole grid is drawn smaller to fit. */
export const DESK_FULL_H = 740;
/** The same for width: a tablet held upright shows the whole grid, a little smaller. */
export const DESK_FULL_W = 940;
/** How large the grid is drawn on this screen: 1, or less on a short one (never under 0.7: past that it is too small to read). */
export const deskScale = (h: number, w = DESK_FULL_W): number => Math.round(Math.max(0.7, Math.min(1, h / DESK_FULL_H, w / DESK_FULL_W)) * 1000) / 1000;
export function useDeskScale(narrow: boolean): number {
  const [z, setZ] = useState(() => deskScale(window.innerHeight, window.innerWidth));
  useEffect(() => {
    const on = () => {
      // An on-screen keyboard also makes the window short: typing must not shrink the desk.
      if (!document.activeElement?.matches('input, textarea')) setZ(deskScale(window.innerHeight, window.innerWidth));
    };
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return narrow ? 1 : z;
}

/** The element's content size, kept current. */
function useBoxSize(ref: RefObject<HTMLElement | null>, on: boolean): { w: number; h: number } {
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !on) return undefined;
    const set = (w: number, h: number) => setSize(s => (s.w === w && s.h === h ? s : { w, h }));
    if (typeof ResizeObserver === 'undefined') {
      const read = () => set(el.clientWidth, el.clientHeight);
      read();
      window.addEventListener('resize', read);
      return () => window.removeEventListener('resize', read);
    }
    const ro = new ResizeObserver(entries => {
      const e = entries[entries.length - 1];
      if (e) set(e.contentRect.width, e.contentRect.height);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, on]);
  return size;
}

/** The panels top row first, each row left to right: the stack's order. */
function readingOrder(panels: readonly DeskPanelId[], place: DeskPlacement): DeskPanelId[] {
  return [...panels].sort((a, b) => (place[a]?.y ?? 0) - (place[b]?.y ?? 0) || (place[a]?.x ?? 0) - (place[b]?.x ?? 0));
}

/** One panel. Its box is written in a layout effect, never by a style prop, as PanelFrame does: a drag writes the
 *  same properties straight to the element, and a prop React thinks unchanged would never put it back. */
function DeskPanel({ id, box, editing, corner, children }: { id: DeskPanelId; box: Box | null; editing: boolean; corner?: ReactNode; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (ref.current && !ref.current.hasAttribute('data-drag')) writeBox(ref.current, box);
  }, [box]);
  return (
    <div ref={ref} className="desk-panel" data-p={id} data-tab={PANEL_TABS[id]}>
      <div className="desk-pb" inert={editing}>{children}</div>
      {editing && corner}
      {editing && box && <i className="desk-rz" data-rz aria-hidden="true" />}
    </div>
  );
}

/** A drag or resize in edit mode, from down to up. */
interface Press {
  pid: number;
  id: DeskPanelId;
  el: HTMLElement;
  x0: number;
  y0: number;
  resize: boolean;
  start: Box;
  others: Box[];
  dragging: boolean;
  last: Box | null;
}

/** A press outside edit mode that may become a long press. */
interface Hold { pid: number; x0: number; y0: number; timer: ReturnType<typeof setTimeout> }

export interface DeskGridProps {
  layout: DeskLayoutDTO;
  narrow: boolean;
  /** Edit mode is on (never while narrow). */
  editing: boolean;
  /** A long press asks for edit mode; absent, a long press does nothing. */
  onLongPress?(): void;
  /** A finished drag or resize, in pixels, with the metrics it was measured on. */
  onMove(id: DeskPanelId, box: Box, m: DeskMetrics): void;
  onResize(id: DeskPanelId, box: Box, m: DeskMetrics): void;
  /** What a panel shows, given its box (null when stacked). */
  panel(id: DeskPanelId, box: Box | null): ReactNode;
  /** What a card theme's padding and border take off each panel's box. */
  inset?: readonly [number, number];
  /** The scale the grid is drawn at (CSS zoom on its parent): pointer distances are divided by it. */
  scale?: number;
  /** A sideways swipe outside edit mode: 1 for the next page, -1 for the one before. */
  onSwipe?(dir: 1 | -1): void;
  /** A control in a panel's corner, shown only in edit mode (outside the inert content). */
  corner?(id: DeskPanelId): ReactNode;
}

export function DeskGrid({ layout, narrow, editing, onLongPress, onMove, onResize, panel, corner, inset, onSwipe, scale = 1 }: DeskGridProps) {
  const gridRef = useRef<HTMLDivElement>(null);
  const guides = useRef<GuidesHandle>(null);
  const size = useBoxSize(gridRef, !narrow);
  const m = useMemo(() => (!narrow && size.w > 0 && size.h > 0 ? deskMetrics(size.w, size.h) : null), [narrow, size.w, size.h]);
  const place = useMemo(() => placements(layout), [layout]);
  const boxes = useMemo<Boxes | null>(() => {
    if (!m) return null;
    const out: Boxes = {};
    for (const id of layout.panels) if (place[id]) out[id] = toPx(place[id]!, m);
    return out;
  }, [layout.panels, place, m]);
  const order = narrow ? readingOrder(layout.panels, place) : layout.panels;

  const [gesture] = useState(() => createGesture());
  const press = useRef<Press | null>(null);
  const hold = useRef<Hold | null>(null);
  /** The click that ends a long press is not a tap. */
  const swallow = useRef(false);
  const z = useRef(5);
  // The handlers read the latest render through this ref, so a re-render mid-drag never strands them.
  const live = useRef({ boxes, m, editing, onLongPress, onMove, onResize });
  useLayoutEffect(() => { live.current = { boxes, m, editing, onLongPress, onMove, onResize }; });

  /** A press that may be a swipe. */
  const swipe = useRef<{ pid: number; x: number; y: number; t: number } | null>(null);
  const inner = (b: Box | null): Box | null => (b && inset ? { ...b, w: Math.max(1, b.w - inset[0]), h: Math.max(1, b.h - inset[1]) } : b);

  const endHold = () => {
    if (hold.current) clearTimeout(hold.current.timer);
    hold.current = null;
  };
  useEffect(() => () => endHold(), []);
  // Leaving edit mode mid-drag (Esc, Done) drops the drag where it started.
  useEffect(() => {
    if (editing) return;
    const p = press.current;
    if (p) finish(p, false);
    endHold();
  }, [editing]); // eslint-disable-line react-hooks/exhaustive-deps

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button > 0) return;
    const target = e.target as Element;
    const el = target.closest<HTMLElement>('.desk-panel[data-p]');
    swallow.current = false;
    swipe.current = !editing && onSwipe && e.isPrimary && !target.closest('input, textarea, select, .mu-seek') ? { pid: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp } : null;
    if (narrow) return;
    if (!el) return;
    const L = live.current;
    if (!L.editing) {
      if (!L.onLongPress || hold.current) return;
      const pid = e.pointerId;
      hold.current = {
        pid, x0: e.clientX, y0: e.clientY,
        timer: setTimeout(() => {
          if (hold.current?.pid !== pid) return;
          hold.current = null;
          swallow.current = true;
          navigator.vibrate?.(10);
          live.current.onLongPress?.();
        }, DESK_LONG_PRESS_MS),
      };
      return;
    }
    if (press.current || !L.boxes || !L.m) return;
    const id = el.dataset.p as DeskPanelId;
    const start = L.boxes[id];
    if (!start) return;
    const onControl = !!target.closest('button');
    const st = gesture.down({ id: e.pointerId, type: 'mouse', x: e.clientX, y: e.clientY, t: e.timeStamp, onHandle: !!target.closest('[data-rz]'), onControl });
    if (st !== 'pending') return;
    const others = Object.entries(L.boxes).filter(([k]) => k !== id).map(([, b]) => b!);
    press.current = { pid: e.pointerId, id, el, x0: e.clientX, y0: e.clientY, resize: !!target.closest('[data-rz]'), start, others, dragging: false, last: null };
    try { el.setPointerCapture(e.pointerId); } catch { /* jsdom, or the pointer is already gone */ }
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const h = hold.current;
    if (h && h.pid === e.pointerId && Math.hypot(e.clientX - h.x0, e.clientY - h.y0) > SLOP) endHold();
    const p = press.current;
    const m = live.current.m;
    if (!p || e.pointerId !== p.pid || !m) return;
    if (gesture.move({ id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp }) !== 'dragging') return;
    if (!p.dragging) {
      p.dragging = true;
      p.el.setAttribute('data-drag', '');
      p.el.style.zIndex = String(++z.current);
    }
    const W = DESK_COLS * m.cw + (DESK_COLS - 1) * GAP;
    const H = DESK_ROWS * m.rh + (DESK_ROWS - 1) * GAP;
    const s = p.start;
    const dx = (e.clientX - p.x0) / scale, dy = (e.clientY - p.y0) / scale;
    const opts = { free: false, grid: { cw: m.cw, rh: m.rh }, boardW: W };
    let box: Box;
    if (p.resize) {
      const r = snapBox({ ...s, w: clamp(s.w + dx, m.cw, W - s.l), h: clamp(s.h + dy, m.rh, H - s.t) }, p.others, { ...opts, resize: true });
      box = { ...s, w: clamp(r.box.w, m.cw, W - s.l), h: clamp(r.box.h, m.rh, H - s.t) };
      guides.current?.show(r.guides);
    } else {
      const r = snapBox({ ...s, l: clamp(s.l + dx, 0, W - s.w), t: clamp(s.t + dy, 0, H - s.h) }, p.others, { ...opts, resize: false });
      box = { ...s, l: clamp(r.box.l, 0, W - s.w), t: clamp(r.box.t, 0, H - s.h) };
      guides.current?.show(r.guides);
    }
    p.last = box;
    writeBox(p.el, box);
  };

  /** Ends a press. Only a real pointerup edits; a cancel puts the panel back. */
  function finish(p: Press, release: boolean) {
    press.current = null;
    gesture.up(p.pid);
    if (!p.dragging) return;
    p.el.removeAttribute('data-drag');
    guides.current?.fade();
    const L = live.current;
    // Back to the box it had: the edit below re-renders it where it lands (or nowhere, when the drop is refused).
    writeBox(p.el, L.boxes?.[p.id] ?? null);
    if (release && p.last && L.m) (p.resize ? L.onResize : L.onMove)(p.id, p.last, L.m);
  }

  const end = (e: PointerEvent<HTMLDivElement>, release: boolean) => {
    const s = swipe.current;
    swipe.current = null;
    if (s && release && s.pid === e.pointerId && !swallow.current) {
      const dx = e.clientX - s.x, dy = e.clientY - s.y;
      if (Math.abs(dx) > 60 && Math.abs(dx) > 2 * Math.abs(dy) && e.timeStamp - s.t < 900) { swallow.current = true; onSwipe?.(dx < 0 ? 1 : -1); }
    }
    if (hold.current?.pid === e.pointerId) endHold();
    const p = press.current;
    if (p && e.pointerId === p.pid) finish(p, release);
  };

  const onClickCapture = (e: MouseEvent<HTMLDivElement>) => {
    if (!swallow.current) return;
    swallow.current = false;
    e.preventDefault();
    e.stopPropagation();
  };

  /** No long-press menu over a press that may open edit mode, nor while editing. */
  const onContextMenu = (e: MouseEvent<HTMLDivElement>) => {
    if (hold.current || swallow.current || live.current.editing) e.preventDefault();
  };

  return (
    <div
      ref={gridRef}
      className="desk-grid"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={e => end(e, true)}
      onPointerCancel={e => end(e, false)}
      onClickCapture={onClickCapture}
      onContextMenu={onContextMenu}
    >
      {editing && m && <GridLines m={m} />}
      {order.map(id => (
        <DeskPanel key={id} id={id} box={boxes?.[id] ?? null} editing={editing} corner={corner?.(id)}>
          {panel(id, inner(boxes?.[id] ?? null))}
        </DeskPanel>
      ))}
      <Guides ref={guides} />
    </div>
  );
}

/** Edit mode's grid lines: every cell, drawn faintly under the panels. */
function GridLines({ m }: { m: DeskMetrics }) {
  const cells: ReactNode[] = [];
  for (let y = 0; y < DESK_ROWS; y++) {
    for (let x = 0; x < DESK_COLS; x++) {
      const b = toPx({ x, y, w: 1, h: 1 }, m);
      cells.push(<i key={`${x}-${y}`} className="desk-cell" style={{ left: b.l, top: b.t, width: b.w, height: b.h }} />);
    }
  }
  return <div className="desk-cells" aria-hidden="true">{cells}</div>;
}
