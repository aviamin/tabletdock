/**
 * The music panel on Desk: the cover, title and artist, a thin progress
 * line, previous, play or pause and next, and the lyrics per this device's `deskLyrics` (one line, two lines, or a
 * scrolling list that sits on the right in a wide box and under the player otherwise). A tap on the panel's
 * non-control area opens the Music screen. It reads the music state itself (useMusic), so a play or pause shows at
 * once, and the position runs on.
 *
 * Nothing playing, by `prefs.idle`: `apps` shows the dock's apps as big tiles (Desk drops the apps panel then, see
 * idleLayout), `last` shows the newest Recently played, `hide` renders nothing (Desk drops the panel; this component
 * renders null as a guard). The add-on's own notice and the Fix button live on the Music screen and in Settings.
 *
 * Hidden (Desk decides with musicView): the dock's apps as big tiles, whatever `prefs.idle` says, and no
 * lyrics are fetched.
 *
 * Button mode: Desk passes `onHide` while a song shows and `onShow` while hidden (never in edit mode or in
 * paused mode). Each draws a small icon button: "Hide music" at the right end of the controls row (after Next, so it
 * never covers the title or the lyrics), "Show music" in the top-right corner of the app tiles. A tap on either never
 * reaches the panel's open-the-Music-screen tap.
 */
import { useEffect, useState, type MouseEvent } from 'react';
import { trackKey, type DeskAppDTO, type MusicListsDTO } from '@shared';
import { api } from '../../lib/api';
import type { MusicPrefs } from '../../lib/devicePrefs';
import type { Box } from '../../grid/snap';
import { useDeskSnapshot } from '../useDesk';
import { AppDock } from '../parts';
import { Icon, type IconName } from '../../ui/icons';
import { Cover, usePreloadUpNext } from './Cover';
import { Glyph } from './icons';
import { currentLine, Lyrics } from './Lyrics';
import { useOpenMusic } from './openMusic';
import { useLyrics, useMusic } from './useMusic';
import './music.css';

/** The box is "wide" (lyrics go on the right) when its width is more than this many times its height. */
export const WIDE_RATIO = 2.2;

export interface MusicPartProps {
  /** The panel's box in pixels (null when Desk is stacked). */
  box: Box | null;
  prefs: MusicPrefs;
  /** Opens the Music screen; absent, the one Desk provides (useOpenMusic). */
  onOpen?(): void;
  /** The dock's apps, for the idle tiles. */
  apps: readonly DeskAppDTO[];
  onLaunch(app: DeskAppDTO): void;
  /** The laptop is off: the tiles grey. */
  offline?: boolean;
  /** Desk is in edit mode: with nothing playing and idle `apps` or `hide`, a plain "Music" frame stands in. */
  editing?: boolean;
  /** Music is hidden on this device: the apps show as tiles in place of the player. */
  hidden?: boolean;
  /** Button mode, a song showing: hides it on this device (sets `musicHidden` to its hideKey, artist and title). Absent: no Hide button. */
  onHide?(): void;
  /** Button mode, while hidden: shows music again (clears `musicHidden`). Absent: no Show button. */
  onShow?(): void;
}

