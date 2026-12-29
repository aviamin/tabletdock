import { memo } from 'react';
import type { BackdropName } from './designs';

/** The same falling columns every time, so a re-render never reshuffles them. */
const GLYPHS = '01<>/{}[];=+*#$%&XYZKNRTVW79';
const COLUMNS = Array.from({ length: 26 }, (_, i) => {
  const r = (n: number) => { const x = Math.sin(i * 91.7 + n * 37.3) * 10000; return x - Math.floor(x); };
  return { left: `${(i + r(0) * 0.6) * 3.9}%`, dur: 9 + r(1) * 13, delay: -r(2) * 22, text: Array.from({ length: 24 }, (_x, k) => GLYPHS[Math.floor(r(k + 3) * GLYPHS.length)]).join('') };
});

/** A theme's moving picture behind the panels (shared.css). It only ever animates transform and opacity. */
export const Backdrop = memo(function Backdrop({ name }: { name: BackdropName }) {
  if (name === 'none') return null;
  return (
    <div className={`desk-back bk-${name}`} aria-hidden="true">
      {name === 'rain' ? COLUMNS.map((c, i) => <i key={i} style={{ left: c.left, animationDuration: `${c.dur}s`, animationDelay: `${c.delay}s` }}>{c.text}</i>)
        : name === 'synth' ? <><i /><i /><u><i /></u></>
          : name === 'orbit' ? <><i /><i /><i /><b /></>
            : <><i /><i /><i /></>}
    </div>
  );
});
