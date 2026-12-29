/**
 * The Music screen: Desk's full-screen player. The song card (the cover, with
 * the title and artist in the Big lyrics style), the time bar, then shuffle, previous, play or pause (the white
 * circle), next and repeat. Two styles: Big lyrics (lyrics beside the cover, controls along the bottom) and Controls
 * and info (title, time bar and buttons beside the cover, a few lyric lines under them). With lyrics off or none,
 * the song list (Recently played or Up next) takes their place, or nothing, and the card centres.
 *
 * A swipe on the song card skips (80 px; the card follows the finger); nowhere else does. The time bar seeks once,
 * at release; a new song mid-drag cancels it. A control the source can't do is greyed. Back (and
 * Esc, through Desk) returns to Desk. With your PC off or nothing playing it says so.
 */
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { trackKey, type MusicCommand, type MusicDTO, type MusicListsDTO, type RepeatMode } from '@shared';
import { api } from '../../lib/api';
import { usePref, type MusicPrefs } from '../../lib/devicePrefs';
import { useMinute } from '../../lib/hooks';
import { useDeskSnapshot } from '../useDesk';
import { shortTime } from '../parts';
import { AddonNotice } from './AddonNotice';
import { Cover, mmss, usePreloadUpNext } from './Cover';
import { Glyph } from './icons';
import { Lyrics } from './Lyrics';
import { QueueTab } from './QueueTab';
import { useLyrics, useMusic } from './useMusic';
import './music.css';

/** A drag on the song card longer than this skips. */
export const SWIPE_PX = 80;
/** The time bar's arrow keys move this far. */
const KEY_STEP_MS = 5000;
/** The longest a released seek holds the bar while waiting for your PC's frame. */
const HOLD_MS = 3000;
/** The laptop's position is taken as having reached a seek when it is this close to where the bar was let go. */
const HELD_NEAR_MS = 1500;

const REPEAT_NEXT: Record<RepeatMode, RepeatMode> = { off: 'all', all: 'one', one: 'off' };

type Send = (c: MusicCommand) => Promise<boolean>;

export function MusicScreen({ onBack }: { onBack(): void }) {
  const { music, positionMs, send } = useMusic();
  const lyrics = useLyrics(music);
  usePreloadUpNext(music?.can.lists ? trackKey(music.track) : '');
  const prefs = usePref('music');
  const desk = useDeskSnapshot();
  const now = useMinute();
  const [queueOpen, setQueueOpen] = useState(false);

  const top = (
    <div className="mu-top">
      <button type="button" className="mu-back" aria-label="Back to Desk" onClick={onBack}><Glyph name="back" />Desk</button>
      {desk && <AddonNotice musicAddon={desk.musicAddon} musicFix={desk.musicFix} />}
      <span className="mu-clock desk-num">{shortTime(now)}</span>
    </div>
  );
  if (!music) {
    return (
      <section className="mu" aria-label="Music">
        {top}
        <div className="mu-idle">
          <p className="mu-big">Nothing playing</p>
          <p className="mu-quiet">Start music on your PC, or Spotify on your phone, and it shows here.</p>
        </div>
      </section>
    );
  }

  // Beside the card: lyrics while they're on and not known to be missing (an empty box while they load), else the
  // song list, else nothing: then the cover, title and controls centre, in either style.
  const lyricsOn = prefs.lyrics && lyrics?.kind !== 'none';
  const side = lyricsOn ? 'off' : sideFor(prefs, music);
  const right = lyricsOn
    ? <Lyrics lyrics={lyrics} positionMs={positionMs} onSeek={music.can.seek ? ms => { void send({ cmd: 'seek', ms }); } : undefined} size="screen" />
    : side !== 'off'
      ? <SongList side={side} music={music} />
      : null;

  const queue = prefs.queueTab && music.can.lists ? <QueueTab music={music} send={send} open={queueOpen} onOpenChange={setQueueOpen} /> : null;
  const text = <TrackText music={music} />;
  const bar = <TimeBar music={music} positionMs={positionMs} send={send} />;
  const keys = <Keys music={music} send={send} shufRep={prefs.shufRep} />;
  if (prefs.style === 'info') {
    return (
      <section className="mu" data-style="info" data-playing={music.playing ? '' : undefined} aria-label="Music">
        {top}
        <div className="mu-mid" data-solo={right ? undefined : ''}>
          <SongCard music={music} send={send} />
          <div className="mu-info">{text}{bar}{keys}{right}</div>
        </div>
        {queue}
      </section>
    );
  }
  return (
    <section className="mu" data-style="lyrics" data-playing={music.playing ? '' : undefined} aria-label="Music">
      {top}
      <div className="mu-mid" data-solo={right ? undefined : ''}>
        <SongCard music={music} send={send}>{text}</SongCard>
        {right}
      </div>
      <div className="mu-bot">{bar}{keys}</div>
      {queue}
    </section>
  );
}

