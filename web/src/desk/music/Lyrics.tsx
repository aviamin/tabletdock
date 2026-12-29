/**
 * Lyrics that follow the song, on the Music screen and the Desk music panel.
 * Synced lines light up as they are sung and the list scrolls to keep the current one in view. Scrolling by hand
 * (the wheel, a finger) stops the following for 6 s, with "Back to now" to return at once; a new song starts
 * following again. A tap on a synced line jumps the song there when `onSeek` is given (the source
 * can seek). Plain lyrics just scroll, and none says so.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { LyricsDTO } from '@shared';
import { usePrefersReducedMotion } from '../../lib/hooks';

/** How long a hand scroll holds the lyrics where the user put them. */
export const LYRICS_HOLD_MS = 6000;
/** The current line sits this far down the box. */
const LINE_AT = 0.34;

export const NO_LYRICS = 'No lyrics found for this song.';

/** The synced line being sung at `ms`: the last one that has started, or -1 before the first. */
export function currentLine(lyrics: LyricsDTO | null, ms: number): number {
  if (!lyrics || lyrics.kind !== 'synced') return -1;
  let cur = -1;
  lyrics.lines.forEach((l, i) => { if (l.ms !== null && l.ms <= ms) cur = i; });
  return cur;
}

export interface LyricsProps {
  lyrics: LyricsDTO | null;
  positionMs: number;
  /** Given when the source can seek: synced lines become tappable. */
  onSeek?: (ms: number) => void;
  size: 'screen' | 'panel';
}

export function Lyrics({ lyrics, positionMs, onSeek, size }: LyricsProps) {
  const box = useRef<HTMLDivElement>(null);
  const reduce = usePrefersReducedMotion();
  const [held, setHeld] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopTimer = () => { if (timer.current) { clearTimeout(timer.current); timer.current = null; } };
  useEffect(() => stopTimer, []);

  const follow = useCallback(() => { stopTimer(); setHeld(false); }, []);
  const hold = useCallback(() => {
    stopTimer();
    setHeld(true);
    timer.current = setTimeout(() => { timer.current = null; setHeld(false); }, LYRICS_HOLD_MS);
  }, []);

  // A new song: follow from its start, whatever was scrolled before.
  const key = lyrics?.key ?? '';
  const [seenKey, setSeenKey] = useState(key);
  if (key !== seenKey) { setSeenKey(key); setHeld(false); }
  useEffect(() => { stopTimer(); }, [key]);

  const synced = lyrics?.kind === 'synced';
  const cur = currentLine(lyrics, positionMs);
  const jumped = useRef(true);
  useEffect(() => { jumped.current = true; }, [key]);
  // The panel gets its size after the first render (a new page, a resize): go straight to the line again then.
  const [tall, setTall] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    let was = el.clientHeight;
    const ro = new ResizeObserver(() => { if (el.clientHeight === was) return; was = el.clientHeight; jumped.current = true; setTall(was); });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const el = box.current;
    if (!el || held || !synced) return;
    const line = cur >= 0 ? (el.children[cur] as HTMLElement | undefined) : undefined;
    const top = Math.max(0, line ? line.offsetTop - el.clientHeight * LINE_AT : 0);
    if (Math.abs(el.scrollTop - top) <= 2) return;
    const smooth = !reduce && !jumped.current;
    jumped.current = false;
    if (typeof el.scrollTo === 'function') el.scrollTo({ top, behavior: smooth ? 'smooth' : 'auto' });
    else el.scrollTop = top;
  }, [cur, held, synced, key, reduce, tall]);

  const kind = lyrics?.kind ?? null;
  return (
    <div className="mu-lywrap" data-size={size}>
      <div
        ref={box} className="mu-ly" data-kind={kind ?? 'loading'}
        onWheel={synced ? hold : undefined} onTouchMove={synced ? hold : undefined}
      >
        {kind === 'none' && <p className="mu-ly-none">{NO_LYRICS}</p>}
        {kind === 'plain' && lyrics!.lines.map((l, i) => <p key={i}>{l.text}</p>)}
        {synced && lyrics!.lines.map((l, i) => {
          const tap = onSeek && l.ms !== null ? () => { onSeek(l.ms!); follow(); } : undefined;
          return (
            <p
              key={i} className={i < cur ? 'past' : i === cur ? 'now' : undefined} aria-current={i === cur ? 'true' : undefined}
              data-tap={tap ? '' : undefined} onClick={tap}
            >
              {l.text}
            </p>
          );
        })}
      </div>
      {held && <button type="button" className="mu-resume" onClick={follow}>Back to now</button>}
    </div>
  );
}
