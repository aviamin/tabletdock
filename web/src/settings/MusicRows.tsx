import { type DeskLayoutDTO, type DeskPanelId, type DeskPresetName } from '@shared';
import { AddonNotice } from '../desk/music/AddonNotice';
import { placements, withPanels } from '../desk/layout';
import { useDeskSnapshot } from '../desk/useDesk';
import type { DeskLayoutCtl } from '../desk/useDeskLayout';
import { setPref, usePref, type MusicPrefs } from '../lib/devicePrefs';
import { Row, Seg, Switch } from './rows';

/**
 * A part can be added to this layout without moving anything else: packing it finds a free spot and every other
 * panel keeps its rect. When it can't (no free cell, so the packer would fall back to the preset), turning the part
 * on asks before replacing the layout instead.
 */
export function partFits(l: DeskLayoutDTO, id: DeskPanelId): boolean {
  const before = placements(l);
  const next = withPanels(l, [...l.panels, id]).place;
  return l.panels.every(id => {
    const a = before[id], b = next[id];
    return !!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
  });
}

export const ADDON_OFF = 'Not needed for play, skip and lyrics. To add the queue and playlists, install Spicetify, then run npm run spotify in the TabletDock folder on your PC.';

/** Music, for this screen. */
export function MusicRows({ ctl, setPending }: { ctl: DeskLayoutCtl; setPending(p: DeskPresetName | null): void }) {
  const prefs = usePref('music');
  const set = <K extends keyof MusicPrefs>(k: K, v: MusicPrefs[K]) => setPref('music', { ...prefs, [k]: v });
  const snap = useDeskSnapshot();
  const { panels } = ctl.layout;
  const hasMusic = panels.includes('music');
  const toggleMusic = () => {
    if (!hasMusic && !partFits(ctl.layout, 'music')) { setPending('bottom'); return; }
    ctl.setPanels(hasMusic ? panels.filter(p => p !== 'music') : [...panels, 'music']);
  };
  const addon = snap?.musicAddon;

  const sw = (title: string, sub: string, key: 'lyrics' | 'shufRep' | 'queueTab' | 'autoOpen') => (
    <Row title={title} sub={sub}>
      <Switch label={title} on={prefs[key]} onToggle={() => set(key, !prefs[key])} />
    </Row>
  );
  return (
    <>
      <Row title="Music screen style" sub="Big lyrics puts the lyrics beside the cover. Controls and info puts the buttons there and a few lyric lines under them.">
        <Seg
          label="Music screen style" value={prefs.style} onPick={v => set('style', v)}
          options={[{ value: 'lyrics', label: 'Big lyrics' }, { value: 'info', label: 'Controls and info' }]}
        />
      </Row>
      {sw('Lyrics on the Music screen', 'Lyrics follow the song. They come from LRCLIB, which is sent only the artist, title, album and length.', 'lyrics')}
      <Row title="Song list" sub="Shown on the Music screen when lyrics are off or not found. Up next needs the Spicetify add-on.">
        <Seg
          label="Song list" value={prefs.side} onPick={v => set('side', v)}
          options={[{ value: 'off', label: 'Off' }, { value: 'recent', label: 'Recently played' }, { value: 'next', label: 'Up next' }]}
        />
      </Row>
      {sw('Shuffle and repeat buttons', 'Shown on the Music screen.', 'shufRep')}
      {sw('Queue tab', 'The tab on the right edge of the Music screen: Up next, Playlists and Recently played.', 'queueTab')}
      {sw('Open the Music screen when music starts', 'The Music screen opens by itself when a song starts playing.', 'autoOpen')}
      <Row title="Back to the desk after a pause" sub="How long the Music screen stays up with nothing playing.">
        <Seg
          label="Back to the desk after a pause" value={prefs.backAfterMin} onPick={v => set('backAfterMin', v)}
          options={[{ value: 1, label: '1 minute' }, { value: 5, label: '5 minutes' }, { value: 0, label: 'Never' }]}
        />
      </Row>
      <Row
        title="Music panel"
        sub={hasMusic ? 'The cover, the song and its buttons.' : "It isn't in this layout. Turn it on, or pick another layout."}
      >
        <Switch label="Music panel" on={hasMusic} disabled={!ctl.ready} onToggle={toggleMusic} />
      </Row>
      <Row title="When nothing is playing" sub="What the music panel shows then. Big apps shows the dock's apps and hides the separate apps row.">
        <Seg
          label="When nothing is playing" value={prefs.idle} onPick={v => set('idle', v)}
          options={[{ value: 'apps', label: 'Apps, big' }, { value: 'last', label: 'Last played' }, { value: 'hide', label: 'Nothing' }]}
        />
      </Row>
      <Row title="Hide music" sub="For when people come in. Only this screen hides it.">
        <Seg
          label="Hide music" value={prefs.hide} onPick={v => set('hide', v)}
          options={[{ value: 'button', label: 'Quick hide button' }, { value: 'paused', label: 'When paused' }]}
        />
      </Row>
      <Row title="Lyrics on the desk" sub="In the music panel. Scrolling sits on its right side, or under the song in a narrow panel.">
        <Seg
          label="Lyrics on the desk" value={prefs.deskLyrics} onPick={v => set('deskLyrics', v)}
          options={[{ value: 'off', label: 'Off' }, { value: 'one', label: 'One line' }, { value: 'two', label: 'Two lines' }, { value: 'scroll', label: 'Scrolling' }]}
        />
      </Row>
      <Row title="Spicetify add-on" sub="With the add-on, TabletDock shows the queue and your playlists and controls music on your phone too.">
        {addon === 'connected' ? <p className="sub">Spicetify add-on connected</p>
          : addon === 'missing' && snap ? <AddonNotice musicAddon={snap.musicAddon} musicFix={snap.musicFix} />
            : <p className="sub">{ADDON_OFF}</p>}
      </Row>
    </>
  );
}