/** Which song list shows when lyrics don't: Up next needs a source with lists (the Spicetify add-on). */
function sideFor(prefs: MusicPrefs, music: MusicDTO): 'off' | 'recent' | 'next' {
  if (prefs.side === 'next' && !music.can.lists) return 'off';
  return prefs.side;
}

function TrackText({ music }: { music: MusicDTO }) {
  return (
    <div className="mu-text">
      <p className="mu-title">{music.track.title}</p>
      <p className="mu-artist">{music.track.artist}</p>
      {music.device && <p className="mu-device">{`Playing on ${music.device}`}</p>}
    </div>
  );
}

/** The song card: the only place a swipe skips. Left is next, right is previous; the card follows the finger. */
function SongCard({ music, send, children }: { music: MusicDTO; send: Send; children?: ReactNode }) {
  const key = trackKey(music.track);
  const start = useRef<{ id: number; x: number; y: number; key: string } | null>(null);
  const [dx, setDx] = useState(0);
  const [dragging, setDragging] = useState(false);
  const can = music.can.next || music.can.prev;
  const end = () => { start.current = null; setDx(0); setDragging(false); };
  // A new song mid-drag lets go.
  useEffect(() => { end(); }, [key]);

  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!can || e.button > 0) return;
    start.current = { id: e.pointerId, x: e.clientX, y: e.clientY, key };
    setDragging(true);
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
  };
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    const s = start.current;
    if (s && s.id === e.pointerId) setDx(e.clientX - s.x);
  };
  const up = (e: ReactPointerEvent<HTMLDivElement>) => {
    const s = start.current;
    if (!s || s.id !== e.pointerId) return;
    end();
    const d = e.clientX - s.x, dy = e.clientY - s.y;
    if (s.key !== key || Math.abs(d) <= SWIPE_PX || Math.abs(d) <= Math.abs(dy)) return;
    if (d < 0 && music.can.next) void send({ cmd: 'next' });
    else if (d > 0 && music.can.prev) void send({ cmd: 'previous' });
  };
  return (
    <div
      className="mu-card" data-drag={dragging ? '' : undefined} data-still={can ? undefined : ''}
      style={dx ? { translate: `${dx}px 0`, opacity: 1 - Math.min(0.6, Math.abs(dx) / 400) } : undefined}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={end}
    >
      <Cover art={music.track.art} keep={trackKey(music.track)} />
      {children}
    </div>
  );
}

/** The time bar: a drag (or a tap) seeks once, at release. Arrow keys step 5 s. */
function TimeBar({ music, positionMs, send }: { music: MusicDTO; positionMs: number; send: Send }) {
  const dur = music.track.durationMs;
  const can = music.can.seek && dur > 0;
  const key = trackKey(music.track);
  const drag = useRef<{ id: number; key: string } | null>(null);
  const [dragMs, setDragMs] = useState<number | null>(null);
  // A new song mid-drag cancels the seek.
  useEffect(() => { drag.current = null; setDragMs(null); }, [key]);
  // After a seek, the bar stays where it was let go (running on while playing) until your PC's position reaches it
  // (within HELD_NEAR_MS) or a failed send, so it doesn't snap back meanwhile. The server runs the position on and
  // stamps a new `at` on every desk event, so a new frame alone doesn't say your PC has seeked. HOLD_MS caps the wait.
  const [held, setHeld] = useState<{ ms: number; t: number; key: string } | null>(null);
  const holding = held && held.key === key ? held : null;
  const heldAt = holding ? Math.min(dur, holding.ms + (music.playing ? Math.max(0, Date.now() - holding.t) : 0)) : null;
  const caughtUp = heldAt !== null && Math.abs(positionMs - heldAt) <= HELD_NEAR_MS;
  useEffect(() => { if (caughtUp) setHeld(null); }, [caughtUp]);
  useEffect(() => {
    if (!holding) return undefined;
    const t = setTimeout(() => setHeld(null), HOLD_MS);
    return () => clearTimeout(t);
  }, [holding]);
  const seek = (ms: number) => {
    const h = { ms, t: Date.now(), key };
    setHeld(h);
    void send({ cmd: 'seek', ms }).then(ok => { if (!ok) setHeld(cur => (cur === h ? null : cur)); });
  };

  const shown = dragMs ?? heldAt ?? positionMs;
  // The slider's value moves in whole seconds, so assistive tech isn't told about every 250 ms tick.
  const sec = Math.floor(shown / 1000);
  const msAt = (el: HTMLElement, x: number) => {
    const r = el.getBoundingClientRect();
    const f = r.width > 0 ? Math.min(1, Math.max(0, (x - r.left) / r.width)) : 0;
    return Math.round(f * dur);
  };
  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!can || e.button > 0) return;
    drag.current = { id: e.pointerId, key };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
    setDragMs(msAt(e.currentTarget, e.clientX));
  };
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current?.id === e.pointerId) setDragMs(msAt(e.currentTarget, e.clientX));
  };
  const up = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    setDragMs(null);
    if (d.key === key) seek(msAt(e.currentTarget, e.clientX));
  };
  const cancel = () => { drag.current = null; setDragMs(null); };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!can || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault();
    const ms = Math.min(dur, Math.max(0, shown + (e.key === 'ArrowRight' ? KEY_STEP_MS : -KEY_STEP_MS)));
    seek(Math.round(ms));
  };

  const pct = dur > 0 ? Math.min(100, (shown / dur) * 100) : 0;
  return (
    <div className="mu-time">
      <div
        className="mu-seek" role="slider" aria-label="Song position" tabIndex={can ? 0 : -1}
        aria-valuemin={0} aria-valuemax={Math.floor(dur / 1000)} aria-valuenow={sec}
        aria-valuetext={dur > 0 ? `${mmss(sec * 1000)} of ${mmss(dur)}` : mmss(sec * 1000)} aria-disabled={can ? undefined : 'true'}
        data-drag={dragMs !== null ? '' : undefined}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={cancel} onKeyDown={onKey}
      >
        <div className="mu-track"><i style={{ width: `${pct}%` }} /><b style={{ left: `${pct}%` }} /></div>
      </div>
      <div className="mu-tt desk-num"><span>{mmss(shown)}</span><span>{dur > 0 ? mmss(dur) : ''}</span></div>
    </div>
  );
}

