import type { GraphId, SampleDTO } from '@shared';
import type { GraphStyle } from './designs';
import { rate } from './parts';

export interface Series { label: string; now: string; lines: (number | null)[][]; min: number; max: number }

const last = (l: (number | null)[]) => l.findLast(v => v !== null) ?? null;
const show = (v: number | null, f: (n: number) => string) => (v === null ? '—' : f(v));
/** A round number at or above the largest value, so the line never touches the top. */
export const ceiling = (values: (number | null)[], least: number): number => {
  const top = Math.max(least, ...values.map(v => v ?? 0)) * 1.1, step = 10 ** Math.floor(Math.log10(top));
  return Math.ceil(top / step) * step;
};

export function series(id: GraphId, s: readonly SampleDTO[]): Series {
  const col = (k: Exclude<keyof SampleDTO, 't'>) => s.map(x => x[k]);
  const pct = (label: string, k: 'cpu' | 'mem' | 'gpu'): Series => ({ label, now: show(last(col(k)), v => `${Math.round(v)}%`), lines: [col(k)], min: 0, max: 100 });
  switch (id) {
    case 'cpu': return pct('CPU', 'cpu');
    case 'mem': return pct('Memory', 'mem');
    case 'gpu': return pct('GPU', 'gpu');
    case 'net': { const d = col('down'), u = col('up'); return { label: 'Network', now: show(last(d), rate), lines: [d, u], min: 0, max: ceiling([...d, ...u], 100_000) }; }
    case 'disk': { const d = col('disk'); return { label: 'Disk', now: show(last(d), rate), lines: [d], min: 0, max: ceiling(d, 1_000_000) }; }
    case 'temp': return { label: 'CPU temp', now: show(last(col('temp')), v => `${Math.round(v)}°`), lines: [col('temp')], min: 20, max: 100 };
    case 'ping': { const p = col('ping'); return { label: 'Ping', now: show(last(p), v => `${Math.round(v)} ms`), lines: [p], min: 0, max: ceiling(p, 40) }; }
  }
}

interface Bucket { open: number; close: number; hi: number; lo: number; mean: number }
/** Values squeezed into at most n steps; a step with nothing in it is null. */
export function buckets(v: (number | null)[], n: number): (Bucket | null)[] {
  const size = Math.max(1, v.length / n);
  return Array.from({ length: Math.min(n, v.length) }, (_, i) => {
    const part = v.slice(Math.floor(i * size), Math.max(Math.floor(i * size) + 1, Math.floor((i + 1) * size))).filter(x => x !== null);
    return part.length ? { open: part[0]!, close: part.at(-1)!, hi: Math.max(...part), lo: Math.min(...part), mean: part.reduce((a, b) => a + b, 0) / part.length } : null;
  });
}

const W = 300, H = 100;
/** One graph, stretched to its box. `kind` is the theme's own way of drawing. */
export function Graph({ s, kind }: { s: Series; kind: GraphStyle }) {
  const y = (v: number) => H - 1.5 - Math.max(0, Math.min(1, (v - s.min) / (s.max - s.min))) * (H - 3);
  const line = (l: (number | null)[], n = 100) => {
    const b = buckets(l, n);
    let d = '', pen = false;
    b.forEach((p, i) => { if (!p) { pen = false; return; } d += `${pen ? 'L' : 'M'}${((i / Math.max(1, b.length - 1)) * W).toFixed(1)} ${y(p.mean).toFixed(1)}`; pen = true; });
    return { d, first: b.findIndex(p => p), end: b.findLastIndex(p => p), n: b.length };
  };
  const main = s.lines[0]!, body = () => {
    if (kind === 'bars') {
      const b = buckets(main, 44), w = W / b.length;
      return b.map((p, i) => p && <rect key={i} x={i * w + w * 0.15} width={w * 0.7} y={y(p.mean)} height={H - y(p.mean)} fill="var(--graph)" opacity={0.45 + 0.55 * (i / b.length)} />);
    }
    if (kind === 'candles') {
      const b = buckets(main, 40), w = W / b.length;
      return b.map((p, i) => p && (
        <g key={i} fill={p.close >= p.open ? 'var(--graph)' : 'var(--graph-2)'}>
          <rect x={i * w + w / 2 - 0.5} width="1" y={y(p.hi)} height={Math.max(1, y(p.lo) - y(p.hi))} />
          <rect x={i * w + w * 0.18} width={w * 0.64} y={y(Math.max(p.open, p.close))} height={Math.max(2, Math.abs(y(p.open) - y(p.close)))} />
        </g>
      ));
    }
    const l = line(main), x = (i: number) => (i / Math.max(1, l.n - 1)) * W;
    return (
      <>
        {kind === 'area' && l.d && <path d={`${l.d}L${x(l.end)} ${H}L${x(l.first)} ${H}Z`} fill="var(--graph)" opacity=".16" />}
        <path d={l.d} fill="none" stroke="var(--graph)" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
      </>
    );
  };
  return (
    <svg className="gr" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`${s.label}, ${s.now} now`}>
      {[0.25, 0.5, 0.75].map(p => <line key={p} x1="0" x2={W} y1={H * p} y2={H * p} stroke="var(--line)" strokeWidth="1" vectorEffect="non-scaling-stroke" />)}
      {body()}
      {s.lines[1] && kind !== 'candles' && <path d={line(s.lines[1]).d} fill="none" stroke="var(--graph-2)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />}
    </svg>
  );
}
