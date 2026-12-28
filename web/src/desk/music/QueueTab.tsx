/**
 * The queue tab: a handle on the right edge of the Music screen that opens a sheet with Up
 * next, Playlists and Recently played. A tap on the handle toggles it, a left swipe over 10 px opens it, a right swipe
 * over 80 px on the sheet closes it, and Esc closes it before Esc leaves the Music screen. A source without lists (the
 * Windows one) shows Recently played only, read-only. A row with a uri plays it when the source can (playUri).
 *
 * A playlist tap can take a few seconds (the add-on checks it started): the tapped row shows busy and ignores taps
 * until the answer; a false answer says "Couldn't play that" on that row. Lists are fetched when the sheet opens and
 * on each new song while it's open. A row's cover is kept while a fresh list says null (the cover is still being made).
 */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { trackKey, type MusicCommand, type MusicDTO, type MusicListsDTO } from '@shared';
import { api } from '../../lib/api';
import { useInnerEscape } from '../../lib/keys';
import { Cover, mmss } from './Cover';

/** A left drag on the handle longer than this opens the sheet. */
const OPEN_PX = 10;
/** A right drag on the sheet longer than this closes it. */
const CLOSE_PX = 80;

type Tab = 'next' | 'lists' | 'recent';
interface Row { key: string; uri: string | null; title: string; sub: string; art: string | null; end: string }

const TITLES: Record<Tab, string> = { next: 'Up next', lists: 'Playlists', recent: 'Recently played' };
const EMPTY: Record<Tab, string> = { next: 'Nothing queued.', lists: 'No playlists yet.', recent: 'Nothing played yet.' };

function rowsFor(tab: Tab, lists: MusicListsDTO): Row[] {
  if (tab === 'next') {
    return lists.queue.map(t => ({ key: t.uri ?? `${t.artist}|${t.title}`, uri: t.uri, title: t.title, sub: t.artist, art: t.art, end: t.durationMs ? mmss(t.durationMs) : '' }));
  }
  if (tab === 'lists') {
    return lists.playlists.map(p => ({
      key: p.uri, uri: p.uri, title: p.name, sub: p.count === null ? '' : `${p.count} ${p.count === 1 ? 'song' : 'songs'}`, art: p.art, end: '',
    }));
  }
  return lists.recent.map(r => ({ key: r.uri ?? `${r.artist}|${r.title}`, uri: r.uri, title: r.title, sub: r.artist, art: r.art, end: '' }));
}

export function QueueTab({ music, send, open, onOpenChange }: {
  music: MusicDTO; send(c: MusicCommand): Promise<boolean>; open: boolean; onOpenChange(open: boolean): void;
}) {
  const hasLists = music.can.lists;
  const tabs: Tab[] = hasLists ? ['next', 'lists', 'recent'] : ['recent'];
  const [tab, setTab] = useState<Tab>('next');
  const active: Tab = tabs.includes(tab) ? tab : 'recent';
  const [lists, setLists] = useState<MusicListsDTO | null>(null);
  const song = trackKey(music.track);
  useInnerEscape(open, () => onOpenChange(false));

  // On open, and on each new song while open.
  useEffect(() => {
    if (!open) return undefined;
    let live = true;
    api.getMusicLists().then(l => { if (live && l) setLists(l); }, () => { /* the next song asks again */ });
    return () => { live = false; };
  }, [open, song]);

  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => { if (open) setFailed(null); }, [open]);
  const play = (row: Row) => {
    if (!row.uri || busy) return;
    const uri = row.uri;
    setBusy(row.key);
    setFailed(null);
    send({ cmd: 'playUri', uri }).then(ok => ok, () => false).then(ok => {
      setBusy(null);
      if (!ok) setFailed(row.key);
    });
  };

  // The last cover each row had, so a null while the cover is made doesn't flash a placeholder.
  const covers = useRef(new Map<string, string>());
  const artOf = (row: Row) => {
    if (row.art) covers.current.set(row.key, row.art);
    return row.art ?? covers.current.get(row.key) ?? null;
  };

  // The handle: a tap toggles, a left swipe opens.
  const hs = useRef<{ x: number; swiped: boolean } | null>(null);
  const hDown = (e: ReactPointerEvent<HTMLButtonElement>) => { hs.current = { x: e.clientX, swiped: false }; };
  const hUp = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const s = hs.current;
    if (s && e.clientX - s.x < -OPEN_PX) {
      s.swiped = true;
      if (!open) onOpenChange(true);
    }
  };
  const hClick = () => {
    if (hs.current?.swiped) { hs.current = null; return; }
    onOpenChange(!open);
  };

  // The sheet: a right swipe closes.
  const ss = useRef<{ x: number; y: number } | null>(null);
  const swallow = useRef(false);
  const sDown = (e: ReactPointerEvent<HTMLDivElement>) => { swallow.current = false; ss.current = { x: e.clientX, y: e.clientY }; };
  const sUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const s = ss.current;
    ss.current = null;
    if (!s) return;
    const dx = e.clientX - s.x, dy = e.clientY - s.y;
    if (dx > CLOSE_PX && dx > Math.abs(dy)) { swallow.current = true; onOpenChange(false); }
  };

  const rows = lists ? rowsFor(active, lists) : null;
  const canPlay = music.can.playUri;
  return (
    <>
      <button
        type="button" className="mu-handle" aria-label="Queue and playlists" aria-expanded={open} data-open={open ? '' : undefined}
        onPointerDown={hDown} onPointerUp={hUp} onClick={hClick}
      ><span>Queue</span></button>
      <div
        className="mu-sheet" data-testid="queue-sheet" data-open={open ? '' : undefined} aria-hidden={open ? undefined : true}
        onPointerDown={sDown} onPointerUp={sUp} onClickCapture={e => { if (swallow.current) { swallow.current = false; e.stopPropagation(); e.preventDefault(); } }} onPointerCancel={() => { ss.current = null; }}
      >
        {open && (
          <>
            {hasLists ? (
              <div className="mu-stabs" role="tablist">
                {tabs.map(t => (
                  <button key={t} type="button" role="tab" aria-selected={active === t} onClick={() => { setTab(t); setFailed(null); }}>{TITLES[t]}</button>
                ))}
              </div>
            ) : (
              <div className="mu-stabs"><h2>{TITLES.recent}</h2></div>
            )}
            <ul className="mu-slist">
              {rows && rows.length === 0 && <li className="mu-quiet">{EMPTY[active]}</li>}
              {(rows ?? []).map((r, i) => {
                const inner = (
                  <>
                    <Cover art={artOf(r)} className="mu-thumb" />
                    <div className="mu-row-t">
                      <p className="mu-row-n">{r.title}</p>
                      <p className="mu-row-a">{failed === r.key ? "Couldn't play that" : r.sub}</p>
                    </div>
                    <span className="mu-row-d desk-num">{busy === r.key ? 'Starting' : r.end}</span>
                  </>
                );
                return (
                  <li key={`${r.key}-${i}`}>
                    {canPlay && r.uri ? (
                      <button type="button" className="mu-srow" data-busy={busy === r.key ? '' : undefined} data-failed={failed === r.key ? '' : undefined} aria-busy={busy === r.key} onClick={() => play(r)}>{inner}</button>
                    ) : (
                      <div className="mu-srow" data-static="">{inner}</div>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </>
  );
}
