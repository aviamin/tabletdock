/**
 * The Board's snap engine: pure, in pixels, no DOM.
 * A port of the design's snap(): within `dist` of another panel's edges or centre, the standard gap,
 * the board's left, top and right edges, or equal spacing between two neighbours, the box snaps and
 * the guides to draw come back as data. Grid rounding applies on an axis only when nothing matched.
 */
import { GAP, SNAP } from './model';

export type Box = { l: number; t: number; w: number; h: number };
export type Guide =
  | { kind: 'v' | 'h'; pos: number; from: number; to: number }
  | { kind: 'label'; x: number; y: number; text: string };

export interface SnapOptions {
  resize: boolean;
  free: boolean;
  grid: { cw: number; rh: number } | null;
  boardW: number;
  gap?: number;
  dist?: number;
}

/** Another panel as edges. */
interface Edges { l: number; t: number; r: number; b: number }
/** The best target so far on one axis: the shift, where it lands, the panel it came from, and its kind. */
interface Hit { d: number; at?: number; o?: Edges; gap?: boolean; eq?: [Edges, Edges] }

const mid = (a: number, b: number) => (a + b) / 2;

export function snapBox(me: Box, others: Box[], o: SnapOptions): { box: Box; guides: Guide[] } {
  if (o.free) return { box: { ...me }, guides: [] };
  const T = o.dist ?? SNAP;
  const g = o.gap ?? GAP;
  const rz = o.resize;
  const r: Box = { ...me };
  const os: Edges[] = others.map(x => ({ l: x.l, t: x.t, r: x.l + x.w, b: x.t + x.h }));
  const R = () => r.l + r.w;
  const B = () => r.t + r.h;
  let bx: Hit | null = null;
  let by: Hit | null = null;
  const tx = (mine: number, tg: number, ob?: Edges, gap?: boolean) => {
    const d = tg - mine;
    if (Math.abs(d) <= T && (!bx || Math.abs(d) < Math.abs(bx.d))) bx = { d, at: tg, o: ob, gap };
  };
  const ty = (mine: number, tg: number, ob?: Edges, gap?: boolean) => {
    const d = tg - mine;
    if (Math.abs(d) <= T && (!by || Math.abs(d) < Math.abs(by.d))) by = { d, at: tg, o: ob, gap };
  };

  for (const ob of os) {
    const vov = ob.t < B() && ob.b > r.t;
    const hov = ob.l < R() && ob.r > r.l;
    if (!rz) {
      tx(r.l, ob.l, ob); tx(r.l, ob.r, ob); tx(r.l + r.w / 2, mid(ob.l, ob.r), ob);
      if (vov) tx(r.l, ob.r + g, ob, true);
    }
    tx(R(), ob.r, ob); tx(R(), ob.l, ob);
    if (vov) tx(R(), ob.l - g, ob, true);
    if (!rz) {
      ty(r.t, ob.t, ob); ty(r.t, ob.b, ob); ty(r.t + r.h / 2, mid(ob.t, ob.b), ob);
      if (hov) ty(r.t, ob.b + g, ob, true);
    }
    ty(B(), ob.b, ob); ty(B(), ob.t, ob);
    if (hov) ty(B(), ob.t - g, ob, true);
  }
  if (!rz) { tx(r.l, 0); ty(r.t, 0); }
  tx(R(), o.boardW);

  // equal spacing between the nearest neighbours on each side; it gives way only to a gap target
  if (!rz) {
    const vo = (x: Edges) => x.t < B() && x.b > r.t;
    const ho = (x: Edges) => x.l < R() && x.r > r.l;
    const Ln = os.filter(x => vo(x) && x.r <= r.l + T).sort((a, b) => b.r - a.r)[0];
    const Rn = os.filter(x => vo(x) && x.l >= R() - T).sort((a, b) => a.l - b.l)[0];
    const Un = os.filter(x => ho(x) && x.b <= r.t + T).sort((a, b) => b.b - a.b)[0];
    const Dn = os.filter(x => ho(x) && x.t >= B() - T).sort((a, b) => a.t - b.t)[0];
    const hx = bx as Hit | null;
    const hy = by as Hit | null;
    if (Ln && Rn && !hx?.gap) {
      const d = (Ln.r + Rn.l - r.w) / 2 - r.l;
      if (Math.abs(d) <= T) bx = { d, eq: [Ln, Rn] };
    }
    if (Un && Dn && !hy?.gap) {
      const d = (Un.b + Dn.t - r.h) / 2 - r.t;
      if (Math.abs(d) <= T) by = { d, eq: [Un, Dn] };
    }
  }

  const hx = bx as Hit | null;
  const hy = by as Hit | null;
  if (hx) { if (rz) r.w += hx.d; else r.l += hx.d; }
  else if (o.grid) {
    const st = o.grid.cw + g;
    if (rz) r.w = Math.max(st - g, Math.round((R() + g) / st) * st - g - r.l);
    else r.l = Math.round(r.l / st) * st;
  }
  if (hy) { if (rz) r.h += hy.d; else r.t += hy.d; }
  else if (o.grid) {
    const st = o.grid.rh + g;
    if (rz) r.h = Math.max(st - g, Math.round((B() + g) / st) * st - g - r.t);
    else r.t = Math.round(r.t / st) * st;
  }

  const guides: Guide[] = [];
  const line = (v: boolean, pos: number, a: number, b: number) =>
    guides.push({ kind: v ? 'v' : 'h', pos, from: Math.min(a, b), to: Math.max(a, b) });
  const label = (x: number, y: number, n: number) => guides.push({ kind: 'label', x, y, text: String(Math.round(n)) });

  if (hx) {
    if (hx.eq) {
      const [a, b] = hx.eq;
      const y = mid(r.t, B());
      line(false, y, a.r, r.l); line(false, y, R(), b.l);
      label(mid(a.r, r.l), y, r.l - a.r); label(mid(R(), b.l), y, b.l - R());
    } else if (hx.gap && hx.o) {
      const ob = hx.o;
      const y = mid(Math.max(ob.t, r.t), Math.min(ob.b, B()));
      const left = ob.r <= r.l + 1;
      const x1 = left ? ob.r : R();
      const x2 = left ? r.l : ob.l;
      line(false, y, x1, x2); label(mid(x1, x2), y, Math.abs(x2 - x1));
    } else {
      const ob = hx.o;
      line(true, hx.at!, (ob ? Math.min(ob.t, r.t) : r.t) - 8, (ob ? Math.max(ob.b, B()) : B()) + 8);
    }
  }
  if (hy) {
    if (hy.eq) {
      const [a, b] = hy.eq;
      const x = mid(r.l, R());
      line(true, x, a.b, r.t); line(true, x, B(), b.t);
      label(x, mid(a.b, r.t), r.t - a.b); label(x, mid(B(), b.t), b.t - B());
    } else if (hy.gap && hy.o) {
      const ob = hy.o;
      const x = mid(Math.max(ob.l, r.l), Math.min(ob.r, R()));
      const above = ob.b <= r.t + 1;
      const y1 = above ? ob.b : B();
      const y2 = above ? r.t : ob.t;
      line(true, x, y1, y2); label(x, mid(y1, y2), Math.abs(y2 - y1));
    } else {
      const ob = hy.o;
      line(false, hy.at!, (ob ? Math.min(ob.l, r.l) : r.l) - 8, (ob ? Math.max(ob.r, R()) : R()) + 8);
    }
  }
  return { box: r, guides };
}
