import type { ClockFace as Face } from './designs';
import { shortTime } from '../lib/time';

const HOURS = ['twelve', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven'];
const STEPS = ['', 'five past', 'ten past', 'quarter past', 'twenty past', 'twenty-five past', 'half past', 'twenty-five to', 'twenty to', 'quarter to', 'ten to', 'five to'];

/** The time to the nearest five minutes, in words: "quarter past eight". */
export function timeInWords(d: Date): string {
  const total = Math.round((d.getHours() * 60 + d.getMinutes()) / 5) % 288;
  const step = total % 12, hour = Math.floor(total / 12) + (step > 6 ? 1 : 0);
  const h = HOURS[hour % 12]!;
  return step === 0 ? `${h} o'clock` : `${STEPS[step]} ${h}`;
}

/** Four digits as rows of 8, 4, 2 and 1; null where a digit can never need that bit. */
export function binaryRows(d: Date, h24: boolean): (boolean | null)[][] {
  const h = h24 ? d.getHours() : d.getHours() % 12 || 12, m = d.getMinutes();
  const digits = [Math.floor(h / 10), h % 10, Math.floor(m / 10), m % 10], top = [h24 ? 2 : 1, 9, 5, 9];
  return [8, 4, 2, 1].map(bit => digits.map((n, i) => (bit > top[i]! ? null : (n & bit) !== 0)));
}

/** The time as a theme (or the person) wants it drawn. `size` is the side of the round faces. */
export function ClockFace({ face, now, size, h24 }: { face: Exclude<Face, 'digits'>; now: Date; size: number; h24: boolean }) {
  const h = now.getHours(), m = now.getMinutes();
  if (face === 'words') return <span className="cf-words">{timeInWords(now)}</span>;
  if (face === 'flip') return <span className="cf-row">{[...shortTime(now)].map((c, i) => <b key={i} data-c={c === ':' ? '' : undefined}>{c}</b>)}</span>;
  if (face === 'binary') return <span className="cf-bin">{binaryRows(now, h24).flatMap((r, y) => r.map((on, x) => <i key={`${y}${x}`} data-on={on ? '' : undefined} data-none={on === null ? '' : undefined} />))}</span>;
  const style = { ['--cf' as string]: `${size}px` };
  if (face === 'ring') {
    // The ring is the day: it fills from midnight to midnight.
    const part = (h * 60 + m) / 1440, C = 2 * Math.PI * 88;
    return (
      <svg className="cf-svg" style={style} viewBox="0 0 200 200">
        <circle cx="100" cy="100" r="88" fill="none" stroke="var(--line)" strokeWidth="2" />
        <circle cx="100" cy="100" r="88" fill="none" stroke="var(--ring, var(--text))" strokeWidth="9" strokeLinecap="round" strokeDasharray={`${C * part} ${C}`} transform="rotate(-90 100 100)" />
        <text x="100" y="116" fontSize="46">{shortTime(now)}</text>
      </svg>
    );
  }
  const sec = now.getSeconds();
  return (
    <svg className="cf-svg" style={style} viewBox="0 0 200 200">
      <circle cx="100" cy="100" r="97" fill="var(--bg-1)" stroke="var(--dial, var(--line-2))" strokeWidth="5" />
      {Array.from({ length: 60 }, (_, i) => <line key={i} x1="100" x2="100" y1="9" y2={i % 5 ? 13 : 21} stroke={i % 5 ? 'var(--text-3)' : 'var(--strong)'} strokeWidth={i % 5 ? 1 : 2.6} transform={`rotate(${i * 6} 100 100)`} />)}
      <line className="cf-hand" x1="100" x2="100" y1="110" y2="50" stroke="var(--strong)" strokeWidth="6" strokeLinecap="round" transform={`rotate(${(h % 12) * 30 + m / 2} 100 100)`} />
      <line className="cf-hand" x1="100" x2="100" y1="112" y2="26" stroke="var(--strong)" strokeWidth="4" strokeLinecap="round" transform={`rotate(${m * 6} 100 100)`} />
      {/* One turn a minute in CSS; keyed on the minute so it never drifts from the clock. */}
      <line key={m} className="cf-hand cf-sec" style={{ ['--from' as string]: `${sec * 6}deg`, transform: `rotate(${sec * 6}deg)` }} x1="100" x2="100" y1="118" y2="20" stroke="var(--accent, var(--warn))" strokeWidth="1.4" />
      <circle cx="100" cy="100" r="4.5" fill="var(--accent, var(--warn))" />
    </svg>
  );
}
