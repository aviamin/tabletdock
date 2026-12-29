/**
 * The small pieces the Music screen, its queue tab and the Desk music panel share: the cover and the
 * time text. They live apart from MusicScreen so the screen and the queue tab never import each other.
 */
import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { asset } from '../../lib/asset';
import { Glyph } from './icons';

/** `3:34`, or `1:02:05` past an hour. */
export function mmss(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
}

/**
 * On a song change, the old song's cover stays up this long at most while the new one is on its way (no art yet) or
 * still loading; then the plain square, or the new cover as it loads.
 */
export const COVER_HOLD_MS = 2500;

const artUrl = (h: string) => asset(`/api/desk/music/art/${h}`);

/**
 * A cover from the server by its id, or a plain square when there is none (or it fails to load). Given `keep` (the
 * track's trackKey, since a window has no uri) it never flashes blank on a song change:
 * - a track's art can flip to null while its cover is being made: the last cover seen for that same track stays;
 * - a new cover loads hidden while the last loaded one stays on show, and swaps in once it has loaded;
 * - either way the old song's cover stays COVER_HOLD_MS at most.
 * A cover that failed is tried again on the next song. Without `keep` (a list row) a cover simply shows.
 */
export function Cover({ art, keep = null, className }: { art: string | null; keep?: string | null; className?: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  const [last, setLast] = useState<{ keep: string; art: string } | null>(null);
  /** The cover on show that has finished loading, and its song (only tracked with `keep`). */
  const [loaded, setLoaded] = useState<{ keep: string; art: string } | null>(null);
  /** Whether this song's hold ran out. */
  const [expired, setExpired] = useState(false);
  // A new song starts clean: its hold, and another try at a cover that failed before.
  const [song, setSong] = useState(keep);
  let failedNow = failed;
  let expiredNow = expired;
  if (song !== keep) {
    setSong(keep);
    setFailed(null);
    setExpired(false);
    failedNow = null;
    expiredNow = false;
  }
  if (art && keep && (last?.keep !== keep || last.art !== art)) setLast({ keep, art });
  const want = art ?? (keep && last?.keep === keep ? last.art : null);
  const front = want && want !== failedNow ? want : null;
  // The loaded cover still on show: its own song's, or another song's until this song's hold ran out.
  const old = keep && loaded && loaded.art !== failedNow && (loaded.keep === keep || !expiredNow) ? loaded.art : null;
  // The old cover stands in: no cover yet for this song, or the new one still loading.
  const holding = old !== null && (front === null ? want === null : old !== front);
  useEffect(() => {
    if (!holding) return undefined;
    const t = setTimeout(() => setExpired(true), COVER_HOLD_MS);
    return () => clearTimeout(t);
  }, [holding, keep]);

  const visible = holding ? old : front;
  const cls = `mu-cover${className ? ` ${className}` : ''}`;
  if (!visible) {
    if (loaded) setLoaded(null); // nothing on show any more: no old cover to stand in later
    return <div className={cls} data-none=""><Glyph name="note" /></div>;
  }
  const done = (h: string) => { if (keep && (loaded?.keep !== keep || loaded.art !== h)) setLoaded({ keep, art: h }); };
  return (
    <div className={cls}>
      {/* One element for the cover on show (a swap changes its src, never remounts it). */}
      <img key="shown" src={artUrl(visible)} alt="" draggable={false} onLoad={() => done(visible)} onError={() => setFailed(visible)} />
      {front && front !== visible && (
        <img key={`next-${front}`} hidden style={{ display: 'none' }} src={artUrl(front)} alt="" onLoad={() => done(front)} onError={() => setFailed(front)} />
      )}
    </div>
  );
}

/** The song the Up next covers were last warmed for, so each song asks once however many views are open. */
let preloadedFor = '';
/** The song a lists read is out for, so an answer that comes back after the next song started is dropped. */
let askingFor = '';
/** Held so the browser keeps loading them. */
let warming: HTMLImageElement[] = [];

/** Tests only. */
export function resetPreload(): void { preloadedFor = ''; askingFor = ''; warming = []; }

/**
 * Warms the browser cache with the next two Up next covers (the art route is cached for a year), so a skip shows its
 * cover at once. Once per song (its trackKey); a read that fails or finds no covers doesn't count, so a later call
 * tries again. Quiet when the lists can't be read. Answers how many covers it warmed.
 */
export async function preloadUpNext(key: string): Promise<number> {
  if (!key || key === preloadedFor) return 0;
  askingFor = key;
  let next: string[];
  try {
    const l = await api.getMusicLists();
    next = (l?.queue ?? []).map(t => t.art).filter((h): h is string => typeof h === 'string').slice(0, 2);
  } catch {
    return 0;
  }
  if (askingFor !== key || !next.length) return 0;
  preloadedFor = key;
  warming = next.map(h => {
    const img = new Image();
    img.src = artUrl(h);
    return img;
  });
  return next.length;
}

/** The queue frame follows a song change by about half a second, and its covers come after. */
export const PRELOAD_DELAY_MS = 3000;
/** One more try when the first found nothing (your PC slow, or the tablet just woke). */
export const PRELOAD_RETRY_MS = 10_000;

/** preloadUpNext for the song on show, a moment after it starts, and once more later if that found nothing. */
export function usePreloadUpNext(key: string): void {
  useEffect(() => {
    if (!key) return undefined;
    let live = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const first = setTimeout(() => {
      void preloadUpNext(key).then(n => {
        if (live && n === 0) retry = setTimeout(() => { void preloadUpNext(key); }, PRELOAD_RETRY_MS - PRELOAD_DELAY_MS);
      });
    }, PRELOAD_DELAY_MS);
    return () => { live = false; clearTimeout(first); if (retry) clearTimeout(retry); };
  }, [key]);
}