export function MusicPart({ box, prefs, onOpen, apps, onLaunch, offline = false, editing = false, hidden = false, onHide, onShow }: MusicPartProps) {
  const ctxOpen = useOpenMusic();
  const open = onOpen ?? ctxOpen;
  const { music, positionMs, send } = useMusic();
  const snap = useDeskSnapshot();
  const wantLyrics = prefs.deskLyrics !== 'off';
  const lyrics = useLyrics(wantLyrics && !hidden ? music : null);
  usePreloadUpNext(music?.can.lists && !hidden ? trackKey(music.track) : '');

  if (hidden) {
    const dock = <AppDock apps={apps} offline={offline} onLaunch={onLaunch} box={box} />;
    if (!onShow) return dock;
    return <div className="mp-hid">{dock}<IconButton icon="eye" label="Show music" className="mp-corner" onTap={onShow} /></div>;
  }
  if (!music) {
    if (editing && prefs.idle !== 'last') return <div className="mp mp-idle"><p className="mp-artist">Music</p></div>;
    if (prefs.idle === 'hide') return null;
    if (prefs.idle === 'last') return <LastPlayed canPlay={snap?.musicAddon === 'connected'} send={send} onOpen={open} />;
    return <AppDock apps={apps} offline={offline} onLaunch={onLaunch} box={box} />;
  }

  const wide = !!box && box.w > WIDE_RATIO * box.h;
  const dur = music.track.durationMs;
  const pct = dur > 0 ? Math.min(100, Math.max(0, (positionMs / dur) * 100)) : 0;
  const cur = currentLine(lyrics, positionMs);
  const lines = lyrics?.kind === 'synced' ? lyrics.lines : [];
  const small = prefs.deskLyrics === 'one' || prefs.deskLyrics === 'two';
  const scroll = prefs.deskLyrics === 'scroll' && lyrics !== null && lyrics.kind !== 'none';
  let now = cur >= 0 ? lines[cur]?.text : undefined;
  let next = cur + 1 < lines.length ? lines[cur + 1]?.text : (cur < 0 ? lines[0]?.text : undefined);
  if (lyrics?.kind === 'plain') { now = lyrics.lines[0]?.text; next = lyrics.lines[1]?.text; } // no timing: the first lines, static

  // The cover gives way first: the title and the four buttons need about 232 px beside it.
  const playerW = box ? (scroll && wide ? Math.max(420, ((box.w - 32) * 5) / 12) : box.w) : 0;
  const cover = box ? Math.floor(Math.min(scroll && !wide ? 96 : 168, box.h, playerW - 20 - 232)) : null;

  const tap = (e: MouseEvent<HTMLDivElement>) => {
    if ((e.target as Element).closest('button, .mp-lines, .mu-lywrap')) return;
    open();
  };
  const player = (
    <div className="mp-player" data-short={box && box.h < 132 ? '' : undefined} style={cover === null ? undefined : { ['--cv' as string]: `${cover}px` }} data-bare={cover !== null && cover < 48 ? '' : undefined}>
      <Cover art={music.track.art} keep={trackKey(music.track)} />
      <div className="mp-main">
        <p className="mp-title">{music.track.title}</p>
        <p className="mp-artist">{music.track.artist}</p>
        <div className="mp-bar" role="progressbar" aria-label="Song position" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}>
          <i style={{ width: `${pct}%` }} />
        </div>
        <div className="mp-keys">
          <button type="button" className="mu-ib" aria-label="Previous" disabled={!music.can.prev} onClick={() => { void send({ cmd: 'previous' }); }}><Glyph name="prev" /></button>
          <button
            type="button" className="mu-ib mu-pp" aria-label={music.playing ? 'Pause' : 'Play'} disabled={!music.can.play}
            onClick={() => { void send({ cmd: music.playing ? 'pause' : 'play' }); }}
          >
            <Glyph name={music.playing ? 'pause' : 'play'} />
          </button>
          <button type="button" className="mu-ib" aria-label="Next" disabled={!music.can.next} onClick={() => { void send({ cmd: 'next' }); }}><Glyph name="next" /></button>
          {onHide && <IconButton icon="eyeOff" label="Hide music" className="mp-hide" onTap={onHide} />}
        </div>
        {small && now !== undefined && (
          <div className="mp-lines" aria-live="off">
            <p className="mp-now">{now}</p>
            {prefs.deskLyrics === 'two' && next !== undefined && <p className="mp-next">{next}</p>}
          </div>
        )}
      </div>
    </div>
  );
  return (
    <div className="mp" data-playing={music.playing ? '' : undefined} data-side={scroll ? (wide ? 'right' : 'under') : undefined} onClick={tap}>
      {player}
      {scroll && <Lyrics lyrics={lyrics} positionMs={positionMs} size="panel" onSeek={music.can.seek ? ms => { void send({ cmd: 'seek', ms }); } : undefined} />}
    </div>
  );
}

/** The small Hide or Show music button: Hide in the controls row (mp-hide), Show in the corner (mp-corner). Its tap stays its own. */
function IconButton({ icon, label, className, onTap }: { icon: IconName; label: string; className: string; onTap(): void }) {
  return (
    <button type="button" className={`mu-ib ${className}`} aria-label={label} title={label} onClick={e => { e.stopPropagation(); onTap(); }}>
      <Icon name={icon} size={20} />
    </button>
  );
}

/** Idle `last`: the newest Recently played, with a play button only when it has a uri and the add-on is connected. */
function LastPlayed({ canPlay, send, onOpen }: { canPlay: boolean; send: (c: { cmd: 'playUri'; uri: string }) => Promise<boolean>; onOpen(): void }) {
  const [lists, setLists] = useState<MusicListsDTO | null>(null);
  useEffect(() => {
    let live = true;
    api.getMusicLists().then(l => { if (live) setLists(l); }, () => { /* nothing to show */ });
    return () => { live = false; };
  }, []);
  const r = lists?.recent?.[0];
  if (!r) {
    return (
      <div className="mp mp-idle" onClick={onOpen}>
        <p className="mp-artist">Nothing playing</p>
      </div>
    );
  }
  return (
    <div className="mp mp-idle" onClick={e => { if (!(e.target as Element).closest('button')) onOpen(); }}>
      <div className="mp-player">
        <Cover art={r.art} keep={r.uri} />
        <div className="mp-main">
          <p className="mp-quiet">Last played</p>
          <p className="mp-title">{r.title}</p>
          <p className="mp-artist">{r.artist}</p>
          {canPlay && r.uri && (
            <div className="mp-keys">
              <button type="button" className="mu-ib mu-pp" aria-label="Play" onClick={() => { void send({ cmd: 'playUri', uri: r.uri! }); }}><Glyph name="play" /></button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