function Keys({ music, send, shufRep }: { music: MusicDTO; send: Send; shufRep: boolean }) {
  const { can, playing, shuffle, repeat } = music;
  const go = (c: MusicCommand) => () => { void send(c); };
  return (
    <div className="mu-keys">
      {shufRep && (
        <button type="button" className="mu-ib mu-tog" aria-label="Shuffle" aria-pressed={shuffle} disabled={!can.shuffle} onClick={go({ cmd: 'shuffle', on: !shuffle })}>
          <Glyph name="shuffle" />
        </button>
      )}
      <button type="button" className="mu-ib" aria-label="Previous" disabled={!can.prev} onClick={go({ cmd: 'previous' })}><Glyph name="prev" /></button>
      <button type="button" className="mu-ib mu-pp" aria-label={playing ? 'Pause' : 'Play'} disabled={!can.play} onClick={go({ cmd: playing ? 'pause' : 'play' })}>
        <Glyph name={playing ? 'pause' : 'play'} />
      </button>
      <button type="button" className="mu-ib" aria-label="Next" disabled={!can.next} onClick={go({ cmd: 'next' })}><Glyph name="next" /></button>
      {shufRep && (
        <button
          type="button" className="mu-ib mu-tog" aria-label="Repeat" aria-pressed={repeat !== 'off'} data-mode={repeat}
          title={repeat === 'one' ? 'Repeat one' : undefined} disabled={!can.repeat} onClick={go({ cmd: 'repeat', mode: REPEAT_NEXT[repeat] })}
        >
          <Glyph name="repeat" />
        </button>
      )}
    </div>
  );
}

/** Recently played (TabletDock's own list) or Up next (the real queue), read-only here; the queue tab plays rows. */
function SongList({ side, music }: { side: 'recent' | 'next'; music: MusicDTO }) {
  const key = trackKey(music.track);
  const [lists, setLists] = useState<MusicListsDTO | null>(null);
  // Asked again on each new song: that is when both lists change.
  useEffect(() => {
    let live = true;
    api.getMusicLists().then(l => { if (live) setLists(l); }, () => { /* the next song asks again */ });
    return () => { live = false; };
  }, [key]);
  const rows = side === 'recent'
    ? (lists?.recent ?? []).map(r => ({ title: r.title, artist: r.artist, art: r.art, d: null as number | null }))
    : (lists?.queue ?? []).map(t => ({ title: t.title, artist: t.artist, art: t.art, d: t.durationMs as number | null }));
  return (
    <div className="mu-side">
      <div className="mu-side-head"><h2>{side === 'recent' ? 'Recently played' : 'Up next'}</h2></div>
      <ul className="mu-list">
        {lists && rows.length === 0 && <li className="mu-quiet">{side === 'recent' ? 'Nothing played yet.' : 'Nothing queued.'}</li>}
        {rows.slice(0, 12).map((r, i) => (
          <li key={i} className="mu-row">
            <Cover art={r.art} className="mu-thumb" />
            <div className="mu-row-t"><p className="mu-row-n">{r.title}</p><p className="mu-row-a">{r.artist}</p></div>
            <span className="mu-row-d desk-num">{r.d ? mmss(r.d) : ''}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
